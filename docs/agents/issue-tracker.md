# Issue 追踪：本地 Markdown

本仓库的 issues 和 specs 以 Markdown 文件存放在 `.scratch/` 下。

## 约定

- 每个 feature 一个目录：`.scratch/<feature-slug>/`
- spec 文件为 `.scratch/<feature-slug>/spec.md`
- 实现用的 ticket 一张一个文件，放在 `.scratch/<feature-slug>/issues/<NN>-<slug>.md`，从 `01` 开始编号，绝不合并成单个 tickets 文件
- triage 状态记录在每个 issue 文件顶部的 `Status:` 行（角色字符串见 `triage-labels.md`）
- 评论与对话历史追加到文件末尾的 `## Comments` 标题下
- issue 与 spec 文件纳入版本控制：保持提交并推送；不要把 `.scratch/` 加进 `.gitignore`

## 当技能要求“发布到 issue tracker”

在 `.scratch/<feature-slug>/` 下新建文件（目录不存在就先创建）。

## 当技能要求“获取相关 ticket”

读取所引用路径对应的文件。用户通常会直接给出路径或 issue 编号。

## Wayfinding 操作

供 `/wayfinder` 使用。**地图（map）**是一个文件，每张 ticket 对应一个 **子（child）** 文件。

- **地图（Map）**：`.scratch/<effort>/map.md`（承载 Notes / Decisions-so-far / Fog 正文）。
- **子 ticket（Child ticket）**：`.scratch/<effort>/issues/NN-<slug>.md`，从 `01` 开始编号，正文写问题。`Type:` 行记录 ticket 类型（`research`/`prototype`/`grilling`/`task`）；`Status:` 行记录 `claimed`/`resolved`。
- **阻塞（Blocking）**：靠近顶部的 `Blocked by: NN, NN` 行。当它列出的每个文件都是 `resolved` 时，该 ticket 解除阻塞。
- **前沿（Frontier）**：扫描 `.scratch/<effort>/issues/`，找出未关闭、未被阻塞且未被领取的文件；编号最小者优先。
- **领取（Claim）**：把 `Status:` 设为 `claimed` 并保存，然后才开始任何工作。
- **解决（Resolve）**：在 `## Answer` 标题下追加答案，把 `Status:` 设为 `resolved`，然后在地图 `map.md` 的 Decisions-so-far 中追加一条上下文指针（要点 + 链接）。
