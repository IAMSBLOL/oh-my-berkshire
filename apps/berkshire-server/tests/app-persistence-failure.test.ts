import { expect, it } from "vitest";
import { StoreError, type ExecutionStore } from "../src/execution/store.ts";
import { createBerkshireServerApp } from "../src/http/app.ts";
import { FakeRuntime, testStore as store } from "./support/test-doubles.ts";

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
