import { describe, expect, it } from "vitest";
import { RuntimeError, type RuntimeEvent } from "dsh-runtime";
import { createBerkshireServerApp } from "../src/http/app.ts";
import { FakeRuntime, testStore as store } from "./support/test-doubles.ts";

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
    expect(events[0]).toMatchObject({ sessionId: "runtime-session-1" });
  });

  it.each([
    { name: "malformed JSON", body: "{" },
    { name: "missing text", body: JSON.stringify({}) },
    { name: "blank text", body: JSON.stringify({ text: "  " }) },
    { name: "unknown field", body: JSON.stringify({ text: "run", extra: true }) },
  ])("rejects $name with a stable validation response", async ({ body }) => {
    const runtime = new FakeRuntime({
      point: "session",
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
      point: "session",
      status: 503,
      responseCode: "runtime_unavailable",
      message: "Agent runtime is unavailable.",
    },
    {
      code: "execution",
      point: "run",
      status: 502,
      responseCode: "runtime_failure",
      message: "Agent execution failed.",
    },
    {
      code: "timeout",
      point: "run",
      status: 504,
      responseCode: "execution_timeout",
      message: "Agent execution timed out.",
    },
    {
      code: "protocol",
      point: "run",
      status: 502,
      responseCode: "runtime_failure",
      message: "Agent execution failed.",
    },
    {
      code: "transport",
      point: "run",
      status: 502,
      responseCode: "runtime_failure",
      message: "Agent execution failed.",
    },
    {
      code: "closed",
      point: "session",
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
        point: "run",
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
