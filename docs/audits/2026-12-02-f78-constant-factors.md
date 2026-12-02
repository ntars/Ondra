# F78 · 两个恒常因子：`clue_uniqueness` 与 `open_links`

日期：2026-12-02 · 台账 `F78`（手册 1649–1664、1296）。

## A 判定

F77 修完后六因子有 4 项在动，另 2 项是常数：`clueUniqueness` 恒 1、`openLinks` 恒 0。
查下去是两个**不同性质**的问题，不能一起处理。

**`clue_uniqueness`：代码是对的，数据缺来源。**
手册定义 `1/(1 + 同桶线索数)`，同桶 = `tags.scene + tags.project` 相同。
源码 `clueOf()` 里 `scene: null, project: null` **硬编码**——这两个字段从来没有写入方。
于是每条线索都是孤桶，`sameBucket` 永远 0，`1/(1+0) = 1`。
真库实测：`memory_clue` 6 行，`scene` 非空 **0 行**。

**`open_links`：手册内部打架。**
`scoreForFact` 查 `relation in ('concession','refuse')`，而手册 §6.1.2 的枚举是
`{same_topic, cooccur, approved, surreal}`——**这两个值根本写不进库**
（`memory-graph.link()` 会以 `bad-relation` 拒收），所以这条 SQL 永远是 0。
真库实测：`memory_link` 只有 `cooccur` 3 条。

## B 动作

1. 用 fixture 验证 `clueUniqueness` **代码本身正确**：手工给两条线索同一个 `scene`，
   看 `sameBucket` 与读数是否按公式变化。
2. 不补 `scene`/`project` 的来源——手册没给取值口径，`clueOf` 的注释也写明不编。
3. 新增门禁 `tool/check_relation_literals.py`：扫插件源码里 `relation in (...)` /
   `relation = '...'` 的字面量，与 `RELATION_PRESETS` 的枚举比对。
   `concession`/`refuse` 登记进 `KNOWN_GAPS` 并打 `WARN`——**已知缺口可见，新引入的才会 FAIL**。
4. 接入 `.github/workflows/gates.yml` 的 `python gates` 段。

## C 证据

```
# ① 同桶逻辑本身是对的（fixture 造 scene 后立即按公式变化）
$ ./runtime/macos-arm64/node /tmp/t-clue.mjs
CLUE_BEFORE= []
SAME_BUCKET= 1   clueUniqueness= 0.5
FORMULA= 1/(1+1)= 0.5
FN(0)= 1   FN(1)= 0.5   FN(3)= 0.25
SCORE_WITH_CLUE= 0.34
SAME_BUCKET_NULL= 0   clueUniqueness= 1   SCORE= 0.39
[exit=0]

# ② 新门禁抓到 open_links 的死查询
$ python3 tool/check_relation_literals.py
WARN .../memory-core/lib/repository.js:517 已知缺口 relation「concession」：手册定义冲突，未补
WARN .../memory-core/lib/repository.js:517 已知缺口 relation「refuse」：手册定义冲突，未补
OK 关系字面量：扫 547 个文件 / 2 处字面量，全部在枚举 ['approved','cooccur','same_topic','surreal'] 内，2 处已知缺口
[exit=0]

# ③ 反向验证：注入一个假关系，门禁必须红
$ # 在 memory-graph/lib/service.js 末尾追加 relation in ('bogus_rel') 的探针
$ python3 tool/check_relation_literals.py
FAIL .../memory-graph/lib/service.js 第 522 行（探针注入位置，已还原）查了不存在的 relation「bogus_rel」   〔探针注入时行号；探针已还原，当前文件到 521 行为止〕（枚举只有 approved, cooccur, same_topic, surreal）——这条查询永远是 0
FAIL 关系字面量门禁：1 处取值不在枚举内
[exit=1]
$ # 还原后
OK 关系字面量：扫 547 个文件 / 2 处字面量 ... [exit=0]
```

## D 对账

- PASS：`clueUniqueness` 的实现与手册公式逐字一致（`1/(1+1)=0.5`，`FN(3)=0.25`）。
  **不是代码错，是 `scene`/`project` 无写入方**。这条必须分开说，否则会去改一个没错的函数。
- PASS：新门禁经反向验证（注入假值 → `exit=1`；还原 → `exit=0`）。
- PASS：门禁区分「已知缺口」与「新引入」，`concession`/`refuse` 打 `WARN` 不拦 CI，
  但每次都可见——不会因为过了 CI 就忘掉。
- **未做**：`scene`/`project` 仍为空，`clueUniqueness` 恒 1，六因子实际只有 4 项在动。
  要补需要先定义「场景」从哪来（`category`？`channel`？文本抽取？）——手册没给，
  自行选一个就是编数据。
- **未做**：`openLinks` 恒 0。裁决有两条路，都需要人定：
  ① 给 `concession`/`refuse` 定权重并加进枚举（但要改 §6.1.2 的封闭枚举）；
  ② 改 `open_links` 判据，用「`fact_key` 未取代」那条（手册同句后半段提到，但没给字段定义）。
  两条都超出「照手册实现」的范围。**不代签，只登记。**
- 观察：`RELATION_PRESETS` 原注释写「手册只逐字给出三个关系名……不编一个假名字」，
  F70 已按手册 1962 行加了 `approved`（第四个）。现在 `concession`/`refuse` 是**第五、第六个**
  候选——它们在 §6.3.4 出现过，但不是关系表里的边，可能只是 `open_links` 的历史口径。
  这层不确定必须留在台账里，不能被后来的读者当成「已定」。