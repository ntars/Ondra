# F77 · 渲染接到提示词 + 四个真 bug（§6.4.6 下游）

日期：2026-12-02 · 台账 `F77`（手册 1908–1926）。

## A 判定

F75/F76 产出了 `hit.render` 与 `hit.rendered`，但**没人在读**。查调用方：`prompt-inject`
的 `blocks.js` 是 ③「我认识的人」与 ⑤「这会儿想起来的」两个块的拼装处，它取的是
`hit.text`——**原文**。所以四级渲染做了两轮，上下文里一个字都没变。

把它接上是第一步。接完第一次跑，输出是这样的：

```
⑤ 这会儿想起来的
- [地方] 我记得好像有这么回事：很久以前也在这家店吃过海蛎煎…（具体记不清了）
- [地方] 我记得好像有这么回事：在鼓浪屿龙头路那家老店买了海蛎煎…（具体记不清了）
```

**两条都是 T 档**，包括刚写进库的那条。顺着查，四个 bug 叠在一起：

1. recall 的 `hit` **不带** `salience` / `hits` / `stabilityMult` 三个字段——
   `forgetScoreOf` 重建的行里它们全是 `undefined`，`importance` 与 `frequency` 直接归零。
2. `scoreForFact` 里 `importance: clampSalience(row['salience'])`——`clampSalience` 的
   值域是 **0–100**，而 `forgetScore` 内部用 `clamp01` 归一。任何 `salience ≥ 1` 都被截成 1，
   **「重要性」这一项永远满分**，权重 0.30 等于白送。
3. `recency` 只认 `last_hit_at`：新记忆没被召回时该值为 `null`，
   `recencyFactor(now, undefined)` 返回 **0**——刚记下的记忆被当成「很久没想起」。
4. `forgetScoreOf` 重建的行漏了 `created_at`，于是 bug 3 的回退分支也拿不到值。

四个叠起来的效果：每条记忆都 `forgetScore ≈ 0.1`，全部掉进 T 档。

## B 动作

1. `service.js` 的 hit 补 `salience` / `hits` / `stabilityMult` 三个字段。
2. `repository.scoreForFact` 的 `importance` 改为 `clamp(clampSalience(...) / 100, 0, 1)`。
3. `scoreForFact` 的 `recency` 增加回退：`last_hit_at` 缺失时用 `created_at`。
4. `forgetScoreOf` 重建的行补 `created_at`。
5. `blocks.js` 两处（③/⑤）改用 `typeof hit.rendered === 'string' ? hit.rendered : hit.text`。

## C 证据

```
# 修前：两条都是 T 档，score 都是 0.1
{"id":"m-892344e13e3a","lastHitAt":1718454673147,"render":"T","score":0.1}   # salience/hits 字段整个缺失
{"id":"m-57bc54ff30c3","lastHitAt":null,         "render":"T","score":0.1}

# 修后：老记忆 T、新记忆 S，读数拉开
$ ./runtime/macos-arm64/node /tmp/t-hitdbg.mjs
{"salience":10,"hits":0,"stabilityMult":1,"lastHitAt":1718454673147,"render":"T","score":0.13}
{"salience":36,"hits":0,"stabilityMult":1,"lastHitAt":null,         "render":"S","score":0.408}
[exit=0]

# 提示词块里实际注入的文本（91 字原文 → 两种裁剪）
$ ./runtime/macos-arm64/node /tmp/t-prompt.mjs
RECALL_ITEMS= 2
{"ref":"m-a064d2629ac0","chars":57,"text":"- [地方] 我记得好像有这么回事：很久以前也在这家店吃过海蛎煎，那时候味道更好一点（具体记不清了）（刚刚前记下）"}
{"ref":"m-59e7d9a3ec39","chars":63,"text":"- [地方] 某天 在鼓浪屿龙头路那家老店买了海蛎煎，加辣不要香菜，老板还多送了一份炸五香，她（细节有点模糊了）（刚刚前记下）"}
[exit=0]
```

T 档那条只剩「有这么回事」+ 线索；S 档那条把日期泛化成「某天」并硬截短。
**这是上下文里真实发生的变化**，不是结果对象里的一个字段。

## D 对账

- PASS：渲染档位现在影响**实际注入文本**，链路 recall → blocks → 提示词闭合。
- PASS：读数值域正常（0.13 / 0.408），不再是清一色 0.1。
- PASS：老记忆（900 天前、salience 10）落 T，新记忆（salience 36）落 S——档位跟着内容走。
- 修的是**四个独立缺陷**，不是一处。任一没修，效果都是「全部 T 档」，很难从现象反推是哪一处。
  这条经验值得记：**现象一致、原因四个**时，逐个因子打印比逐个假设快得多
  （`/tmp/t-factors.mjs` 一次就把 `importance:1, recency:0` 打出来了）。
- 未做：`importance` 除以 100 归一后，`forget()` 写进 `forget_log.forget_score` 的数值
  也跟着变了（更小）。真库 `forget_log` 目前 0 行，没有历史数据受影响；但如果有旧数据，
  新旧读数**不可比**。这条要写进迁移注意。
- 未做：`clueUniqueness` 恒 1（`sameBucket` 需要 `memory_clue.scene` 有值，当前 clue 的
  `scene` 全为空）。六因子实际只有 4 项在动，两项是常数。
- 未做：`openLinks` 恒 0（`memory_link` 里没有 `concession`/`refuse` 关系）。
- 未验证：`render` 与 `forgetScore` 在**真实会话**里的分布。当前证据来自 fixture 库，
  真库 6 条记忆的 salience 是 22–70，按新公式大多会落 S 档。要确认「日常记忆不会普遍降级」，
  得跑一次真实会话看 prompt——属于真机演示范围，不在本卡。