# §6.1.2 尾部闭环：4 表 2 索引、weight 约束、提炼进度落盘

日期：2026-12-02 · 手册 §6.1.2 / 附录 B / §8.1 D-02；对应扫描条目 §6.1.2 要建 9 表、
两索引、`weight` 约束、`memory_progress` 0 行。

## A 判定

手册点名的 9 张表只落地 5 张（revision / clue / progress / fts / relationship），
缺 `relationship_quota` / `relationship_log` / `drive_gap` / `drive_wake_state`；
两索引 `idx_fact_retain` / `idx_fact_kind` 不存在。附录 B 要求 `weight∈[0,1]` 与
`memory_progress.state ∈ idle|extracting|committed|failed`；真库 `memory_progress` 0 行，
提炼器从未写过进度——「防重复处理、防丢段」只是设计，没有账本。

## B 动作

1. `schema.js` 的 `EXTRA_DDL` 补 4 表 2 索引。建表集中在这里（手册「表结构只声明一次」），
   写入归属不变（`check_write_owners.py` 的 `TABLE_OWNERS` 早有这四张表）。
   `drive_gap` 用 15 列、按 owner 包 `cordis-plugin-ondra-drive-gap/lib/store.js` 的源码定义，
   不用手册的 13 列——源码多 `closed_siblings`/`picks`/`last_picked_at`，少建会让 owner 首次写入失败
   （§0C.7：冲突以源码为准）。
2. `memory-graph/lib/store.js` 的 `toRow()` 与 `patch()` 两条写入路径都过 `boundWeight()`，
   与 `weights.js` 的 `clampWeight` 同口径。表已存在，SQLite 不能补 CHECK，约束守在唯一写入口。
3. `MemoryRepository.markProgress(turnId, state, lastTurn)`：只允许四个 state，
   非法值返回 false；`upsert` 失败只 warn，不连坐已提炼出的事实。
4. `MemoryExtractor.run()` 在四个返回点接线：真正调上游前 `extracting`；abort/上游失败 `failed`；
   成功返回 `committed`。提前拒掉的请求（disabled / 群聊 / 空文本）不写在途账。
5. 同步运行态 `~/.ondra/dsh/profiles/ondra/` 的三份包（schema / graph store / extract service）。

## C 证据

```
$ ./runtime/macos-arm64/node /tmp/t-ensure.mjs        # 真库副本外的真库 ensure，IF NOT EXISTS
ENSUE= []
relationship_quota 1 / relationship_log 1 / drive_gap 1 / drive_wake_state 1
v_link_all 1 / idx_fact_retain 1 / idx_fact_kind 1
[exit=0]

$ ./runtime/macos-arm64/node /tmp/t-progress.mjs      # 真库 .backup 副本 + 假 gateway 完整 run
ENSURE_ISSUES= []
PROGRESS_BEFORE= 0
RUN= {"ok":true,"written":0,"path":"strict-json"}
PROGRESS_AFTER= 1
ROW= {"session_id":"turn-progress-verify","state":"committed","last_at":1796210735966,"t":"记一下：小林住在杭州。"}
BAD_STATE_ACCEPTED= false
[exit=0]

$ python3 tool/check_write_owners.py
OK 31 tables
[exit=0]

$ timeout 900 flutter test
（见本轮后台任务；status_source / transfer_engine 两文件先单跑通过 +42）
```

`weight` 两处夹逼经 `node --input-type=module -e "import(...store.js)"` → `SYNTAX_OK`，
且 `grep -c "boundWeight" store.js` = 3（定义 + 两处写入）。

## D 对账

- PASS：4 表 2 索引在真库建成，ensure 问题列表为空（零丢表/零报错）。
- PASS：`drive_gap` 列数以源码为准（15 列），没有按手册 13 列少建。
- PASS：`weight` 两条写入路径夹逼，语法自检通过。
- PASS：`memory_progress` 从 0 行到 1 行，`state=committed`；非法 state 被拒。
- PASS：运行态三份包 md5 与仓库一致（逐份 `cp` 后核对）。
- 未验：真实上游 LLM 产出事实后 `committed` 的端到端（`t-progress.mjs` 用的是假 gateway
  返回 `{"facts":[]}`，只验进度状态机，不验提炼质量）。
- 未验：abort/`upstream` 两条失败路径的运行时触发（代码已接线，只做了静态核对）。
- 只报不改：手册 §6.1.2 仍写「21 表 / memory_fact 22 列 / 9 表一个都没有」，
  实测 31 表 / 25 列 / 9 表已齐；按「手册唯一真源、数字差异只报不改」处理。
