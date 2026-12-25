# 08 建立 Node.js 26+ 公共工具链与 Runtime 公开契约

Status: ready-for-agent

Progress: pending

Parent: 01

Blocked by: None

## 目标

在新机器上安装依赖后，开发者可以从仓库根目录检查和构建两个模块。Server 能通过 workspace 引用 Runtime 的公开类型，用测试替身完成一次确定性调用。两条开发线可以据此分别实现执行能力和 HTTP 接口。

本票负责共享配置、依赖归属和最小公开类型。02 负责可执行的 Runtime 骨架，04 负责 HTTP 服务。无需额外创建共享包。

## 验收标准

- [ ] 仓库声明 Node.js 26+ 和 pnpm 版本，提供适用于 nvm 的版本提示。全新检出后，使用对应环境执行 `pnpm install --frozen-lockfile` 成功。
- [ ] 两个模块使用 TypeScript 严格模式与 ESM。根目录的 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` 执行实际的 Oxlint、类型检查、Vitest 测试与构建，移除占位脚本。
- [ ] Hono 和 Node HTTP 适配器从 Runtime 移到 Server。Server 声明对 Runtime 的 workspace 依赖，锁文件与包清单一致。
- [ ] Runtime 通过包入口导出初始化配置、实例、Session 创建与恢复、执行输入、事件、结果、错误及关闭的最小类型。公开声明不引用 SDK、HTTP、数据库或业务类型。
- [ ] Server 侧的契约测试只从包入口导入公共类型，使用符合契约的测试替身完成一次 Session 创建、输入执行、事件接收、结果读取和关闭。测试可离线运行，无需真实 Runtime 实现、模型凭据或数据库。
- [ ] 记录新机器安装与验证命令，以及 02 和 04 可复用的公开入口，确保两条线可从同一提交分开开发。

## Comments
