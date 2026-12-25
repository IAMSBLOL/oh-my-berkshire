# 04 建立 Berkshire Server HTTP 执行骨架

Status: ready-for-agent

Progress: pending

Parent: 01

Blocked by: 08

## 目标

作为业务调用方，可以通过 Berkshire Server 的最小 HTTP 接口提交一次 Agent 执行请求并取得稳定响应。Server 通过 Runtime 公共契约调用 Agent，使用可替换的 fake Runtime 完成端到端 HTTP 流程验证。

## 验收标准

- [ ] Server 使用 Hono 提供最小 Agent 执行 HTTP 接口
- [ ] 通过 workspace 引用 08 导出的 Runtime 公共类型，使用符合契约的 fake Runtime 独立验证，无需等待 02 或 03，也不直接依赖 SDK
- [ ] 请求体和运行配置使用 Zod 校验，非法输入返回稳定错误响应
- [ ] Runtime 依赖通过应用装配边界注入，fake Runtime 可以驱动 HTTP 测试
- [ ] 成功请求返回业务侧执行标识、Runtime Session 标识和结果摘要所需的最小字段
- [ ] Server 的 HTTP 测试覆盖成功、输入校验失败和 Runtime 失败映射
- [ ] Server 不要求真实数据库或真实模型即可运行本票测试

## Comments
