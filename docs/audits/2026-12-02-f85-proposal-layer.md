# F85 · §6.3.8 提案落地机制：版本链通、校验门缺（判定卡）

日期：2026-12-02 · 台账 `F85`（手册 1730–1758）。

## A 判定

这一轮本来要做 `proposal-reject` 审计（`AUDIT_ACTIONS` 里九个值中仍缺的三个之一）。
手册 1738 给了逐字规格：

> 3. 校验失败直接丢弃，不重试、不退回，写 `audit_log`（`proposal_id` / 原因 / 字段名 /
>    来源 / 时间 / 原提案摘要 ≤200 字 / 处置=discard）。

要写这个审计，得先找到「校验失败」那个判断点。找的过程分三层：

**第一层：字段存在吗？**

```
$ grep -rn "snapshot_checksum\|proposal_id\|schema_version" --include=*.js --include=*.sql \
    plugin-profile/node_modules/@ondra/
[命中=0]
```

**零命中。** 全仓（含 SQL）没有任何一处出现这三个字段名。再查近义词：

```
$ grep -rn "checksum\|version_mark\|versionMark" --include=*.js \
    plugin-profile/node_modules/@ondra/*/lib/
[无输出]
```

**第二层：表在吗？**

`memory_revision` **在**，而且有 6 行、有写入方：

```
$ sqlite3 ~/.ondra/user/ondra.db "pragma table_info(memory_revision);"
id fact_id version op text summary tags evidence reason by replaced_at superseded_by

$ grep -n "TABLE_REVISION" .../repository.js
881:  const live = this.store.select(TABLE_REVISION, {...  superseded_by is null ...});
892:  this.store.update(TABLE_REVISION, {...}, { superseded_by: version });
894:  this.store.insert(TABLE_REVISION, {...});
```

`writeRevision()` 实现了手册 1758 行的版本链纪律：取 `superseded_by IS NULL` 的最新一版、
版本号 +1 不跳号、旧版打上 `superseded_by`。**版本链是通的。**

**第三层：所以缺的是什么？**

缺的是**提案本身**这一层：

| 手册 §6.3.8 硬规则 | 现状 |
|---|---|
| 1. 带幂等键 `proposal_id`，同 ID 重复提交只落地一次 | **无**（无字段、无去重） |
| 2. 落地校验 `summary_hash` / `snapshot_checksum` / `schema_version` | **无**（三个字段零命中） |
| 3. 校验失败写 `audit_log`（六字段 + 处置=discard） | **无**（没有校验点可挂） |
| 4. 失败不进保护锁状态机、不设 `rejected` 状态 | 无从判断（状态机本身在 `archive-state.js`） |
| 5. 快照首写后只读，只可追加 `version_mark` | **无**（无快照实体） |
| 6. 所有 JSON 用「临时文件 + rename」原子替换 | 未查（本轮未覆盖） |
| 7. 单写多读，写者只能是记忆底座 | 未查（本轮未覆盖） |

**提案这个实体本身不存在。** 记忆是直接从「原话 → 提炼 → `addFact`」写进去的，
中间没有「提案」这一站，也就没有校验、没有幂等键、没有快照 checksum。
`proposal` 这个词在代码里只出现在一处，是判重返回的 `merge-proposal`（一个分类标签），
和 §6.3.8 的提案不是一回事。

## B 动作

**本轮不实现。** 理由不是「太难」，是三条具体的：

1. **没有调用方。** 提案从哪来？手册 §6.3.8 的上游是「记忆底座接收外部提案」，
   外部是提炼器和观察器。`explain` 的教训就在上一张卡：链路通、零调用方，
   写出来的代码一行也不会执行。先造一套没有生产者的校验门，等于给自己造一个
   「已实现」的假象。
2. **schema 得人定。** `proposal_id` 放哪张表？新建 `memory_proposal` 表，
   还是塞进 `memory_revision`？`snapshot_checksum` 算的是哪份快照（core.md？
   整库备份？）——手册没给。选一个就是编，而编出来的 schema 比缺 schema 更难改。
3. **`rejected` 状态与 §6.3.8 规则 4 冲突要人裁决。** 规则 4 说「不设 `rejected` 状态」，
   但没说校验失败的那条提案记录要不要留。手册 171 行又说「看去重日志与审计日志有没有行」
   是判断写入路径通不通的唯一方法——两处要一起读才不矛盾，这属于裁决范围。

## C 证据

三层排查的命令与退出码已在 A 段逐条列出。关键三条：

```
[命中=0]                                    # proposal_id / snapshot_checksum / schema_version
6                                           # memory_revision 行数（表在用）
881 / 892 / 894                             # TABLE_REVISION 的 select / update / insert
```

## D 对账

- **判定：§6.3.8 的提案落地机制整体未实现。** 不是「审计没接」，是没有提案这一层。
  版本链（§6.3.9 的 `memory_revision`）实现了，提案门（§6.3.8 的七条硬规则）没有。
- PASS（已实现的）：`writeRevision()` 的版本号不跳号、旧版打 `superseded_by`、
  只认 `superseded_by IS NULL` 的那一版。
- **未做**：规则 6（临时文件 + rename 原子替换）、规则 7（单写多读）本轮**没有查**，
  不能记成「已实现」也不能记成「未实现」。这是两张独立的卡。
- **未做**：`proposal-reject` 审计因此没有落点。`AUDIT_ACTIONS` 九个值，已用六个，
  剩 `grant-change` / `export-delete` / `proposal-reject`——最后这个要等提案层先存在。
- 为什么把这张卡写成判定而不是动作：目标要求「穷举未完成条目」。这一条是**真未完成**，
  且是结构性的（缺一层架构），不是补几行代码能了的事。写成「已补审计」才是假报告。