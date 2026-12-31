/**
 * ExecutionStore 的 Prisma 实现：把执行记录持久化到 SQLite。
 *
 * 负责执行记录的创建（含按需确认业务会话存在）、Runtime Session 关联、终态转换、查询与连接释放；
 * 不负责请求入参的 UUID 校验、执行编排、Runtime 调用和 HTTP 响应映射，这些由调用方处理。
 * 数据库访问异常（包括条件更新匹配不到记录时 Prisma 抛出的 P2025）统一包装为 StoreError 并保留原始 cause，
 * 调用方据此按持久化失败处理。
 */
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import type { RuntimeSessionId } from "dsh-runtime";
import { PrismaClient } from "../generated/prisma/client.ts";
import {
  executionIdSchema,
  StoreError,
  type ExecutionId,
  type ExecutionOutcome,
  type ExecutionRecord,
  type ExecutionStore,
  type SessionId,
  type StartedExecution,
} from "./store.ts";

/** 查询执行记录时统一附带的关联视图：只取出业务会话的 runtimeSessionId，避免把其他字段带出存储层。 */
const include = { session: { select: { runtimeSessionId: true } } } as const;

/**
 * 基于 Prisma 与 better-sqlite3 适配器的 ExecutionStore 实现。
 *
 * 状态转换与关联写入都通过带条件的 update 完成：where 条件不满足时 Prisma 不改动任何记录并报错（P2025），
 * 再由各方法包装为 StoreError。因此已写入的终态和已有的业务会话关联不会被覆盖。
 */
export class PrismaExecutionStore implements ExecutionStore {
  /** Prisma 客户端，通过构造时创建的 better-sqlite3 适配器访问 SQLite 数据库。 */
  private readonly client: PrismaClient;

  /**
   * 创建存储实例。
   *
   * 参数 databaseUrl 为 Prisma SQLite 连接串（例如以 file: 开头指向数据库文件）。
   * 构造时只装配 Prisma 客户端与 better-sqlite3 适配器，此阶段的异常直接向上抛出，不包装为 StoreError。
   */
  constructor(databaseUrl: string) {
    const adapter = new PrismaBetterSqlite3({ url: databaseUrl });
    this.client = new PrismaClient({ adapter });
  }

  /**
   * 创建一条 running 状态的执行记录。
   *
   * 参数 sessionId 可选：给出时先确认对应业务会话存在，并在返回值中带上其 runtimeSessionId；
   * 会话不存在时返回 null 且不写入任何记录。省略时创建一条尚无业务会话关联的记录，返回的 runtimeSessionId 为 null。
   * 本方法不校验 sessionId 的 UUID 格式（由调用方负责）。返回值中的 id 按 executionIdSchema 校验为 UUID；
   * 数据库访问或 id 校验失败时抛出 StoreError。
   */
  async start(sessionId?: SessionId): Promise<StartedExecution | null> {
    try {
      let runtimeSessionId: RuntimeSessionId | null = null;
      if (sessionId !== undefined) {
        // 先确认业务会话存在：不存在时直接返回 null，避免写入一条无法归属任何业务会话的执行记录。
        const session = await this.client.businessSession.findUnique({ where: { id: sessionId } });
        if (session === null) return null;
        runtimeSessionId = session.runtimeSessionId;
      }
      // sessionId 为 undefined 时 Prisma 省略该字段，数据库写入 null；status 未显式写入，由 schema 默认值设为 running。
      const row = await this.client.execution.create({
        data: { sessionId, startedAt: new Date() },
      });
      // 用契约中的 UUID 规则收窄数据库返回的 id，不符合时 parse 抛错并随 catch 包装为 StoreError。
      return { id: executionIdSchema.parse(row.id), runtimeSessionId };
    } catch (cause) {
      // 数据库异常与 id 校验异常统一包装为 StoreError，原始异常保留在 cause 中。
      throw new StoreError(cause);
    }
  }

