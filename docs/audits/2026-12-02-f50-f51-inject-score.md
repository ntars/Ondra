# F50/F51 · 注入评分六项乘法与四级渲染（§6.4.5 / §6.4.6）

日期：2026-12-02 · 台账 `F50`（1890–1897）、`F51`（1903–1925）。

## A 判定

手册 §6.4.5 给六项乘法 `w_layer × match_path × decay_short × cooldown × mood × ctx`
和注入半衰期 `min(15, 3×(1+ln(1+times_said)))`；§6.4.6 给 F/S/H/T 四档（0.55 / 0.35 / 0.20）
与主干三级侵蚀 E0–E3。实测：`injectScore` / `renderLevel` / `W_LAYER` 在源码里 0 命中，
注入侧只有一条「按 created-at 排序取前 N 条」的路径，评分与渲染整层不存在。

## B 动作

1. 新增 `memory-recall/lib/inject.js`：
   - `W_LAYER`（契约 1.0 / 身份 1.0 / 关系 0.7 / 事实 0.4 / 自我 0.6）；
   - `cooldownFactor`（0 轮 1 / 1 轮 0.3 / ≥2 轮 0.1）、
     `moodFactor`（同向 1.0–1.3 按强度线性、反向 0.8）、
     `ctxFactor`（同窗口 1.3 / 跨窗口 1.0 / 跨窗口被回指 1.5）；
   - `injectHalfLifeDays`；
   - `injectScore`：六项相乘，**任一项否决即 0**（未知层级、匹配度非正直接返回 0 并给原因，
     不是悄悄按 1 处理）；
   - `renderLevel`（白名单恒 F）、`trunkStage`（只有 T 落到 E3）、`RENDER_SUFFIX`、
     `renderMemory`（零写入、只减不增、泛化是显式「某天」不编造日期、`downgraded` 显式）。
2. 运行态包同步。

## C 证据

```
$ ./runtime/macos-arm64/node /tmp/t-inject.mjs
COOL= 1 0.3 0.1
MOOD= 1.3 1 0.8 1
CTX= 1.3 1 1.5
HL_0= 3 HL_5= 8.3753 HL_1000= 15
SCORE_CONTRACT= 1.5210
SCORE_FACT= 0.6084
SCORE_ZERO_MATCH= {"score":0,"factors":null,"reason":"匹配度非正，不注入"}
SCORE_BAD_LAYER= {"score":0,"factors":null,"reason":"未知层级「nope」，不注入"}
LEVEL= 0.6→F 0.55→F 0.4→S 0.35→S 0.25→H 0.2→H 0.1→T
WL= {"level":"F","reason":"白名单恒 F，不参与降级"}
TRUNK= E0 E0 E0 E3
DOWNGRADED= true false
[exit=0]

$ ./runtime/macos-arm64/node /tmp/t-render-long.mjs
F len=84 "2026-03-05 下午三点她在鼓浪屿龙头路那家小店门口排队排了很久，最后买了两份海蛎煎…"
S len=49 "某天 下午三点她在鼓浪屿龙头路那家小店门口排队排了很久，最后买了两份海蛎煎，一份（细节有点模糊了）"
H len=82 "下午三点她在鼓浪屿龙头路那家小店门口排队排了很久，…（细节有点模糊了）"
T len=59 "我记得好像有这么回事：下午三点她在鼓浪屿龙头路那家小店门口排队排了很久，最后买了两份海蛎煎，一份加辣一（具体记不清了）"
[exit=0]
```

## D 对账

- PASS：六项数值逐条命中；乘法否决成立（匹配度 0 / 未知层级 → score 0 且有原因）。
- PASS：半衰期 0 次 3 天、5 次 8.375 天、1000 次封顶 15 天。
- PASS：四档边界 0.55/0.35/0.20 精确（0.55→F、0.35→S、0.2→H），白名单恒 F。
- PASS：只有 T 落 E3，F/S/H 保持 E0（手册表原意，未因「H 更模糊」提前降主干）。
- PASS：T 档不再注入具体日期、加「我记得好像有这么回事：」前缀与「（具体记不清了）」后缀。
- PASS：H 档摘掉日期短语（「不注入」而非「泛化」），与 S 档语义分开。
- 未做：**地点**的「不注入」未实现——地名识别需要 NER 或地名词典，手册没给实现；
  当前 H 档只去掉日期，地名（如「鼓浪屿」）仍在。记为未做。
- 未做：`injectScore` 的 `matchPath`/`decayShort` 输入源未接（三级精筛未落地），
  本卡只做评分本体；调用方仍是「按 created-at 取前 N」。
- 未做：`retain_score`（加权、每日、写回 salience）与 `inject_score` 的分离只在注释里写明，未实现。
- 口径：`moodFactor` 同向 1.0–1.3 的「强度」由调用方给 `intensity`，手册未定义其来源。