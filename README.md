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

当前 Runtime 的公开入口是 `dsh-runtime` 包入口。调用方可以使用 `createRuntime`、`Runtime`、`RuntimeSession`、`RuntimeSessionId` 和 `RuntimeHarness`。未注入测试替身时，`createRuntime` 使用 DeepSeek Harness SDK，关闭时回收 SDK 管理的子进程。Provider patch 由 `RuntimeConfig.patchFiles` 选择，仓库内的 patch 文件可以按 Provider 和环境分别维护。patch 中只保存凭据环境变量名，实际密钥由父进程环境传给 Harness 子进程。Harness seam 只暴露 Runtime 自有类型，不泄漏 DeepSeek SDK 类型。

真实 Runtime 冒烟测试使用根目录 `.env` 中的 `OPENAI_BASE_URL`、`OPENAI_API_KEY`、`OPENAI_MODEL`、`OPENAI_API_PROTOCOL` 和可选的 `BERKSHIRE_DSH_PATCH_FILE`，在不启动 Server 的情况下执行。未设置 patch 路径时使用 `apps/dsh-runtime/patches/openai-compatible.patch.yml`：

```bash
pnpm --filter dsh-runtime smoke
```

Server 的 POST /executions 接收 {"text":"要执行的内容"}，以 HTTP 200 返回 executionId、runtimeSessionId 和 output。请求无效时返回 HTTP 400；Runtime 初始化失败、执行失败和超时分别映射为 HTTP 503、502 和 504。Server 运行端口由经 Zod 校验的 PORT 配置控制，默认值为 3000。

Server 可以直接从 workspace 启动。启动命令会先构建 Server，并从仓库根目录 `.env` 读取配置。至少需要设置 `OPENAI_BASE_URL`、`OPENAI_API_KEY`、`OPENAI_MODEL` 和 `OPENAI_API_PROTOCOL`，也可以设置 `PORT` 与 `BERKSHIRE_DSH_PATCH_FILE`：

```bash
pnpm --filter berkshire-server start
```

进程收到 SIGINT 或 SIGTERM 后会停止接收请求并关闭 Runtime。
