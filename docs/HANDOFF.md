# 交接 · 2026-12-01

## 交接 · 2026-12-01

- **当前阶段**：P0（修装配时序）
- **当前卡号**：T-P0-00 已完成，下一张 T-P0-01
- **已完成条目**：状态文件 `docs/STATE.json` 与 `docs/HANDOFF.md` 建立，`phase=P0`、`nextCard=T-P0-01`，机器可读与可执行断点齐备
- **本次改动**：`docs/STATE.json`（新建，+24 行）、`docs/HANDOFF.md`（新建，+30 行）
- **验证证据**：
  - `python3 -c "import json;d=json.load(open('docs/STATE.json'));print(d['phase'],d['card'],d['nextCard'])"` → 退出 0，关键行：`P0 T-P0-00 T-P0-01`
  - `test -f docs/STATE.json && test -f docs/HANDOFF.md` → 退出 0
- **下一步**：`cd /Users/ntars/Documents/Github/Ondra && sed -n '95,125p;215,265p' plugin-profile/cordis.patch.yml`（先读 8 个目标插件条目原文，再按 §8.1 D-01 逐个补 `inject: [ondra-path-layout]`）
- **阻塞**：无。已排除项：文档不存在（已建）；`docs/audits/` 目录已存在但缺 `2026-12-01-p0.md`，将在 T-P0-01 验收时同时落盘

## P0 计数基线（2026-12-01 15:44 实测）

| 项 | 命令 | 值 | 手册值 | 差 |
|---|---|---:|---:|---:|
| patch 条目 | `grep -cE "^\s*- id:" plugin-profile/cordis.patch.yml` | 87 | 87 | 0 |
| inject 行 | `grep -c "inject:" plugin-profile/cordis.patch.yml` | 28 | 28 | 0 |
| 运行态包 | `ls plugin-profile/node_modules/@ondra \| wc -l` | 79 | 79 | 0 |
| 表 / 视图 | `select count(*) from sqlite_master` | 21 / 0 | 21 / 0 | 0 |
| memory_raw / memory_fact | `select count(*)` | 279 / 0 | 279 / 0 | 0 |
| 日志行 / 未装载 WARN | `wc -l` / `grep -c` | 10533 / 141 | 10533 / 141 | 0 |
| Dart 测试用例 | `grep -rhoE "^\s*(test\|testWidgets)\(" test \| wc -l` | 537 | 537 | 0 |

**9 个目标插件的 inject 现状**（`plugin-profile/cordis.patch.yml`）：

| 插件 | 条目行 | 现有 inject | 缺 `ondra-path-layout` |
|---|---:|---|---|
| ondra-lexicon | 97 | `ondra-path-layout` | 否 |
| ondra-snapshot | 237 | `ondra-store-sqlite` | **是** |
| ondra-log-zh | 118 | 无 | **是** |
| ondra-life-rhythm | 101 | 无 | **是** |
| ondra-live | 103 | 无 | **是** |
| ondra-proactive-gate | 218 | 无 | **是** |
| ondra-proactive-quota | 220 | 无 | **是** |
| ondra-proactive-reason | 222 | 无 | **是** |
| ondra-tts | 257 | 无 | **是** |

计数判定：`TOTAL=9 HAVE=1 NEED=8`；改后 `inject:` 应为 `28+8=36`，手册写 37（`DELTA=1`），以「路径服务未装载 = 0」为真判据，不以计数对齐为判据。
