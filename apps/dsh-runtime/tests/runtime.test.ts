import { describe, expect, it } from "vitest";
import { RuntimeError } from "../src/index.ts";
import { createRuntimeWithHarness } from "../src/runtime/runtime.ts";
import type { Harness, HarnessSession } from "../src/sdk/harness.ts";

class FakeHarness implements Harness {
  readonly id = "fake-session-1";
  closeCalls = 0;
  failExecution = false;
  private closeGate: Promise<void> | undefined;
  private releaseCloseGate: (() => void) | undefined;

  async start(): Promise<void> {}

  session(): HarnessSession {
    return this.makeSession();
  }

  async resumeSession(id: string): Promise<HarnessSession> {
    if (id !== this.id) {
      throw new Error("Unknown session");
    }
    return this.makeSession();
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

  private makeSession(): HarnessSession {
    return {
      id: this.id,
      run: async (input, options) => {
        if (this.failExecution) {
          throw new Error(`failed: ${input}`);
        }
        options?.onNotification?.({
          method: "session.event",
          params: {
            event: {
              type: "assistant/message",
              data: { message: { content: [{ type: "text", text: `processed: ${input}` }] } },
            },
          },
        });
        return {
          sessionId: this.id,
          finalResponse: `processed: ${input}`,
          finishReason: "stop",
        };
      },
    };
  }
}

class DelayedExecutionHarness implements Harness {
  closeCalls = 0;
  private resolveExecution: (() => void) | undefined;

  async start(): Promise<void> {}

  session(): HarnessSession {
    return this.makeSession();
  }

  async resumeSession(id: string): Promise<HarnessSession> {
    if (id !== "delayed-session") {
      throw new Error("Unknown session");
    }
    return this.makeSession();
  }

  async close(): Promise<void> {
    this.closeCalls += 1;
  }

  releaseExecution(): void {
    this.resolveExecution?.();
  }

  private makeSession(): HarnessSession {
    return {
      id: "delayed-session",
      run: async () => {
        await new Promise<void>((resolve) => {
          this.resolveExecution = resolve;
        });
        return {
          sessionId: "delayed-session",
          finalResponse: "finished",
          finishReason: "stop",
        };
      },
    };
  }
}

describe("Runtime 执行骨架", () => {
  it("通过注入的 Harness 执行输入并传递标准化事件", async () => {
    const harness = new FakeHarness();
    const runtime = createRuntimeWithHarness({ model: "fake-model" }, harness);
    const session = runtime.session();
    const resumed = await runtime.resumeSession(session.id);
    const events: string[] = [];

    const result = await session.run("你好", {
      onEvent: (event) => events.push(event.type),
    });

    expect(resumed).toBe(session);
    expect(result).toEqual({
      sessionId: "fake-session-1",
      finalResponse: "processed: 你好",
      finishReason: "stop",
    });
    expect(events).toEqual(["started", "output", "completed"]);
  });

  it("rejects an invalid model configuration with an initialization error", () => {
    expect(() => createRuntimeWithHarness({ model: "   " }, new FakeHarness())).toThrow(
      expect.objectContaining({ code: "initialization" }),
    );
  });

  it("把 Harness 执行失败转换为 RuntimeError 并发送失败事件", async () => {
    const harness = new FakeHarness();
    harness.failExecution = true;
    const runtime = createRuntimeWithHarness({ model: "fake-model" }, harness);
    const session = runtime.session();
    const errors: RuntimeError[] = [];

    await expect(
      session.run("失败输入", {
        onEvent: (event) => {
          if (event.type === "failed") {
            errors.push(event.error);
          }
        },
      }),
    ).rejects.toMatchObject({ code: "execution", message: "failed: 失败输入" });
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe("execution");
  });

  it("并发关闭 Runtime 时等待同一次 Harness 关闭并拒绝后续 Session 操作", async () => {
    const harness = new FakeHarness();
    harness.holdClose();
    const runtime = createRuntimeWithHarness({ model: "fake-model" }, harness);
    const session = runtime.session();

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
    expect(() => runtime.session()).toThrow(expect.objectContaining({ code: "closed" }));
    await expect(session.run("关闭后")).rejects.toMatchObject({ code: "closed" });
  });

  it("关闭期间等待已开始的输入执行结束", async () => {
    const harness = new DelayedExecutionHarness();
    const runtime = createRuntimeWithHarness({ model: "fake-model" }, harness);
    const session = runtime.session();
    const executionStarted = Promise.withResolvers<void>();
    let closeFinished = false;
    let closing: Promise<void> | undefined;
    const execution = session.run("继续完成", {
      onEvent: (event) => {
        if (event.type === "started") {
          closing = runtime.close().then(() => {
            closeFinished = true;
          });
          executionStarted.resolve();
        }
      },
    });
    await executionStarted.promise;
    if (closing === undefined) {
      throw new Error("Runtime close did not start from the execution event");
    }
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(closeFinished).toBe(false);
    expect(harness.closeCalls).toBe(0);
    harness.releaseExecution();
    await expect(execution).resolves.toMatchObject({ finalResponse: "finished" });
    await closing;
    expect(harness.closeCalls).toBe(1);
    expect(closeFinished).toBe(true);
  });
});
