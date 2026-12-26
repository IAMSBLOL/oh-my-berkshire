import * as z from "zod";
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
} from "./contract.js";

function toRuntimeError(code: "execution" | "initialization", error: unknown): RuntimeError {
  if (error instanceof RuntimeError) {
    return error;
  }

  const message = error instanceof Error ? error.message : "Unknown Harness failure";
  return new RuntimeError(code, message, { cause: error });
}

const runtimeConfigSchema = z.strictObject({
  model: z.string().refine((model) => model.trim().length > 0),
  harnessCommand: z.string().optional(),
  workingDirectory: z.string().optional(),
  executionTimeoutMs: z.number().positive().optional(),
});
const runtimeInputSchema = z.strictObject({ text: z.string() });

function validateConfig(config: RuntimeConfig): void {
  try {
    runtimeConfigSchema.parse(config);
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

  constructor(
    id: RuntimeSessionId,
    private readonly harnessSession: RuntimeHarnessSession,
    private readonly isRuntimeOpen: () => boolean,
  ) {
    this.id = id;
  }

  async execute(input: RuntimeInput, options?: RuntimeExecutionOptions): Promise<RuntimeResult> {
    if (!this.isRuntimeOpen()) {
      throw new RuntimeError("closed", "Runtime is closed");
    }

    const parsedInput = parseRuntimeInput(input);
    const emit = options?.onEvent;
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
  }
}

class RuntimeImplementation implements Runtime {
  private open = true;
  private closePromise: Promise<void> | undefined;

  constructor(private readonly harness: RuntimeHarness) {}

  async createSession(): Promise<RuntimeSession> {
    this.ensureOpen();
    try {
      return this.wrapSession(await this.harness.createSession());
    } catch (error) {
      throw toRuntimeError("initialization", error);
    }
  }

  async resumeSession(id: RuntimeSessionId): Promise<RuntimeSession> {
    this.ensureOpen();
    try {
      return this.wrapSession(await this.harness.resumeSession(id));
    } catch (error) {
      throw toRuntimeError("initialization", error);
    }
  }

  close(): Promise<void> {
    if (this.closePromise !== undefined) {
      return this.closePromise;
    }

    this.open = false;
    this.closePromise = Promise.resolve().then(() => this.harness.close());
    return this.closePromise;
  }

  private ensureOpen(): void {
    if (!this.open) {
      throw new RuntimeError("closed", "Runtime is closed");
    }
  }

  private wrapSession(harnessSession: RuntimeHarnessSession): RuntimeSession {
    return new RuntimeSessionImplementation(harnessSession.id, harnessSession, () => this.open);
  }
}

export function createRuntime(config: RuntimeConfig, harness: RuntimeHarness): Runtime {
  validateConfig(config);
  return new RuntimeImplementation(harness);
}
