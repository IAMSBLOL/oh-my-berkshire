/**
 * Berkshire Server 的启动与关闭编排。
 *
 * 本模块负责创建 HTTP 应用并开始监听，以及先关闭 HTTP 服务、再并行关闭 Runtime 与执行存储；
 * 重复或并发关闭会共享同一次关闭流程，并把失败资源汇总为稳定的 `BerkshireServerShutdownError`。
 * 本模块不负责解析环境配置、构造 Runtime 或存储，也不负责监听退出信号与设置进程退出码
 * （这些由 `main.ts` 等调用方处理），更不包含具体 HTTP 路由与业务逻辑。
 */
import { serve } from "@hono/node-server";
import type { ServerConfig } from "../config/server-config.ts";
import { createBerkshireServerApp, type BerkshireServerDependencies } from "../http/app.ts";

/**
 * 启动 Berkshire Server 时需要的全部依赖与配置。
 * `runtime`、`store` 与可选的 `onRuntimeEvent` 继承自 HTTP 应用依赖，其中 Runtime 和存储还会在关闭阶段再次使用。
 */
export interface StartBerkshireServerOptions extends BerkshireServerDependencies {
  /** 已解析的 Server 配置；启动函数只从中读取监听端口，Runtime 相关字段在创建 Runtime 时已经消费。 */
  readonly config: ServerConfig;
}

/**
 * 关闭流程可能失败的资源标识：
 * `http_server` 表示 HTTP 服务，`runtime` 表示 Agent Runtime，`store` 表示执行存储。
 * 使用稳定字符串而不是底层错误，调用方可以按资源分类，同时避免把内部异常细节带进对外错误。
 */
export type BerkshireServerShutdownResource = "http_server" | "runtime" | "store";

/**
 * 至少一个服务资源关闭失败时抛出的错误。
 * 只记录资源标识而不保存底层异常的 cause 或消息，避免 Runtime 或数据库的内部错误细节经日志泄露；
 * `code` 固定为 `shutdown_failure`，`failedResources` 按关闭流程的收集顺序排列，便于调用方稳定判断。
 */
export class BerkshireServerShutdownError extends Error {
  /** 稳定的错误类别标识，上层应按它而不是按错误消息文本判断是否属于关闭失败。 */
  readonly code = "shutdown_failure" as const;
  /** 未能成功关闭的资源标识列表，由关闭流程按 `http_server`、`runtime`、`store` 的固定顺序收集。 */
  readonly failedResources: readonly BerkshireServerShutdownResource[];

  /**
   * 创建关闭失败错误。
   *
   * 错误的 `message` 使用固定文案，不拼接底层异常信息；构造函数不访问外部资源，也不会主动抛出业务错误。
   *
   * @param failedResources 未能成功关闭的资源标识；构造函数按传入内容原样保存，不做去重或排序。
   */
  constructor(failedResources: readonly BerkshireServerShutdownResource[]) {
    super("Berkshire Server shutdown failed");
    this.name = "BerkshireServerShutdownError";
    this.failedResources = failedResources;
  }
}

/**
 * 按关闭键缓存的关闭 Promise，用于保证同一服务（或未创建 HTTP 服务时的同一 Runtime）只关闭一次。
 * 成功和失败的结果都会被缓存，后续调用共享同一个 Promise；使用 WeakMap 是为了让不再被引用的服务或 Runtime
 * 能被垃圾回收，不会因为关闭记录而长期占用内存。
 */
const shutdowns = new WeakMap<object, Promise<void>>();

/**
 * 启动 Berkshire Server 的 HTTP 服务。
 *
 * 先用 Runtime、执行存储和可选事件回调创建 Hono 应用，再按 `config.port` 开始监听。
 * 本函数只负责启动，不等待监听结果也不负责关闭；调用方需要在启动抛错或进程退出时调用 `closeBerkshireServer`。
 *
 * @param options 启动所需的 Runtime、执行存储、可选事件回调与 Server 配置。
 * @returns `@hono/node-server` 返回的 HTTP 服务实例，可用于检查 `listening` 状态或传给关闭函数。
 * @throws 创建应用或调用 `serve` 时的同步异常会原样抛出，本函数不在此处清理已传入的 Runtime 与存储。
 */
export function startBerkshireServer(options: StartBerkshireServerOptions) {
  const app = createBerkshireServerApp(options);

  return serve({
    fetch: app.fetch,
    port: options.config.port,
  });
}

