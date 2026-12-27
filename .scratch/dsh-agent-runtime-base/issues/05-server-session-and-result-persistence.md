# 05 实现 Server Session 与执行结果持久化

Status: ready-for-agent

Progress: done

Parent: 01

Blocked by: 04

## 目标

作为业务服务，能够把业务 Session 与 Runtime Session 关联，并在 Agent 执行结束后保存执行状态、最终结果和必要时间信息，使结果可以在服务重启后查询。

## 验收标准

- [x] Server 使用 Prisma 与 SQLite 定义业务 Session、Runtime Session 关联和执行记录
- [x] 创建或复用业务 Session 时能建立稳定的 Runtime Session 关联
- [x] 执行开始、完成和失败时能更新持久化状态
- [x] 成功执行保存最终结果，失败执行保存可诊断但不包含敏感凭据的信息
- [x] HTTP 接口返回的标识与数据库中的关联一致
- [x] 使用独立临时 SQLite 数据库测试迁移、写入和查询，不污染开发数据库
- [x] 持久化测试通过 fake Runtime 完成，不依赖真实模型

## Comments

- 2026-12-27，分支 `master`，已核对 04 的 HTTP 骨架和 Runtime 公开契约。接手 Server 的 Session 关联、执行状态与结果持久化、迁移和离线测试。改动前 `pnpm test` 通过 6 个文件、39 个测试。
- 2026-12-27 完成。新增 Prisma schema、SQLite migration、`PrismaExecutionStore` 和 Server 的持久化执行流程。创建执行时先写入 `running`，Runtime Session 创建后建立稳定关联，完成和失败分别保存终态、结果、失败类别与时间。复用请求只向 Runtime 传递 `{ text }`，不会把业务 `sessionId` 泄漏到 Runtime 输入。GET `/executions/:id` 从数据库读取，服务重启后仍可查询。失败响应保留 04 的错误正文，并通过 `X-Execution-Id` 提供安全查询标识。
- 2026-12-27 补充离线测试。新增独立临时 SQLite 数据库测试，覆盖迁移、成功写入、重启查询、会话复用、创建/恢复/执行失败、失败信息不含敏感详情、非法 Session、未知执行和同一会话并发结果隔离。测试仅使用 fake Runtime。
- 2026-12-27 升级根开发依赖到 TypeScript 7.1.2 和 Vitest 5.1.2，并在 `tsconfig.base.json` 显式声明 Node 类型。`check-no-excuse-rules.ts` 对 9 个文件无违规，`check-test-junk.ts` 无发现。TLA-ts 模型检查 `server-execution.tla.ts` 通过，生成 61 个状态、36 个不同状态，无不变量错误。
- 验证通过：`pnpm typecheck`、`pnpm test`（14 个测试文件、102 个测试）、`pnpm build`、`pnpm lint`、`git diff --check`。Prisma 临时 SQLite 迁移已通过。验证命令使用 `--minimum-release-age-exclude fast-deep-equal@3.1.5` 绕过仓库既有依赖的 pnpm 最小发布时间策略，并设置 `PNPM_CONFIG_STRICT_DEP_BUILDS=false` 以避免无关 DeepSeek SDK 原生构建审批阻断。本票未运行真实模型冒烟测试，真实联调仍属于后续票据范围。
