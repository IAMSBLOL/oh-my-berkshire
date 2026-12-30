import type { Runtime, RuntimeSession, RuntimeSessionId } from "dsh-runtime";
import { executionIdSchema, type ExecutionStore } from "../../src/execution/store.ts";

export const testStore: ExecutionStore = {
  async start() {
    return { id: executionIdSchema.parse(crypto.randomUUID()), runtimeSessionId: null };
  },
  async associate() {},
  async finish(id, outcome) {
    const now = new Date();
    return {
      id,
      sessionId: crypto.randomUUID(),
      session: { runtimeSessionId: "runtime-session-1" },
      startedAt: now,
      output: null,
      failureCode: null,
      completedAt: outcome.status === "completed" ? now : null,
      failedAt: outcome.status === "failed" ? now : null,
      ...outcome,
    };
  },
  async find() {
    return null;
  },
  async close() {},
};

interface Failure {
  readonly point: "session" | "run";
  readonly error: Error;
}

export class FakeRuntime implements Runtime {
  private readonly failure?: Failure;

  constructor(failure?: Failure) {
    this.failure = failure;
  }

  async start(): Promise<void> {}

  session(): RuntimeSession {
    if (this.failure?.point === "session") {
      throw this.failure.error;
    }

    return this.createFakeSession("runtime-session-1");
  }

  async resumeSession(id: RuntimeSessionId): Promise<RuntimeSession> {
    return this.createFakeSession(id);
  }

  async close(): Promise<void> {}

  private createFakeSession(id: RuntimeSessionId): RuntimeSession {
    return {
      id,
      run: async (input: string, options) => {
        if (this.failure?.point === "run") {
          throw this.failure.error;
        }

        const result = {
          sessionId: id,
          finalResponse: "received: " + input,
          finishReason: "stop",
        };
        options?.onEvent?.({ type: "started", sessionId: id });
        options?.onEvent?.({ type: "output", sessionId: id, text: result.finalResponse });
        options?.onEvent?.({ type: "completed", sessionId: id, result });
        return result;
      },
    };
  }
}
