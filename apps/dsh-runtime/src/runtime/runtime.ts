/**
 * Runtime 的默认实现：把 SDK Harness 适配成 dsh-runtime 的公开契约。
 *
 * 这一层只负责四件事：
 * 1. 校验并收窄调用方传入的配置；
 * 2. 把 Harness Session 包装成 RuntimeSession，统一事件、结果与错误；
 * 3. 维护 Runtime 的生命周期（start / session / resumeSession / close）；
 * 4. 跟踪进行中的异步操作，保证 close 时先等在途操作结束，再关闭 Harness。
 *
 * 本文件不感知 HTTP、数据库和 Berkshire 业务；SDK 细节经 ../sdk 适配层隔离，对外契约来自 shared/contract。
 */
import * as z from "zod";
import { toRuntimeError } from "../sdk/errors.ts";
import { createSdkHarness, type Harness, type HarnessSession } from "../sdk/harness.ts";
import { assistantText } from "../sdk/notification.ts";
import {
  RuntimeError,
  type Runtime,
  type RuntimeConfig,
  type RuntimeRunOptions,
  type RuntimeRunResult,
  type RuntimeSession,
  type RuntimeSessionId,
} from "../shared/contract.ts";

/**
 * 运行时配置的校验规则（字段含义见 shared/contract.ts 的 RuntimeConfig）。
 * 外部输入只在这里收窄一次，之后内部流程都信任校验后的 RuntimeConfig。
 */
const runtimeConfigSchema = z.strictObject({
  // 模型名不能为空白，否则问题会拖到真正发起请求时才暴露。
  model: z.string().refine((model) => model.trim().length > 0),
  provider: z.string().min(1).optional(),
  // 只接收环境变量名，不接收凭据本身，便于错误信息脱敏。
  apiKeyEnv: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z\d_]*$/)
    .optional(),
  // 省略 patches 表示不应用额外 patch；显式空数组没有独立语义，因此拒绝。
  patches: z.array(z.string().min(1)).min(1).optional(),
  profile: z.string().min(1).optional(),
  dshHome: z.string().min(1).optional(),
  dshBin: z.string().min(1).optional(),
  cwd: z.string().min(1).optional(),
  // 超时必须为正整数毫秒：0、负数或小数都构不成有效超时。
  requestTimeoutMs: z.number().int().positive().optional(),
  initializeTimeoutMs: z.number().int().positive().optional(),
  shutdownTimeoutMs: z.number().int().positive().optional(),
});

/** 校验配置并返回收窄后的结果；失败时包装为 initialization 错误并保留原始 ZodError。 */
function parseRuntimeConfig(config: RuntimeConfig): RuntimeConfig {
  const parsed = runtimeConfigSchema.safeParse(config);
  if (!parsed.success) {
    throw new RuntimeError("initialization", "Runtime config is invalid", {
      cause: parsed.error,
    });
  }
  return parsed.data;
}

/** 启动底层 Harness；启动异常交给 toRuntimeError 归一化（未知异常回退为 initialization）。 */
async function startHarness(harness: Harness, apiKeyEnv: string | undefined): Promise<void> {
  try {
    await harness.start();
  } catch (error) {
    throw toRuntimeError("initialization", error, apiKeyEnv);
  }
}

/**
 * RuntimeSession 的实现：包装一个 Harness Session。
 * 对外只暴露 id 与 run()，事件、结果和错误都在这一层完成归一化。
 */
class RuntimeSessionImplementation implements RuntimeSession {
  readonly id: RuntimeSessionId;
  private readonly harness: Harness;
  private readonly harnessSession: HarnessSession;
  private readonly runtime: RuntimeImplementation;
  /** 凭据所在的环境变量名（不是凭据本身），用于错误信息脱敏。 */
  private readonly apiKeyEnv: string | undefined;

  constructor(
    harnessSession: HarnessSession,
    harness: Harness,
    runtime: RuntimeImplementation,
    apiKeyEnv: string | undefined,
  ) {
    this.id = harnessSession.id;
    this.harnessSession = harnessSession;
    this.harness = harness;
    this.runtime = runtime;
    this.apiKeyEnv = apiKeyEnv;
  }

