# 05 实现 Server Session 与执行结果持久化

Status: ready-for-agent

Progress: pending

Parent: 01

Blocked by: 04

## 目标

作为业务服务，能够把业务 Session 与 Runtime Session 关联，并在 Agent 执行结束后保存执行状态、最终结果和必要时间信息，使结果可以在服务重启后查询。

## 验收标准

- [ ] Server 使用 Prisma 与 SQLite 定义业务 Session、Runtime Session 关联和执行记录
- [ ] 创建或复用业务 Session 时能建立稳定的 Runtime Session 关联
- [ ] 执行开始、完成和失败时能更新持久化状态
- [ ] 成功执行保存最终结果，失败执行保存可诊断但不包含敏感凭据的信息
- [ ] HTTP 接口返回的标识与数据库中的关联一致
- [ ] 使用独立临时 SQLite 数据库测试迁移、写入和查询，不污染开发数据库
- [ ] 持久化测试通过 fake Runtime 完成，不依赖真实模型

## Comments