  /**
   * 为一条尚未关联业务会话的 running 执行记录创建业务会话并建立关联。
   *
   * 参数 id 为目标执行 ID，runtimeSessionId 为新建业务会话要保存的 Runtime Session ID；方法无返回值。
   * where 同时限定 status: "running" 与 sessionId: null：只允许仍在运行且尚无业务会话关联的记录被更新，
   * 已终止的记录不会被重新挂上关联，已有的业务会话关联也不会被覆盖。条件不匹配时 Prisma 抛出 P2025，
   * 与数据库异常一样被包装为 StoreError。
   */
  async associate(id: ExecutionId, runtimeSessionId: RuntimeSessionId): Promise<void> {
    try {
      // 嵌套创建业务会话与建立关联放在同一次 Prisma update 中，由 Prisma 在单个事务内执行：
      // 父记录不满足 where 条件或任一写入失败时，不会留下只建了一半的关联。
      await this.client.execution.update({
        where: { id, status: "running", sessionId: null },
        data: { session: { create: { runtimeSessionId } } },
      });
    } catch (cause) {
      // 条件不匹配（执行不存在、已终止或已有关联）与数据库异常都转换为 StoreError。
      throw new StoreError(cause);
    }
  }

  /**
   * 把一条 running 状态的执行记录转换为终态。
   *
   * 参数 id 为目标执行 ID，outcome 决定写入哪组终态字段：completed 写 output 与 completedAt，
   * failed 写 failureCode 与 failedAt。where 限定 status: "running"：只有仍在运行的记录会被改写，
   * 已处于 completed/failed 或不存在的记录不会被覆盖，此时 Prisma 抛出 P2025，与数据库异常一样被包装为 StoreError。
   * 返回值附带业务会话的 runtimeSessionId（未关联业务会话时为 null）。
   */
  async finish(id: ExecutionId, outcome: ExecutionOutcome): Promise<ExecutionRecord> {
    try {
      if (outcome.status === "completed") {
        // 成功终态：写入输出、完成时间和状态。where 的 status: "running" 确保只转换仍在运行的记录，
        // 已记录的终态不会被这次更新覆盖；未列出的字段保持原值。
        return await this.client.execution.update({
          where: { id, status: "running" },
          data: { status: "completed", output: outcome.output, completedAt: new Date() },
          include,
        });
      }
      // 失败终态：只写入失败码、失败时间和状态，不写 output 与 completedAt；同样只匹配仍在 running 的记录，
      // 避免迟到的失败结果覆盖已经写入的终态。
      return await this.client.execution.update({
        where: { id, status: "running" },
        data: { status: "failed", failureCode: outcome.failureCode, failedAt: new Date() },
        include,
      });
    } catch (cause) {
      // 条件不匹配（记录已非 running 或不存在）与数据库异常都转换为 StoreError；P2025 可确定终态未被改写，其他数据库异常不能据此断言写入结果。
      throw new StoreError(cause);
    }
  }

  /**
   * 按执行 ID 查询执行记录，并附带业务会话的 runtimeSessionId。
   *
   * 参数 id 为目标执行 ID。记录不存在时返回 null（属于正常查询结果）；数据库访问失败时抛出 StoreError。
   */
  async find(id: ExecutionId): Promise<ExecutionRecord | null> {
    try {
      return await this.client.execution.findUnique({ where: { id }, include });
    } catch (cause) {
      // 查询异常包装为 StoreError；记录不存在不会抛错，而是由 findUnique 返回 null。
      throw new StoreError(cause);
    }
  }

  /**
   * 断开 Prisma 客户端与 SQLite 的连接，释放存储层资源，无返回值。
   *
   * 不跟踪在途操作，调用方应确保关闭发生在请求处理结束之后；断开失败时抛出 StoreError。
   */
  async close(): Promise<void> {
    try {
      await this.client.$disconnect();
    } catch (cause) {
      // 断开连接失败也包装为 StoreError，由关闭流程计入失败的资源。
      throw new StoreError(cause);
    }
  }
}
