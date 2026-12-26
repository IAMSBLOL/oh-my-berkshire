import { describe, expect, it } from "vitest";
import {
  createRuntimeSessionId,
  type Runtime,
  type RuntimeEvent,
  type RuntimeInput,
  type RuntimeResult,
  type RuntimeSession,
} from "dsh-runtime";

class FakeRuntime implements Runtime {
  private readonly session: RuntimeSession = {
    id: createRuntimeSessionId("runtime-session-1"),
    execute: async (input: RuntimeInput, options): Promise<RuntimeResult> => {
      const result: RuntimeResult = {
        sessionId: this.session.id,
        output: `echo: ${input.text}`,
      };

      options?.onEvent?.({
        type: "started",
        sessionId: this.session.id,
      });
      options?.onEvent?.({
        type: "output",
        sessionId: this.session.id,
        text: result.output,
      });
      options?.onEvent?.({
        type: "completed",
        sessionId: this.session.id,
        result,
      });

      return result;
    },
  };

  async createSession(): Promise<RuntimeSession> {
    return this.session;
  }

  async resumeSession(): Promise<RuntimeSession> {
    return this.session;
  }

  async close(): Promise<void> {}
}

describe("Runtime 公开契约", () => {
  it("支持创建 Session、执行输入、接收事件并关闭 Runtime", async () => {
    const runtime: Runtime = new FakeRuntime();
    const session = await runtime.createSession();
    const events: RuntimeEvent[] = [];

    const result = await session.execute(
      { text: "你好" },
      { onEvent: (event) => events.push(event) },
    );

    expect(result).toEqual({
      sessionId: createRuntimeSessionId("runtime-session-1"),
      output: "echo: 你好",
    });
    expect(events.map((event) => event.type)).toEqual(["started", "output", "completed"]);
    await expect(runtime.resumeSession(session.id)).resolves.toBe(session);
    await expect(runtime.close()).resolves.toBeUndefined();
  });
});
