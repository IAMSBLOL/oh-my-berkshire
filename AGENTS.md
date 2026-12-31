## Agent skills

### Issue tracker

issues 与 specs 以本地 Markdown 文件的形式存放在 `.scratch/<feature-slug>/` 下。详见 `docs/agents/issue-tracker.md`。

### Triage labels

triage 沿用五个默认的 canonical 标签：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。详见 `docs/agents/triage-labels.md`。

### Domain docs

采用 single-context 布局：根目录一份 `GLOSSARY.md`，ADR 放在 `docs/adr/`。详见 `docs/agents/domain.md`。

## 文档语言

本仓库所有文档一律使用中文，包括 README、`docs/` 下的文档以及 issue / spec 文件。代码标识符、文件路径、命令、技能名和标签名保持原文。

## 项目与模块边界

当前 MVP 由两个模块组成。依赖方向为 `berkshire-server` → `dsh-runtime` → DeepSeek Harness SDK。

- `apps/dsh-runtime` 是可独立引用的 TypeScript 库。用最新官方 SDK 的 `DeepSeekHarness` 实例管理 Harness Session、执行、事件、结果、错误和子进程回收。公共 API 使用自身类型。保持与 HTTP、数据库、用户权限和 Berkshire 业务解耦。
- `apps/berkshire-server` 用 Hono 提供 HTTP 接口，用 Prisma 和 SQLite 管理业务 Session 关联、执行状态与结果。Server 创建、复用并关闭 Runtime，只通过 workspace 包的公开 API 调用它。禁止直接调用 SDK、引用 Runtime 内部实现或重复实现执行逻辑。
- 本阶段暂不涉及 `apps/berkshire-web`。除非用户明确要求，保持 `ai-berkshire` 参考资料不变。

## 接续开发

用户要求继续开发时，以仓库中的记录为依据，跨机器接续无需依赖旧会话。

1. 检查当前分支、工作区改动、相关提交和目标目录的开发规范。阅读对应 feature 的 `spec.md`、目标 ticket 全文及评论，核对直接前置任务。
2. 按 [任务接续规则](docs/agents/issue-tracker.md#开发任务的选择与交接) 选择可执行的子任务。用户指定模块时只在该范围内选择。核对实际代码和测试，确认哪些验收项已经满足，哪些仍需实现。
3. 沿用已确认的设计，直接从剩余工作继续。遇到会改变业务行为的需求冲突或无法判断应接手哪条开发线时，先向用户澄清。
4. 只实现当前票的验收范围。用户要求连续开发时，每完成一张票就更新交接记录，再判断下一张票是否可做。

## 并行开发与编码

- Runtime 与 Server 按共同公开契约独立开发和测试。Runtime 可用 fake Harness，Server 可用 fake Runtime。真实装配和端到端验收由联调票负责。
- 仅修改任务所需的模块。涉及公共契约、根配置或锁文件时，先核对并保留其他开发者的改动。契约变更须同步记录对调用方的影响。
- 使用 Node.js 26+、pnpm workspace、TypeScript 严格模式和 ESM。用 Zod 校验外部输入及配置，优先通过类型收窄处理未知数据，避免 `any`。明确区分错误类别，不静默吞掉异常。
- 优先使用已有依赖与 Node.js 原生能力。保持改动精简，避免无关重构或为未来需求预设抽象。引入核心框架时说明必要性。

## 编码可读性与注释

- 可读性优先：命名直接表达意图，控制流保持扁平清晰，避免晦涩缩写（SDK、dsh 等领域既定缩写除外）、层层嵌套的三元表达式和需要反复推演才能理解的写法，以不熟悉该模块的人无需追问即可读懂为准。较复杂的逻辑先拆成命名清晰的步骤或小函数，再补充注释。
- 写代码尽量写注释，注释本身也要清晰可读：优先说明“为什么这样做”，按需交代不变量、生命周期与并发假设、错误分类和边界条件；用简洁准确的完整句子写，避免只有作者才懂的缩写和模糊指代，不复述代码字面上的操作。自解释的命名与一眼可见的赋值不必逐行注释。
- 本次新增或修改的导出类型、函数和方法用 JSDoc 说明职责，函数和方法还要说明参数、返回值与可能抛出的错误；不强制使用 `@param`、`@returns`、`@throws` 标签，但同一文件内保持同一种写法。文件顶部用块注释说明模块职责与它不负责什么；含义不自明或需要维护不变量的类字段用注释说明。
- 注释使用中文，代码标识符、文件路径、命令、错误码、工具指令（如 `// no-excuse-ok: catch`）和自动生成代码的注释保持原文；JSDoc 标签保持原有形式。注释必须随代码同步修改，行为变化时一并更新，不保留过时注释。
- 只给本次改动新增或修改的代码补写或更新注释；未改动的代码不顺手补注释，也不重写无关代码的注释风格。

## 验证与交付

- 用 Vitest 覆盖当前验收项，验证公开行为与可观察结果。默认测试可离线运行，数据库测试使用独立的临时 SQLite 文件。真实模型冒烟测试单独运行，不能用测试替身代替真实联调验收。
- 先检查实际可用的脚本。按改动范围执行 `pnpm lint`（Oxlint）、`pnpm typecheck`、`pnpm test`、`pnpm build` 或对应包的检查。记录实际命令、结果和未运行原因。占位脚本不算验证，禁止为通过检查而弱化断言或跳过失败用例。
- 本地模型配置来自仓库根目录的 `.env`，变量名和无敏感值的示例维护在 `.env.example`。不要在日志、响应、快照或文档中输出凭据。不要提交 `.env`、开发数据库或 Harness 运行数据。
- 完成或中断时，更新当前 ticket 的 `Progress`、验收清单和 `## Comments`。交接信息随对应代码一起纳入版本控制。仅在用户明确要求时提交或推送。

## 提交规范

提交信息严格遵循 Conventional Commits 1.0.0：`<type>(<scope>): <description>`，其中 `scope` 可省略。

- `type` 仅使用 `feat`、`fix`、`docs`、`style`、`refactor`、`perf`、`test`、`build`、`ci`、`chore`、`revert`；`scope` 使用模块名或改动范围（如 `runtime`、`server`、`agents`）。
- `description` 使用中文，简洁说明本次改动，结尾不加句号；正文和 footer 与标题之间空一行。
- 破坏性变更在 `type`/`scope` 后加 `!`，并在 footer 中写 `BREAKING CHANGE: ...`。
