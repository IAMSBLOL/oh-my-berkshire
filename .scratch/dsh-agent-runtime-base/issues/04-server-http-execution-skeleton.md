# 04 建立 Berkshire Server HTTP 执行骨架

Status: ready-for-agent

Progress: done

Parent: 01

Blocked by: 08

## 目标

作为业务调用方，可以通过 Berkshire Server 的最小 HTTP 接口提交一次 Agent 执行请求并取得稳定响应。Server 通过 Runtime 公共契约调用 Agent，使用可替换的 fake Runtime 完成端到端 HTTP 流程验证。

## 验收标准

- [x] Server 使用 Hono 提供最小 Agent 执行 HTTP 接口
- [x] 通过 workspace 引用 08 导出的 Runtime 公共类型，使用符合契约的 fake Runtime 独立验证，无需等待 02 或 03，也不直接依赖 SDK
- [x] 请求体和运行配置使用 Zod 校验，非法输入返回稳定错误响应
- [x] Runtime 依赖通过应用装配边界注入，fake Runtime 可以驱动 HTTP 测试
- [x] 成功请求返回业务侧执行标识、Runtime Session 标识和结果摘要所需的最小字段
- [x] Server 的 HTTP 测试覆盖成功、输入校验失败和 Runtime 失败映射
- [x] Server 不要求真实数据库或真实模型即可运行本票测试
- [x] Server 可使用 `pnpm --filter berkshire-server start` 从根目录 `.env` 启动真实 Runtime

## Comments

- 2026-12-27，分支 `master`，接续已完成的 08。负责 Server HTTP 执行接口、配置与请求校验、Runtime 注入和离线 HTTP 测试。改动前 `pnpm test` 通过 4 个文件、20 个测试。
- 2026-12-27 完成。新增 Hono `POST /executions`、Zod 请求与端口配置解析、Runtime 注入的 Node HTTP 启动入口，以及成功、输入拒绝和 Runtime 错误映射测试。Runtime 内部错误消息不会进入 HTTP 响应。README 已记录接口字段和状态码。
- 验证通过：`pnpm lint`、`pnpm typecheck`、`pnpm test`（6 个文件、38 个测试）、`pnpm build`、`git diff --check`。技能 `check-test-junk.ts` 对新增测试无发现。将 HTTP 响应映射临时改为固定字符串后，成功路径测试按预期失败，生产文件已按原始字节恢复。
- 技能 `check-no-excuse-rules.ts` 未能运行，当前仓库锁定 TypeScript 5.9.3，而检查器需要 TypeScript 7 的 `typescript/async` 与 `typescript/ast` API；未改动仓库依赖。
- 本票未依赖真实模型或数据库。Session 持久化、Server 关闭时的 Runtime 回收及真实联调留给 05、06 和 07。
- 2026-12-27 追加启动入口修正。用户指出仅导出函数不满足 Server 可直接启动的预期。新增 `main.ts`，从根目录 `.env` 读取并校验模型配置，装配 Runtime 和 HTTP 服务；新增 `start` 脚本，支持 `pnpm --filter berkshire-server start`，并在 SIGINT/SIGTERM 时关闭 HTTP Server 与 Runtime。
- 启动入口修正验证通过：`pnpm lint`、`pnpm typecheck`、`pnpm test`（6 个文件、39 个测试）、`pnpm build`、`git diff --check`。使用现有 `.env` 实际执行 `pnpm --filter berkshire-server start`，HTTP 端口 3000 可访问，随后发送 SIGINT 停止服务。未触发真实模型执行。
- 2026-12-27 按用户纠正移除 Server 包的 `exports`、`types`、`files` 导出配置及仅用于转发 API 的 `src/index.ts`。Server 作为可运行服务通过 `start` 脚本启动，不提供库式公共入口。
