# 06 完善 Server 错误处理与关闭生命周期

Status: ready-for-agent

Progress: pending

Parent: 01

Blocked by: 05

## 目标

作为 Server 运维者，可以获得一致的执行失败响应，并在 Server 停止时让 Runtime 释放 Harness 资源。异常路径不会留下未完成状态或孤儿进程。

## 验收标准

- [ ] Runtime 初始化失败、执行失败、超时和关闭失败映射为稳定的 HTTP 错误类别
- [ ] 失败执行持久化终态和必要诊断信息，避免把内部堆栈或密钥直接返回给调用方
- [ ] Server 进程关闭流程显式调用 Runtime `close()`
- [ ] Runtime 关闭失败不会静默丢失，并有可观察的服务级错误处理
- [ ] 重复关闭和已关闭 Runtime 的调用行为有明确测试
- [ ] 覆盖 HTTP 异常、持久化失败和 Runtime 关闭异常的确定性测试

## Comments
