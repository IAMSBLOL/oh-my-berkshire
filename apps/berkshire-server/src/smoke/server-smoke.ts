/**
 * Berkshire Server 的真实集成冒烟测试入口。
 *
 * 流程：读取真实模型配置，在临时 SQLite 数据库上迁移 schema，启动真实 Hono Server 与 Runtime，
 * 依次验证首次执行、Runtime 事件转发、持久化结果查询、同一业务会话的连续执行，
 * 以及关闭 Server 后 Runtime 不再接受新 Session。
 *
 * 本文件通过 `pnpm --filter berkshire-server smoke` 在具备真实模型凭据的环境中运行，
 * 不是单元测试的一部分；它不负责启动开发服务器，也不断言模型回答的具体文本，只要求结果非空。
 * 失败时只输出错误类别、异常类型、阶段、HTTP 状态和响应顶层字段名，
 * 不输出响应体、模型输出或凭据。
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRuntime, RuntimeError, type RuntimeErrorCode } from "dsh-runtime";
import { z } from "zod";
import { parseServerConfig } from "../config/server-config.ts";
import { PrismaExecutionStore } from "../execution/prisma-store.ts";
import { StoreError } from "../execution/store.ts";
import {
  BerkshireServerShutdownError,
  closeBerkshireServer,
  startBerkshireServer,
} from "../lifecycle/server.ts";

/** 成功执行响应与持久化查询响应共用的校验规则：状态必须为 completed，标识与输出非空。 */
const smokeResponseSchema = z.object({
  executionId: z.uuid(),
  sessionId: z.uuid(),
  runtimeSessionId: z.string().min(1),
  status: z.literal("completed"),
  output: z.string().min(1),
});
/** 非 200 响应只需解析出稳定的 error.code，用于把失败归类到既有错误类别。 */
const failureResponseSchema = z.object({ error: z.object({ code: z.string() }) });
/**
 * 把 HTTP 错误响应中的稳定错误码还原为 RuntimeErrorCode，使冒烟失败可以沿用 Runtime 的错误类别输出诊断。
 * 这只是供诊断使用的有损归类：runtime_unavailable 同时可能对应 Runtime 尚未初始化与已关闭，这里统一记为
 * initialization；persistence_failure 归为 protocol。两者都不能据此还原精确原因。
 * 未列出的错误码（以及无法解析的错误响应）一律归为 protocol。
 */
const httpFailureCodes: Readonly<Record<string, RuntimeErrorCode>> = {
  runtime_unavailable: "initialization",
  execution_timeout: "timeout",
  runtime_failure: "execution",
  persistence_failure: "protocol",
};

/**
 * 最近一次失败现场，只用于顶层 catch 输出诊断：
 * smokePhase 在关键步骤开始前更新，smokeHttpStatus 与 smokeBodyKeys 在收到 HTTP 响应后更新。
 * 它们不参与任何断言，也不会记录响应体内容。
 */
let smokePhase = "configuration";
let smokeHttpStatus = 0;
let smokeBodyKeys = "";

/**
 * 在指定数据库上执行 Prisma 迁移，让每次冒烟都从空库开始。
 * 通过 Node 解析 Prisma CLI 入口并以子进程运行，工作目录固定为包根目录以找到 prisma 配置；
 * 子进程输出被管道捕获而不会直接透出，迁移失败统一抛出 StoreError，让顶层分类落到 persistence。
 */
function migrateDatabase(databaseUrl: string): void {
  const prismaCli = createRequire(import.meta.url).resolve("prisma/build/index.js");
  try {
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: new URL("../../", import.meta.url),
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: "pipe",
    });
  } catch {
    throw new StoreError(new Error("Server smoke database migration failed"));
  }
}

/**
 * 确认关闭后的 Runtime 不再接受新操作：此时 session() 应抛出 code 为 closed 的 RuntimeError。
 * 接收已关闭的 Runtime；若仍能取得 Session，则以 protocol 错误抛出；若抛出了其他异常，则原样向上抛出。
 */
async function assertRuntimeClosed(runtime: ReturnType<typeof createRuntime>): Promise<void> {
  try {
    runtime.session();
  } catch (error) {
    if (error instanceof RuntimeError && error.code === "closed") return;
    throw error;
  }
  throw new RuntimeError("protocol", "Server smoke test could create a session after shutdown");
}

/**
 * 向本地 Server 的 POST /executions 发送一次执行请求，并校验成功响应。
 * 接收监听端口、输入文本以及可选的既有业务会话标识；返回通过 schema 校验的成功响应。
 * 非 200 响应会按 httpFailureCodes 归类为 RuntimeError 抛出，响应体不符合成功 schema 时抛出 ZodError。
 */
