/**
 * Berkshire Server 的 HTTP 接口层：把业务执行请求映射到执行记录与 Runtime 调用。
 *
 * 本模块负责：
 * 1. 校验 POST /executions 请求体，并维护稳定的对外错误响应；
 * 2. 按“创建执行记录 → 获取或恢复 Runtime Session → 执行输入 → 写入结果”的顺序编排一次执行；
 * 3. 把 Runtime 错误码映射为 HTTP 状态码，并区分持久化失败与 Runtime 执行失败；
 * 4. 提供按执行标识查询持久化结果的 GET /executions/:id 接口。
 *
 * 本模块不负责 Runtime 的创建与装配（见 main.ts）、Runtime 的关闭（见 lifecycle/server.ts）、具体持久化实现
 * （见 execution/prisma-store.ts）以及鉴权。
 */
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

/**
 * POST /executions 请求体的校验规则：text 不能为空白，sessionId 可选。
 * 使用 strictObject 拒绝未知字段，避免调用方把字段拼写错误误当成被服务端忽略的输入。
 */
const executionRequestSchema = z.strictObject({
  text: z.string().refine((text) => text.trim().length > 0),
  sessionId: sessionIdSchema.optional(),
});

/**
 * 各错误响应的固定结构：错误码和消息都属于对外契约的一部分，
 * 只描述可公开的失败类别，不包含 Runtime 或存储层返回的原始异常信息。
 */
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

/** Runtime 不可用或已关闭时的固定错误响应：503 表示当前依赖不可用；已关闭的 Runtime 在实例生命周期内不会自行恢复，重试不保证成功。 */
const runtimeUnavailable = {
  status: 503,
  error: { code: "runtime_unavailable", message: "Agent runtime is unavailable." },
} as const;

/** Runtime 调用（含 Session 获取或恢复）失败（execution、protocol、transport 及非 RuntimeError 的未知异常）的固定错误响应。 */
const runtimeExecutionFailure = {
  status: 502,
  error: { code: "runtime_failure", message: "Agent execution failed." },
} as const;

/**
 * Runtime 错误码到 HTTP 状态码与稳定错误响应的映射。
 *
 * - Runtime 不可用或已关闭：503 runtime_unavailable，表示当前依赖不可用；已关闭的 Runtime 不会因重试自动恢复；
 * - 执行超时：504 execution_timeout；
 * - 其余 Runtime 调用失败（execution、protocol、transport）以及非 RuntimeError 的未知异常：
 *   502 runtime_failure。
 *
 * 用 satisfies 约束表必须覆盖所有 RuntimeErrorCode 和 unexpected，
 * 这样 Runtime 新增错误码时这里会在编译期报错，而不是运行时落到未定义映射。
 * 响应只使用固定消息，不把 Runtime 的原始错误信息返回给调用方。
 */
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

/** 创建 HTTP 应用所需的依赖。 */
export interface BerkshireServerDependencies {
  /** 用于创建或恢复 Session 并执行输入的 Runtime；其生命周期由调用方管理。 */
  readonly runtime: Runtime;
  /** 持久化执行记录与业务 Session 关联的存储；其生命周期由调用方管理。 */
  readonly store: ExecutionStore;
  /** 可选的 Runtime 事件处理器，按 started / output / completed / failed 等事件被调用；回调抛出的异常会沿执行调用传播并导致本次执行失败。 */
  readonly onRuntimeEvent?: RuntimeEventHandler;
}

/**
 * 把持久化的执行记录转换为 HTTP 响应体：日期统一转为 ISO 8601 字符串，
 * 尚未发生的字段保持 null；执行记录尚未关联业务会话时 runtimeSessionId 为 null。
 * 接收存储层返回的执行记录，返回可直接序列化为 JSON 的对象。
 */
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

/**
 * Runtime Session 关联或执行过程中发生持久化错误后，尽力把已创建的运行中执行记录
 * 标记为 failed / persistence_failure，避免记录永久停留在 running 状态。
 * 接收存储与执行标识；存储层抛出的任何异常都会以 StoreError 形式抛出，
 * 由统一错误处理映射为 503 persistence_failure。
 */
async function finishAsPersistenceFailure(store: ExecutionStore, id: string): Promise<void> {
  try {
    await store.finish(id, { status: "failed", failureCode: "persistence_failure" });
  } catch (error) {
    if (error instanceof StoreError) throw error;
    throw new StoreError(error);
  }
}

