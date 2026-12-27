import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  RequestTimeoutError,
  SdkProtocolError,
  TransportClosedError,
  type DeepSeekHarnessOptions,
  type HarnessNotification,
} from "@deepseek-ai/dsh-sdk-client";
import { createRuntimeSessionId, type RuntimeHarnessEvent } from "./contract.ts";
import { createSdkRuntimeHarness } from "./sdk-harness.ts";
import { createRuntime } from "./runtime.ts";

const managedPatchPath = fileURLToPath(
  new URL("../patches/openai-compatible.patch.yml", import.meta.url),
);

class FakeDeepSeekSession {
  finishReason = "stop";
  failWith: Error | undefined;
  readonly id: string;

  constructor(id = "sdk-session-1") {
    this.id = id;
  }

  async run(
    input: string,
    options?: { readonly onNotification?: (notification: HarnessNotification) => void },
  ): Promise<{
    readonly sessionId: string;
    readonly finalResponse: string;
    readonly finishReason: string | null;
    readonly events: [];
    readonly notifications: [];
  }> {
    if (this.failWith !== undefined) {
      throw this.failWith;
    }

    options?.onNotification?.({
      method: "session.event",
      params: {
        event: {
          type: "assistant/message",
          data: { message: { content: [{ type: "text", text: `reply:${input}` }] } },
        },
      },
    });

    return {
      sessionId: this.id,
      finalResponse: `reply:${input}`,
      finishReason: this.finishReason,
      events: [],
      notifications: [],
    };
  }
}

class FakeDeepSeekHarness {
  readonly sessionImplementation = new FakeDeepSeekSession();
  closeCalls = 0;
  startFailure: Error | undefined;
  readonly options: DeepSeekHarnessOptions;

  constructor(options: DeepSeekHarnessOptions) {
    this.options = options;
  }

  async start(): Promise<void> {
    if (this.startFailure !== undefined) {
      throw this.startFailure;
    }
  }

  session(): FakeDeepSeekSession {
    return this.sessionImplementation;
  }

  async resumeSession(): Promise<FakeDeepSeekSession> {
    return this.sessionImplementation;
  }

  async close(): Promise<void> {
    this.closeCalls += 1;
  }
}

