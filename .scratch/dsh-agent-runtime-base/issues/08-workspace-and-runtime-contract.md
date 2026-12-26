# 08 建立 Node.js 26+ 公共工具链与 Runtime 公开契约

Status: ready-for-agent

Progress: done

Parent: 01

Blocked by: None

## 目标

在新机器上安装依赖后，开发者可以从仓库根目录检查和构建两个模块。Server 能通过 workspace 引用 Runtime 的公开类型，用测试替身完成一次确定性调用。两条开发线可以据此分别实现执行能力和 HTTP 接口。

本票负责共享配置、依赖归属和最小公开类型。02 负责可执行的 Runtime 骨架，04 负责 HTTP 服务。无需额外创建共享包。

## 验收标准

- [x] 仓库声明 Node.js 26+ 和 pnpm 版本，提供适用于 nvm 的版本提示。锁文件已更新，并用 pnpm 10.12.4 执行 `pnpm install --frozen-lockfile --offline` 验证一致性。
- [x] 两个模块使用 TypeScript 严格模式与 ESM。根目录脚本已接入 Oxlint、Oxfmt、类型检查、Vitest 测试与构建，移除占位脚本。
- [x] Hono 和 Node HTTP 适配器已从 Runtime 移到 Server。Server 已声明对 Runtime 的 workspace 依赖，锁文件与包清单一致。
- [x] Runtime 通过包入口导出初始化配置、实例、Session 创建与恢复、执行输入、事件、结果、错误及关闭的最小类型。公开声明不引用 SDK、HTTP、数据库或业务类型。
- [x] Server 侧契约测试只从包入口导入公共类型，使用符合契约的测试替身完成 Session 创建、输入执行、事件接收、结果读取和关闭。测试可离线运行，无需真实 Runtime 实现、模型凭据或数据库。
- [x] 已在根目录 `README.md` 记录新机器安装与验证命令及 Runtime 公开入口，供 02 和 04 复用。

## Comments

- 2026-12-26，分支 `master`，完成公共工具链和 Runtime 公开契约。新增根级 TypeScript project references、ESM 包入口和严格编译选项，Server 通过 `dsh-runtime` workspace 包依赖 Runtime。
- 验证通过：`node_modules/.bin/oxlint --type-aware --deny-warnings .`、`node_modules/.bin/oxfmt --check .`、`node_modules/.bin/tsc -b --force`、`node_modules/.bin/vitest run`。测试结果为 1 个文件、1 个测试通过。
- 测试变异验证：把 fake Runtime 的结果改为 `wrong` 后，契约测试按预期失败，恢复原文件后测试重新通过。
- 本机 Node 为 `24.14.0`，低于仓库声明的 `>=26`，pnpm 安装和检查过程因此显示 engine warning。未运行真实 Node 26 环境验证。
