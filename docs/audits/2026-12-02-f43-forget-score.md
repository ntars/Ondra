# F43 · 唯一遗忘打分函数（六因子加权）与四档判据

日期：2026-12-02 · 台账 `F43`（手册 1634–1648）、`F45`（1660–1666 四档）。

## A 判定

手册 §6.3.4 给定唯一打分函数：六项加权（0.30/0.20/0.20/0.10/0.10/0.10，和 1.00），
五个子函数全部确定性、输出钳制 [0,1]；§6.3.5 给加固收敛式 `0.05/(1+n)×(1−base_active)`，硬顶 +0.5。
实测：`forget_score` 在 `forget_log` 里恒为 NULL，源码里没有任何打分函数；
`grep -c "FORGET_WEIGHTS\|forgetScore"` = 0。F39/F40 建了日志的口子，但格子是空的。

## B 动作

1. 新增 `memory-core/lib/forget.js`：`FORGET_WEIGHTS`（附 `assertWeights()` 自检，
   不等于 1 就说明有人偷偷加了第七项）、`recencyFactor`/`frequencyFactor`/
   `reinforcementFactor`/`clueUniqueness`/`openLinksFactor` 五个子函数、`forgetScore` 加权和、
   `decayLevel` 四档判据、`reinforcementGain` 收敛式、三个增益常量。
2. `decayLevel` 里把 `clue_uniqueness` 做成**硬拦**：`clueUniqueness >= 1`（唯一线索）时
   即使分数低也留在 L-B，不让它「碰巧」掉档——手册说这是保护项。
3. `repository.scoreForFact(row, at)` 真算能算的六项：
   importance=`salience`、recency=`last_hit_at`、frequency=`hits`、
   reinforcement=`stability_mult−1`、clueUniqueness=同 `scene` 线索数、openLinks=`memory_link`
   的 concession/refuse 边数；算不出的按 0 记账并**写进 `factors_json`**。
4. `forget()` 写 `forget_log` 时填真实 `forget_score` 与 `factors_json`（不再有 NULL）。

## C 证据

```
$ ./runtime/macos-arm64/node /tmp/t-forget-score.mjs
WEIGHTS= {"sum":0.9999999999999999,"ok":true}
RECENCY= 0 0.5 0            # 180 天 → 0；90 天 → 0.5；无记录 → 0
FREQ= 0.5 1 0               # 10/20；40/20 钳到 1；负数 0
REINF= 0.5 1
CLUE= 1 0.25                # 同桶 0 条 → 1；3 条 → 0.25
OPEN= 0.5 1
ALL1= 1 ALL0= 0 MID= 0.5
LVL_WL= L-A
LVL_HIGH= L-B-high LVL_SETTLE= L-B-settle
LVL_LOW_NOTSTALE= L-B-settle
LVL_LOW_OPEN= L-B-settle
LVL_SOLE= L-B-settle          # clueUniqueness=1 保护项拦下
LVL_LC= L-C
LVL_PROPOSE= L-C-propose
GAIN= 0.05 0.025 0.0005      # n=0/1/100 的收敛
[exit=0]

$ ./runtime/macos-arm64/node /tmp/t-forget.mjs        # 真库 .backup 副本
FORGET_LOG= [{"fact_id":"m-76f7ce3c9bd6","rule":"user-forget","recoverable":1,"clue_complete":1,
  "forget_score":0.4,
  "factors_json":"{\"importance\":1,\"recency\":0,\"frequency\":0,\"reinforcement\":0,\"clueUniqueness\":1,\"openLinks\":0,\"scene\":\"person\",\"sameBucket\":0}"}]
[exit=0]
```

`0.4 = 0.30×1(importance) + 0.10×1(clueUniqueness)`，与权重表手算一致。

## D 对账

- PASS：五子函数边界逐条命中（180 天归 0、40 次钳 1、同桶 3 条 0.25、负数归 0）。
- PASS：权重和自检 `ok: true`；全 1 输入得 1、全 0 得 0、全 0.5 得 0.5。
- PASS：四档判据含四个否决条件（白名单 / 未过 180 天 / 有未结关联 / 唯一线索）逐条命中。
- PASS：加固收敛 `0.05 → 0.025 → 0.0005`，硬顶生效。
- PASS：`forget_log` 不再写 NULL，分数可由 `factors_json` 逐项复核（`0.4` 可手算复现）。
- 未做：睡眠窗口的定时执行点未接——打分函数就位，但没有「每日复盘」触发它。
- 未做：`recency` 的「最后唤起」手册定义为 `last_recall_time`，实现用 `last_hit_at` 近似；
  两者在源码里目前是同一语义（命中即唤起），若将来分开需改这一处。
- 未做：`open_links` 的「active」判据未接（`memory_link` 的 status 字段本仓不存在），
  当前按边数计，可能把已失效的约定边也算进来。
- 口径：`decayLevel` 把「score < 0.20 但未过 180 天」判为留在 L-B-settle，
  手册四档表未写此情形，按其「三个条件同时满足才降 L-C」的语义补足并写明。