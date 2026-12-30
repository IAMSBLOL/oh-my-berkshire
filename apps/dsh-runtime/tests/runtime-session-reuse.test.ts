import { describe, expect, it } from "vitest";
import { createRuntimeWithHarness } from "../src/runtime/runtime.ts";
import type { Harness, HarnessSession } from "../src/sdk/harness.ts";

class LifecycleHarness implements Harness {
  readonly persistedSessions: Set<string>;
  readonly openSessions = new Map<string, HarnessSession>();
  readonly resumeStarted = Promise.withResolvers<void>();
  resumeCalls = 0;
  failNextResume = false;
  private readonly openingIds = new Set<string>();
  private nextSessionNumber = 1;
  private resumeGate: Promise<void> = Promise.resolve();
  private releaseResumeGate: (() => void) | undefined;

  constructor(persistedSessions = new Set<string>()) {
    this.persistedSessions = persistedSessions;
  }

  async start(): Promise<void> {}

  session(): HarnessSession {
    const id = `session-${this.nextSessionNumber}`;
    this.nextSessionNumber += 1;
    this.persistedSessions.add(id);
    return this.openSession(id);
  }

  async resumeSession(id: string): Promise<HarnessSession> {
    this.resumeCalls += 1;
    this.resumeStarted.resolve();
    if (this.failNextResume) {
      this.failNextResume = false;
      throw new Error("resume failed");
    }
    if (this.openSessions.has(id) || this.openingIds.has(id)) {
      throw new Error(`SDK session is already open or opening: ${id}`);
    }

    this.openingIds.add(id);
    try {
      await this.resumeGate;
      if (!this.persistedSessions.has(id)) {
        throw new Error("Unknown persisted session");
      }
      return this.openSession(id);
    } finally {
      this.openingIds.delete(id);
    }
  }

  async close(): Promise<void> {
    this.openSessions.clear();
    this.openingIds.clear();
  }

  holdResume(): void {
    this.resumeGate = new Promise<void>((resolve) => {
      this.releaseResumeGate = resolve;
    });
  }

  releaseResume(): void {
    this.releaseResumeGate?.();
  }

  private openSession(id: string): HarnessSession {
    const session: HarnessSession = {
      id,
      run: async (input) => ({
        sessionId: id,
        finalResponse: `processed: ${input}`,
        finishReason: "stop",
      }),
    };
    this.openSessions.set(id, session);
    return session;
  }
}

function makeRuntime(harness: LifecycleHarness) {
  return createRuntimeWithHarness({ model: "fake-model" }, harness);
}

describe("Runtime 会话复用", () => {
  it("同一 Runtime 内恢复已打开会话时复用而不重复 resume", async () => {
    const harness = new LifecycleHarness();
    const runtime = makeRuntime(harness);
    const created = runtime.session();

    const resumed = await runtime.resumeSession(created.id);

    expect(harness.resumeCalls).toBe(0);
    await expect(resumed.run("第一轮")).resolves.toEqual({
      sessionId: created.id,
      finalResponse: "processed: 第一轮",
      finishReason: "stop",
    });
    await expect(created.run("第二轮")).resolves.toEqual({
      sessionId: created.id,
      finalResponse: "processed: 第二轮",
      finishReason: "stop",
    });
  });

  it("Runtime 重启后首次恢复持久化会话时仍调用 Harness resume", async () => {
    const harness = new LifecycleHarness();
    const runtime = makeRuntime(harness);
    const created = runtime.session();
    await runtime.close();

    const restartedHarness = new LifecycleHarness(harness.persistedSessions);
    const restartedRuntime = makeRuntime(restartedHarness);
    const resumed = await restartedRuntime.resumeSession(created.id);

    expect(restartedHarness.resumeCalls).toBe(1);
    await expect(resumed.run("重启后")).resolves.toMatchObject({
      finalResponse: "processed: 重启后",
    });
  });

  it("并发恢复同一会话时只向 Harness 发起一次 resume", async () => {
    const harness = new LifecycleHarness(new Set(["session-persisted"]));
    harness.holdResume();
    const runtime = makeRuntime(harness);
    const first = runtime.resumeSession("session-persisted");
    const second = runtime.resumeSession("session-persisted");
    await harness.resumeStarted.promise;
    harness.releaseResume();

    const [firstSession, secondSession] = await Promise.all([first, second]);
    expect(harness.resumeCalls).toBe(1);
    await expect(firstSession.run("并发一")).resolves.toMatchObject({
      finalResponse: "processed: 并发一",
    });
    await expect(secondSession.run("并发二")).resolves.toMatchObject({
      finalResponse: "processed: 并发二",
    });
  });

  it("恢复失败不会缓存失败结果，后续重试可以成功", async () => {
    const harness = new LifecycleHarness(new Set(["session-persisted"]));
    harness.failNextResume = true;
    const runtime = makeRuntime(harness);

    await expect(runtime.resumeSession("session-persisted")).rejects.toMatchObject({
      code: "initialization",
    });
    const resumed = await runtime.resumeSession("session-persisted");

    expect(harness.resumeCalls).toBe(2);
    await expect(resumed.run("重试后")).resolves.toMatchObject({
      finalResponse: "processed: 重试后",
    });
  });

  it("Runtime 关闭后恢复已缓存会话仍返回 closed 错误", async () => {
    const harness = new LifecycleHarness();
    const runtime = makeRuntime(harness);
    const created = runtime.session();
    await runtime.close();

    await expect(runtime.resumeSession(created.id)).rejects.toMatchObject({ code: "closed" });
    expect(harness.resumeCalls).toBe(0);
  });
});
