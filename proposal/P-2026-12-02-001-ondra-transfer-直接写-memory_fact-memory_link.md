---
id: P-2026-12-02-001
kind: defect
status: proposed
created: 2026-12-02
actionable: true
---

# ondra-transfer 直接写 memory_fact / memory_link

## 现状
`memory_fact` 与 `memory_link` 的属主是 `ondra-memory-core`（以及 `memory-intake` / `memory-dedupe` 这几条写路径）。
`ondra-transfer` 是**导入导出**页，它自己拼 SQL 往这两张表里写：

- 导入时 `insert into memory_fact (…)`；
- 已存在同文同人时 `update memory_fact set …`（同步封存/修订/使用记录）；
- 关系边 `insert into memory_link …`。

后果不是「数据坏了」，而是**没有单一真源**：memory-core 里的不变量（salience 归一、
`last_seen_at` 的推进规则、`sealed` 的语义、去重索引）在 transfer 这条路上**一条都不走**。
两台电脑互相导入几次之后，会出现「同一个 fact 在两库的 stability 不同」，
而没有任何代码能判断哪个对。

## 证据
- `lib/plugins/ondra-core/ondra-ui/ondra-transfer/ui/transfer_engine_io.dart:1203` — `insert into memory_fact (` —— 拼 SQL 插入
- `lib/plugins/ondra-core/ondra-ui/ondra-transfer/ui/transfer_engine_io.dart:1243` — `update memory_fact set ` —— 拼 SQL 更新
- `lib/plugins/ondra-core/ondra-ui/ondra-transfer/ui/transfer_engine_io.dart:1285` — `insert into memory_link ` —— 关系边也自己写
- `tool/check_write_owners.py` — 门禁已把 transfer 登记为这两张表的显式例外，所以现在是「已知违规」而不是「漏检」

## 建议
两条路选一条，不要两条都走：

**A（推荐）走 memory-core 的写接口**：把「导入一条 fact」变成一次带语义的调用
（`upsertFact(sourceRawId, …)` + `mergeLinks(…)`），让不变量留在属主里。
transfer 只负责读文件、校验、分批提交。

**B 显式共享属主**：如果导入必须绕过语义（例如要原样恢复 `sealed`/`last_hit_at`），
那就在 `memory-core` 里开一个**只给 transfer 用**的 `restoreFacts()`，
并把 `TABLE_OWNERS['memory_fact']` 改成 `{memory-core, memory-intake, memory-dedupe, transfer}`。
这样门禁不再报「例外」，而是记录**两个合法属主**。

## 风险 / 不做的后果
不做的后果：跨机迁移越多，两套不变量分叉越深；等到需要「哪边是对的」时已经无法判断。
做 A 的风险：导入路径要处理「目标库已有同 id」的冲突，可能比现在慢（逐条 vs 拼一条 SQL）；
做 B 的风险：`restoreFacts()` 一旦被别的模块顺手用上，就退化成现在的样子。

---

由系统生成，**未应用**。是否采纳由人决定。
