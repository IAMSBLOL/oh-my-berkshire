# 01 实现 Agent Runtime 与 Berkshire Server 基座

Status: ready-for-agent

Progress: pending

Blocked by: None

## 子任务与开发顺序

本票汇总基座验收要求。开发时选择下列子任务，按依赖顺序执行。

- 公共准备由 [08 公共工具链与模块契约](08-workspace-and-runtime-contract.md) 负责，先完成此票。
- Runtime 开发线从 [02 执行骨架](02-runtime-contract-and-testable-skeleton.md) 到 [03 真实 SDK 与生命周期](03-runtime-deepseek-sdk-and-lifecycle.md)。
- Server 开发线从 [04 HTTP 执行骨架](04-server-http-execution-skeleton.md) 经 [05 持久化](05-server-session-and-result-persistence.md) 到 [06 错误处理与关闭](06-server-errors-and-shutdown-lifecycle.md)。
- 两条线可并行开发。03 和 06 完成后执行 [07 真实联调](07-server-runtime-real-integration.md)，再核对本票验收项。

## 目标

按关联 spec 实现最小可运行的 `dsh-runtime` 与 `berkshire-server`。Server 通过 Runtime 公开 API 执行真实 Harness Agent，并由 Server 管理业务 Session 关联、HTTP 边界及 SQLite 持久化。

## 验收标准

- [ ] 使用 TypeScript、pnpm workspace 和 Node.js 26+，提供 lint、typecheck、test 与构建命令。
- [ ] Runtime 封装最新 DeepSeek Harness TypeScript SDK，提供初始化、Session 创建或恢复、输入执行、事件通知、标准错误和显式关闭能力。
- [ ] Runtime 不依赖 Hono、Prisma、SQLite 或 Berkshire 业务代码。
- [ ] Server 使用 Hono，通过 workspace 引用 Runtime，不直接依赖 Harness SDK。
- [ ] Server 使用 Prisma 与 SQLite 持久化业务 Session 和 Runtime Session 关联、执行状态及最终结果。
- [ ] `.env` 配置的真实模型可完成一次受控端到端冒烟执行，且测试和日志不会暴露凭据。
- [ ] 自动化测试覆盖 Server → Runtime 集成 seam；fake Harness 测试覆盖成功、失败、事件和资源关闭行为。
- [ ] Server 关闭时 Runtime 能关闭 Harness 子进程。
- [ ] 文档与测试遵守仓库中文约定，测试数据不污染开发 SQLite 文件。

## 范围外

Worker、队列、分布式调度、多租户权限、复杂重试和任务编排、完整事件重放、前端 UI。

## 关联文档

- [spec](../spec.md)

## Comments
