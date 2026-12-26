import { describe, expect, it } from "vitest";
import {
  createRuntime,
  createRuntimeSessionId,
  RuntimeError,
  type RuntimeHarness,
  type RuntimeHarnessEventHandler,
  type RuntimeHarnessSession,
  type RuntimeInput,
  type RuntimeSessionId,
} from "./index.js";

class FakeHarness implements RuntimeHarness {
  readonly id = createRuntimeSessionId("fake-session-1");
  closeCalls = 0;
  failExecution = false;
  private closeGate: Promise<void> | undefined;
  private releaseCloseGate: (() => void) | undefined;

  async createSession(): Promise<RuntimeHarnessSession> {
    return this.createSessionImplementation();
  }

  async resumeSession(id: RuntimeSessionId): Promise<RuntimeHarnessSession> {
    if (id.value !== this.id.value) {
      throw new Error("Unknown session");
    }
    return this.createSessionImplementation();
  }

  async close(): Promise<void> {
    this.closeCalls += 1;
    await this.closeGate;
  }

  holdClose(): void {
    this.closeGate = new Promise((resolve) => {
      this.releaseCloseGate = resolve;
    });
  }

  releaseClose(): void {
    this.releaseCloseGate?.();
  }

  private createSessionImplementation(): RuntimeHarnessSession {
    return {
      id: this.id,
      execute: async (
        input: RuntimeInput,
        options?: { readonly onEvent?: RuntimeHarnessEventHandler },
      ) => {
        if (this.failExecution) {
          throw new Error(`failed: ${input.text}`);
        }
        options?.onEvent?.({ type: "output", text: `processed: ${input.text}` });
        return { output: `processed: ${input.text}` };
      },
    };
  }
}

function makeRuntime(harness: FakeHarness): ReturnType<typeof createRuntime> {
  return createRuntime({ model: "fake-model" }, harness);
}

describe("Runtime 执行骨架", () => {
  it("通过注入的 Harness 执行输入并传递标准化事件", async () => {
    const harness = new FakeHarness();
    const runtime = makeRuntime(harness);
    const createdSession = await runtime.createSession();
    const session = await runtime.resumeSession(createdSession.id);
    const events: string[] = [];

    const result = await session.execute(
      { text: "你好" },
      { onEvent: (event) => events.push(event.type) },
    );

    expect(result).toEqual({
      sessionId: createRuntimeSessionId("fake-session-1"),
      output: "processed: 你好",
    });
    expect(events).toEqual(["started", "output", "completed"]);
  });

  it("rejects an invalid model configuration with an initialization error", () => {
    expect(() => createRuntime({ model: "   " }, new FakeHarness())).toThrow(
      expect.objectContaining({ code: "initialization" }),
    );
  });

  it("把 Harness 执行失败转换为 RuntimeError 并发送失败事件", async () => {
    const harness = new FakeHarness();
    harness.failExecution = true;
    const runtime = makeRuntime(harness);
    const session = await runtime.createSession();
    const errors: RuntimeError[] = [];

    await expect(
      session.execute(
        { text: "失败输入" },
        {
          onEvent: (event) => {
            if (event.type === "failed") {
              errors.push(event.error);
            }
          },
        },
      ),
    ).rejects.toMatchObject({ code: "execution", message: "failed: 失败输入" });
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe("execution");
  });

  it("在 Harness 执行前拒绝不符合 Runtime 输入契约的数据", async () => {
    const runtime = makeRuntime(new FakeHarness());
    const session = await runtime.createSession();

    await expect(session.execute({ text: 42 } as unknown as RuntimeInput)).rejects.toMatchObject({
      code: "protocol",
    });
  });

  it("并发关闭 Runtime 时等待同一次 Harness 关闭并拒绝后续 Session 操作", async () => {
    const harness = new FakeHarness();
    harness.holdClose();
    const runtime = makeRuntime(harness);
    const session = await runtime.createSession();

    let repeatedCloseFinished = false;
    const firstClose = runtime.close();
    const repeatedClose = runtime.close().then(() => {
      repeatedCloseFinished = true;
    });

    await Promise.resolve();
    const closeCallsBeforeRelease = harness.closeCalls;
    const repeatedCloseFinishedBeforeRelease = repeatedCloseFinished;
    harness.releaseClose();
    await Promise.all([firstClose, repeatedClose]);

    expect(closeCallsBeforeRelease).toBe(1);
    expect(repeatedCloseFinishedBeforeRelease).toBe(false);
    expect(repeatedCloseFinished).toBe(true);
    await expect(runtime.createSession()).rejects.toMatchObject({ code: "closed" });
    await expect(session.execute({ text: "关闭后" })).rejects.toMatchObject({ code: "closed" });
  });
});