  /**
   * 执行一轮输入。
   *
   * 操作真正开始后，成功时事件顺序为 started →（若干 output）→ completed；
   * 失败时以 failed 事件收尾，并抛出归一化后的 RuntimeError，不把 SDK 原始错误对象直接抛给调用方。
   * 若 Runtime 已关闭，或操作在 started 发出前就因 close() 被拒绝，则不会发出任何事件，
   * 直接以 code 为 closed 的 RuntimeError 拒绝；onEvent 回调自身抛错不在上述保证内。
   */
  async run(input: string, options?: RuntimeRunOptions): Promise<RuntimeRunResult> {
    const emit = options?.onEvent;
    // 交给 Runtime 跟踪本次操作：close() 会等待它结束，避免子进程在执行途中被回收。
    return this.runtime.runSessionOperation(async () => {
      emit?.({ type: "started", sessionId: this.id });

      try {
        // 每轮执行前都确保 Harness 已启动；启动失败由 startHarness 归一化。
        await startHarness(this.harness, this.apiKeyEnv);

        const harnessResult = await this.harnessSession.run(input, {
          // 只把 assistant 的文本消息转换为 output 事件，其余通知直接忽略。
          onNotification: (notification) => {
            const text = assistantText(notification);
            if (text !== undefined) {
              emit?.({ type: "output", sessionId: this.id, text });
            }
          },
        });
        // 防御 Harness 返回错位的会话 id，否则会把其他会话的结果当成当前会话的完成结果返回并发出 completed 事件。
        if (harnessResult.sessionId !== this.id) {
          throw new RuntimeError("protocol", "Harness returned a different session id");
        }
        // Harness 以 finishReason === "error" 表示失败时，对上层表现为执行异常。
        if (harnessResult.finishReason === "error") {
          throw new RuntimeError(
            "execution",
            harnessResult.finalResponse || "Harness rejected the operation",
          );
        }

        const result: RuntimeRunResult = {
          sessionId: this.id,
          finalResponse: harnessResult.finalResponse,
          finishReason: harnessResult.finishReason,
        };
        emit?.({ type: "completed", sessionId: this.id, result });
        return result;
      } catch (error) {
        // 统一归一化并脱敏：RuntimeError 保留原 code；已知 SDK 错误映射为 timeout/protocol/transport；其余未知错误回退为 execution。
        const runtimeError = toRuntimeError("execution", error, this.apiKeyEnv);
        emit?.({ type: "failed", sessionId: this.id, error: runtimeError });
        throw runtimeError;
      }
    });
  }
}

/**
 * Runtime 的实现：管理 Harness 适配器、会话表与关闭生命周期。
 */
class RuntimeImplementation implements Runtime {
  /** 是否仍接受新操作；close() 一旦调用即置为 false，后续操作统一报 closed。 */
  private open = true;
  /** 缓存关闭 Promise，使 close() 幂等：并发或重复调用共享同一次关闭过程。 */
  private closePromise: Promise<void> | undefined;
  /** 已提交但尚未结束的异步操作（start / run / resumeSession），close() 需要等待它们。 */
  private readonly activeOperations = new Set<Promise<unknown>>();
  /** 本 Runtime 内已打开的会话，按会话 id 索引，恢复时优先复用。 */
  private readonly openSessions = new Map<string, RuntimeSessionImplementation>();
  /** 正在恢复中的会话；并发恢复同一会话时共享这里的恢复 Promise，避免重复向 Harness 发起 resume。 */
  private readonly pendingResumes = new Map<string, Promise<RuntimeSessionImplementation>>();
  private readonly harness: Harness;
  /** 凭据所在的环境变量名（不是凭据本身），用于错误信息脱敏。 */
  private readonly apiKeyEnv: string | undefined;

  constructor(harness: Harness, apiKeyEnv: string | undefined) {
    this.harness = harness;
    this.apiKeyEnv = apiKeyEnv;
  }

  /** 确保底层 Harness 已启动；作为受跟踪操作执行，close() 会等待启动完成。 */
  async start(): Promise<void> {
    await this.runSessionOperation(() => startHarness(this.harness, this.apiKeyEnv));
  }

  /**
   * 同步创建（或取得）一个 Harness 会话，并纳入 Runtime 的会话表。
   * 这是同步接口，因此打开状态检查与 Harness 调用都直接在此完成。
   */
  session(sessionId?: RuntimeSessionId): RuntimeSession {
    this.ensureOpen();
    try {
      return this.trackSession(this.harness.session(sessionId));
    } catch (error) {
      throw toRuntimeError("initialization", error, this.apiKeyEnv);
    }
  }

  /**
   * 恢复一个持久化会话。
   * 本 Runtime 内已打开或正在恢复的会话会被复用；只有该会话未打开且没有进行中的恢复时，
   * 才调用 Harness resume；恢复失败不缓存，下一次调用会重新发起。
   */
  async resumeSession(id: RuntimeSessionId): Promise<RuntimeSession> {
    try {
      return await this.runSessionOperation(() => this.reuseOrResume(id));
    } catch (error) {
      throw toRuntimeError("initialization", error, this.apiKeyEnv);
    }
  }

  /**
   * 关闭 Runtime，顺序固定：
   * 1. 立即停止接受新操作（open 置为 false）；
   * 2. 等待快照中的所有在途操作落定（成功、失败或因关闭被拒绝）；
   * 3. 最后关闭 Harness 及其子进程。
   * 重复调用返回同一个 Promise，保证 Harness 只关闭一次。
   */
  close(): Promise<void> {
    if (this.closePromise !== undefined) {
      return this.closePromise;
    }

    this.open = false;
    // 先拍下当前在途操作的快照。此后新提交的操作会在入口的 ensureOpen() 被拒绝；
    // 快照中尚未开始的排队操作会在微任务内执行前的第二次检查处被拒绝，
    // 因此不会有新操作再进入 activeOperations 或启动新的 Harness 调用。
    const inFlight = [...this.activeOperations];
    this.closePromise = this.closeHarness(inFlight);
    return this.closePromise;
  }

