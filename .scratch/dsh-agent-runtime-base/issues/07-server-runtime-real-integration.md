# 07 Server 与 Runtime 真实联调

Status: ready-for-agent

Progress: done

Parent: 01

Blocked by: 03, 06

## 目标

作为 Berkshire 用户，可以通过 Server 触发一次真实 DeepSeek Harness Agent 执行，并得到经过 Runtime 转换、Server 持久化的业务结果。联调同时验证 Session 关联、事件处理和服务关闭清理。

## 验收标准

- [x] Server 能装配真实 Runtime 并完成一次真实 Harness 执行
- [x] 使用 `.env` 中的模型配置完成受控端到端冒烟测试
- [x] 真实执行的 Runtime Session 标识与业务 Session 关联正确
- [x] 最终结果和执行状态正确持久化并可查询
- [x] 至少一种真实执行事件能被 Runtime 接收并由 Server 处理
- [x] 测试或日志不输出 API key、模型凭据或完整敏感配置
- [x] Server 关闭后 Harness 子进程能够被回收
- [x] 联调失败时保留可诊断的状态和错误类别，不把 SDK 内部对象泄漏到 HTTP 响应

## Comments

- 2026-12-27，分支 `master`，接续 03 与 06 已完成的 Runtime SDK 适配和 Server 关闭流程，负责真实 Server → Runtime 联调、事件处理和受控冒烟验收。
- 2026-12-27 完成。Server 执行接口新增可选 `onRuntimeEvent` 处理器，并将其传入 `RuntimeSession.execute`，可接收真实 Runtime 的输出和完成事件。新增 `pnpm --filter berkshire-server smoke`，在独立临时 SQLite 数据库上迁移 schema，启动真实 Hono Server，调用真实 Harness，查询持久化结果，并通过 `closeBerkshireServer` 关闭 HTTP、Runtime 和存储。
- 真实联调通过：`pnpm --filter berkshire-server smoke` 使用根目录 `.env` 完成一次真实模型执行，验证业务 Session 与 Runtime Session 关联、完成状态、最终结果查询、Runtime 输出/完成事件处理和关闭流程。命令只输出成功或错误类别、阶段和 HTTP 字段名，不输出 API key、模型凭据或模型响应。
- 为兼容当前 `.env` 的 `patches/openai-compatible.patch.yml` 写法，Server 配置现在同时支持仓库根相对路径和 `apps/dsh-runtime` 包目录相对路径，并新增配置回归测试。
- 复核后调整 smoke 断言：不再精确匹配模型回答，只要求成功响应中的结果非空，并同时核对查询结果的 executionId、业务 sessionId、Runtime Session 标识、完成状态和非空结果。非 200 响应会归类为稳定 Runtime 错误类别，关闭后会验证 Runtime 拒绝新 Session。
- README 已补充 `pnpm --filter berkshire-server smoke` 的使用说明。该命令使用临时数据库，失败输出只包含错误类别、阶段、HTTP 状态和响应字段名。
- 验证通过：`pnpm lint`、`pnpm typecheck`、`pnpm test`（16 个文件、120 个测试）、`pnpm build`、`pnpm --filter berkshire-server smoke`、`git diff --check`。未提交或推送，遵循用户未要求提交的约定。
- 2026-12-27 补充 DSH home 配置：Server 默认将 Harness 数据写入仓库根目录 `.dsh-data`，可使用 `BERKSHIRE_DSH_HOME` 设置仓库相对或绝对路径。新增默认路径与仓库相对覆盖路径的配置回归测试，并将运行目录加入 `.gitignore`。验证通过：`pnpm --filter berkshire-server test`（10 个文件、84 个测试）、`pnpm typecheck`、`pnpm lint`、`git diff --check`。
- 2026-12-30，为连续对话回归补充真实联调覆盖：`apps/berkshire-server/src/server-smoke.ts` 抽取 `postExecution()`，在首次执行及持久化查询后，用同一业务 `sessionId` 发起第二次执行，断言产生新的 executionId、业务与 Runtime Session 标识保持一致、输出非空，并累计收到至少两次 output 与 completed 事件。真实 `pnpm --filter berkshire-server smoke` 通过，确认连续两轮对话可复用同一 Runtime Session。验证时本机 3000 端口被占用，使用 `PORT=0` 让 Server 监听临时端口；系统临时目录上的 Prisma SQLite 迁移报告只读错误，将 `TEMP`/`TMP` 指向工作区所在磁盘的临时目录后迁移正常；smoke 失败输出仍不包含凭据或模型响应。
- 2026-12-30，同步 Runtime 简化后的公开契约：Server 创建 Session 改为同步 `runtime.session()`，执行改为 `session.run(text, { onEvent })` 并读取 `result.finalResponse`；配置字段改为 `runtime.patches`；数据库中的 Runtime Session 标识直接使用字符串，不再调用 `createRuntimeSessionId`。`app.test.ts`、`persistence.test.ts`、`runtime-contract.test.ts`、`server.test.ts`、`config.test.ts`、`server-smoke.ts` 中的 fake Runtime 与断言已同步。全量测试 14 个文件、107 个测试通过（工作区磁盘临时目录；全量测试包含既有 dist 重复用例）。
- 2026-12-30，按用户要求整理 Server 结构与可读性：`apps/berkshire-server/src` 归为 `main.ts`、`config/server-config.ts`、`execution/store.ts`、`execution/prisma-store.ts`、`http/app.ts`、`lifecycle/server.ts`、`smoke/server-smoke.ts`；测试移入 `apps/berkshire-server/tests`，拆出 `tests/app-persistence-failure.test.ts` 并提供 `tests/support/test-doubles.ts` 共享测试替身；新增 `apps/berkshire-server/tsconfig.tests.json`，更新 `prisma.config.ts`、package 脚本、根 typecheck/test 脚本、smoke 输出路径与 README。删除 UUID 品牌包装、`persist` 高阶函数和 `finish` 时间戳映射，移除 3 处 `console.log` 调试输出，HTTP 响应映射、持久化与关闭语义保持不变；清除了 `dist` 中旧的测试编译产物。
- 本次重构验证通过：`pnpm --filter berkshire-server test`（6 个文件、42 个测试）、`pnpm typecheck`、`pnpm test`（10 个文件、65 个测试）、`pnpm build`、`pnpm --filter berkshire-server smoke`（`PORT=0`，工作区磁盘临时目录）、`pnpm exec oxlint --type-aware --deny-warnings apps/berkshire-server`、`pnpm exec oxfmt --check apps/berkshire-server`、`git diff HEAD --check`。根目录 `pnpm lint` 的 oxlint 通过，但 `oxfmt --check .` 报 `.scratch/dsh-agent-runtime-base/runtime-close.tla.ts` 与 `server-execution.tla.ts` 格式问题（本次未改动的范围外文件）。未提交或推送。
