import { expect, it } from "vitest";
import type { Runtime } from "dsh-runtime";
import type { ServerConfig } from "../src/config/server-config.ts";
import type { ExecutionStore } from "../src/execution/store.ts";
import { closeBerkshireServer, startBerkshireServer } from "../src/lifecycle/server.ts";

const config: ServerConfig = {
  port: 0,
  databaseUrl: "file:unused.db",
  runtime: {
    model: "test-model",
    provider: "berkshire-openai",
    apiKeyEnv: "OPENAI_API_KEY",
    patches: ["apps/dsh-runtime/patches/openai-compatible.patch.yml"],
    dshHome: ".dsh-data",
  },
};

function createRuntime(close: () => Promise<void>): Runtime {
  return {
    async start() {},
    session() {
      throw new Error("Session creation is not part of the shutdown test");
    },
    async resumeSession() {
      throw new Error("Session resumption is not part of the shutdown test");
    },
    close,
  };
}

function createStore(close: () => Promise<void>): ExecutionStore {
  return {
    async start() {
      return null;
    },
    async associate() {},
    async finish() {
      throw new Error("Execution persistence is not part of the shutdown test");
    },
    async find() {
      return null;
    },
    close,
  };
}

it("重复停止同一 Server 时只关闭 HTTP、Runtime 和存储一次", async () => {
  let runtimeCloseCalls = 0;
  let storeCloseCalls = 0;
  const runtime = createRuntime(async () => {
    runtimeCloseCalls += 1;
  });
  const store = createStore(async () => {
    storeCloseCalls += 1;
  });
  const server = startBerkshireServer({ runtime, store, config });

  const firstClose = closeBerkshireServer(server, { runtime, store });
  const repeatedClose = closeBerkshireServer(server, { runtime, store });

  expect(repeatedClose).toBe(firstClose);
  await expect(firstClose).resolves.toBeUndefined();
  expect(server.listening).toBe(false);
  expect(runtimeCloseCalls).toBe(1);
  expect(storeCloseCalls).toBe(1);
});

it("Runtime 和持久化关闭失败时尝试关闭双方并报告稳定服务错误类别", async () => {
  let runtimeCloseCalls = 0;
  let storeCloseCalls = 0;
  const runtime = createRuntime(async () => {
    runtimeCloseCalls += 1;
    throw new Error("private runtime shutdown detail");
  });
  const store = createStore(async () => {
    storeCloseCalls += 1;
    throw new Error("private database shutdown detail");
  });
  const server = startBerkshireServer({ runtime, store, config });

  const error = await closeBerkshireServer(server, { runtime, store }).catch(
    (caught: unknown) => caught,
  );

  expect(error).toMatchObject({
    name: "BerkshireServerShutdownError",
    code: "shutdown_failure",
    failedResources: ["runtime", "store"],
  });
  expect(error).not.toHaveProperty("cause");
  expect(String(error)).not.toContain("private");
  expect(server.listening).toBe(false);
  expect(runtimeCloseCalls).toBe(1);
  expect(storeCloseCalls).toBe(1);
});
