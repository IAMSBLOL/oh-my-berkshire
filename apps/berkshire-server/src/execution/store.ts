import type { RuntimeErrorCode, RuntimeSessionId } from "dsh-runtime";
import { z } from "zod";

export const sessionIdSchema = z.uuid();
export const executionIdSchema = z.uuid();

export type SessionId = string;
export type ExecutionId = string;

export type ExecutionOutcome =
  | { status: "completed"; output: string }
  | { status: "failed"; failureCode: RuntimeErrorCode | "unexpected" | "persistence_failure" };

export interface StartedExecution {
  readonly id: ExecutionId;
  readonly runtimeSessionId: RuntimeSessionId | null;
}

export interface ExecutionRecord {
  readonly id: string;
  readonly sessionId: string | null;
  readonly status: "running" | "completed" | "failed";
  readonly output: string | null;
  readonly failureCode: string | null;
  readonly startedAt: Date;
  readonly completedAt: Date | null;
  readonly failedAt: Date | null;
  readonly session: { readonly runtimeSessionId: string } | null;
}

export interface ExecutionStore {
  start(sessionId?: SessionId): Promise<StartedExecution | null>;
  associate(id: ExecutionId, runtimeSessionId: RuntimeSessionId): Promise<void>;
  finish(id: ExecutionId, outcome: ExecutionOutcome): Promise<ExecutionRecord>;
  find(id: ExecutionId): Promise<ExecutionRecord | null>;
  close(): Promise<void>;
}

export class StoreError extends Error {
  constructor(cause: unknown) {
    super("Server persistence operation failed", { cause });
    this.name = "StoreError";
  }
}
