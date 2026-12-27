import { describe, expect, it } from "vitest";
import {
  createRuntimeSessionId,
  RuntimeError,
  type RuntimeEvent,
  type Runtime,
  type RuntimeInput,
  type RuntimeResult,
  type RuntimeSession,
  type RuntimeSessionId,
} from "dsh-runtime";
import { createBerkshireServerApp } from "./app.ts";
import { executionIdSchema, StoreError, type ExecutionStore } from "./store.ts";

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
  async close() {},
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
      execute: async (input: RuntimeInput, options): Promise<RuntimeResult> => {
        if (this.failure?.point === "execute") {
          throw this.failure.error;
        }

        const result = {
          sessionId: id,
          output: "received: " + input.text,
        };
        options?.onEvent?.({ type: "started", sessionId: id });
        options?.onEvent?.({ type: "output", sessionId: id, text: result.output });
        options?.onEvent?.({ type: "completed", sessionId: id, result });
        return result;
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

  it("把 Runtime 执行事件交给 Server 事件处理器", async () => {
    const events: RuntimeEvent[] = [];
    const app = createBerkshireServerApp({
      runtime: new FakeRuntime(),
      store,
      onRuntimeEvent: (event) => events.push(event),
    });

    const response = await app.request("/executions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "观察事件" }),
    });

    expect(response.status).toBe(200);
    expect(events.map((event) => event.type)).toEqual(["started", "output", "completed"]);
    expect(events[0]).toMatchObject({ sessionId: { value: "runtime-session-1" } });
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

  it.each(["start", "associate", "finish"] as const)(
    "maps a %s persistence failure without exposing internal details",
    async (stage) => {
      const secret = "private persistence detail";
      const failingStore: ExecutionStore = {
        ...store,
        async start(sessionId) {
          if (stage === "start") throw new StoreError(new Error(secret));
          return store.start(sessionId);
        },
        async associate(id, runtimeSessionId) {
          if (stage === "associate") throw new StoreError(new Error(secret));
          return store.associate(id, runtimeSessionId);
        },
        async finish(id, outcome) {
          if (stage === "finish") throw new StoreError(new Error(secret));
          return store.finish(id, outcome);
        },
      };
      const app = createBerkshireServerApp({ runtime: new FakeRuntime(), store: failingStore });
      const response = await app.request("/executions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "run" }),
      });

      expect(response.status).toBe(503);
      if (stage !== "start") {
        expect(response.headers.get("X-Execution-Id")).toMatch(/^[a-f0-9-]{36}$/);
      }
      const responseBody = await response.text();
      expect(JSON.parse(responseBody)).toEqual({
        error: {
          code: "persistence_failure",
          message: "Execution storage is unavailable.",
        },
      });
      expect(responseBody).not.toContain(secret);
    },
  );

  it("Runtime Session 关联失败时尽力将执行记录收束为持久化失败", async () => {
    let finishedFailure: unknown;
    const failingStore: ExecutionStore = {
      ...store,
      async associate() {
        throw new StoreError(new Error("private association detail"));
      },
      async finish(id, outcome) {
        if (outcome.status === "failed") finishedFailure = outcome;
        return store.finish(id, outcome);
      },
    };
    const app = createBerkshireServerApp({ runtime: new FakeRuntime(), store: failingStore });

    const response = await app.request("/executions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "run" }),
    });

    expect(response.status).toBe(503);
    expect(finishedFailure).toEqual({ status: "failed", failureCode: "persistence_failure" });
  });
});
