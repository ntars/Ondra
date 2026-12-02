# F69 · 关系阶段改按 `stage_since` 计时（§6.1.2 表结构漂移）

日期：2026-12-02 · 台账 `F69`（手册 1257–1258）。

## A 判定

手册 §6.1.2 的 `relationship` 表有五列：`peer_id / trust / stage / stage_since / created_at`。
真库实际六列：`peer_id / trust / stage / known_days / first_seen_at / updated_at` ——
`stage_since` **不存在**（换成了 `known_days` 等）。

后果不是「少一个字段」，而是判据被迫换了语义：
`touch()` 原本用 `knownDays >= gate.days` 判升级，即「**认识**满 N 天」；
`stage_since` 的语义是「**本阶段**满 N 天」。实测差异是真实的：

| 场景 | 累计天数判据 | 本阶段判据 |
|---|---|---|
| 认识 100 天、trust 0.9、刚进 stage 1 | 一次 touch 可连升到 5 | 只能升到 2，之后每级各等 1/3/14/30 天 |

手册要的是后者——阶段节奏是关系推进的节拍，不是信任值的副产品。

## B 动作

1. `types.js`：`RELATIONSHIP_TABLE` 补 `stage_since INTEGER NOT NULL DEFAULT 0`，
   并把注释改正（原注释写「列名与手册对齐，`days` 改叫 `known_days`」，实际手册那列叫
   `stage_since`，`known_days` 是源码新增）。
2. `service.js`：读时 `stage_since` 为 0 回退 `first_seen_at`（旧行回填前也能工作）；
   `fresh()` 带 `stageSince: at`；`touch()` 改用 `daysInStage` 判据，**循环内逐级重算**；
   写入带 `stage_since`。
3. 真库 `ensureTable` 加列（`addedColumns: ["stage_since"]`），并回填
   `UPDATE relationship SET stage_since = first_seen_at WHERE stage_since = 0`（`changes: 1`）。
4. 运行态包同步。

## C 证据

```
$ ./runtime/macos-arm64/node /tmp/t-stage.mjs
BEFORE= {"peerId":"owner","trust":0.9,"stage":1,"knownDays":100,"stageSince":86400000000,...}
AFTER_TOUCH= {"stage":1,"stageSinceDays":0,"trust":0.91}      # 本阶段 0 天，不给升
AFTER_4_DAYS= {"stage":2,"stageSinceDays":0}                  # 4 天 → 只升到 2
[exit=0]

# 修正前（daysInStage 在循环外算）：4 天从 1 直接跳到 3
AFTER_4_DAYS= {"stage":3,...}

$ ./runtime/macos-arm64/node /tmp/t-rel-ensure.mjs
PLAN= {"table":"relationship","created":false,"addedColumns":["stage_since"],"createdIndexes":[],"issues":[]}
BACKFILL= 1
ROWS= [{"peer_id":"owner","stage":1,"known_days":0,"stage_since":1796189640961,"first_seen_at":1796189640961}]
[exit=0]
```

## D 对账

- PASS：`stage_since` 已加列，真库回填 1 行，`stage_since == first_seen_at`。
- PASS：本阶段 0 天不给升级；4 天后只升一级到 2（不再跳 3）。
- PASS：旧行（`stage_since = 0`）读时回退 `first_seen_at`，不会把老用户当「刚认识」。
- PASS：`ensureTable` 幂等，`created:false` + `addedColumns` 说明是增量加列而非重建。
- 冲突已写明：`known_days` / `first_seen_at` / `updated_at` 是源码新增、手册没有的列，**保留**；
  `created_at` 手册有而源码没有，用 `first_seen_at` 承担同一语义（首次见面时间），
  未再加一列——加列会让两列同值、迟早不同步。
- 未做：阶段回落（`stage` 下降）没有实现——手册只说抬升，`silence()` 只降 trust。
  如果关系恶化应该掉级，这个规则手册没写，不擅自加。
- 未做：`STAGE_GATES` 的数值（1/3/14/30 天、0.15/0.3/0.55/0.8 信任）手册里没有原文，
  是源码自定；本卡只改判据语义，没动这些阈值。