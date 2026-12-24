# 领域文档

本仓库的工程技能在探索代码库时，应如何使用本仓库的领域文档。

本仓库采用 **single-context** 布局：仓库根目录只有一份 `GLOSSARY.md` 和一份 `docs/adr/`。

## 探索之前先读这些

- **`GLOSSARY.md`**（位于仓库根目录）。
- **`docs/adr/`**：阅读与你即将改动的领域相关的 ADR。

如果这些文件不存在，**保持静默继续**，不要提及其缺失，也不要主动建议一开始就创建它们。`/domain-modeling` 技能（经由 `/grill-with-docs` 与 `/improve-codebase-architecture` 触达）会在术语或决策真正确定下来时按需创建它们。

## 文件结构

```
/
├── GLOSSARY.md
├── docs/adr/
│   ├── 0001-event-sourced-orders.md
│   └── 0002-postgres-for-write-model.md
└── apps/
```

## 使用 glossary 中的词汇

当你的输出要命名一个领域概念时（无论是 issue 标题、重构提案、假设还是测试名称），使用 `GLOSSARY.md` 中定义的术语。不要漂移到 glossary 明确避免的同义词。

如果你需要的概念还不在 glossary 中，这是一个信号：要么你在发明项目并不使用的语言（应当重新考虑），要么这里存在真实的空白（记录下来，交给 `/domain-modeling`）。

## 指出 ADR 冲突

如果你的输出与某个已有 ADR 相矛盾，请明确指出，而不是悄悄覆盖它：

> _与 ADR-0007（event-sourced orders）相矛盾，但值得重新开启，因为……_
