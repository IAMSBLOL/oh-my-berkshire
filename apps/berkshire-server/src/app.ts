import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { RuntimeError, type Runtime, type RuntimeErrorCode, type RuntimeResult } from "dsh-runtime";
import { z } from "zod";

const executionRequestSchema = z.strictObject({
  text: z.string().refine((text) => text.trim().length > 0),
});

const invalidRequestResponse = {
  error: {
    code: "invalid_request",
    message: "Request body must include non-empty text.",
  },
} as const;

interface RuntimeFailureResponse {
  readonly status: 502 | 503 | 504;
  readonly code: string;
  readonly message: string;
}

const runtimeFailureResponses = {
  initialization: {
    status: 503,
    code: "runtime_unavailable",
    message: "Agent runtime is unavailable.",
  },
  execution: {
    status: 502,
    code: "runtime_failure",
    message: "Agent execution failed.",
  },
  timeout: {
    status: 504,
    code: "execution_timeout",
    message: "Agent execution timed out.",
  },
  protocol: {
    status: 502,
    code: "runtime_failure",
    message: "Agent execution failed.",
  },
  transport: {
    status: 502,
    code: "runtime_failure",
    message: "Agent execution failed.",
  },
  closed: {
    status: 503,
    code: "runtime_unavailable",
    message: "Agent runtime is unavailable.",
  },
} satisfies Record<RuntimeErrorCode, RuntimeFailureResponse>;

const unexpectedRuntimeFailureResponse: RuntimeFailureResponse = {
  status: 502,
  code: "runtime_failure",
  message: "Agent execution failed.",
};

export interface BerkshireServerDependencies {
  readonly runtime: Runtime;
}

export function createBerkshireServerApp(dependencies: BerkshireServerDependencies): Hono {
  const app = new Hono();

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
    if (!parsed.success) {
      return context.json(invalidRequestResponse, 400);
    }

    let result: RuntimeResult;
    try {
      const session = await dependencies.runtime.createSession();
      result = await session.execute(parsed.data);
    } catch (error) {
      const failure =
        error instanceof RuntimeError
          ? runtimeFailureResponses[error.code]
          : unexpectedRuntimeFailureResponse;
      return context.json(
        {
          error: {
            code: failure.code,
            message: failure.message,
          },
        },
        failure.status,
      );
    }

    return context.json({
      executionId: randomUUID(),
      runtimeSessionId: result.sessionId.value,
      output: result.output,
    });
  });

  return app;
}