describe("DeepSeek Harness SDK adapter", () => {
  it("converts assistant notifications, results, and session identity to Runtime types", async () => {
    let sdkHarness: FakeDeepSeekHarness | undefined;
    const harness = createSdkRuntimeHarness(
      {
        model: "test-model",
        provider: "berkshire-openai",
        apiKeyEnv: "RUNTIME_TEST_API_KEY",
        patchFiles: [managedPatchPath],
      },
      (options) => {
        sdkHarness = new FakeDeepSeekHarness(options);
        return sdkHarness;
      },
    );
    const session = await harness.createSession();
    const events: RuntimeHarnessEvent[] = [];

    const result = await session.execute(
      { text: "hello" },
      { onEvent: (event) => events.push(event) },
    );

    expect(result).toEqual({ output: "reply:hello" });
    expect(session.id).toEqual(createRuntimeSessionId("sdk-session-1"));
    expect(events).toEqual([{ type: "output", text: "reply:hello" }]);
    expect(sdkHarness?.options.provider).toBe("berkshire-openai");
    expect(sdkHarness?.options.model).toBe("test-model");
    expect(sdkHarness?.options.patches).toEqual([managedPatchPath]);
    await harness.close();
  });

  it("uses the managed provider patch and keeps it after close", async () => {
    let sdkHarness: FakeDeepSeekHarness | undefined;
    const harness = createSdkRuntimeHarness(
      {
        model: "test-model",
        provider: "berkshire-openai",
        apiKeyEnv: "OPENAI_API_KEY",
        patchFiles: [managedPatchPath],
      },
      (options) => {
        sdkHarness = new FakeDeepSeekHarness(options);
        return sdkHarness;
      },
    );
    const patchPath = sdkHarness?.options.patches?.[0];
    if (patchPath === undefined) {
      throw new Error("Managed provider patch was not passed to the SDK");
    }
    const patch = readFileSync(patchPath, "utf8");

    expect(patchPath).toBe(managedPatchPath);
    expect(patch).toContain("apiKeyEnv: OPENAI_API_KEY");
    expect(patch).not.toContain("do-not-write-this-key");
    expect(existsSync(patchPath)).toBe(true);
    await Promise.all([harness.close(), harness.close()]);
    expect(sdkHarness?.closeCalls).toBe(1);
    expect(existsSync(patchPath)).toBe(true);
  });

  it.each([
    [new RequestTimeoutError("request expired"), "timeout"],
    [new SdkProtocolError("bad response"), "protocol"],
    [new TransportClosedError("process exited"), "transport"],
    [new Error("model request failed"), "execution"],
  ] as const)("maps %s to Runtime error code %s", async (error, code) => {
    const sdkHarness = new FakeDeepSeekHarness({ model: "test-model" });
    const harness = createSdkRuntimeHarness({ model: "test-model" }, () => sdkHarness);
    const session = await harness.createSession();
    sdkHarness.sessionImplementation.failWith = error;

    await expect(session.execute({ text: "hello" })).rejects.toMatchObject({
      name: "RuntimeError",
      code,
    });
    await harness.close();
  });

  it("maps SDK startup failures to Runtime initialization errors", async () => {
    const sdkHarness = new FakeDeepSeekHarness({ model: "test-model" });
    sdkHarness.startFailure = new Error("SDK handshake failed");
    const harness = createSdkRuntimeHarness({ model: "test-model" }, () => sdkHarness);

    await expect(harness.createSession()).rejects.toMatchObject({
      name: "RuntimeError",
      code: "initialization",
    });
    await harness.close();
  });

  it("redacts the configured API key from SDK errors", async () => {
    const variableName = "RUNTIME_TEST_API_KEY";
    const previousValue = process.env[variableName];
    process.env[variableName] = "do-not-write-this-key";
    try {
      const sdkHarness = new FakeDeepSeekHarness({ model: "test-model" });
      const harness = createSdkRuntimeHarness(
        {
          model: "test-model",
          apiKeyEnv: variableName,
        },
        () => sdkHarness,
      );
      const session = await harness.createSession();
      sdkHarness.sessionImplementation.failWith = new Error(
        "provider failed with do-not-write-this-key",
      );

      await expect(session.execute({ text: "hello" })).rejects.toThrow(
        "provider failed with [redacted]",
      );
      await harness.close();
    } finally {
      if (previousValue === undefined) {
        delete process.env[variableName];
      } else {
        process.env[variableName] = previousValue;
      }
    }
  });

  it("redacts the configured API key from native SDK error results", async () => {
    const variableName = "RUNTIME_TEST_API_KEY";
    const previousValue = process.env[variableName];
    process.env[variableName] = "do-not-write-this-key";
    try {
      const sdkHarness = new FakeDeepSeekHarness({ model: "test-model" });
      const harness = createSdkRuntimeHarness(
        { model: "test-model", apiKeyEnv: variableName },
        () => sdkHarness,
      );
      const session = await harness.createSession();
      sdkHarness.sessionImplementation.finishReason = "error";

      await expect(session.execute({ text: "do-not-write-this-key" })).rejects.toThrow(
        "reply:[redacted]",
      );
      await harness.close();
    } finally {
      if (previousValue === undefined) {
        delete process.env[variableName];
      } else {
        process.env[variableName] = previousValue;
      }
    }
  });

  it("rejects an SDK native error result with a Runtime execution error", async () => {
    const sdkHarness = new FakeDeepSeekHarness({ model: "test-model" });
    const harness = createSdkRuntimeHarness({ model: "test-model" }, () => sdkHarness);
    const session = await harness.createSession();
    sdkHarness.sessionImplementation.finishReason = "error";

    await expect(session.execute({ text: "hello" })).rejects.toMatchObject({
      name: "RuntimeError",
      code: "execution",
      message: "reply:hello",
    });
    await harness.close();
  });

  it("refuses a resumed Session when the SDK returns another identity", async () => {
    const sdkHarness = new FakeDeepSeekHarness({ model: "test-model" });
    sdkHarness.resumeSession = async () => new FakeDeepSeekSession("other-session");
    const harness = createSdkRuntimeHarness({ model: "test-model" }, () => sdkHarness);

    await expect(
      harness.resumeSession(createRuntimeSessionId("requested-session")),
    ).rejects.toMatchObject({ name: "RuntimeError", code: "protocol" });
    await harness.close();
  });

  it("uses the official SDK when no fake Harness seam is supplied", async () => {
    const runtime = createRuntime({ model: "test-model" });

    await expect(runtime.close()).resolves.toBeUndefined();
  });
});
