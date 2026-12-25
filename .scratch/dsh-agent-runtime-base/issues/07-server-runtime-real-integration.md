# 07 Server 与 Runtime 真实联调

Status: ready-for-agent

Progress: pending

Parent: 01

Blocked by: 03, 06

## 目标

作为 Berkshire 用户，可以通过 Server 触发一次真实 DeepSeek Harness Agent 执行，并得到经过 Runtime 转换、Server 持久化的业务结果。联调同时验证 Session 关联、事件处理和服务关闭清理。

## 验收标准

- [ ] Server 能装配真实 Runtime 并完成一次真实 Harness 执行
- [ ] 使用 `.env` 中的模型配置完成受控端到端冒烟测试
- [ ] 真实执行的 Runtime Session 标识与业务 Session 关联正确
- [ ] 最终结果和执行状态正确持久化并可查询
- [ ] 至少一种真实执行事件能被 Runtime 接收并由 Server 处理
- [ ] 测试或日志不输出 API key、模型凭据或完整敏感配置
- [ ] Server 关闭后 Harness 子进程能够被回收
- [ ] 联调失败时保留可诊断的状态和错误类别，不把 SDK 内部对象泄漏到 HTTP 响应

## Comments
