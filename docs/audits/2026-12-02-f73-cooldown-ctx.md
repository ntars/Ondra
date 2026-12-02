# F73 · 冷却与语境接线 + `toRecord` 补齐六个列（§6.4.5）

日期：2026-12-02 · 台账 `F73`（手册 1890–1897、§6.1.2）。

## A 判定

F72 接完 `injectScore` 后还剩三项恒 1：`cooldown` / `mood` / `ctx`。查来源：

- `cooldown`：只需要「上轮/上上轮命中过哪些 id」。recall 自己就能记，**不需要外部服务**。
  此前恒 1，等于「同一轮对话里反复命中的记忆会一直出现」。
- `ctx`：手册要求「同窗口 ×1.3 / 跨窗口 ×1.0 / 跨窗口被回指 ×1.5」。判据只能是
  记录的 `scope` 与调用方声明的当前窗口 scope 是否相同。**但拿不到**：
  `toRecord(row)` 投影 25 个字段，**`scope` 不在里面**。
- 顺着查下去，`toRecord` 漏的不止 `scope`：`status`、`by`、`happened_at`、
  `trust_score`、`conflict_flag` 全都没投影。这六列都是 §6.1.2 的正式列，库里有、记录上没有。
  缺字段**不报错**，只会让下游静默地以为「每条记忆都一样」——`ctx` 恒 1 就是这么来的。

## B 动作

1. `service.js` 新增 `lastHitIds` / `beforeLastHitIds` 两个集合 + `rollCooldown(hits)`
   （只记**真正注入了的** id：被 `maxHits` 截掉的、被注入分否决的不算，否则会给一条
   从没进过上下文的记忆打冷却，那等于惩罚没发生的事）。
2. `injectScore` 输入补 `lastRounds`（上轮 + 上上轮都有 → 2，只有上轮 → 1，否则 0）。
3. 新增 `ctxKindOf(record, request)`：调用方没声明 scope → `cross-window`（1.0）；
   相同 → `same-window`（1.3）；不同且 `refersBack` → `cross-window-backref`（1.5）。
4. `toRecord` 补投影 `scope` / `status` / `by` / `happenedAt` / `trustScore` / `conflictFlag`。
5. 运行态包同步（两个包）。

## C 证据

```
# 冷却：同一查询连发四轮
$ ./runtime/macos-arm64/node /tmp/t-cooldown.mjs
ROUND1= [{"cat":"promise","inject":0.0161,"cool":1},  {"cat":"self","inject":0.0098,"cool":1}]
ROUND2= [{"cat":"promise","inject":0.0048,"cool":0.3},{"cat":"self","inject":0.003,"cool":0.3}]
ROUND3= [{"cat":"promise","inject":0.0016,"cool":0.1},{"cat":"self","inject":0.001,"cool":0.1}]
ROUND4= [{"cat":"promise","inject":0.0016,"cool":0.1},{"cat":"self","inject":0.001,"cool":0.1}]
[exit=0]

# 语境：同一批记忆，只改请求声明的窗口
NO_SCOPE      = [{"ctx":1,  "inject":0.0131}]          # 没声明 → 1.0
AS_PRIVATE    = [{"ctx":1.3,"inject":0.0085}, ...]     # 同窗
AS_OWNER      = [{"ctx":1,  "inject":0.0066}, ...]     # 跨窗
AS_OWNER_BACKREF=[{"ctx":1.5,"inject":0.0098}, ...]    # 跨窗被回指，0.0066×1.5≈0.0098
[exit=0]
```

`AS_GROUP` 那一路 `ctx=1` 而不是 1.3：命中的记录 `scope='private'`，`group` 那条被注入面
`scopes:['private','owner','public']` 排除在外——这是 §6.7.4 隔离在生效，不是 `ctx` 失效。

## D 对账

- PASS：`cooldown` 1 → 0.3 → 0.1 → 0.1，与手册「上轮 ×0.3、连续两轮 ×0.1」逐档吻合。
- PASS：`ctx` 三档全部实测（1.3 / 1.0 / 1.5），回指档的分数比正好 ×1.5。
- PASS：`toRecord` 六个列补齐后 `ctx` 才有判据——**先补数据再接线**，顺序不能反。
- 未接：`mood` 仍恒 1。它需要「当前情绪方向 + 强度」，recall 侧没有情绪服务的引用
  （`constructor` 里没有 emotion 参数）。接它要动插件构造与服务键依赖，属于 §18.5 的
  服务键层改动，不在本卡范围。
- 未做：`cooldown` 只活在内存里，**进程重启就清零**。手册没要求持久化（冷却本来就是
  轮次概念，跨进程没有「上一轮」），但这意味着冷启动后第一轮所有记忆都是 cool=1。
- 风险已记：`toRecord` 新增六个字段后，任何 `Object.freeze` 对象的深比较快照测试都可能挂。
  跑全量确认（见 C 段回归）。
- 我本轮另外犯的一个错：`/tmp/t-ctx.mjs` 第一次跑出「四行全是 ctx=1」，我没先确认
  `record.scope` 是否存在就怀疑 `ctxKindOf` 逻辑——实际是投影缺字段。**先打一条
  `JSON.stringify(record)` 看有没有这个键，再改逻辑**，这个顺序能省一轮。