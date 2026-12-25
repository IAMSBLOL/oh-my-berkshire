# 03 接入 DeepSeek Harness SDK 与 Runtime 生命周期

Status: ready-for-agent

Progress: pending

Parent: 01

Blocked by: 02

## 目标

作为 Runtime 使用方，可以使用官方最新 DeepSeek Harness TypeScript SDK 执行真实 Agent 输入，复用 Session，观察执行通知，并在 Runtime 关闭时可靠回收 Harness 子进程。

## 验收标准

- [ ] Runtime 内部接入官方 `DeepSeekHarness` 高层 API
- [ ] 支持按配置启动 Harness，并将模型及运行配置限制在 Runtime 配置边界内
- [ ] 支持创建或恢复 Session，并将 SDK 结果转换为 Runtime 公共结果
- [ ] 将 SDK 通知转换为 Runtime 公共事件，不向调用方泄漏不必要的 SDK 类型
- [ ] 将初始化、执行、超时、协议和传输失败转换为 Runtime 标准错误
- [ ] `close()` 可重复调用，并能回收 Harness 子进程
- [ ] fake Harness 测试继续通过，且 SDK 适配代码有针对性的确定性测试
- [ ] 使用本地模型配置单独运行 Runtime 冒烟测试，验证真实执行、事件和资源回收，无需启动 Server，不输出凭据

## Comments
