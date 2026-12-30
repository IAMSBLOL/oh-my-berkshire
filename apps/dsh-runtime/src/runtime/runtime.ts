import * as z from "zod";
import { toRuntimeError } from "../sdk/errors.ts";
import { createSdkHarness, type Harness, type HarnessSession } from "../sdk/harness.ts";
import { assistantText } from "../sdk/notification.ts";
import {
  RuntimeError,
  type Runtime,
  type RuntimeConfig,
  type RuntimeRunOptions,
  type RuntimeRunResult,
  type RuntimeSession,
  type RuntimeSessionId,
} from "../shared/contract.ts";

const runtimeConfigSchema = z.strictObject({
  model: z.string().refine((model) => model.trim().length > 0),
  provider: z.string().min(1).optional(),
  apiKeyEnv: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z\d_]*$/)
    .optional(),
  patches: z.array(z.string().min(1)).min(1).optional(),
  profile: z.string().min(1).optional(),
  dshHome: z.string().min(1).optional(),
  dshBin: z.string().min(1).optional(),
  cwd: z.string().min(1).optional(),
  requestTimeoutMs: z.number().int().positive().optional(),
  initializeTimeoutMs: z.number().int().positive().optional(),
  shutdownTimeoutMs: z.number().int().positive().optional(),
});

function parseRuntimeConfig(config: RuntimeConfig): RuntimeConfig {
  const parsed = runtimeConfigSchema.safeParse(config);
  if (!parsed.success) {
    throw new RuntimeError("initialization", "Runtime config is invalid", {
      cause: parsed.error,
    });
  }
  return parsed.data;
}

class RuntimeSessionImplementation implements RuntimeSession {
  readonly id: RuntimeSessionId;
  private readonly harness: Harness;
  private readonly harnessSession: HarnessSession;
  private readonly runtime: RuntimeImplementation;
  private readonly apiKeyEnv: string | undefined;

  constructor(
    harnessSession: HarnessSession,
    harness: Harness,
    runtime: RuntimeImplementation,
    apiKeyEnv: string | undefined,
  ) {
    this.id = harnessSession.id;
    this.harnessSession = harnessSession;
    this.harness = harness;
    this.runtime = runtime;
    this.apiKeyEnv = apiKeyEnv;
  }

  async run(input: string, options?: RuntimeRunOptions): Promise<RuntimeRunResult> {
    const emit = options?.onEvent;
    return this.runtime.runSessionOperation(async () => {
      emit?.({ type: "started", sessionId: this.id });

      try {
        try {
          await this.harness.start();
        } catch (error) {
          throw toRuntimeError("initialization", error, this.apiKeyEnv);
        }

        const harnessResult = await this.harnessSession.run(input, {
          onNotification: (notification) => {
            const text = assistantText(notification);
            if (text !== undefined) {
              emit?.({ type: "output", sessionId: this.id, text });
            }
          },
        });
        if (harnessResult.sessionId !== this.id) {
          throw new RuntimeError("protocol", "Harness returned a different session id");
        }
        if (harnessResult.finishReason === "error") {
          throw new RuntimeError(
            "execution",
            harnessResult.finalResponse || "Harness rejected the operation",
          );
        }

        const result: RuntimeRunResult = {
          sessionId: this.id,
          finalResponse: harnessResult.finalResponse,
          finishReason: harnessResult.finishReason,
        };
        emit?.({ type: "completed", sessionId: this.id, result });
        return result;
      } catch (error) {
        const runtimeError = toRuntimeError("execution", error, this.apiKeyEnv);
        emit?.({ type: "failed", sessionId: this.id, error: runtimeError });
        throw runtimeError;
      }
    });
  }
}

class RuntimeImplementation implements Runtime {
  private open = true;
  private closePromise: Promise<void> | undefined;
  private readonly activeOperations = new Set<Promise<unknown>>();
  private readonly openSessions = new Map<string, RuntimeSessionImplementation>();
  private readonly pendingResumes = new Map<string, Promise<RuntimeSessionImplementation>>();
  private readonly harness: Harness;
  private readonly apiKeyEnv: string | undefined;

