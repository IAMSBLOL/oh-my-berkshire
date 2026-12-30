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

const include = { session: { select: { runtimeSessionId: true } } } as const;

export class PrismaExecutionStore implements ExecutionStore {
  private readonly client: PrismaClient;

  constructor(databaseUrl: string) {
    const adapter = new PrismaBetterSqlite3({ url: databaseUrl });
    this.client = new PrismaClient({ adapter });
  }

  async start(sessionId?: SessionId): Promise<StartedExecution | null> {
    try {
      let runtimeSessionId: RuntimeSessionId | null = null;
      if (sessionId !== undefined) {
        const session = await this.client.businessSession.findUnique({ where: { id: sessionId } });
        if (session === null) return null;
        runtimeSessionId = session.runtimeSessionId;
      }
      const row = await this.client.execution.create({
        data: { sessionId, startedAt: new Date() },
      });
      return { id: executionIdSchema.parse(row.id), runtimeSessionId };
    } catch (cause) {
      throw new StoreError(cause);
    }
  }

  async associate(id: ExecutionId, runtimeSessionId: RuntimeSessionId): Promise<void> {
    try {
      await this.client.execution.update({
        where: { id, status: "running", sessionId: null },
        data: { session: { create: { runtimeSessionId } } },
      });
    } catch (cause) {
      throw new StoreError(cause);
    }
  }

  async finish(id: ExecutionId, outcome: ExecutionOutcome): Promise<ExecutionRecord> {
    try {
      if (outcome.status === "completed") {
        return await this.client.execution.update({
          where: { id, status: "running" },
          data: { status: "completed", output: outcome.output, completedAt: new Date() },
          include,
        });
      }
      return await this.client.execution.update({
        where: { id, status: "running" },
        data: { status: "failed", failureCode: outcome.failureCode, failedAt: new Date() },
        include,
      });
    } catch (cause) {
      throw new StoreError(cause);
    }
  }

  async find(id: ExecutionId): Promise<ExecutionRecord | null> {
    try {
      return await this.client.execution.findUnique({ where: { id }, include });
    } catch (cause) {
      throw new StoreError(cause);
    }
  }

  async close(): Promise<void> {
    try {
      await this.client.$disconnect();
    } catch (cause) {
      throw new StoreError(cause);
    }
  }
}
