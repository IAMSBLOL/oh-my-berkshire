/**
 * 执行持久化契约：定义执行记录的数据形状、状态取值、终态结果与存储层统一错误。
 *
 * 本文件只描述“存什么、状态怎样转换、失败如何向上表达”，是 HTTP 层与各存储实现共同依赖的抽象；
 * 不负责具体数据库访问（见 prisma-store.ts），也不负责执行编排、Runtime 调用和 HTTP 响应映射。
 * 接口约定：一条执行记录从 running 开始，至多转换到 completed 或 failed 其中一种终态，进入终态后不再被改写。
 */
import type { RuntimeErrorCode, RuntimeSessionId } from "dsh-runtime";
import { z } from "zod";

/** 校验业务会话 ID 的规则：必须是 UUID，供请求入参校验使用。 */
export const sessionIdSchema = z.uuid();
/** 校验执行记录 ID 的规则：必须是 UUID，供路径参数校验与存储实现确认新建记录 ID 使用。 */
export const executionIdSchema = z.uuid();

/** 业务会话 ID（UUID 字符串），格式约束见 sessionIdSchema。 */
export type SessionId = string;
/** 执行记录 ID（UUID 字符串），格式约束见 executionIdSchema。 */
export type ExecutionId = string;

/**
 * 一次执行结束时要写入存储的终态结果（判别联合）。
 *
 * - completed：执行正常结束，output 为最终回复文本；
 * - failed：执行失败，failureCode 为 Runtime 归一化后的错误码、"unexpected"（非 RuntimeError 的未知异常），
 *   或 "persistence_failure"（执行过程中存储操作失败、需要把记录收束到终态时使用；此时只记录失败类别，不保存底层错误细节）。
 */
export type ExecutionOutcome =
  | { status: "completed"; output: string }
  | { status: "failed"; failureCode: RuntimeErrorCode | "unexpected" | "persistence_failure" };

/**
 * 新建执行后返回给调用方的启动信息。
 */
export interface StartedExecution {
  /** 本次执行记录的 ID，满足 executionIdSchema 的 UUID 格式。 */
  readonly id: ExecutionId;
  /** 业务会话已有的 Runtime Session ID；为 null 表示本次执行尚未关联业务会话，调用方需创建 Runtime Session 后调用 associate 补建关联。 */
  readonly runtimeSessionId: RuntimeSessionId | null;
}

/**
 * 执行记录的查询视图，描述组装 HTTP 响应所需的全部字段。
 */
export interface ExecutionRecord {
  /** 执行记录 ID。 */
  readonly id: string;
  /** 所属业务会话 ID；为 null 表示尚未关联业务会话（新建 Runtime Session 之前，或在完成关联前就已失败）。 */
  readonly sessionId: string | null;
  /** 执行状态：running 进行中，completed 成功结束，failed 失败结束。 */
  readonly status: "running" | "completed" | "failed";
  /** 执行成功结束时的最终回复文本；非 completed 状态为 null。 */
  readonly output: string | null;
  /** 执行失败时的失败码（取值见 ExecutionOutcome 的 failed 分支）；非 failed 状态为 null。 */
  readonly failureCode: string | null;
  /** 创建执行记录的时间。 */
  readonly startedAt: Date;
  /** 转为 completed 的时间；尚未成功结束为 null。 */
  readonly completedAt: Date | null;
  /** 转为 failed 的时间；尚未失败为 null。 */
  readonly failedAt: Date | null;
  /** 关联的业务会话视图，只暴露其 runtimeSessionId；尚未关联业务会话时为 null。 */
  readonly session: { readonly runtimeSessionId: string } | null;
}

/**
 * 执行记录的持久化抽象。
 *
 * 调用方通过本接口创建执行、绑定 Runtime Session、写入终态和查询记录；具体存储介质、
 * 并发控制与错误包装由实现负责。各方法遭遇存储层异常时统一抛出 StoreError，
 * 使调用方无需区分数据库驱动、约束冲突等底层错误。
 */
export interface ExecutionStore {
  /**
   * 创建一条 running 状态的执行记录。
   *
   * 参数 sessionId 可选：给出时先确认对应业务会话存在，并把其 runtimeSessionId 一并返回；
   * 会话不存在时返回 null，且不创建执行记录。省略 sessionId 时返回的 runtimeSessionId 为 null，
   * 由调用方创建 Runtime Session 后再调用 associate。
   * 存储访问失败时抛出 StoreError。
   */
  start(sessionId?: SessionId): Promise<StartedExecution | null>;
  /**
   * 为一条尚未关联业务会话的 running 执行记录绑定 Runtime Session，同时创建对应的业务会话。
   *
   * 参数 id 为执行记录 ID，runtimeSessionId 为要绑定的 Runtime Session ID；无返回值。
   * 只有仍处于 running 且 sessionId 为 null 的记录会被更新；记录已终止或已有关联时不会被改写，
   * 此时抛出 StoreError。存储访问失败时同样抛出 StoreError。
   */
  associate(id: ExecutionId, runtimeSessionId: RuntimeSessionId): Promise<void>;
  /**
   * 把一条 running 状态的执行记录转换为 completed 或 failed 终态，并返回更新后的记录。
   *
   * 参数 id 为执行记录 ID，outcome 为要写入的终态结果。只有仍在 running 的记录会被转换；
   * 对已处于终态或不存在的记录调用不会覆盖已有结果，而是抛出 StoreError。
   * 返回的记录附带业务会话的 runtimeSessionId（未关联业务会话时为 null）。
   */
  finish(id: ExecutionId, outcome: ExecutionOutcome): Promise<ExecutionRecord>;
  /**
   * 按执行 ID 查询执行记录。
   *
   * 参数 id 为执行记录 ID。记录不存在属于正常结果，返回 null；存储访问失败时抛出 StoreError。
   */
  find(id: ExecutionId): Promise<ExecutionRecord | null>;
  /**
   * 释放存储层持有的资源（如数据库连接），无返回值。
   *
   * 不跟踪在途操作，调用时机由关闭流程保证；释放失败时抛出 StoreError。
   */
  close(): Promise<void>;
}

/**
 * 存储层统一错误：调用方只需识别这一类型，就能把持久化失败映射为服务不可用。
 *
 * message 固定为通用文案，不携带数据库或驱动的原始细节，避免内部信息经 HTTP 响应泄露给客户端；
 * 原始异常保留在 Error 的标准 cause 属性中，供调用方排查使用。
 */
export class StoreError extends Error {
  /**
   * 用底层异常构造包装错误。
   *
   * 参数 cause 为捕获到的原始异常（数据库错误、校验错误等），原样保存在 cause 属性中。
   */
  constructor(cause: unknown) {
    super("Server persistence operation failed", { cause });
    this.name = "StoreError";
  }
}
