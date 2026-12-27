import {
  DeepSeekHarness,
  SdkProtocolError,
  type DeepSeekHarnessOptions,
  type HarnessNotification,
} from "@deepseek-ai/dsh-sdk-client";
import {
  createRuntimeSessionId,
  RuntimeError,
  type RuntimeConfig,
  type RuntimeHarness,
  type RuntimeHarnessEventHandler,
  type RuntimeHarnessSession,
  type RuntimeInput,
  type RuntimeSessionId,
} from "./contract.ts";
import { toRuntimeError } from "./runtime-errors.ts";
import { assistantText } from "./sdk-notification.ts";

interface DeepSeekSessionPort {
  readonly id: string;
  run(
    input: string,
    options?: { readonly onNotification?: (notification: HarnessNotification) => void },
  ): Promise<{
    readonly sessionId: string;
    readonly finalResponse: string;
    readonly finishReason: string | null;
  }>;
}

interface DeepSeekHarnessPort {
  start(): Promise<void>;
  session(sessionId?: string): DeepSeekSessionPort;
  resumeSession(sessionId: string): Promise<DeepSeekSessionPort>;
  close(): Promise<void>;
}

export type DeepSeekHarnessFactory = (options: DeepSeekHarnessOptions) => DeepSeekHarnessPort;

class DeepSeekRuntimeSession implements RuntimeHarnessSession {
  readonly id: RuntimeSessionId;
  private readonly session: DeepSeekSessionPort;
  private readonly apiKeyEnv: string | undefined;

  constructor(session: DeepSeekSessionPort, apiKeyEnv: string | undefined) {
    this.session = session;
    this.apiKeyEnv = apiKeyEnv;
    try {
      this.id = createRuntimeSessionId(session.id);
    } catch (error) {
      throw toRuntimeError("protocol", error, apiKeyEnv);
    }
  }

  async execute(
    input: RuntimeInput,
    options?: { readonly onEvent?: RuntimeHarnessEventHandler },
  ): Promise<{ readonly output: string }> {
    try {
      const result = await this.session.run(input.text, {
        onNotification: (notification) => {
          const text = assistantText(notification);
          if (text !== undefined) {
            options?.onEvent?.({ type: "output", text });
          }
        },
      });

      if (result.sessionId !== this.id.value) {
        throw new SdkProtocolError("Harness returned a different session id");
      }
      if (result.finishReason === "error") {
        throw new RuntimeError(
          "execution",
          result.finalResponse || "Harness rejected the operation",
        );
      }

      return { output: result.finalResponse };
    } catch (error) {
      throw toRuntimeError("execution", error, this.apiKeyEnv);
    }
  }
}

class DeepSeekRuntimeHarness implements RuntimeHarness {
  private closePromise: Promise<void> | undefined;
  private readonly harness: DeepSeekHarnessPort;
  private readonly apiKeyEnv: string | undefined;

  constructor(config: RuntimeConfig, createHarness: DeepSeekHarnessFactory) {
    this.apiKeyEnv = config.apiKeyEnv;

    const options: DeepSeekHarnessOptions = {
      dshBin: config.harnessCommand,
      dshHome: config.dshHome,
      profile: config.profile,
      cwd: config.workingDirectory,
      model: config.model,
      provider: config.provider,
      patches: config.patchFiles === undefined ? undefined : [...config.patchFiles],
      requestTimeoutMs: config.executionTimeoutMs,
      initializeTimeoutMs: config.initializationTimeoutMs,
      shutdownTimeoutMs: config.shutdownTimeoutMs,
    };

    try {
      this.harness = createHarness(options);
    } catch (error) {
      throw toRuntimeError("initialization", error, this.apiKeyEnv);
    }
  }

  async createSession(): Promise<RuntimeHarnessSession> {
    try {
      await this.harness.start();
      return new DeepSeekRuntimeSession(this.harness.session(), this.apiKeyEnv);
    } catch (error) {
      throw toRuntimeError("initialization", error, this.apiKeyEnv);
    }
  }

  async resumeSession(id: RuntimeSessionId): Promise<RuntimeHarnessSession> {
    try {
      const resumed = new DeepSeekRuntimeSession(
        await this.harness.resumeSession(id.value),
        this.apiKeyEnv,
      );
      if (resumed.id.value !== id.value) {
        throw new SdkProtocolError("Harness resumed a different session id");
      }
      return resumed;
    } catch (error) {
      throw toRuntimeError("initialization", error, this.apiKeyEnv);
    }
  }

  close(): Promise<void> {
    if (this.closePromise !== undefined) {
      return this.closePromise;
    }

    this.closePromise = this.closeHarness();
    return this.closePromise;
  }

  private async closeHarness(): Promise<void> {
    try {
      await this.harness.close();
    } catch (error) {
      throw toRuntimeError("transport", error, this.apiKeyEnv);
    }
  }
}

export function createSdkRuntimeHarness(
  config: RuntimeConfig,
  createHarness: DeepSeekHarnessFactory = (options) => new DeepSeekHarness(options),
): RuntimeHarness {
  try {
    return new DeepSeekRuntimeHarness(config, createHarness);
  } catch (error) {
    if (error instanceof RuntimeError) {
      throw error;
    }
    throw toRuntimeError("initialization", error, config.apiKeyEnv);
  }
}
