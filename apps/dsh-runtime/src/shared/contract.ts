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

export type RuntimeSessionId = string;

export interface RuntimeConfig {
  readonly model: string;
  readonly provider?: string;
  readonly apiKeyEnv?: string;
  readonly patches?: readonly string[];
  readonly profile?: string;
  readonly dshHome?: string;
  readonly dshBin?: string;
  readonly cwd?: string;
  readonly requestTimeoutMs?: number;
  readonly initializeTimeoutMs?: number;
  readonly shutdownTimeoutMs?: number;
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
      readonly result: RuntimeRunResult;
    }
  | {
      readonly type: "failed";
      readonly sessionId: RuntimeSessionId;
      readonly error: RuntimeError;
    };

export type RuntimeEventHandler = (event: RuntimeEvent) => void;

export interface RuntimeRunOptions {
  readonly onEvent?: RuntimeEventHandler;
}

export interface RuntimeRunResult {
  readonly sessionId: RuntimeSessionId;
  readonly finalResponse: string;
  readonly finishReason: string | null;
}

export interface RuntimeSession {
  readonly id: RuntimeSessionId;
  run(input: string, options?: RuntimeRunOptions): Promise<RuntimeRunResult>;
}

export interface Runtime {
  start(): Promise<void>;
  session(sessionId?: RuntimeSessionId): RuntimeSession;
  resumeSession(sessionId: RuntimeSessionId): Promise<RuntimeSession>;
  close(): Promise<void>;
}
