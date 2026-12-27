import { describe, expect, it } from "vitest";
import {
  createRuntimeSessionId,
  RuntimeError,
  type Runtime,
  type RuntimeInput,
  type RuntimeResult,
  type RuntimeSession,
  type RuntimeSessionId,
} from "dsh-runtime";
import { createBerkshireServerApp } from "./app.ts";
import { executionIdSchema, type ExecutionStore } from "./store.ts";

const store: ExecutionStore = {
  async start() {
    return { id: executionIdSchema.parse(crypto.randomUUID()), runtimeSessionId: null };
  },
  async associate() {},
  async finish(id, outcome) {
    const now = new Date();
    return {
      id,
      sessionId: crypto.randomUUID(),
      session: { runtimeSessionId: "runtime-session-1" },
      startedAt: now,
      output: null,
      failureCode: null,
      completedAt: outcome.status === "completed" ? now : null,
      failedAt: outcome.status === "failed" ? now : null,
      ...outcome,
    };
  },
  async find() {
    return null;
  },
};

interface Failure {
  readonly point: "createSession" | "execute";
  readonly error: Error;
}

class FakeRuntime implements Runtime {
  private readonly failure?: Failure;

  constructor(failure?: Failure) {
    this.failure = failure;
  }

  async createSession(): Promise<RuntimeSession> {
    if (this.failure?.point === "createSession") {
      throw this.failure.error;
    }

    return this.createFakeSession(createRuntimeSessionId("runtime-session-1"));
  }

  async resumeSession(id: RuntimeSessionId): Promise<RuntimeSession> {
    return this.createFakeSession(id);
  }

  async close(): Promise<void> {}

  private createFakeSession(id: RuntimeSessionId): RuntimeSession {
    return {
      id,
      execute: async (input: RuntimeInput): Promise<RuntimeResult> => {
        if (this.failure?.point === "execute") {
          throw this.failure.error;
        }

        return {
          sessionId: id,
          output: "received: " + input.text,
        };
      },
    };
  }
}

describe("Berkshire Server HTTP 执行接口", () => {
  it("执行请求并返回业务执行标识、Runtime Session 标识和结果", async () => {
    const app = createBerkshireServerApp({ runtime: new FakeRuntime(), store });
    const response = await app.request("/executions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "请整理这段记录" }),
    });

    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expect(body).toMatchObject({
      executionId: expect.stringMatching(/^[a-f0-9-]{36}$/),
      runtimeSessionId: "runtime-session-1",
      output: "received: 请整理这段记录",
    });
  });

  it.each([
    { name: "malformed JSON", body: "{" },
    { name: "missing text", body: JSON.stringify({}) },
    { name: "blank text", body: JSON.stringify({ text: "  " }) },
    { name: "unknown field", body: JSON.stringify({ text: "run", extra: true }) },
  ])("rejects $name with a stable validation response", async ({ body }) => {
    const runtime = new FakeRuntime({
      point: "createSession",
      error: new RuntimeError("initialization", "Runtime must not be called for invalid input"),
    });
    const app = createBerkshireServerApp({ runtime, store });
    const response = await app.request("/executions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "invalid_request",
        message: "Request body must include non-empty text.",
      },
    });
  });

  it.each([
    {
      code: "initialization",
      point: "createSession",
      status: 503,
      responseCode: "runtime_unavailable",
      message: "Agent runtime is unavailable.",
    },
    {
      code: "execution",
      point: "execute",
      status: 502,
      responseCode: "runtime_failure",
      message: "Agent execution failed.",
    },
    {
      code: "timeout",
      point: "execute",
      status: 504,
      responseCode: "execution_timeout",
      message: "Agent execution timed out.",
    },
    {
      code: "protocol",
      point: "execute",
      status: 502,
      responseCode: "runtime_failure",
      message: "Agent execution failed.",
    },
    {
      code: "transport",
      point: "execute",
      status: 502,
      responseCode: "runtime_failure",
      message: "Agent execution failed.",
    },
    {
      code: "closed",
      point: "createSession",
      status: 503,
      responseCode: "runtime_unavailable",
      message: "Agent runtime is unavailable.",
    },
  ] as const)("maps Runtime $code failures without exposing internal messages", async (failure) => {
    const app = createBerkshireServerApp({
      store,
      runtime: new FakeRuntime({
        point: failure.point,
        error: new RuntimeError(failure.code, "sensitive internal detail"),
      }),
    });
    const response = await app.request("/executions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "run" }),
    });

    expect(response.status).toBe(failure.status);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: failure.responseCode,
        message: failure.message,
      },
    });
  });

  it("maps an unexpected Runtime exception to a generic response", async () => {
    const app = createBerkshireServerApp({
      store,
      runtime: new FakeRuntime({
        point: "execute",
        error: new Error("sensitive unexpected detail"),
      }),
    });
    const response = await app.request("/executions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "run" }),
    });

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "runtime_failure",
        message: "Agent execution failed.",
      },
    });
  });
});
