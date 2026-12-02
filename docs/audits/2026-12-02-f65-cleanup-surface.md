# F65 · 忘记的清理面（§6.3.6 一次数清单）

日期：2026-12-02 · 台账新卡 `F65`（手册 1704「忘记的清理面（一次数清）」）。

## A 判定

手册列了七项：`memory_fact` 正文删行写墓碑、`memory_raw` 不删但标 `redacted=1`、
`memory_link` 入边出边全删、钉子先解、图扩散缓存失效、注入去重表失效、
**墓碑只留 hash 与原因（不含正文）**。实测三项不符：

1. 墓碑写了 `text: [...text].slice(0,200)` —— 留了 200 字可读残文，违反「不含正文」；
2. `memory_raw` 没有 `redacted` 列，标不了；
3. 边清理只在 `memory-audit.forget()` 里做，直接调 `core.forget()` 的路径（heal 自愈）不清理边。

## B 动作

1. `RAW_TABLE` 补 `redacted INTEGER NOT NULL DEFAULT 0`（`ensure()` 自动 ALTER）。
2. 墓碑 `text` 改为 `null`，只保留 `digest`（32 位内容哈希）与 `reason`。
3. `forget()` 事务内补一步：按 `source_raw_id` 把对应 `memory_raw` 行标 `redacted=1`；
   找不到原文行只 warn，不连坐遗忘本身。
4. 边清理**不放进 core**：`memory_link` 的写入归属是 `ondra-memory-graph` / `ondra-transfer`，
   core 直接删边会让 `check_write_owners.py` 判双写者。边由 `memory-audit.forget()`
   调 `graph.forgetOf()` 完成（已有）。

## C 证据

```
$ ./runtime/macos-arm64/node /tmp/t-clean.mjs        # 真库 .backup 副本
ENSURE_ISSUES= []
RAW_BEFORE= 0
TOMBSTONE_TEXT= null DIGEST_LEN= 32 REASON= 用户要求忘记这段
RAW_AFTER_REDACTED= 1
[exit=0]

$ ./runtime/macos-arm64/node /tmp/t-ensure.mjs        # 真库
ENSUE= []
$ sqlite3 ~/.ondra/user/ondra.db "select count(*) from pragma_table_info('memory_raw') where name='redacted';"
1

$ tool/typecheck_plugins.sh → 插件类型自检通过 [0]
$ python3 tool/check_write_owners.py → OK 32 tables [0]
```

## D 对账

- PASS：墓碑不再含正文（`TOMBSTONE_TEXT= null`），哈希与原因保留，防复活能力未减。
- PASS：`memory_raw.redacted` 列在生产 DDL 与真库都在，遗忘后原文行标 1（`0 → 1`）。
- PASS：写侧归属没有被破坏：core 不碰 `memory_link`，门禁仍 `OK 32 tables`。
- 未做：图扩散缓存失效、注入去重表失效——这两个是服务层内存缓存，
  需要 `ondra-prompt-inject` / `ondra-memory-graph` 订阅遗忘事件，
  当前没有事件总线，记为未做而不是「等价」。
- 未做：钉子先解只在 `memory-audit.forget()` 路径成立；`core.forget()` 直调路径不解钉，
  因为钉子表归 `ondra-memory-audit`，core 越界写会破坏归属。
- 口径：手册说「内存删行」，实现是 `status=deleted` 逻辑删除（§6.3.7 路径 2 要求 30 天回收站），
  两处冲突时按 §6.3.7 的可逆性优先，墓碑与日志仍写，正文不再可读。