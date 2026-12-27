import * as z from "zod";
import { createSdkRuntimeHarness } from "./sdk-harness.ts";
import {
  RuntimeError,
  type Runtime,
  type RuntimeConfig,
  type RuntimeExecutionOptions,
  type RuntimeHarness,
  type RuntimeHarnessSession,
  type RuntimeInput,
  type RuntimeResult,
  type RuntimeSession,
  type RuntimeSessionId,
} from "./contract.ts";

function toRuntimeError(
  code: "execution" | "initialization" | "transport",
  error: unknown,
): RuntimeError {
  if (error instanceof RuntimeError) {
    return error;
  }

  const message = error instanceof Error ? error.message : "Unknown Harness failure";
  return new RuntimeError(code, message, { cause: error });
}

const runtimeConfigSchema = z.strictObject({
  model: z.string().refine((model) => model.trim().length > 0),
  provider: z.string().min(1).optional(),
  apiKeyEnv: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z\d_]*$/)
    .optional(),
  patchFiles: z.array(z.string().min(1)).min(1).optional(),
  profile: z.string().min(1).optional(),
  dshHome: z.string().min(1).optional(),
  harnessCommand: z.string().optional(),
  workingDirectory: z.string().optional(),
  executionTimeoutMs: z.number().int().positive().optional(),
  initializationTimeoutMs: z.number().int().positive().optional(),
  shutdownTimeoutMs: z.number().int().positive().optional(),
});
const runtimeInputSchema = z.strictObject({ text: z.string() });

function parseRuntimeConfig(config: RuntimeConfig): RuntimeConfig {
  try {
    return runtimeConfigSchema.parse(config);
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new RuntimeError("initialization", "Runtime config is invalid", { cause: error });
    }

    throw error;
  }
}

function parseRuntimeInput(input: RuntimeInput): RuntimeInput {
  try {
    return runtimeInputSchema.parse(input);
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new RuntimeError("protocol", "Runtime input is invalid", { cause: error });
    }

    throw error;
  }
}

class RuntimeSessionImplementation implements RuntimeSession {
  readonly id: RuntimeSessionId;
  private readonly harnessSession: RuntimeHarnessSession;
  private readonly runtime: RuntimeImplementation;

  constructor(
    id: RuntimeSessionId,
    harnessSession: RuntimeHarnessSession,
    runtime: RuntimeImplementation,
  ) {
    this.id = id;
    this.harnessSession = harnessSession;
    this.runtime = runtime;
  }

  async execute(input: RuntimeInput, options?: RuntimeExecutionOptions): Promise<RuntimeResult> {
    const emit = options?.onEvent;
    return this.runtime.runSessionOperation(async () => {
      const parsedInput = parseRuntimeInput(input);
      emit?.({ type: "started", sessionId: this.id });

      try {
        const harnessResult = await this.harnessSession.execute(parsedInput, {
          onEvent: (event) => {
            emit?.({ type: event.type, sessionId: this.id, text: event.text });
          },
        });
        const result: RuntimeResult = {
          sessionId: this.id,
          output: harnessResult.output,
        };
        emit?.({ type: "completed", sessionId: this.id, result });
        return result;
      } catch (error) {
        const runtimeError = toRuntimeError("execution", error);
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

  private readonly harness: RuntimeHarness;

  constructor(harness: RuntimeHarness) {
    this.harness = harness;
  }

  async createSession(): Promise<RuntimeSession> {
    try {
      const harnessSession = await this.runSessionOperation(() => this.harness.createSession());
      return this.wrapSession(harnessSession);
    } catch (error) {
      throw toRuntimeError("initialization", error);
    }
  }

  async resumeSession(id: RuntimeSessionId): Promise<RuntimeSession> {
    try {
      const harnessSession = await this.runSessionOperation(() => this.harness.resumeSession(id));
      return this.wrapSession(harnessSession);
    } catch (error) {
      throw toRuntimeError("initialization", error);
    }
  }

  close(): Promise<void> {
    if (this.closePromise !== undefined) {
      return this.closePromise;
    }

    this.open = false;
    const closeOperation = Promise.resolve().then(() => this.harness.close());
    this.closePromise = Promise.allSettled([closeOperation, ...this.activeOperations]).then(
      ([closeResult]) => {
        if (closeResult?.status === "rejected") {
          throw toRuntimeError("transport", closeResult.reason);
        }
      },
    );
    return this.closePromise;
  }

  private ensureOpen(): void {
    if (!this.open) {
      throw new RuntimeError("closed", "Runtime is closed");
    }
  }

  private wrapSession(harnessSession: RuntimeHarnessSession): RuntimeSession {
    return new RuntimeSessionImplementation(harnessSession.id, harnessSession, this);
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

export function createRuntime(config: RuntimeConfig, harness?: RuntimeHarness): Runtime {
  const parsedConfig = parseRuntimeConfig(config);
  return new RuntimeImplementation(harness ?? createSdkRuntimeHarness(parsedConfig));
}
