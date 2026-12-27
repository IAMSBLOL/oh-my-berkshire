# 03 接入 DeepSeek Harness SDK 与 Runtime 生命周期

Status: ready-for-agent

Progress: done

Parent: 01

Blocked by: 02

## 目标

作为 Runtime 使用方，可以使用官方最新 DeepSeek Harness TypeScript SDK 执行真实 Agent 输入，复用 Session，观察执行通知，并在 Runtime 关闭时可靠回收 Harness 子进程。

## 验收标准

- [x] Runtime 内部接入官方 `DeepSeekHarness` 高层 API
- [x] 支持按配置启动 Harness，并将模型及运行配置限制在 Runtime 配置边界内
- [x] 支持创建或恢复 Session，并将 SDK 结果转换为 Runtime 公共结果
- [x] 将 SDK 通知转换为 Runtime 公共事件，不向调用方泄漏不必要的 SDK 类型
- [x] 将初始化、执行、超时、协议和传输失败转换为 Runtime 标准错误
- [x] `close()` 可重复调用，并能回收 Harness 子进程
- [x] fake Harness 测试继续通过，且 SDK 适配代码有针对性的确定性测试
- [x] 使用本地模型配置单独运行 Runtime 冒烟测试，验证真实执行、事件和资源回收，无需启动 Server，不输出凭据

## Comments

- 2026-12-26，分支 `master`，接续已完成的 02。负责 Runtime 的官方 SDK 适配、错误与生命周期、离线测试和独立冒烟验收。改动前 `pnpm test` 通过 2 个文件、6 个测试。
- 接入 `@deepseek-ai/dsh-sdk-client` `0.4.0-alpha.2`。`createRuntime` 默认构造官方 SDK Runtime，保留注入 Harness 的测试路径。通过 SDK `start()` 验证启动；支持创建与恢复 Session、转换 assistant 文本通知和执行结果，并检查 Session 标识一致。
- Runtime 配置增加 provider、模型端点、协议、凭据环境变量名、Harness home/profile、启动与关闭超时。OpenAI 兼容自定义 provider 配置使用临时 YAML patch，patch 中只保存凭据环境变量名，SDK 子进程沿用环境变量值。Runtime 关闭会等待已登记的操作，关闭 SDK 并清理临时 patch。
- SDK 超时、协议、JSON-RPC、传输和执行错误映射到 Runtime 错误。配置的凭据值会从错误消息中删敏。新增 SDK adapter 和 close 重入/在途操作确定性测试，保留原有 fake Harness 测试。
- 验证通过：`pnpm lint`、`pnpm typecheck`、`pnpm test`（3 个文件，18 个测试）、`pnpm build`。TLA-ts 命令 `npx --yes tla .scratch/dsh-agent-runtime-base/runtime-close.tla.ts -noTE` 完成 47 个状态、24 个不同状态的检查，无不变量错误。关闭等待在途操作的测试经移除等待逻辑验证会失败，变更已恢复。
- 已新增 `pnpm --filter dsh-runtime smoke`，独立加载根目录 `.env` 执行真实模型请求并检查结果、通知及关闭。当前根目录没有 `.env`，因此真实 Harness、模型请求及其子进程回收仍未验收；冒烟命令按预期因缺少 `OPENAI_BASE_URL`、`OPENAI_API_KEY`、`OPENAI_MODEL`、`OPENAI_API_PROTOCOL` 失败，不输出凭据。补齐本机 `.env` 后重跑该命令即可继续验收。
- 2026-12-26 接续：用户已补充根目录 `.env`。检查实际 SDK profile 后发现临时 provider patch 必须用 `insert` 新增带唯一 `id` 的 provider 行；原 patch 未按该结构组合，导致启动时报告 provider 未注册。已修复 patch 生成并增加真实 SDK profile 握手回归测试，该测试不发模型请求；修复前按 SDK profile 验证失败，修复后通过。
- 真实 Runtime 冒烟通过：`pnpm --filter dsh-runtime smoke` 使用本地配置完成模型请求，验证结果、assistant output 通知及 `close()`，无需启动 Server，输出未包含凭据。
- 最终验证通过：Node.js `v26.15.0`、pnpm `12.26.0` 下执行 `pnpm lint`、`pnpm typecheck`、`pnpm test`（3 个文件、20 个测试通过）、`pnpm build`；`git diff --check` 和 skill `check-test-junk.ts` 均无发现。
- skill `check-no-excuse-rules.ts` 未能运行：该检查器依赖 TypeScript 7 的 `typescript/async` 与 `typescript/ast` API，而本仓库锁定 TypeScript `5.9.3`。没有为此升级仓库依赖；仓库自身 lint、typecheck、test 与 build 检查均通过。
- 2026-12-27，分支 `master`，接续 03 的文件规模复核。当前 SDK 适配测试文件有 251 行非空代码，已确认需按测试职责拆分；本次仅将真实 SDK provider profile 握手测试移至独立测试文件，不改变 Runtime 行为，并重新运行相关验证。
- 2026-12-27 复核完成：真实 SDK provider profile 握手测试已拆至 `sdk-provider-profile.test.ts`。`sdk-harness.test.ts` 为 228 行非空代码，新文件为 28 行。
- 验证通过：Node.js `v26.15.0`、pnpm `12.26.0` 下运行 `pnpm lint`、`pnpm typecheck`、`pnpm test`（4 个文件、20 个测试通过）、`pnpm build`，并运行 `git diff --check` 与 `check-test-junk.ts`，均无发现。provider patch 的回归变异使 profile 测试按预期失败，恢复后目标测试通过，生产文件已逐字节还原。
- 根目录 `.env` 已补齐，`pnpm --filter dsh-runtime smoke` 的真实模型请求、assistant output 通知和 `close()` 验收沿用 2026-12-26 已通过记录；本次纯测试文件拆分未重复调用模型。TypeScript LSP 未安装，本次以仓库 `pnpm typecheck` 验证类型。`check-no-excuse-rules.ts` 仍受其依赖 TypeScript 7 API 与仓库锁定 TypeScript `5.9.3` 不兼容影响。
- 2026-12-27，按 DSH 官方持久化 patch 设计调整。移除 Runtime 启动时创建和关闭时删除临时 provider patch 的逻辑，新增仓库管理的 `apps/dsh-runtime/patches/openai-compatible.patch.yml`。Runtime 通过 `patchFiles` 传递固定 patch 路径，冒烟测试支持 `BERKSHIRE_DSH_PATCH_FILE` 选择配置，未设置时使用默认 patch。patch 通过 `!!js` 从进程环境读取地址、协议和模型，密钥仍只通过 `OPENAI_API_KEY` 环境变量提供。
- 2026-12-27 最终复核：`pnpm lint`、`pnpm --filter dsh-runtime typecheck`、`pnpm test`（4 个文件、20 个测试）、`pnpm build`、`git diff --check` 及 skill `check-test-junk.ts` 均通过。`pnpm --filter dsh-runtime smoke` 再次使用 `.env` 指定的固定 patch 完成真实模型执行、assistant output 通知和 `close()` 回收验收，未打印凭据。
- 本机 `pnpm install --frozen-lockfile --offline` 因 pnpm store 缺少 `fast-deep-equal` 的 registry metadata 未完成。使用 `--trust-lockfile` 重新链接依赖后，pnpm 报告忽略依赖构建脚本；仓库检查和真实 smoke 随后均成功运行。skill 的 `check-no-excuse-rules.ts` 仍与仓库 TypeScript `5.9.3` 不兼容，沿用前述记录，未升级依赖。
