# oh-my-berkshire

这是一个使用 TypeScript、pnpm workspace 和 Node.js 26+ 的最小 Berkshire Agent 基座。

## 模块

- `apps/dsh-runtime` 提供与 DeepSeek Harness 解耦的 Runtime 公开契约。它负责 Runtime 配置、Session、输入、结果、事件、错误和关闭能力，不依赖 HTTP、数据库或业务代码。
- `apps/berkshire-server` 是业务服务模块。它通过 `dsh-runtime` 的 workspace 包使用 Runtime，Hono、Node HTTP 适配器和 Zod 归属于该模块。

## 安装与验证

```bash
nvm use
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

当前 Runtime 的公开入口是 `dsh-runtime` 包入口。后续 Runtime 实现应实现 `Runtime`、`RuntimeSession` 和 `RuntimeSessionId` 这些类型，Server 测试替身也可以只依赖同一入口完成替换。