/**
 * 创建 Berkshire Server 的 Hono 应用，注册执行创建与查询路由以及统一错误处理。
 * 接收 Runtime、执行存储和可选事件处理器；返回已配置但尚未监听端口的 Hono 实例，
 * 实际监听由 lifecycle/server.ts 的 startBerkshireServer 完成。
 * 路由内可预期的失败会被转换为对应的 HTTP 响应，其余异常交给统一错误处理。
 */
export function createBerkshireServerApp({
  runtime,
  store,
  onRuntimeEvent,
}: BerkshireServerDependencies): Hono {
  const app = new Hono();

  // 统一错误出口：持久化错误映射为 503 persistence_failure，其余未在路由内处理的异常
  // 映射为 500 internal_error。响应只含稳定错误码和通用消息，不暴露内部异常细节。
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
      // 畸形 JSON、空请求体或无法解析的请求体在运行时表现为 SyntaxError 或 TypeError，
      // 这类输入错误按 400 处理；其他异常继续抛给统一错误处理。
      if (error instanceof SyntaxError || error instanceof TypeError) {
        return context.json(invalidRequestResponse, 400);
      }
      throw error;
    }

    // 请求体未通过校验时直接返回 400，此时尚未创建执行记录，也不会调用 Runtime。
    const parsed = executionRequestSchema.safeParse(body);
    if (!parsed.success) return context.json(invalidRequestResponse, 400);

    // 先写入一条 running 执行记录，并按 sessionId 解析业务会话：未提供 sessionId 时按新会话处理；
    // 提供了但不存在的 sessionId 会让 start 返回 null，对应 404 session_not_found。
    // start 自身抛出的 StoreError 不在这里捕获，由 onError 映射为 503。
    const execution = await store.start(parsed.data.sessionId);
    if (execution === null) {
      return context.json(missingSessionResponse, 404);
    }

    const { id, runtimeSessionId } = execution;
    let output: string;
    try {
      // runtimeSessionId 为 null 表示这是新业务会话：先向 Runtime 申请新 Session，
      // 成功后再把执行记录关联到该 Runtime Session。已有业务会话直接恢复原 Runtime Session，
      // 不需要再次关联。
      const session =
        runtimeSessionId === null
          ? runtime.session()
          : await runtime.resumeSession(runtimeSessionId);
      if (runtimeSessionId === null) await store.associate(id, session.id);
      const result = await session.run(parsed.data.text, { onEvent: onRuntimeEvent });
      output = result.finalResponse;
    } catch (error) {
      // 只要执行记录已经创建，之后的失败都带上 X-Execution-Id，方便调用方定位记录；
      // 成功响应以及创建记录之前的失败（400、404、start 失败）不返回该响应头。
      context.header("X-Execution-Id", id);
      if (error instanceof StoreError) {
        // 例如 Runtime Session 关联失败：这属于 Server 存储不可用，而不是模型执行失败，
        // 因此先尽力收束执行记录，再把存储错误交给 onError 返回 503 persistence_failure。
        await finishAsPersistenceFailure(store, id);
        throw error;
      }
      // RuntimeError 保留自身错误码写入执行记录；其他未知异常统一记为 unexpected，
      // 既不泄漏异常类型，也让失败记录可以归入稳定类别。
      const failureCode = error instanceof RuntimeError ? error.code : "unexpected";
      // 先把失败状态写入存储，再返回映射后的 HTTP 响应；如果这一步持久化失败，
      // 抛出的 StoreError 会交给 onError 映射为 503 persistence_failure。
      await store.finish(id, { status: "failed", failureCode });
      const failure = runtimeFailures[failureCode];
      return context.json({ error: failure.error }, failure.status);
    }

    try {
      // 只有 Runtime 执行成功才写入 completed 和最终输出；若结果持久化失败，
      // 响应头同样带上 X-Execution-Id 并交给 onError 返回 503，避免调用方误以为结果已保存。
      const record = await store.finish(id, { status: "completed", output });
      return context.json(executionResponse(record));
    } catch (error) {
      context.header("X-Execution-Id", id);
      throw error;
    }
  });

  app.get("/executions/:id", async (context) => {
    // 非法格式的执行标识与不存在的执行记录返回同一个 404，避免区分“格式错误”和“未知记录”。
    const id = executionIdSchema.safeParse(context.req.param("id"));
    if (!id.success) return context.json(missingExecutionResponse, 404);
    // find 抛出的 StoreError 不在这里捕获，由 onError 映射为 503 persistence_failure。
    const record = await store.find(id.data);
    if (record === null) return context.json(missingExecutionResponse, 404);
    return context.json(executionResponse(record));
  });

  return app;
}
