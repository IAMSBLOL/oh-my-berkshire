export type RuntimeErrorCode =
  | "initialization"
  | "execution"
  | "timeout"
  | "protocol"
  | "transport"
  | "closed";

export class RuntimeError extends Error {
  readonly code: RuntimeErrorCode;

  constructor(code: RuntimeErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RuntimeError";
    this.code = code;
  }
}

export interface RuntimeSessionId {
  readonly value: string;
}

export function createRuntimeSessionId(value: string): RuntimeSessionId {
  if (value.trim().length === 0) {
    throw new TypeError("Runtime session ID must not be empty");
  }

  return { value };
}

export interface RuntimeConfig {
  readonly model: string;
  readonly provider?: string;
  readonly apiKeyEnv?: string;
  readonly patchFiles?: readonly string[];
  readonly profile?: string;
  readonly dshHome?: string;
  readonly harnessCommand?: string;
  readonly workingDirectory?: string;
  readonly executionTimeoutMs?: number;
  readonly initializationTimeoutMs?: number;
  readonly shutdownTimeoutMs?: number;
}

export interface RuntimeInput {
  readonly text: string;
}

export interface RuntimeResult {
  readonly sessionId: RuntimeSessionId;
  readonly output: string;
}

export type RuntimeEvent =
  | {
      readonly type: "started";
      readonly sessionId: RuntimeSessionId;
    }
  | {
      readonly type: "output";
      readonly sessionId: RuntimeSessionId;
      readonly text: string;
    }
  | {
      readonly type: "completed";
      readonly sessionId: RuntimeSessionId;
      readonly result: RuntimeResult;
    }
  | {
      readonly type: "failed";
      readonly sessionId: RuntimeSessionId;
      readonly error: RuntimeError;
    };

export type RuntimeEventHandler = (event: RuntimeEvent) => void;

export interface RuntimeExecutionOptions {
  readonly onEvent?: RuntimeEventHandler;
}

export interface RuntimeSession {
  readonly id: RuntimeSessionId;
  execute(input: RuntimeInput, options?: RuntimeExecutionOptions): Promise<RuntimeResult>;
}

export interface Runtime {
  createSession(): Promise<RuntimeSession>;
  resumeSession(id: RuntimeSessionId): Promise<RuntimeSession>;
  close(): Promise<void>;
}

export type RuntimeHarnessEvent = {
  readonly type: "output";
  readonly text: string;
};

export type RuntimeHarnessEventHandler = (event: RuntimeHarnessEvent) => void;

export interface RuntimeHarnessResult {
  readonly output: string;
}

export interface RuntimeHarnessSession {
  readonly id: RuntimeSessionId;
  execute(
    input: RuntimeInput,
    options?: { readonly onEvent?: RuntimeHarnessEventHandler },
  ): Promise<RuntimeHarnessResult>;
}

export interface RuntimeHarness {
  createSession(): Promise<RuntimeHarnessSession>;
  resumeSession(id: RuntimeSessionId): Promise<RuntimeHarnessSession>;
  close(): Promise<void>;
}
