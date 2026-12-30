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
  StoreError,
  type ExecutionRecord,
  type ExecutionStore,
} from "../execution/store.ts";

const executionRequestSchema = z.strictObject({
  text: z.string().refine((text) => text.trim().length > 0),
  sessionId: sessionIdSchema.optional(),
});

const invalidRequestResponse = {
  error: { code: "invalid_request", message: "Request body must include non-empty text." },
};

const missingSessionResponse = {
  error: { code: "session_not_found", message: "Session was not found." },
};

const missingExecutionResponse = {
  error: { code: "execution_not_found", message: "Execution was not found." },
};

const persistenceFailureResponse = {
  error: { code: "persistence_failure", message: "Execution storage is unavailable." },
};

const internalErrorResponse = {
  error: { code: "internal_error", message: "The server could not complete the request." },
};

const runtimeUnavailable = {
  status: 503,
  error: { code: "runtime_unavailable", message: "Agent runtime is unavailable." },
} as const;

const runtimeExecutionFailure = {
  status: 502,
  error: { code: "runtime_failure", message: "Agent execution failed." },
} as const;

const runtimeFailures = {
  initialization: runtimeUnavailable,
  execution: runtimeExecutionFailure,
  timeout: {
    status: 504,
    error: { code: "execution_timeout", message: "Agent execution timed out." },
  },
  protocol: runtimeExecutionFailure,
  transport: runtimeExecutionFailure,
  closed: runtimeUnavailable,
  unexpected: runtimeExecutionFailure,
} as const satisfies Record<
  RuntimeErrorCode | "unexpected",
  {
    status: 502 | 503 | 504;
    error: { code: string; message: string };
  }
>;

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

async function finishAsPersistenceFailure(store: ExecutionStore, id: string): Promise<void> {
  try {
    await store.finish(id, { status: "failed", failureCode: "persistence_failure" });
  } catch (error) {
    if (error instanceof StoreError) throw error;
    throw new StoreError(error);
  }
}

export function createBerkshireServerApp({
  runtime,
  store,
  onRuntimeEvent,
}: BerkshireServerDependencies): Hono {
  const app = new Hono();

  app.onError((error, context) => {
    if (error instanceof StoreError) {
      return context.json(persistenceFailureResponse, 503);
    }
    return context.json(internalErrorResponse, 500);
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
    if (!parsed.success) return context.json(invalidRequestResponse, 400);

    const execution = await store.start(parsed.data.sessionId);
    if (execution === null) {
      return context.json(missingSessionResponse, 404);
    }

    const { id, runtimeSessionId } = execution;
    let output: string;
    try {
      const session =
        runtimeSessionId === null
          ? runtime.session()
          : await runtime.resumeSession(runtimeSessionId);
      if (runtimeSessionId === null) await store.associate(id, session.id);
      const result = await session.run(parsed.data.text, { onEvent: onRuntimeEvent });
      output = result.finalResponse;
    } catch (error) {
      context.header("X-Execution-Id", id);
      if (error instanceof StoreError) {
        await finishAsPersistenceFailure(store, id);
        throw error;
      }
      const failureCode = error instanceof RuntimeError ? error.code : "unexpected";
      await store.finish(id, { status: "failed", failureCode });
      const failure = runtimeFailures[failureCode];
      return context.json({ error: failure.error }, failure.status);
    }

    try {
      const record = await store.finish(id, { status: "completed", output });
      return context.json(executionResponse(record));
    } catch (error) {
      context.header("X-Execution-Id", id);
      throw error;
    }
  });

  app.get("/executions/:id", async (context) => {
    const id = executionIdSchema.safeParse(context.req.param("id"));
    if (!id.success) return context.json(missingExecutionResponse, 404);
    const record = await store.find(id.data);
    if (record === null) return context.json(missingExecutionResponse, 404);
    return context.json(executionResponse(record));
  });

  return app;
}
