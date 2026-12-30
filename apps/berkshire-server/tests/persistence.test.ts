import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { RuntimeError, type Runtime, type RuntimeSession } from "dsh-runtime";
import { PrismaExecutionStore } from "../src/execution/prisma-store.ts";
import { StoreError, type ExecutionStore } from "../src/execution/store.ts";
import { createBerkshireServerApp } from "../src/http/app.ts";

const directory = mkdtempSync(join(tmpdir(), "berkshire-test-"));
const template = join(directory, "migrated.db");
let database: DatabaseSync;
let store: PrismaExecutionStore;
let url: string;

beforeAll(() => {
  const cli = createRequire(import.meta.url).resolve("prisma/build/index.js");
  execFileSync(process.execPath, [cli, "migrate", "deploy"], {
    cwd: new URL("../", import.meta.url),
    env: { ...process.env, DATABASE_URL: "file:" + template },
    stdio: "pipe",
  });
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

beforeEach(() => {
  const path = join(directory, crypto.randomUUID() + ".db");
  copyFileSync(template, path);
  url = "file:" + path;
  store = new PrismaExecutionStore(url);
  database = new DatabaseSync(path, { readOnly: true });
  return async () => {
    database.close();
    await store.close();
  };
});

function fakeRuntime(run: (input: string, sessionId: string) => Promise<string>): Runtime {
  const session = (id: string): RuntimeSession => ({
    id,
    async run(input) {
      return { sessionId: id, finalResponse: await run(input, id), finishReason: "stop" };
    },
  });
  return {
    async start() {},
    session(sessionId) {
      return session(sessionId ?? crypto.randomUUID());
    },
    async resumeSession(id) {
      return session(id);
    },
    async close() {},
  };
}

type App = ReturnType<typeof createBerkshireServerApp>;
function post(app: App, text: string, sessionId?: string) {
  return app.request("/executions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, sessionId }),
  });
}

const success = z.object({
  executionId: z.uuid(),
  sessionId: z.uuid(),
  runtimeSessionId: z.string(),
  output: z.string(),
  status: z.literal("completed"),
  startedAt: z.iso.datetime(),
  completedAt: z.iso.datetime(),
  failedAt: z.null(),
  failureCode: z.null(),
});

async function execute(app: App, text: string, sessionId?: string) {
  const response = await post(app, text, sessionId);
  expect(response.status).toBe(200);
  return success.parse(await response.json());
}

it("迁移后写入关联和结果，重新打开数据库后可查询并继续同一会话", async () => {
  const app = createBerkshireServerApp({ store, runtime: fakeRuntime(async () => "首轮结果") });
  const first = await execute(app, "第一轮");
  expect(first.output).toBe("首轮结果");
  expect(first.completedAt >= first.startedAt).toBe(true);
  expect(
    database
      .prepare(
        "SELECT e.id, e.sessionId, s.runtimeSessionId, e.output, e.status FROM Execution e JOIN BusinessSession s ON s.id = e.sessionId",
      )
      .all(),
  ).toEqual([
    {
      id: first.executionId,
      sessionId: first.sessionId,
      runtimeSessionId: first.runtimeSessionId,
      output: "首轮结果",
      status: "completed",
    },
  ]);

  await store.close();
  store = new PrismaExecutionStore(url);
  const runtime = fakeRuntime(async (text, id) => JSON.stringify({ input: { text }, id }));
  const restarted = createBerkshireServerApp({ store, runtime });
  const saved = await restarted.request("/executions/" + first.executionId);
  expect(await saved.json()).toEqual(first);
  const second = await execute(restarted, "第二轮", first.sessionId);
  expect(second.executionId).not.toBe(first.executionId);
  expect(second.sessionId).toBe(first.sessionId);
  expect(second.runtimeSessionId).toBe(first.runtimeSessionId);
  expect(second.output).toBe(
    JSON.stringify({ input: { text: "第二轮" }, id: first.runtimeSessionId }),
  );
});

it("同一会话的执行可分别查询，后开始的请求先失败也不会覆盖进行中的结果", async () => {
  const started = Promise.withResolvers<void>();
  const result = Promise.withResolvers<string>();
  const runtime = fakeRuntime(async (text) => {
    if (text === "慢") {
      started.resolve();
      return result.promise;
    }
    if (text === "快") throw new RuntimeError("timeout", "private diagnostic");
    return "已创建";
  });
  const app = createBerkshireServerApp({ store, runtime });
  const first = await execute(app, "首次");
  const slow = post(app, "慢", first.sessionId);
  await started.promise;
  try {
    const running = database.prepare("SELECT * FROM Execution WHERE status = 'running'").get();
    const id = z.uuid().parse(running?.id);
    const fast = await post(app, "快", first.sessionId);
    expect(fast.status).toBe(504);
    const failed = await app.request("/executions/" + fast.headers.get("X-Execution-Id"));
    expect(await failed.json()).toMatchObject({
      status: "failed",
      failureCode: "timeout",
      sessionId: first.sessionId,
      runtimeSessionId: first.runtimeSessionId,
      failedAt: expect.any(String),
      completedAt: null,
      output: null,
    });
    const pending = await app.request("/executions/" + id);
    expect(await pending.json()).toMatchObject({
      status: "running",
      sessionId: first.sessionId,
      output: null,
      failedAt: null,
      completedAt: null,
    });
  } finally {
    result.resolve("慢请求结果");
  }
  const completed = success.parse(await (await slow).json());
  expect(completed.output).toBe("慢请求结果");
  expect(
    database
      .prepare("SELECT id FROM Execution WHERE status = 'completed' AND output = ?")
      .get("慢请求结果"),
  ).toEqual({ id: completed.executionId });
});

it.each(["session", "resume", "run"])("在 %s 失败时仅保存安全诊断", async (stage) => {
  const secret = "private diagnostic";
  const error = new RuntimeError("initialization", secret);
  const runtime = fakeRuntime(async (text) => {
    if (text === "首次") return "ok";
    throw new Error(secret);
  });
  const app = createBerkshireServerApp({
    store,
    runtime: {
      ...runtime,
      session(sessionId) {
        if (stage === "session") throw error;
        return runtime.session(sessionId);
      },
      async resumeSession() {
        throw error;
      },
    },
  });
  const sessionId = stage === "resume" ? (await execute(app, "首次")).sessionId : undefined;
  const response = await post(app, "private request", sessionId);
  expect(response.status).toBe(stage === "run" ? 502 : 503);
  const id = z.uuid().parse(response.headers.get("X-Execution-Id"));
  const row = database.prepare("SELECT * FROM Execution WHERE id = ?").get(id);
  expect(row).toMatchObject({
    status: "failed",
    failureCode: stage === "run" ? "unexpected" : "initialization",
    output: null,
    completedAt: null,
    failedAt: expect.any(String),
    sessionId: stage === "session" ? null : (sessionId ?? expect.any(String)),
  });
  expect(JSON.stringify(row)).not.toContain("private");
  expect(await response.text()).not.toContain(secret);
  await store.close();
  store = new PrismaExecutionStore(url);
  const query = await createBerkshireServerApp({ store, runtime }).request("/executions/" + id);
  expect(await query.json()).toMatchObject({
    executionId: id,
    status: "failed",
    failureCode: row?.failureCode,
  });
});

it("拒绝非法或未知的会话，不写入执行记录，查询未知执行返回 404", async () => {
  const app = createBerkshireServerApp({ store, runtime: fakeRuntime(async () => "unexpected") });
  expect((await post(app, "请求", "invalid")).status).toBe(400);
  expect((await post(app, "请求", crypto.randomUUID())).status).toBe(404);
  expect((await app.request("/executions/" + crypto.randomUUID())).status).toBe(404);
  expect((await app.request("/executions/invalid")).status).toBe(404);
  expect(database.prepare("SELECT * FROM Execution").all()).toEqual([]);
});

it("Runtime Session 关联持久化失败后保留可查询的终态诊断", async () => {
  const failingStore: ExecutionStore = {
    async start(sessionId) {
      return store.start(sessionId);
    },
    async associate() {
      throw new StoreError(new Error("private persistence detail"));
    },
    async finish(id, outcome) {
      return store.finish(id, outcome);
    },
    async find(id) {
      return store.find(id);
    },
    async close() {
      return store.close();
    },
  };
  const app = createBerkshireServerApp({
    store: failingStore,
    runtime: fakeRuntime(async () => "unused"),
  });

  const response = await post(app, "关联失败");
  expect(response.status).toBe(503);
  const executionId = z.uuid().parse(response.headers.get("X-Execution-Id"));
  const saved = await app.request(`/executions/${executionId}`);
  const responseText = await response.text();
  expect(responseText).not.toContain("private persistence detail");
  expect(await saved.json()).toMatchObject({
    executionId,
    status: "failed",
    failureCode: "persistence_failure",
    output: null,
    completedAt: null,
    failedAt: expect.any(String),
  });
});
