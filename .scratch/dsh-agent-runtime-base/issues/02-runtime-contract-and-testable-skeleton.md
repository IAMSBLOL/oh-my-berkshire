# 02 建立 Runtime 公共契约与可测试执行骨架

Status: ready-for-agent

Progress: pending

Parent: 01

Blocked by: 08

## 目标

作为 Runtime 使用方，可以通过稳定的 TypeScript API 创建 Session、提交 Agent 输入并取得结果、事件和错误，而不需要接触 DeepSeek Harness SDK。Runtime 同时提供可注入的 Harness seam，使这些外部行为可以在不调用真实模型的情况下验证。

## 验收标准

- [ ] 沿用 08 已导出的 Runtime 实例、Session、输入、结果、事件和错误类型，实现公开契约，避免重复定义
- [ ] 支持创建 Session、执行输入、接收事件和关闭实例的最小调用流程
- [ ] Harness 依赖通过可替换 seam 注入，不让测试依赖真实模型
- [ ] fake Harness 测试覆盖成功结果、事件传递、执行失败和关闭行为
- [ ] Runtime 不依赖 Hono、Prisma、SQLite 或 Berkshire 业务代码

## Comments
