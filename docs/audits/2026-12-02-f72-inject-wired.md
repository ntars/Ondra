# F72 · 注入评分接入召回并按 `maxHits` 截断（§6.4.5）

日期：2026-12-02 · 台账 `F72`（手册 1890–1897）。

## A 判定

`inject.js` 的九个导出（`injectScore` / `renderLevel` / `renderMemory` / `layerOf` 的前身等）
在上一张卡里建好，但 **`grep injectScore` 在 recall 里 0 命中**——纯函数躺在文件里，召回不用它。
更硬的一条：`maxHits` 在配置里有默认值，**召回侧从未读取**（`grep maxHits service.js` 无输出）。
后果是召回没有上限：命中多少条就返回多少条，注入面全靠下游自觉。

手册 §6.4.5 的纪律是「任一项为 0，这条就不该出现」——这是**否决**，不是降权。
没有接线时这条纪律完全没生效。

## B 动作

1. `inject.js` 新增 `layerOf(record)`：按 `category` 映射注入层级
   （`self`→自我、`promise`→契约、`person`→身份、其余→事实）。**手册只给了五层权重、
   没给映射判据**，所以规则写死在一处并注明；`relationship` 层没有可靠来源字段，暂不产生
   （宁可少给 0.7，也不把某类事实凭空升格成关系）。
2. `service.evaluate()` 在 `hits.push` 前算 `injectScore({ layer, matchPath: entry.score })`，
   `score <= 0` 直接 `continue` 并计 `filteredByInject`，写进 `note`。
3. `hit` 增加三个字段：`inject`（分数）、`injectFactors`（六项分解）、`render`（档位）。
4. 排序键换成 `inject` 降序，按 `settings.maxHits` 截断，`result.dropped` 写真实丢弃数
   （此前恒为 `0`）。
5. `forgetScoreOf()` 留接口但返回 `1`（恒 F 不降级）：六因子在 core 里按**数据库行**算，
   这里拿到的是 camelCase 语料记录，硬凑会算出错读数——错读数会把该全注入的记忆降成
   「只留线索」，那是显示退化，比不降级严重。
6. 运行态包同步。

## C 证据

```
$ ./runtime/macos-arm64/node /tmp/t-inject2.mjs        # 造 3 条命中，maxHits:12
HITS= 3 DROPPED= 0
   {"cat":"promise","score":0.016,"inject":0.0164,"layer":1,"render":"F"}
   {"cat":"self",   "score":0.016,"inject":0.0097,"layer":0.6,"render":"F"}
   {"cat":"place",  "score":0.016,"inject":0.0063,"layer":0.4,"render":"F"}

# 同一批数据，maxHits:2 —— 丢的正是最低分那条
HITS= 2 DROPPED= 1
   {"cat":"promise",...,"inject":0.0164}
   {"cat":"self",   ...,"inject":0.0097}

=== 0 分拦截验证 ===
layerOf(misc)= fact
injectScore 未知层= {"score":0,"factors":null,"reason":"未知层级「nope」，不注入"}
injectScore matchPath=0= {"score":0,"factors":null,"reason":"匹配度非正，不注入"}
injectScore 正常= {"score":0.2,"factors":{"wLayer":0.4,"matchPath":0.5,...}}
[exit=0]
```

三条融合分完全相同（`0.016`），但注入分按层级拉开 1.0 / 0.6 / 0.4 三档——
这正是「层级参与否决而不是排序」的可见证据。

## D 对账

- PASS：`injectScore` 从零调用方变成召回主路径上的一步。
- PASS：`matchPath <= 0` / 未知层级 → `score 0` → 该条不进 hits（真否决，不是降权）。
- PASS：`maxHits` 从「配置里躺着」变成真截断，`dropped` 报真实值（`DROPPED= 1`）。
- PASS：排序按注入分，最高分两条被保留，最低分被丢。
- 未接（明确记录）：`cooldown` / `mood` / `ctx` 三项恒 1——它们的真实来源（上轮出现轮次、
  当前情绪方向、「同窗口/跨窗口/被回指」）在召回入口拿不到。**恒 1 只会让分数偏高、
  不会误杀**，所以是安全的保守值；但「冷却不生效」意味着同一轮内被反复命中的记忆
  会一直出现，这条还没做到。
- 未接：`forgetScoreOf()` 恒返回 1，四级渲染目前恒 `F`。接了才有真正的 S/H/T 降级。
- 未做：`layerOf` 的映射是自定的（手册无判据），`relationship` 层空缺，`contract` 只覆盖
  `promise` 一类——如果将来有真正的「契约类」记忆（比如用户设定的硬规则），要补来源。
- 验证方法上的一条：本轮 `HITS=0` 卡了三轮，根因分别是「构造器名不对」「`enabled` 未开」
  「库里没有该词」。凡是行为验证，先打印 `ok/reason/scanned/channels` 四个诊断字段，
  不要直接看命中数——`0` 和「被禁用」长得一模一样。