# 06 完善 Server 错误处理与关闭生命周期

Status: ready-for-agent

Progress: done

Parent: 01

Blocked by: 05

## 目标

作为 Server 运维者，可以获得一致的执行失败响应，并在 Server 停止时让 Runtime 释放 Harness 资源。异常路径不会留下未完成状态或孤儿进程。

## 验收标准

- [x] Runtime 初始化失败、执行失败、超时和关闭失败映射为稳定的 HTTP 错误类别
- [x] 失败执行持久化终态和必要诊断信息，避免把内部堆栈或密钥直接返回给调用方
- [x] Server 进程关闭流程显式调用 Runtime `close()`
- [x] Runtime 关闭失败不会静默丢失，并有可观察的服务级错误处理
- [x] 重复关闭和已关闭 Runtime 的调用行为有明确测试
- [x] 覆盖 HTTP 异常、持久化失败和 Runtime 关闭异常的确定性测试

## Comments

- 2026-12-27，分支 `master`，开始接手 06。确认前置票 05 已完成且代码在当前分支。负责 Server 稳定错误响应、异常执行终态、可测试的进程关闭流程，以及 Runtime / 持久化关闭失败的服务级可观察处理。测试通过 HTTP app 和 Server 公开启动/关闭边界验证，不改 Runtime 实现或公共契约。
- 2026-12-27 完成。Server 继续将 Runtime 初始化、执行、超时和已关闭 Runtime 错误映射到稳定 HTTP 响应。进程关闭错误以 `shutdown_failure` 和安全的失败资源类别报告，不带原始错误原因。`closeBerkshireServer` 先停止 HTTP 接收，再等待 Runtime 与 Store 都完成关闭，并缓存同一服务实例的关闭 Promise。启动入口在正常退出或启动后出错时都走关闭流程。
- 持久化异常响应保持通用内容。执行记录已创建时会保留 `X-Execution-Id`，并在 Session 关联失败后尽力将记录写为 `failed/persistence_failure`。新增临时 SQLite 集成测试确认终态可查询。Runtime 已关闭时的 HTTP `runtime_unavailable` 映射由 app 测试覆盖，Runtime 自身的并发重复关闭和关闭后调用由既有 `apps/dsh-runtime/src/runtime.test.ts` 覆盖。
- 验证通过：`pnpm --filter berkshire-server test`（10 个文件、78 个测试）、`pnpm lint`、`pnpm typecheck`、`pnpm test`（16 个文件、116 个测试）、`pnpm build` 和 `git diff --check`。未运行真实模型冒烟测试，06 使用 fake Runtime，真实 Server 与 Runtime 联调属于 07。
