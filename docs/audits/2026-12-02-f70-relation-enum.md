# F70 · `relation` 枚举补齐与入口校验（§6.1.2）

日期：2026-12-02 · 台账 `F70`（手册 1296、1962）。

## A 判定

手册 §6.1.2：`relation ∈ {same_topic, cooccur, approved, surreal}`；§1962：剪枝要
**豁免 approved / surreal**。查源码三处：

1. `RELATION_PRESETS` 只有 3 个（`same_topic` / `cooccur` / `surreal`），**缺 `approved`**。
2. `service.link()` 的守卫是 `typeof input.relation === 'string' && input.relation.length > 0`——
   任何非空字符串都放行。拼错成 `sames_topic` 也能写进库。
3. `profileOf()` 对未知 relation **静默回落** `defaultInit/defaultStep`。于是拼错的边能建、
   权重能涨，只是永远不按它该有的规则走——没有任何报错。
4. 补上 `approved` 之后还有一层：`isPruneCandidate()` 的豁免参数 `approved` 读的是**列**，
   而 `relation='approved'` 声明的边没有那一列，权重低于门槛就会被当普通弱边剪掉。
   实测 `PRUNE_approvedRel_noFlag= true`。

## B 动作

1. `types.js`：`RELATION_PRESETS.approved = { init: 0.72, step: 0, surreal: false, pruneExempt: true }`；
   导出 `RELATIONS` 与 `isRelation()`。
2. `weights.js`：`profileOf` 增加 `approved` 分支（初值同主题下沿、步长 0、`pruneExempt: true`）；
   `isPruneCandidate` 改为 `profile.surreal || profile.pruneExempt === true || approved`。
3. `service.js`：`link()` 入口用 `isRelation()` 校验，非法值走既有 `issue()` + `counters.refused`
   + `{ created: false, refusal: 'bad-relation' }`（与 `bad-endpoint` 同一条拒绝路径）。
4. 运行态包同步。

## C 证据

```
$ ./runtime/macos-arm64/node /tmp/t-relation.mjs
RELATIONS= ["same_topic","cooccur","surreal","approved"]
IS_REL= "same_topic"→true "cooccur"→true "approved"→true "surreal"→true
        "sames_topic"→false ""→false "approved_"→false
PROFILE same_topic → {"init":0.72,"step":0.05,"surreal":false}
PROFILE cooccur    → {"init":0.15,"step":0.1,"surreal":false}
PROFILE approved   → {"init":0.72,"step":0,"surreal":false,"pruneExempt":true}
PROFILE surreal    → {"init":0.03,"step":0,"surreal":true}
PRUNE_approvedRel_noFlag= false      # 修复前 true（会被剪）
PRUNE_approvedFlag= false
PRUNE_surreal= false
NEXT_approved_grow= 0.72             # 步长 0，不再自动加固
[exit=0]
```

## D 对账

- PASS：四个合法 relation 全在，拼写错误一律 `false`。
- PASS：`approved` 关系的边权重 0.2 < 门槛 0.4 **不再被剪**（修复前 `true`）。
- PASS：`approved` 步长 0——人工批准的边不会因反复命中被推高。
- PASS：非法 relation 走与 `bad-endpoint` 相同的拒绝路径（`issue` + `refused` + `refusal`），
  不新增静默分支。
- 冲突已写明：手册把 `approved` 当作 `relation` 的**取值**，源码另有 `approved` **列**
  （事后把任意关系的边留住）。两者不冲突，本卡保留双轨：`relation='approved'` 建边时声明，
  `approved=1` 事后加锁；剪枝两者都豁免。
- 自定数值：手册没给 `approved` 的 init/step，取 `same_topic` 下沿 0.72 + 步长 0，
  理由写在 `types.js` 注释里（人工批准的边不该被自动加固）。
- 未做：`memory_link` 表仍无 `CHECK(weight BETWEEN 0 AND 1)`。SQLite 无法给既有表补 CHECK，
  手册原文也说「约束要在写入侧守」——`store.js` 的 `boundWeight()` 已守在唯一写入口，
  本卡未动。真库实测 `weight<0 or weight>1` 命中 0 条。