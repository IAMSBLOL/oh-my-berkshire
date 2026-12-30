# oh-my-berkshire

这是一个使用 TypeScript、pnpm workspace 和 Node.js 26+ 的最小 Berkshire Agent 基座。

## 模块

- `apps/dsh-runtime` 提供与 DeepSeek Harness 解耦的 Runtime 公开契约。它负责 Runtime 配置、Session、输入、结果、事件、错误和关闭能力，不依赖 HTTP、数据库或业务代码。
- `apps/berkshire-server` 是业务服务模块。它通过 `dsh-runtime` 的 workspace 包使用 Runtime，Hono 和 Node HTTP 适配器归属于该模块。Runtime 与 Server 各自在输入边界使用 Zod。

## 安装与验证

```bash
nvm use
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

当前 Runtime 的公开入口是 `dsh-runtime` 包入口。调用方可以使用 `createRuntime`、`Runtime`、`RuntimeSession`、`RuntimeSessionId`、`RuntimeConfig`、`RuntimeEvent` 和 `RuntimeError`。Runtime 的公开方法与 SDK 对齐：`start()` 启动、`session()` 创建或取得 Session、`resumeSession()` 恢复 Session、`session.run()` 执行输入、`close()` 关闭；未注入测试替身时，`createRuntime` 使用 DeepSeek Harness SDK，关闭时回收 SDK 管理的子进程。Provider patch 由 `RuntimeConfig.patches` 选择，仓库内的 patch 文件可以按 Provider 和环境分别维护。patch 中只保存凭据环境变量名，实际密钥由父进程环境传给 Harness 子进程。公共 API 只暴露 Runtime 自有类型，不泄漏 DeepSeek SDK 类型。

真实 Runtime 冒烟测试使用根目录 `.env` 中的 `OPENAI_BASE_URL`、`OPENAI_API_KEY`、`OPENAI_MODEL`、`OPENAI_API_PROTOCOL` 和可选的 `BERKSHIRE_DSH_PATCH_FILE`，在不启动 Server 的情况下执行。未设置 patch 路径时使用 `apps/dsh-runtime/patches/openai-compatible.patch.yml`：

```bash
pnpm --filter dsh-runtime smoke
```

Server 真实联调冒烟测试使用同一份 `.env`，在临时 SQLite 数据库上启动 HTTP Server，执行真实 Harness 请求，检查 Session 关联、执行事件、持久化查询和关闭流程，不修改开发数据库：

```bash
pnpm --filter berkshire-server smoke
```

Server 使用 Prisma 和 SQLite 保存业务 Session 与执行结果。首次 POST /executions 接收 {"text":"要执行的内容"} 并创建 Session，返回 executionId、sessionId、runtimeSessionId、状态、最终 output 和执行时间。后续请求可附带同一 sessionId 继续对话。GET /executions/:id 可查询已保存的执行状态和结果，包括服务重启后仍可读取的记录。Runtime 失败会记录失败类别，并通过 X-Execution-Id 响应头提供失败记录的查询标识，不保存 Runtime 原始错误详情。

无效请求返回 HTTP 400。未知 Session 或执行返回 HTTP 404。Runtime 初始化失败及已关闭 Runtime 返回 HTTP 503，执行失败返回 HTTP 502，执行超时返回 HTTP 504。持久化故障返回通用 HTTP 503 响应，不包含数据库错误详情。Server 运行端口由经 Zod 校验的 PORT 配置控制，默认值为 3000。DATABASE_URL 使用根目录 .env 配置，默认值为 file:./apps/berkshire-server/berkshire.db。启动时会应用 Prisma 迁移。SQLite 数据库文件和生成的 Prisma Client 均不纳入版本控制。

Server 可以直接从 workspace 启动。启动命令会先构建 Server，并从仓库根目录 `.env` 读取配置。至少需要设置 `OPENAI_BASE_URL`、`OPENAI_API_KEY`、`OPENAI_MODEL` 和 `OPENAI_API_PROTOCOL`，也可以设置 `PORT` 与 `BERKSHIRE_DSH_PATCH_FILE`：

```bash
pnpm --filter berkshire-server start
```

进程收到 SIGINT 或 SIGTERM 后会停止接收请求，再关闭 Runtime 与数据库连接。重复触发关闭会共享同一关闭操作。任一关闭环节失败时，进程以非零状态退出，并报告稳定的 `shutdown_failure` 类别及失败资源，不输出底层错误详情。Server 持久化测试通过 fake Runtime 和独立临时 SQLite 文件运行，无需访问真实模型。

开发 Server 时可以从仓库根目录启动热重载进程：

```bash
pnpm dev:server
```

启动前会应用一次 Prisma 迁移，由 `nodemon` 监听 `apps/berkshire-server/src` 下的 TypeScript 源文件，并排除冒烟脚本；测试位于 `apps/berkshire-server/tests`，不属于热重载监听范围。重启会中断在途请求。根目录 `.env`、Prisma schema 和 `dsh-runtime` 的改动不会触发重启；修改 schema 后执行 `pnpm --filter berkshire-server db:migrate:dev`，修改 Runtime 后先构建 `dsh-runtime`，再手动重启 Server。