/**
 * 关闭 HTTP 服务并等待底层 `close` 回调完成。
 *
 * Node 的 `server.close` 使用回调风格；这里包装为 Promise，便于与其他资源的关闭流程统一等待。
 * 回调返回错误时以原始错误拒绝，由 `closeBerkshireServer` 归类为 `http_server` 失败。
 *
 * @param server 要关闭的 HTTP 服务实例。
 * @returns 关闭完成时兑现为 `undefined` 的 Promise；底层关闭出错时以该错误拒绝。
 */
function closeHttpServer(server: ReturnType<typeof serve>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error !== undefined) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

/**
 * 关闭 Berkshire Server 的各资源，重复或并发调用共享同一次关闭流程。
 *
 * 关闭顺序为：先关闭 HTTP 服务并等待完成（若已创建），阻止新请求进入并为在途请求留出收尾时间；
 * 即使 HTTP 关闭失败也会继续清理 Runtime 和存储。随后并行关闭 Runtime 与执行存储，二者互不依赖，
 * 并行可缩短关闭时间，并且任一方同步抛出或异步失败都不会阻止另一方被尝试关闭。
 *
 * 同一关闭键只执行一次：关闭键优先为已创建的 HTTP 服务，否则为 `dependencies.runtime`。
 * 因此 `server` 为 `undefined`（例如 HTTP 服务尚未创建就启动失败）时仍会清理 Runtime 与存储，并按 Runtime 身份去重。
 * 已成功或已失败的 Promise 都会被缓存，关闭失败后再次调用不会重试，而是得到同一个拒绝结果。
 *
 * @param server 已创建的 HTTP 服务；服务尚未创建时为 `undefined`，此时跳过 HTTP 关闭。
 * @param dependencies 提供要关闭的 Runtime 与执行存储；可选事件回调在关闭时不使用。
 * @returns 所有资源都成功关闭时兑现为 `undefined` 的 Promise。
 * @throws {BerkshireServerShutdownError} 任一资源关闭失败时以该错误拒绝；错误只包含按固定顺序收集的失败资源标识，
 * 不附带底层错误或 `cause`，底层关闭异常不会以原始形式抛给调用方。
 */
export function closeBerkshireServer(
  server: ReturnType<typeof serve> | undefined,
  dependencies: BerkshireServerDependencies,
): Promise<void> {
  // 关闭键优先使用 HTTP 服务实例；服务尚未创建时以 Runtime 代替，保证同一进程的清理流程仍能去重。
  const shutdownKey = server ?? dependencies.runtime;
  const previousShutdown = shutdowns.get(shutdownKey);
  // 已有进行中或已完成的关闭流程时直接复用同一个 Promise，避免重复关闭资源；已拒绝的结果也不会重试。
  if (previousShutdown !== undefined) return previousShutdown;

  const shutdown = (async () => {
    const failedResources: BerkshireServerShutdownResource[] = [];
    // 先关闭 HTTP 服务：停止接收新请求并等待现有连接收尾，之后再关闭它依赖的 Runtime 与存储。
    if (server !== undefined) {
      try {
        await closeHttpServer(server);
      } catch {
        // HTTP 关闭失败只记录资源标识并继续清理其余资源，避免因一个资源失败而泄漏另一个资源。
        failedResources.push("http_server");
      }
    }

    // 用 Promise.resolve().then 包住同步调用，把同步抛出也转成 rejected，确保一方失败时另一方仍会被调用；
    // allSettled 会等两方都落定后再汇总失败。
    const [runtimeClose, storeClose] = await Promise.allSettled([
      Promise.resolve().then(() => dependencies.runtime.close()),
      Promise.resolve().then(() => dependencies.store.close()),
    ]);
    if (runtimeClose.status === "rejected") failedResources.push("runtime");
    if (storeClose.status === "rejected") failedResources.push("store");

    // 等所有资源都尝试关闭后再统一报告，避免第一个失败中断后续清理；失败资源按上述固定顺序收集。
    if (failedResources.length > 0) {
      throw new BerkshireServerShutdownError(failedResources);
    }
  })();

  // 在发起关闭后立即缓存 Promise；后续并发调用会拿到同一个实例并等待同一结果。
  shutdowns.set(shutdownKey, shutdown);
  return shutdown;
}
