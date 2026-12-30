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
import {
  createRuntime,
  type Runtime,
  type RuntimeConfig,
  type RuntimeEvent,
} from "../src/index.ts";
import { createRuntimeWithHarness } from "../src/runtime/runtime.ts";
import { createSdkHarness } from "../src/sdk/harness.ts";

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

function makeRuntime(config: RuntimeConfig): {
  runtime: Runtime;
  sdkHarness: FakeDeepSeekHarness;
} {
  const created: { harness?: FakeDeepSeekHarness } = {};
  const runtime = createRuntimeWithHarness(
    config,
    createSdkHarness(config, (options) => {
      const harness = new FakeDeepSeekHarness(options);
      created.harness = harness;
      return harness;
    }),
  );
  if (created.harness === undefined) {
    throw new Error("SDK harness was not created");
  }
  return { runtime, sdkHarness: created.harness };
}

describe("DeepSeek Harness SDK adapter", () => {
  it("converts assistant notifications, results, and session identity to Runtime types", async () => {
    const { runtime, sdkHarness } = makeRuntime({
      model: "test-model",
      provider: "berkshire-openai",
      apiKeyEnv: "RUNTIME_TEST_API_KEY",
      patches: [managedPatchPath],
      dshBin: "dsh-test-bin",
      cwd: "/tmp/runtime-cwd",
      profile: "test-profile",
      dshHome: "/tmp/dsh-home",
      requestTimeoutMs: 1000,
      initializeTimeoutMs: 2000,
      shutdownTimeoutMs: 3000,
    });
    const session = runtime.session();
    const events: RuntimeEvent[] = [];

    const result = await session.run("hello", { onEvent: (event) => events.push(event) });

    expect(result).toEqual({
      sessionId: "sdk-session-1",
      finalResponse: "reply:hello",
      finishReason: "stop",
    });
    expect(session.id).toBe("sdk-session-1");
    expect(events.map((event) => event.type)).toEqual(["started", "output", "completed"]);
    expect(events.filter((event) => event.type === "output")).toEqual([
      { type: "output", sessionId: "sdk-session-1", text: "reply:hello" },
    ]);
    expect(sdkHarness.options).toMatchObject({
      model: "test-model",
      provider: "berkshire-openai",
      patches: [managedPatchPath],
      dshBin: "dsh-test-bin",
      cwd: "/tmp/runtime-cwd",
      profile: "test-profile",
      dshHome: "/tmp/dsh-home",
      requestTimeoutMs: 1000,
      initializeTimeoutMs: 2000,
      shutdownTimeoutMs: 3000,
    });
    await runtime.close();
  });

  it("uses the managed provider patch and keeps it after close", async () => {
    const { runtime, sdkHarness } = makeRuntime({
      model: "test-model",
      provider: "berkshire-openai",
      apiKeyEnv: "OPENAI_API_KEY",
      patches: [managedPatchPath],
    });
    const patchPath = sdkHarness.options.patches?.[0];
    if (patchPath === undefined) {
      throw new Error("Managed provider patch was not passed to the SDK");
    }
    const patch = readFileSync(patchPath, "utf8");

    expect(patchPath).toBe(managedPatchPath);
    expect(patch).toContain("apiKeyEnv: OPENAI_API_KEY");
    expect(patch).not.toContain("do-not-write-this-key");
    expect(existsSync(patchPath)).toBe(true);
    await Promise.all([runtime.close(), runtime.close()]);
    expect(sdkHarness.closeCalls).toBe(1);
    expect(existsSync(patchPath)).toBe(true);
  });

  it.each([
    [new RequestTimeoutError("request expired"), "timeout"],
    [new SdkProtocolError("bad response"), "protocol"],
    [new TransportClosedError("process exited"), "transport"],
    [new Error("model request failed"), "execution"],
  ] as const)("maps %s to Runtime error code %s", async (error, code) => {
    const { runtime, sdkHarness } = makeRuntime({ model: "test-model" });
    const session = runtime.session();
    sdkHarness.sessionImplementation.failWith = error;

    await expect(session.run("hello")).rejects.toMatchObject({
      name: "RuntimeError",
      code,
    });
    await runtime.close();
  });

  it("maps SDK startup failures to Runtime initialization errors", async () => {
    const { runtime, sdkHarness } = makeRuntime({ model: "test-model" });
    sdkHarness.startFailure = new Error("SDK handshake failed");
    const session = runtime.session();

    await expect(runtime.start()).rejects.toMatchObject({
      name: "RuntimeError",
      code: "initialization",
    });
    await expect(session.run("hello")).rejects.toMatchObject({
      name: "RuntimeError",
      code: "initialization",
    });
    await runtime.close();
  });

  it("redacts the configured API key from SDK errors", async () => {
    const variableName = "RUNTIME_TEST_API_KEY";
    const previousValue = process.env[variableName];
    process.env[variableName] = "do-not-write-this-key";
    try {
      const { runtime, sdkHarness } = makeRuntime({
        model: "test-model",
        apiKeyEnv: variableName,
      });
      const session = runtime.session();
      sdkHarness.sessionImplementation.failWith = new Error(
        "provider failed with do-not-write-this-key",
      );

      await expect(session.run("hello")).rejects.toThrow("provider failed with [redacted]");
      await runtime.close();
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
      const { runtime, sdkHarness } = makeRuntime({
        model: "test-model",
        apiKeyEnv: variableName,
      });
      const session = runtime.session();
      sdkHarness.sessionImplementation.finishReason = "error";

      await expect(session.run("do-not-write-this-key")).rejects.toThrow("reply:[redacted]");
      await runtime.close();
    } finally {
      if (previousValue === undefined) {
        delete process.env[variableName];
      } else {
        process.env[variableName] = previousValue;
      }
    }
  });

  it("rejects an SDK native error result with a Runtime execution error", async () => {
    const { runtime, sdkHarness } = makeRuntime({ model: "test-model" });
    const session = runtime.session();
    sdkHarness.sessionImplementation.finishReason = "error";

    await expect(session.run("hello")).rejects.toMatchObject({
      name: "RuntimeError",
      code: "execution",
      message: "reply:hello",
    });
    await runtime.close();
  });

  it("refuses a resumed Session when the SDK returns another identity", async () => {
    const { runtime, sdkHarness } = makeRuntime({ model: "test-model" });
    sdkHarness.resumeSession = async () => new FakeDeepSeekSession("other-session");

    await expect(runtime.resumeSession("requested-session")).rejects.toMatchObject({
      name: "RuntimeError",
      code: "protocol",
    });
    await runtime.close();
  });

  it("uses the official SDK when no fake Harness seam is supplied", async () => {
    const runtime = createRuntime({ model: "test-model" });

    await expect(runtime.close()).resolves.toBeUndefined();
  });
});
