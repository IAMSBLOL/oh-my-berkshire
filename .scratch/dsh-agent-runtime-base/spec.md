## Problem Statement

当前仓库只有 `dsh-runtime` 和 `berkshire-server` 的空占位，尚未定义两者如何协作。直接在业务服务中使用 DeepSeek Harness SDK，会让业务逻辑依赖 Harness 细节；而 Runtime 若承担 HTTP、数据库或业务 Session 管理，也会失去独立能力提供者的边界。

项目需要一套足够小、可以实际运行的 TypeScript 基座，让 Berkshire Server 通过稳定的 Runtime API 执行 Agent，同时保留以后增加业务能力的空间。

## Solution

实现两个模块。`dsh-runtime` 封装 DeepSeek Harness TypeScript SDK，提供创建实例、创建或恢复 Session、执行输入、观察执行事件和关闭实例的 API。`berkshire-server` 使用 Hono 提供最小 HTTP 接口，直接引用 Runtime，使用 Prisma 与 SQLite 保存业务侧 Session 关联、执行状态和结果。

首版以单个 Server 进程内直接调用 Runtime 为运行形态。Harness 由官方 SDK 管理其运行子进程。使用 Node.js 26+ 和当前最新 DeepSeek Harness SDK，不建设 Worker、消息队列或分布式调度。

## User Stories

1. 作为 Runtime 使用方，我希望通过明确的 TypeScript API 创建 Runtime 实例，以便不直接操作 Harness SDK。
2. 作为 Runtime 使用方，我希望创建或恢复 Harness Session，以便同一业务对话能够继续执行。
3. 作为 Runtime 使用方，我希望提交文本输入并取得最终结果，以便业务服务接入 Agent 能力。
4. 作为 Runtime 使用方，我希望在执行期间观察标准化事件，以便 Server 能处理执行进度和完成结果。
5. 作为 Runtime 使用方，我希望收到可区分的初始化、执行和传输错误，以便业务服务返回合适的失败状态。
6. 作为 Runtime 使用方，我希望显式关闭 Runtime 并回收 Harness 子进程，以便服务退出时不留下孤儿进程。
7. 作为 Berkshire Server，我希望通过 HTTP 接收一次 Agent 执行请求，以便业务调用方能够使用 Agent 能力。
8. 作为 Berkshire Server，我希望将业务 Session 与 Runtime Session 标识关联，以便业务身份与 Harness 内部标识保持分层。
9. 作为 Berkshire Server，我希望记录执行状态和最终结果，以便服务重启后仍可查看已持久化的业务结果。
10. 作为 Berkshire Server，我希望把 Runtime 执行事件交给业务层处理，以便业务层决定如何更新执行状态或对外响应。
11. 作为维护者，我希望 Runtime 和 Server 共享一致的 TypeScript、lint 与测试命令，以便在单仓库中可靠地开发和验证两个模块。
12. 作为维护者，我希望通过 `.env` 提供模型配置，并避免在日志或持久化内容中意外暴露凭据，以便本地及开发环境能安全执行真实模型请求。

## Implementation Decisions

- 保持两个模块的职责边界。Runtime 不依赖 Berkshire Server，不包含业务逻辑、HTTP、数据库、用户认证或业务任务管理。Server 不直接依赖或调用 DeepSeek Harness SDK。
- 使用 TypeScript 和现有 pnpm workspace。Node.js 最低版本采用 26；采用用户指定的最新 DeepSeek Harness SDK。
- `dsh-runtime` 是可由其他应用引用的库包，公开稳定的 Runtime、Session、输入、结果、事件和错误类型。内部使用官方 `DeepSeekHarness` API 管理 Harness 运行子进程。
- Runtime API 保持最小。支持实例初始化、Session 创建或恢复、一次输入执行、执行事件通知和实例关闭。具体类型应围绕官方 SDK 当前能力封装，不扩展成通用 Agent 编排框架。
- `berkshire-server` 是 HTTP 服务，使用 Hono。Hono 及 Node HTTP adapter 归 Server 所有，不放入 Runtime。
- Server 使用 Prisma 和 SQLite 持久化业务侧数据。最低范围为业务 Session 与 Runtime Session 的关联、执行状态、最终结果及必要时间信息。Runtime 不接触 Prisma 或 SQLite。
- 使用 Zod 校验 Runtime 公共输入和 Server 外部请求或环境配置。避免在两个模块间重复维护同一份业务规则。
- 使用 Oxlint 做仓库 lint，补充 Vitest 作为自动化测试工具，并提供类型检查和构建脚本。测试应关注外部可观察行为。
- 运行形态为一个 Berkshire Server 进程内直接调用 Runtime。Runtime 实例和 Harness 子进程的创建、复用、关闭由 Server 生命周期显式管理。
- HTTP 最小接口用于创建或提交执行并取得结果。执行状态和结果由 Server 管理。是否向 HTTP 调用方流式转发事件由实现时遵循最小需求，Runtime 仍须提供事件回调或等效通知入口。
- 使用 `.env` 中已有的真实模型配置做集成验收。密钥不得输出、写入 spec、作为测试快照提交或写入普通日志。
- 用户已确认 Node.js 26+ 与采用最新 Harness 版本，因此本 spec 不增加旧 Node 或多版本 SDK 兼容要求。

## Testing Decisions

- 主要集成 seam 是 Berkshire Server 调用 Runtime 的公开 API。集成测试验证请求进入后能执行 Harness、关联 Session、持久化状态与结果，并正确处理完成或失败。
- 使用真实 Harness 和 `.env` 中配置的模型做受控端到端冒烟测试，验证当前 SDK、运行时启动配置和真实执行链路。测试不得打印凭据，且应避免把模型回答内容作为脆弱断言；断言执行完成、结果非空或协议约定的可观察字段。
- Runtime 使用 fake Harness 或可注入 SDK seam 做确定性单元测试，覆盖成功结果、事件传递、初始化失败、执行失败以及关闭回收。fake 测试不能取代真实 Harness 冒烟测试。
- Server 测试覆盖 HTTP 输入校验、Runtime 调用、Session 标识关联、持久化结果和错误映射。数据库测试使用独立临时 SQLite 数据文件，避免污染开发数据。
- 测试仅验证公开行为和持久化后的可观察结果，不锁定内部类结构、私有函数或具体 SDK 实现细节。
- 现有仓库没有可复用的应用测试先例，相关测试需随两个基座模块首次建立。

## Out of Scope

- 独立 Worker、消息队列、分布式任务调度和多进程横向扩容。
- 多租户认证与授权、完整用户管理和复杂业务任务工作流。
- Agent 市场、动态 Agent 编排、通用多 Harness Provider 抽象和插件管理界面。
- 复杂重试、幂等平台、断点恢复、事件重放或完整事件溯源。
- 生产级监控平台、分布式追踪、计费和用量配额。
- 前端 UI 及超出最小调用所需的完整 API 产品化设计。

## Further Notes

- 官方 Harness SDK 通过 stdio JSON-RPC 管理 Harness 子进程，因此“Server 进程内引用 Runtime”不等于 Harness 与 Server 必须处于同一个操作系统进程。
- SDK 的通知、最终结果和错误细节可能随上游 API 演进。Runtime 应只暴露业务调用所需的稳定子集。
- SQLite 适用于当前单进程基座。将来若部署形态变成多实例或并发写入明显增加，应由 Server 的持久化层评估迁移，不应让 Runtime 感知数据库变化。
