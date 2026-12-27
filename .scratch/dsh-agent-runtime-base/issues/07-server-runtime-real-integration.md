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
