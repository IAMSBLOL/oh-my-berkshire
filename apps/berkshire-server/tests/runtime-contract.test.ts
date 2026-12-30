import { describe, expect, it } from "vitest";
import type { Runtime, RuntimeEvent, RuntimeSession } from "dsh-runtime";

class FakeRuntime implements Runtime {
  private readonly fakeSession: RuntimeSession = {
    id: "runtime-session-1",
    run: async (input: string, options) => {
      const result = {
        sessionId: this.fakeSession.id,
        finalResponse: `echo: ${input}`,
        finishReason: "stop",
      };

      options?.onEvent?.({
        type: "started",
        sessionId: this.fakeSession.id,
      });
      options?.onEvent?.({
        type: "output",
        sessionId: this.fakeSession.id,
        text: result.finalResponse,
      });
      options?.onEvent?.({
        type: "completed",
        sessionId: this.fakeSession.id,
        result,
      });

      return result;
    },
  };

  async start(): Promise<void> {}

  session(): RuntimeSession {
    return this.fakeSession;
  }

  async resumeSession(): Promise<RuntimeSession> {
    return this.fakeSession;
  }

  async close(): Promise<void> {}
}

describe("Runtime 公开契约", () => {
  it("支持启动 Runtime、获取 Session、执行输入、接收事件并关闭 Runtime", async () => {
    const runtime: Runtime = new FakeRuntime();
    await runtime.start();
    const session = runtime.session();
    const events: RuntimeEvent[] = [];

    const result = await session.run("你好", { onEvent: (event) => events.push(event) });

    expect(result).toEqual({
      sessionId: "runtime-session-1",
      finalResponse: "echo: 你好",
      finishReason: "stop",
    });
    expect(events.map((event) => event.type)).toEqual(["started", "output", "completed"]);
    await expect(runtime.resumeSession(session.id)).resolves.toBe(session);
    await expect(runtime.close()).resolves.toBeUndefined();
  });
});