async function postExecution(
  port: number,
  text: string,
  sessionId?: string,
): Promise<z.infer<typeof smokeResponseSchema>> {
  // 发请求前先更新阶段，确保 fetch 本身失败时也能区分是首次执行还是连续执行阶段。
  smokePhase = sessionId === undefined ? "HTTP execution" : "HTTP follow-up execution";
  const request = await fetch(`http://127.0.0.1:${port}/executions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, sessionId }),
  });
  // 收到响应后进入校验阶段，并记录状态码与顶层字段名；只记字段名，避免把可能含模型输出的响应体写进诊断。
  smokePhase = "HTTP response validation";
  smokeHttpStatus = request.status;
  const rawResponse: unknown = await request.json();
  smokeBodyKeys =
    rawResponse !== null && typeof rawResponse === "object"
      ? Object.keys(rawResponse).sort().join(",")
      : typeof rawResponse;
  if (request.status !== 200) {
    // 非 200 一律按失败处理：用稳定的 error.code 还原错误类别，无法识别时归为 protocol；
    // 抛出的错误消息不携带服务端响应内容。
    const failure = failureResponseSchema.safeParse(rawResponse);
    const failureCode = failure.success
      ? (httpFailureCodes[failure.data.error.code] ?? "protocol")
      : "protocol";
    throw new RuntimeError(failureCode, "Server smoke test returned a non-success response");
  }
  return smokeResponseSchema.parse(rawResponse);
}

/**
 * 执行完整的冒烟流程。临时库迁移并创建 Runtime 与存储后，启动与验证阶段任一环节失败都会进入 finally：
 * server 已创建时经 closeBerkshireServer 关闭；尚未创建时依次调用 runtime.close() 与 store.close()，
 * 若前者抛错则不会继续关闭后者。关闭完成后删除临时目录并向上抛出；关闭或删除失败会替换原始异常。
 * 顶层入口统一输出诊断并以非零退出码结束；没有任何返回值。
 * 注意：临时目录创建、迁移以及 Runtime、存储构造发生在进入 try 之前，其中迁移或构造抛错时不会执行下面的资源关闭与目录删除。
 */
async function runSmokeTest(): Promise<void> {
  // 缺少模型、API 地址或凭据等配置时在这里失败，阶段保持为 configuration，且此时尚无需要清理的资源。
  const config = parseServerConfig(process.env);
  smokePhase = "database migration";
  // 每次运行使用独立的临时目录和 SQLite 文件，避免污染仓库数据库或复用上一次的数据；进入下方 try 后目录在 finally 中删除。
  const directory = mkdtempSync(join(tmpdir(), "berkshire-server-smoke-"));
  const databaseUrl = "file:" + join(directory, "smoke.db");
  migrateDatabase(databaseUrl);

  // 使用真实 Runtime 与 Prisma 存储，替换配置中的数据库地址为本次临时库。
  const runtime = createRuntime(config.runtime);
  const store = new PrismaExecutionStore(databaseUrl);
  const events = { output: 0, completed: 0 };
  const serverConfig = { ...config, databaseUrl };
  // server 在调用 startBerkshireServer 返回前保持 undefined；一旦赋值，即使尚未触发 listening 事件，也由 finally 交给 closeBerkshireServer 关闭。
  // smokeCompleted 只在全部断言通过后置为 true，用来决定是否继续做关闭后的 Runtime 状态验证。
  let server: ReturnType<typeof startBerkshireServer> | undefined;
  let smokeCompleted = false;

  try {
    smokePhase = "server startup";
    server = startBerkshireServer({
      runtime,
      store,
      config: serverConfig,
      onRuntimeEvent: (event) => {
        // 只统计事件类型，确认真实 Runtime 的 output 与 completed 事件确实经过 Server 转发，不断言具体内容。
        if (event.type === "output") events.output += 1;
        if (event.type === "completed") events.completed += 1;
      },
    });
    // 监听可能异步就绪；使用 PORT=0 时由系统分配空闲端口，随后从 address() 取得实际端口。
    if (!server.listening) await once(server, "listening");
    const address = server.address();
    // 冒烟测试需要 TCP 端口；null 或字符串地址（例如管道）无法构造 HTTP 请求，按 protocol 错误报告。
    if (address === null || typeof address === "string") {
      throw new RuntimeError("protocol", "Server smoke test could not determine the HTTP port");
    }

    // 首次执行不传 sessionId，让 Server 创建新的业务会话与 Runtime Session；只要求结果非空，不匹配模型措辞。
    const response = await postExecution(
      address.port,
      "Reply with exactly: BERKSHIRE_SERVER_SMOKE_OK",
    );
    if (response.output.trim().length === 0) {
      throw new RuntimeError(
        "protocol",
        "Server smoke test returned an unexpected execution result",
      );
    }
    // 至少收到一次 output 与 completed 事件，才说明事件处理器被真实执行流程调用过。
    if (events.output < 1 || events.completed < 1) {
      throw new RuntimeError("protocol", "Server smoke test did not process Runtime events");
    }

    // 用首次响应中的执行标识查询持久化结果，验证结果确实写入了 SQLite 且可被独立请求读回。
    smokePhase = "persisted result query";
    const query = await fetch(
      `http://127.0.0.1:${address.port}/executions/${response.executionId}`,
    );
    smokePhase = "persisted result validation";
    // 先按成功 schema 校验查询响应，再逐项核对状态码与各标识、完成状态和非空输出是否与首次执行一致。
    const persisted = smokeResponseSchema.parse(await query.json());
    if (
      query.status !== 200 ||
      persisted.executionId !== response.executionId ||
      persisted.sessionId !== response.sessionId ||
      persisted.runtimeSessionId !== response.runtimeSessionId ||
      persisted.status !== "completed" ||
      persisted.output.trim().length === 0
    ) {
      throw new RuntimeError("protocol", "Server smoke test could not query the persisted result");
    }

    // 带上首次执行的业务 sessionId 再执行一轮，验证复用同一业务会话与 Runtime Session：
    // 执行标识必须新生成，业务会话与 Runtime Session 标识保持一致，输出非空且事件累计至少两次。
    const followUp = await postExecution(
      address.port,
      "Reply with exactly: BERKSHIRE_SERVER_SMOKE_OK",
      response.sessionId,
    );
    if (
      followUp.executionId === response.executionId ||
      followUp.sessionId !== response.sessionId ||
      followUp.runtimeSessionId !== response.runtimeSessionId ||
      followUp.output.trim().length === 0 ||
      events.output < 2 ||
      events.completed < 2
    ) {
      throw new RuntimeError("protocol", "Server smoke test could not continue the session");
    }
    // 全部断言通过后才标记完成，finally 中才会继续执行关闭后的 Runtime 状态验证。
    smokeCompleted = true;
  } finally {
    try {
      if (server !== undefined) {
        // server 已创建时交给统一关闭流程：先关闭 HTTP，再并行关闭 Runtime 与执行存储；
        // 关闭失败会以 BerkshireServerShutdownError 抛出，由顶层入口归类。
        await closeBerkshireServer(server, { runtime, store });
      } else {
        // Server 尚未赋值时仍需关闭已创建的 Runtime 与存储；该分支按顺序关闭，若 runtime.close() 抛错，
        // store.close() 不会执行，抛出的关闭错误会替换原始异常。
        await runtime.close();
        await store.close();
      }
      if (smokeCompleted) {
        // 只有完整跑完的流程才验证关闭后的 Runtime 拒绝新 Session；
        // 前面的步骤已失败时跳过，避免二次错误掩盖原始失败原因。
        smokePhase = "shutdown verification";
        await assertRuntimeClosed(runtime);
      }
    } finally {
      // 无论关闭与关闭验证是否失败，都删除本次临时目录和其中的 SQLite 文件。
      rmSync(directory, { recursive: true, force: true });
    }
  }
}

// 顶层入口统一处理成功输出与失败诊断：
// 失败时只输出错误类别、异常类型名（或非 Error 值的类型）、最后阶段、HTTP 状态和响应顶层字段名，
// 不输出异常消息或响应体，随后以退出码 1 结束。
try {
  await runSmokeTest();
  process.stdout.write("Berkshire Server integration smoke test passed.\n");
} catch (error) {
  // 稳定归类：Runtime 错误与关闭错误沿用自身 code，持久化错误统一记为 persistence，
  // 其余（例如配置校验或响应 schema 校验失败）记为 unexpected。
  const category =
    error instanceof RuntimeError
      ? error.code
      : error instanceof BerkshireServerShutdownError
        ? error.code
        : error instanceof StoreError
          ? "persistence"
          : "unexpected";
  // 只记录异常类型名称，不记录异常消息，避免凭据或内部细节进入输出。
  const errorType = error instanceof Error ? error.name : typeof error;
  process.stderr.write(
    `Berkshire Server integration smoke test failed (${category}; ${errorType}; ${smokePhase}; HTTP ${smokeHttpStatus}; keys ${smokeBodyKeys}).\n`,
  );
  process.exitCode = 1;
}
