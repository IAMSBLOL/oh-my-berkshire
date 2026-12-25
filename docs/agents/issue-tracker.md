# Issue 追踪：本地 Markdown

本仓库的 issues 和 specs 以 Markdown 文件存放在 `.scratch/` 下。

## 约定

- 每个 feature 一个目录：`.scratch/<feature-slug>/`
- spec 文件为 `.scratch/<feature-slug>/spec.md`
- 实现用的 ticket 一张一个文件，放在 `.scratch/<feature-slug>/issues/<NN>-<slug>.md`，从 `01` 开始编号，绝不合并成单个 tickets 文件
- 普通开发票在文件顶部用独立的纯文本行记录 `Status:`、`Progress:` 和 `Blocked by:`。有父任务时再写 `Parent: NN`。字段之间留空行，便于 Markdown 显示。
- 评论与对话历史追加到文件末尾的 `## Comments` 标题下
- issue 与 spec 随对应代码纳入版本控制，不要忽略 `.scratch/`。跨机器交接前应将代码与任务记录推送到同一分支，并在另一台机器同步该分支。Agent 仅在用户明确要求时提交或推送。

## 开发任务的选择与交接

`Status` 沿用 [五个 triage 标签](triage-labels.md)，其中 `ready-for-agent` 表示规格可供 Agent 执行。领取、暂停和完成只更新独立的 `Progress` 字段。

| Progress | 含义 | 接续动作 |
| --- | --- | --- |
| `pending` | 尚未开始，包括等待正常前置任务的票 | 前置任务全部完成后可开始 |
| `in-progress` | 已开始，尚有工作 | 根据分支、评论和实际改动确认归属后接续 |
| `blocked` | 遇到阻止继续执行的具体问题 | 记录原因和解除条件，确认问题消除后恢复 |
| `done` | 全部验收项已满足且有验证记录 | 默认跳过，发现记录与代码不符时核实差异 |

1. **区分父子和依赖。** `Parent` 仅表示归属。父任务汇总范围和验收项，不参与自动选票。全部子任务完成且父任务验收通过后才可将父任务标为 `done`。
2. **核对依赖。** 无前置写 `Blocked by: None`，多个前置写 `Blocked by: 03, 06`。编号引用同一 feature 下的票，按依赖关系确定顺序。只有前置票均为 `done` 且交付已在当前分支可用时才能开始。编号缺失、循环引用或代码尚未同步时，指出具体障碍。
3. **选择任务。** 优先处理用户指定的票或模块。只说“继续开发”时，优先接续当前分支能确认归属的未完成工作。否则选择范围内 `ready-for-agent`、`pending` 且前置已满足的子任务。同一开发线有多个候选时选编号最小的票。多条开发线无法区分时先确认，不抢占他人的进行中任务。
4. **开始与交接。** 开始时改为 `in-progress`，在 `## Comments` 追加日期、分支和负责范围。完成或中断时逐项勾选已验证的验收项，追加已完成内容、验证命令及结果、未验证事项、阻塞原因和下一步。保留原始需求及过往评论。普通暂停保持 `in-progress`，遇到实际阻塞才改为 `blocked`。

本地 Markdown 无法在不同机器间自动加锁。并行开发前约定各自的票和分支，交接时核对远端已同步的记录。无需另建全局进度文件。

## 当技能要求“发布到 issue tracker”

在 `.scratch/<feature-slug>/` 下新建文件（目录不存在就先创建）。

## 当技能要求“获取相关 ticket”

读取所引用路径对应的文件。用户通常会直接给出路径或 issue 编号。

## Wayfinding 操作

以下约定仅用于 `/wayfinder` 的地图任务。`claimed` 和 `resolved` 仅用于此流程，普通开发票使用上面的 `Progress`。**地图（map）**是一个文件，每张 ticket 对应一个 **子（child）** 文件。

- **地图（Map）**：`.scratch/<effort>/map.md`（承载 Notes / Decisions-so-far / Fog 正文）。
- **子 ticket（Child ticket）**：`.scratch/<effort>/issues/NN-<slug>.md`，从 `01` 开始编号，正文写问题。`Type:` 行记录 ticket 类型（`research`/`prototype`/`grilling`/`task`）；`Status:` 行记录 `claimed`/`resolved`。
- **阻塞（Blocking）**：靠近顶部的 `Blocked by: NN, NN` 行。当它列出的每个文件都是 `resolved` 时，该 ticket 解除阻塞。
- **前沿（Frontier）**：扫描 `.scratch/<effort>/issues/`，找出未关闭、未被阻塞且未被领取的文件；编号最小者优先。
- **领取（Claim）**：把 `Status:` 设为 `claimed` 并保存，然后才开始任何工作。
- **解决（Resolve）**：在 `## Answer` 标题下追加答案，把 `Status:` 设为 `resolved`，然后在地图 `map.md` 的 Decisions-so-far 中追加一条上下文指针（要点 + 链接）。
