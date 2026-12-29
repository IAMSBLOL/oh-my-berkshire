import { Hono } from "hono";
import {
  RuntimeError,
  type Runtime,
  type RuntimeErrorCode,
  type RuntimeEventHandler,
} from "dsh-runtime";
import { z } from "zod";
import {
  executionIdSchema,
  sessionIdSchema,
  type ExecutionRecord,
  type ExecutionStore,
  StoreError,
} from "./store.ts";

const executionRequestSchema = z.strictObject({
  text: z.string().refine((text) => text.trim().length > 0),
  sessionId: sessionIdSchema.optional(),
});

const invalidRequestResponse = {
  error: { code: "invalid_request", message: "Request body must include non-empty text." },
};

const unavailable = {
  status: 503,
  error: { code: "runtime_unavailable", message: "Agent runtime is unavailable." },
} as const;
const executionFailure = {
  status: 502,
  error: { code: "runtime_failure", message: "Agent execution failed." },
} as const;

const runtimeFailures = {
  initialization: unavailable,
  execution: executionFailure,
  timeout: {
    status: 504,
    error: { code: "execution_timeout", message: "Agent execution timed out." },
  },
  protocol: executionFailure,
  transport: executionFailure,
  closed: unavailable,
  unexpected: executionFailure,
} as const satisfies Record<
  RuntimeErrorCode | "unexpected",
  {
    status: 502 | 503 | 504;
    error: { code: string; message: string };
  }
>;

const missingExecution = {
  error: { code: "execution_not_found", message: "Execution was not found." },
};

export interface BerkshireServerDependencies {
  readonly runtime: Runtime;
  readonly store: ExecutionStore;
  readonly onRuntimeEvent?: RuntimeEventHandler;
}

function executionResponse(row: ExecutionRecord) {
  return {
    executionId: row.id,
    sessionId: row.sessionId,
    runtimeSessionId: row.session?.runtimeSessionId ?? null,
    status: row.status,
    output: row.output,
    failureCode: row.failureCode,
    startedAt: row.startedAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
    failedAt: row.failedAt?.toISOString() ?? null,
  };
}

export function createBerkshireServerApp({
  runtime,
  store,
  onRuntimeEvent,
}: BerkshireServerDependencies): Hono {
  const app = new Hono();

  app.onError((error, context) => {
    if (error instanceof StoreError) {
      return context.json(
        {
          error: { code: "persistence_failure", message: "Execution storage is unavailable." },
        },
        503,
      );
    }
    return context.json(
      {
        error: { code: "internal_error", message: "The server could not complete the request." },
      },
      500,
    );
  });

  app.post("/executions", async (context) => {
    let body: unknown;
    try {
      body = await context.req.json();
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof TypeError) {
        return context.json(invalidRequestResponse, 400);
      }
      throw error;
    }

    const parsed = executionRequestSchema.safeParse(body);
    console.log(parsed)
    if (!parsed.success) return context.json(invalidRequestResponse, 400);

    const execution = await store.start(parsed.data.sessionId);
    console.log(execution)
    if (execution === null) {
      return context.json(
        {
          error: { code: "session_not_found", message: "Session was not found." },
        },
        404,
      );
    }

    const { id, runtimeSessionId } = execution;
    let output: string;
    try {
      const session =
        runtimeSessionId === null
          ? await runtime.createSession()
          : await runtime.resumeSession(runtimeSessionId);
      if (runtimeSessionId === null) await store.associate(id, session.id);
      const result = await session.execute({ text: parsed.data.text }, { onEvent: onRuntimeEvent });
      output = result.output;
    } catch (error) {
      if (error instanceof StoreError) {
        context.header("X-Execution-Id", id);
        try {
          await store.finish(id, { status: "failed", failureCode: "persistence_failure" });
        } catch (finishError) {
          if (finishError instanceof StoreError) throw finishError;
          throw new StoreError(finishError);
        }
        throw error;
      }
      const failureCode = error instanceof RuntimeError ? error.code : "unexpected";
      context.header("X-Execution-Id", id);
      await store.finish(id, { status: "failed", failureCode });
      const failure = runtimeFailures[failureCode];
      return context.json({ error: failure.error }, failure.status);
    }

    let record: ExecutionRecord;
    try {
      record = await store.finish(id, { status: "completed", output });
    } catch (error) {
      context.header("X-Execution-Id", id);
      throw error;
    }
    return context.json(executionResponse(record));
  });

  app.get("/executions/:id", async (context) => {
    const id = executionIdSchema.safeParse(context.req.param("id"));
    if (!id.success) return context.json(missingExecution, 404);
    const record = await store.find(id.data);
    if (record === null) return context.json(missingExecution, 404);
    return context.json(executionResponse(record));
  });

  return app;
}
