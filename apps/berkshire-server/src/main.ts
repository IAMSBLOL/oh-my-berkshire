/**
 * Berkshire Server 的进程入口：读取环境配置、装配 Runtime 与执行存储、启动 HTTP 服务，
 * 并在收到 SIGINT/SIGTERM 或调用 startBerkshireServer 同步抛错时统一关闭已创建的资源，在失败时设置进程退出码。
 * 配置解析、Runtime 创建与存储构造位于 try/finally 之前，这些阶段的同步异常不会触发资源关闭流程。
 *
 * 本文件只做进程级装配与错误汇报，不负责配置项的具体校验规则、HTTP 路由实现，
 * 也不负责关闭顺序与幂等细节（这些分别由 `config/server-config.ts`、`http/app.ts` 和 `lifecycle/server.ts` 承担）。
 * 导入本模块即开始执行入口流程（顶层 await），因此测试或第三方代码不应把它当作无副作用的库模块导入。
 */
import { createRuntime } from "dsh-runtime";
import { parseServerConfig } from "./config/server-config.ts";
import { PrismaExecutionStore } from "./execution/prisma-store.ts";
import {
  BerkshireServerShutdownError,
  closeBerkshireServer,
  startBerkshireServer,
} from "./lifecycle/server.ts";

/**
 * 装配并运行一个 Berkshire Server 进程，直到收到退出信号。
 *
 * 依次解析 `process.env`、创建 Runtime 与 Prisma 执行存储、启动 HTTP 服务，然后等待首次 SIGINT 或 SIGTERM。
 * 从调用 startBerkshireServer 开始使用 try/finally：无论正常收到信号还是该调用同步抛错、等待信号期间抛错，都会执行关闭流程；
 * 配置解析、Runtime 创建与存储构造在进入 try 之前，若同步抛错则直接向上抛出，不经过关闭流程（原有行为）。
 * 若原异常触发 finally 后关闭也失败，最终向外抛出的是关闭错误。
 * 只有同步抛错会进入 finally；服务开始监听后触发的异步 error 事件未被 main 监听，不在该关闭流程的覆盖范围内。
 *
 * @returns 首次退出信号到达且资源关闭完成后兑现为 `undefined` 的 Promise。
 * @throws 配置解析、Runtime 或存储构造、调用 startBerkshireServer 同步抛错时抛出对应原始错误；关闭任一资源失败时抛出 `BerkshireServerShutdownError`。
 */
async function main(): Promise<void> {
  // 先在创建任何运行时资源之前完成配置校验；失败时直接抛错，不会留下需要清理的半成品资源。
  const config = parseServerConfig(process.env);
  const runtime = createRuntime(config.runtime);
  const store = new PrismaExecutionStore(config.databaseUrl);
  // 保留未创建状态：若 HTTP 服务在返回前抛错，finally 仍要清理已有的 Runtime 与存储，并跳过 HTTP 关闭。
  let server: ReturnType<typeof startBerkshireServer> | undefined;

  try {
    // 从调用 startBerkshireServer 开始进入 try，确保该调用同步抛错、server 尚未赋值时 finally 仍会关闭 Runtime 与存储。
    server = startBerkshireServer({ runtime, store, config });
    await new Promise<void>((resolve) => {
      // 只等待首个 SIGINT 或 SIGTERM；收到信号后结束等待并进入 finally，由关闭函数负责实际清理。
      process.once("SIGINT", resolve);
      process.once("SIGTERM", resolve);
    });
  } finally {
    // 正常收到信号或调用 startBerkshireServer 同步抛错、等待信号期间抛错都会走到这里；server 为 undefined 时关闭函数会跳过 HTTP 关闭。
    await closeBerkshireServer(server, { runtime, store });
  }
}

try {
  await main();
} catch (error) {
  // no-excuse-ok: catch
  // 进程入口在这里兜底所有启动与关闭异常，将其归类为退出码 1，避免顶层 await 以未处理拒绝的形式退出而缺少诊断信息。
  if (error instanceof BerkshireServerShutdownError) {
    // 已知的关闭失败只输出稳定错误码与失败资源名，不输出底层异常，避免 Runtime 或数据库内部细节进入日志。
    process.stderr.write(
      `Berkshire Server ${error.code} for: ${error.failedResources.join(", ")}.\n`,
    );
  } else {
    // 配置、启动等阶段的原始错误可能包含环境变量值或内部实现细节，因此这里只输出固定文案。
    process.stderr.write("Berkshire Server stopped after a startup or shutdown error.\n");
  }
  // 只设置退出码而不调用 process.exit，让事件循环自然结束，确保标准错误输出完成且清理流程已经收尾。
  process.exitCode = 1;
}
