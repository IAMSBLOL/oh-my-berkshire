import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { createRuntimeSessionId, type RuntimeErrorCode, type RuntimeSessionId } from "dsh-runtime";
import { z } from "zod";
import { PrismaClient, type Execution } from "./generated/prisma/client.ts";

export const sessionIdSchema = z.uuid().brand<"BusinessSessionId">();
export const executionIdSchema = z.uuid().brand<"ExecutionId">();
type ExecutionId = z.infer<typeof executionIdSchema>;
type SessionId = z.infer<typeof sessionIdSchema>;

type Outcome =
  | { status: "completed"; output: string }
  | { status: "failed"; failureCode: RuntimeErrorCode | "unexpected" | "persistence_failure" };

interface StartedExecution {
  readonly id: ExecutionId;
  readonly runtimeSessionId: RuntimeSessionId | null;
}

export type ExecutionRecord = Execution & {
  session: { runtimeSessionId: string } | null;
};

export interface ExecutionStore {
  start(sessionId?: SessionId): Promise<StartedExecution | null>;
  associate(id: ExecutionId, runtimeSessionId: RuntimeSessionId): Promise<void>;
  finish(id: ExecutionId, outcome: Outcome): Promise<ExecutionRecord>;
  find(id: ExecutionId): Promise<ExecutionRecord | null>;
  close(): Promise<void>;
}

export class StoreError extends Error {
  constructor(cause: unknown) {
    super("Server persistence operation failed", { cause });
    this.name = "StoreError";
  }
}

async function persist<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (cause) {
    throw new StoreError(cause);
  }
}

const include = { session: { select: { runtimeSessionId: true } } } as const;

export class PrismaExecutionStore implements ExecutionStore {
  private readonly client: PrismaClient;

  constructor(databaseUrl: string) {
    const adapter = new PrismaBetterSqlite3({ url: databaseUrl });
    this.client = new PrismaClient({ adapter });
  }

  start(sessionId?: SessionId) {
    return persist(async () => {
      let runtimeSessionId: RuntimeSessionId | null = null;
      if (sessionId !== undefined) {
        const session = await this.client.businessSession.findUnique({ where: { id: sessionId } });
        if (session === null) return null;
        runtimeSessionId = createRuntimeSessionId(session.runtimeSessionId);
      }
      console.log(65, sessionId)
      const row = await this.client.execution.create({
        data: { sessionId, startedAt: new Date() },
      });
      return { id: executionIdSchema.parse(row.id), runtimeSessionId };
    });
  }

  async associate(id: ExecutionId, runtimeSessionId: RuntimeSessionId): Promise<void> {
    await persist(() =>
      this.client.execution.update({
        where: { id, status: "running", sessionId: null },
        data: { session: { create: { runtimeSessionId: runtimeSessionId.value } } },
      }),
    );
  }

  finish(id: ExecutionId, outcome: Outcome): Promise<ExecutionRecord> {
    const timestamp = {
      completed: "completedAt",
      failed: "failedAt",
    } as const satisfies Record<Outcome["status"], keyof Execution>;
    const data = { ...outcome, [timestamp[outcome.status]]: new Date() };
    return persist(() =>
      this.client.execution.update({ where: { id, status: "running" }, data, include }),
    );
  }

  find(id: ExecutionId): Promise<ExecutionRecord | null> {
    return persist(() => this.client.execution.findUnique({ where: { id }, include }));
  }

  close(): Promise<void> {
    return persist(() => this.client.$disconnect());
  }
}
