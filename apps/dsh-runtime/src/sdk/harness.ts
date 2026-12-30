import {
  DeepSeekHarness,
  type DeepSeekHarnessOptions,
  type HarnessNotification,
} from "@deepseek-ai/dsh-sdk-client";
import type { RuntimeConfig } from "../shared/contract.ts";

export interface HarnessSession {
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

export interface Harness {
  start(): Promise<void>;
  session(sessionId?: string): HarnessSession;
  resumeSession(sessionId: string): Promise<HarnessSession>;
  close(): Promise<void>;
}

export type CreateHarness = (options: DeepSeekHarnessOptions) => Harness;

export function createSdkHarness(
  config: RuntimeConfig,
  create: CreateHarness = (options) => new DeepSeekHarness(options),
): Harness {
  const options: DeepSeekHarnessOptions = {
    dshBin: config.dshBin,
    dshHome: config.dshHome,
    profile: config.profile,
    cwd: config.cwd,
    model: config.model,
    provider: config.provider,
    patches: config.patches === undefined ? undefined : [...config.patches],
    requestTimeoutMs: config.requestTimeoutMs,
    initializeTimeoutMs: config.initializeTimeoutMs,
    shutdownTimeoutMs: config.shutdownTimeoutMs,
  };
  return create(options);
}
