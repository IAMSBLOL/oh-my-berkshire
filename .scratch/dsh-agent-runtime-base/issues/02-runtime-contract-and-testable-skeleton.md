# 02 建立 Runtime 公共契约与可测试执行骨架

Status: ready-for-agent

Progress: done

Parent: 01

Blocked by: 08

## 目标

作为 Runtime 使用方，可以通过稳定的 TypeScript API 创建 Session、提交 Agent 输入并取得结果、事件和错误，而不需要接触 DeepSeek Harness SDK。Runtime 同时提供可注入的 Harness seam，使这些外部行为可以在不调用真实模型的情况下验证。

## 验收标准

- [x] 沿用 08 已导出的 Runtime 实例、Session、输入、结果、事件和错误类型，实现公开契约，避免重复定义
- [x] 支持创建与恢复 Session、执行输入、接收事件和关闭实例的最小调用流程
- [x] Harness 依赖通过可替换 seam 注入，不让测试依赖真实模型
- [x] fake Harness 测试覆盖成功结果、事件传递、执行失败和关闭行为
- [x] Runtime 不依赖 Hono、Prisma、SQLite 或 Berkshire 业务代码

## Comments

- 2026-12-26，分支 `master`，完成 Runtime 可测试执行骨架。将原有公开类型移至 `contract.ts`，新增 `RuntimeHarness` seam、`createRuntime` 工厂和 Runtime 生命周期实现。
- Runtime 支持创建或恢复 Session、输入 Zod 解析、Harness 输出事件转换、成功结果、标准化 `RuntimeError` 执行失败、关闭后拒绝调用和并发关闭共享同一个关闭 Promise。公开入口通过 `index.ts` 重新导出，未引用 DeepSeek SDK、HTTP、数据库或业务类型。
- 新增 `runtime.test.ts`，fake Harness 覆盖成功结果、Session 恢复、事件传递、初始化配置失败、输入协议失败、执行失败、失败事件及关闭资源行为。
- 验证通过：`bun node_modules/oxlint/dist/cli.js --deny-warnings .`、`bun node_modules/oxfmt/dist/cli.js --check .`、`bun node_modules/typescript/bin/tsc -b --force`、`bun node_modules/vitest/vitest.mjs run`。结果为 2 个文件、6 个测试通过。
- 变异验证通过：将 Runtime 结果改为固定字符串后，`runtime.test.ts` 按预期失败，文件已按字节恢复。`check-test-junk.ts` 无发现。
- 并发模型 `.scratch/dsh-agent-runtime-base/runtime-close.tla.ts` 使用 TLA-ts 完成状态探索，13 个状态生成、8 个不同状态、无不变量错误。仓库未配置 TLA 模型 manifest，因此未登记模型清单。
- 本机 pnpm shim 依赖 Node.js 26，但未安装 Node 26，未能运行 `pnpm` 脚本和类型感知 Oxlint。使用 Bun 直接调用同一仓库工具完成等价检查。`check-no-excuse-rules.ts` 需要 TypeScript 7 的 `typescript/async` 与 `typescript/ast` API，当前仓库锁定 TypeScript 5.9.3，因此该脚本未能运行。