  constructor(harness: Harness, apiKeyEnv: string | undefined) {
    this.harness = harness;
    this.apiKeyEnv = apiKeyEnv;
  }

  async start(): Promise<void> {
    await this.runSessionOperation(async () => {
      try {
        await this.harness.start();
      } catch (error) {
        throw toRuntimeError("initialization", error, this.apiKeyEnv);
      }
    });
  }

  session(sessionId?: RuntimeSessionId): RuntimeSession {
    this.ensureOpen();
    try {
      return this.trackSession(this.harness.session(sessionId));
    } catch (error) {
      throw toRuntimeError("initialization", error, this.apiKeyEnv);
    }
  }

  async resumeSession(id: RuntimeSessionId): Promise<RuntimeSession> {
    try {
      return await this.runSessionOperation(() => this.reuseOrResume(id));
    } catch (error) {
      throw toRuntimeError("initialization", error, this.apiKeyEnv);
    }
  }

  close(): Promise<void> {
    if (this.closePromise !== undefined) {
      return this.closePromise;
    }

    this.open = false;
    const inFlight = [...this.activeOperations];
    this.closePromise = this.closeHarness(inFlight);
    return this.closePromise;
  }

  private async closeHarness(inFlight: readonly Promise<unknown>[]): Promise<void> {
    await Promise.allSettled(inFlight);
    try {
      await this.harness.close();
    } catch (error) {
      throw toRuntimeError("transport", error, this.apiKeyEnv);
    }
  }

  private ensureOpen(): void {
    if (!this.open) {
      throw new RuntimeError("closed", "Runtime is closed");
    }
  }

  private reuseOrResume(id: RuntimeSessionId): Promise<RuntimeSessionImplementation> {
    const open = this.openSessions.get(id);
    if (open !== undefined) {
      return Promise.resolve(open);
    }

    const pending = this.pendingResumes.get(id);
    if (pending !== undefined) {
      return pending;
    }

    const resume = this.resumeSessionId(id).finally(() => {
      this.pendingResumes.delete(id);
    });
    this.pendingResumes.set(id, resume);
    return resume;
  }

  private async resumeSessionId(id: RuntimeSessionId): Promise<RuntimeSessionImplementation> {
    const harnessSession = await this.harness.resumeSession(id);
    if (harnessSession.id !== id) {
      throw new RuntimeError("protocol", "Harness resumed a different session id");
    }
    return this.trackSession(harnessSession);
  }

  private trackSession(harnessSession: HarnessSession): RuntimeSessionImplementation {
    if (harnessSession.id.trim().length === 0) {
      throw new RuntimeError("protocol", "Harness returned an empty session id");
    }
    const session = new RuntimeSessionImplementation(
      harnessSession,
      this.harness,
      this,
      this.apiKeyEnv,
    );
    this.openSessions.set(harnessSession.id, session);
    return session;
  }

  runSessionOperation<T>(operation: () => Promise<T>): Promise<T> {
    this.ensureOpen();
    const pending = Promise.resolve().then(() => {
      this.ensureOpen();
      return operation();
    });
    const tracked = pending.then(
      (value) => {
        this.activeOperations.delete(tracked);
        return value;
      },
      (error: unknown) => {
        this.activeOperations.delete(tracked);
        throw error;
      },
    );
    this.activeOperations.add(tracked);
    return tracked;
  }
}

export function createRuntime(config: RuntimeConfig): Runtime {
  const parsedConfig = parseRuntimeConfig(config);
  try {
    return new RuntimeImplementation(createSdkHarness(parsedConfig), parsedConfig.apiKeyEnv);
  } catch (error) {
    throw toRuntimeError("initialization", error, parsedConfig.apiKeyEnv);
  }
}

export function createRuntimeWithHarness(config: RuntimeConfig, harness: Harness): Runtime {
  const parsedConfig = parseRuntimeConfig(config);
  return new RuntimeImplementation(harness, parsedConfig.apiKeyEnv);
}