  /** 等所有在途操作落定后再关闭 Harness，避免执行中的子进程请求被中途切断。 */
  private async closeHarness(inFlight: readonly Promise<unknown>[]): Promise<void> {
    await Promise.allSettled(inFlight);
    try {
      await this.harness.close();
    } catch (error) {
      throw toRuntimeError("transport", error, this.apiKeyEnv);
    }
  }

  /** 关闭后拒绝新操作，统一抛出 code 为 closed 的 RuntimeError。 */
  private ensureOpen(): void {
    if (!this.open) {
      throw new RuntimeError("closed", "Runtime is closed");
    }
  }

  /**
   * 复用或恢复会话，是 resumeSession 的核心编排：
   * - 已打开的会话直接复用；
   * - 正在恢复中的会话共享 pendingResumes 里的同一个恢复 Promise，避免并发重复 resume；
   * - 否则发起一次 resume，并在结束（无论成败）后清理 pendingResumes，
   *   使失败后的重试能够重新发起。
   */
  private reuseOrResume(id: RuntimeSessionId): Promise<RuntimeSessionImplementation> {
    const existingSession = this.openSessions.get(id);
    if (existingSession !== undefined) {
      return Promise.resolve(existingSession);
    }

    const pending = this.pendingResumes.get(id);
    if (pending !== undefined) {
      return pending;
    }

    const resume = this.resumeSessionId(id).finally(() => {
      this.pendingResumes.delete(id);
    });
    this.pendingResumes.set(id, resume);
    return resume;
  }

  /** 真正向 Harness 发起 resume，并校验返回的会话 id 与请求一致。 */
  private async resumeSessionId(id: RuntimeSessionId): Promise<RuntimeSessionImplementation> {
    const harnessSession = await this.harness.resumeSession(id);
    if (harnessSession.id !== id) {
      throw new RuntimeError("protocol", "Harness resumed a different session id");
    }
    return this.trackSession(harnessSession);
  }

  /** 包装 Harness Session 并登记到 openSessions；拒绝 id 为空白的会话。 */
  private trackSession(harnessSession: HarnessSession): RuntimeSessionImplementation {
    if (harnessSession.id.trim().length === 0) {
      throw new RuntimeError("protocol", "Harness returned an empty session id");
    }
    const session = new RuntimeSessionImplementation(
      harnessSession,
      this.harness,
      this,
      this.apiKeyEnv,
    );
    this.openSessions.set(harnessSession.id, session);
    return session;
  }

  /**
   * 所有对外异步操作（run / start / resumeSession）的统一入口：
   * - 先做一次 open 检查，让已关闭的 Runtime 立即失败；
   * - 用一次微任务把真正执行推迟到同步登记之后：先完成 activeOperations.add，保证调用方立即拿到 Promise，
   *   并让 started 回调里触发的 close() 也能等待本次操作；同时使执行前的第二次 open 检查能拒绝 close 前排队的操作；
   * - 把 Promise 记入 activeOperations，结束时移除，供 close() 等待。
   */
  runSessionOperation<T>(operation: () => Promise<T>): Promise<T> {
    this.ensureOpen();
    const pending = Promise.resolve().then(() => {
      // 真正执行前再检查一次：期间若发生 close()，该操作不再启动。
      this.ensureOpen();
      return operation();
    });
    // 无论成功还是失败，都要把本次操作从 activeOperations 中移除；
    // 否则已结束的 Promise 会持续累积，集合也不再反映真正的在途操作。
    // finally 回调在微任务中执行，届时 tracked 已完成赋值且已加入 activeOperations，这里的自引用是安全的。
    const tracked = pending.finally(() => {
      this.activeOperations.delete(tracked);
    });
    this.activeOperations.add(tracked);
    return tracked;
  }
}

/**
 * 创建默认 Runtime：校验配置后装配真实的 SDK Harness。
 * 配置校验失败固定为 initialization；装配阶段的异常交给 toRuntimeError 归一化（未知异常回退为 initialization）。
 */
export function createRuntime(config: RuntimeConfig): Runtime {
  const parsedConfig = parseRuntimeConfig(config);
  try {
    return new RuntimeImplementation(createSdkHarness(parsedConfig), parsedConfig.apiKeyEnv);
  } catch (error) {
    throw toRuntimeError("initialization", error, parsedConfig.apiKeyEnv);
  }
}

/**
 * 使用调用方注入的 Harness 创建 Runtime。
 * 供单元测试或自定义底层实现使用；配置校验规则与 createRuntime 一致。
 */
export function createRuntimeWithHarness(config: RuntimeConfig, harness: Harness): Runtime {
  const parsedConfig = parseRuntimeConfig(config);
  return new RuntimeImplementation(harness, parsedConfig.apiKeyEnv);
}
