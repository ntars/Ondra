# 剩余任务卡台账（五段并发扫描合并 · 2026-12-02）

来源：`Ondra-引擎开发手册.md` 全 5024 行，五段扫描 1–1000 / 1001–2000 / 2001–3000 /
3001–4000 / 4001–5024，原始条数 35 / 58 / 46 / 26 / 91 = **256**。去重、排除真机演示、
剔除本轮已闭环项后，按处置方式分四类。所有「数字差异」**只报不改手册**（手册唯一真源）。

## 0. 本轮已闭环（扫描时还是未做，现已有机器证据）

| 卡 | 来源手册行 | 闭环证据 |
|---|---|---|
| T-P0-09 服务键装配门 | 3348 / 3876 / 3964 | `check_inject_dag.py` → `OK 93 plugins / 75 条 inject / 422 处取值`，exit 0 |
| 判据 4 Dart 表访问门 | 101–103 / 1284 | `check_dart_table_access.py` → `OK 21 处读取走 v_* / 3 处写入豁免`，exit 0；新增 `v_link_all` |
| §6.1.2 四表两索引 | 1215 / 1264 / 1268 / 1284–1285 | 真库 ensure `ENSUE= []`，7 个对象各 `1` |
| 附录 B `weight` 约束 | 1292 / 4825 | `boundWeight()` 守两条写入路径，`SYNTAX_OK` |
| `memory_progress` 落盘 | 4251 / 3877 | `0 → 1`，`state=committed`，非法值被拒 |
| 秘密扫描 / 巡检面 | 4044 / 4141 | `check_secrets.py` → `OK 1182 文件 0 命中`；`health_check.py` → exit 2「0 硬故障 / 55 WARN 需人工看」 |
| D-12 版本注释 / CHANGELOG / issue 模板 | 4979 / 4984 / 4958 / 4145 | `+23` 注释、`CHANGELOG.md`、`.github/ISSUE_TEMPLATE/bug_report.md` |
| F01 注入端 `by` 过滤 | 2617 | `ALL_TAGGED=2 MODEL_TAGGED=1`，`IMPORT_IN_MODEL_VIEW=false`，见 `docs/audits/2026-12-02-f01-f02-scope.md` |
| F02 `derivedScope` + scope 写读过滤 | 2642/2673/2689/2694 | 七分支 `group\|private\|public\|public\|owner\|private\|private`；`GROUP_LEAKED=false`、`OWNER_PRESENT=true` |
| F23/F27/F28/F29/F24/F26 store 硬约束 | 1346/1347/1354/1361/1363/1365 | `RELATIVE_REJECTED=true`、`DIR_MODE=700 FILE_MODE=600`、`QUARANTINED=1 WARN=true`、`AFTER_CULL=3`、`TODAY_LOCAL=2026-12-02`，见 `docs/audits/2026-12-02-store-hardening.md` |
| F55/F56 版本门与 CI | 3992/3920–3921 | `dart tool/check_version.dart` → `OK 版本一致` exit 0；`.github/workflows/gates.yml` 串九门，见 `docs/audits/2026-12-02-d4-gates.md` |
| F39/F40 遗忘日志与回收站 | 1698/1705 | `AFTER_STATUS=deleted ARCHIVED=1 SEALED=0`、`FORGET_LOG` 1 行、`RESTORED=true`、`RESTORE_EXPIRED=false`、`PURGED=1 FACT_GONE=true`，见 `docs/audits/2026-12-02-f39-f40-forget.md` |
| F41 二次确认 R-ON-23 | 1709 | `NO_CONFIRM=confirmation-required`、`NO_RESTORE_CONFIRM=confirmation-required`；三处调用补齐，见 `docs/audits/2026-12-02-f41-confirm.md` |
| F65 忘记清理面 | 1704 | `TOMBSTONE_TEXT= null DIGEST_LEN= 32`、`RAW_AFTER_REDACTED= 1`、真库 `memory_raw.redacted` 存在，见 `docs/audits/2026-12-02-f65-cleanup-surface.md` |
| F11/F12/F13/F17 情绪三段规则 | 2073/2077–2089/2094/2250 | `SPEED_3=1.5`、`SPEED_CLAMP_LO=0.6`、`ARB_ARBITRATED delta 0.5→0.25`、`TH_PROACTIVE` 先于 attack；真实 `inflict` `50→50.6`/`50→49.72`，见 `docs/audits/2026-12-02-f11-f13-emotion.md` |
| F14 情绪防抖六参数 | 2062–2070 | `CAP= 0.25 -0.25`、`HOLD_REV held=true`、`OBS_FALLBACK`、真实 `BASE_CAPPED=50.25`/`SMALL_FAST=50.15`，见 `docs/audits/2026-12-02-f14-debounce.md` |
| F66 memory_fts 写入与二字组粗筛 | 201/1250/1868–1886 | `TOKENS= ["海蛎","蛎煎",…]`、`SEARCH_HIT` 命中、`FTS_AFTER_FORGET=0`、真库 `BACKFILLED=6 OF 6`，见 `docs/audits/2026-12-02-f66-fts-index.md` |
| F50/F51 注入评分与四级渲染 | 1890–1897/1903–1925 | `SCORE_ZERO_MATCH` 否决、`LEVEL= 0.55→F 0.35→S 0.2→H`、`TRUNK= E0 E0 E0 E3`、长文本四档 84/49/82/59 字，见 `docs/audits/2026-12-02-f50-f51-inject-score.md` |
| F43/F45 六因子打分与四档判据 | 1634–1648/1660–1666 | `WEIGHTS ok:true`、`RECENCY 180天=0`、`CLUE 同桶3=0.25`、`LVL_SOLE` 保护拦下、`forget_score=0.4` 可手算复现，见 `docs/audits/2026-12-02-f43-forget-score.md` |
| F52/F16 元记忆三态与禁忌 | 1927–1945/2170 | `CONFLICT` 优先判 uncertain、`HEDGE="好像"`、`ASK2` 拒绝、`inferred` 强制标注；`SERIOUS` 原样保留 + warning，见 `docs/audits/2026-12-02-f52-f16-meta-taboo.md` |
| F47/F48 审计日志与判敏 | 1790/1792 | `MODE=600`、`APPEND_ONLY=true`、判敏六档（身份证 0.2/密码 0.1/URL conflict/转述 0.6）；写入侧 `PHONE trust=0.4`、`MEDICAL conflict=1`，见 `docs/audits/2026-12-02-f47-f48-audit-sensitive.md` |
| F47-补 审计调用侧 | 1705/1790 | `AFTER_FORGET` 出 `node-delete`、`AFTER_RESTORE` 追加 `node-update`、`FIELDS_OK=true`、`MODE=600`，见 `docs/audits/2026-12-02-f47-audit-callers.md` |
| F46 判重三道兜底 | 1786 | 疑似区间 `0.714` 落候选池、`EDIT_DISTANCE_GUARD` 四例全 0、重复条 `FACT_COUNT=9` 未自动合并，见 `docs/audits/2026-12-02-f46-dedupe.md` |
| F49 归档水位与保护锁 | 1796–1799 | `WATER 0.7→yellow 0.8→red(freeze)`、五步链路全通、`T_BAD` 拒绝不改态、`HOLD 4min→freeze / 16min→escalate`、`RETRY 1s/2s/4s→ESCALATE`，见 `docs/audits/2026-12-02-f49-archive-lock.md` |
| F67 §6.7.3 十二泄漏面盘点 | 2637–2665 | 八个载体函数 0 命中；修复前 `G scope="private"` + `g:true`（群记忆进私聊面），修复后 `G scope="group"` + `g:false`，见 `docs/audits/2026-12-02-f67-leak-surfaces.md` |
| F68 scope 隔离门禁 | 6.7.4 | 12 项断言全过；**反向验证**撤掉修复后 `FAIL` 直指「群记忆泄漏进私聊」，已纳入 CI 第 8 道门，见 `docs/audits/2026-12-02-f68-scope-gate.md` |
| F69 关系阶段按 stage_since | 1257–1258 | 真库 `addedColumns:["stage_since"]` + `BACKFILL= 1`；`AFTER_4_DAYS stage 3→2`（不再连升），见 `docs/audits/2026-12-02-f69-stage-since.md` |
| F70 relation 枚举与入口校验 | 1296/1962 | `RELATIONS` 四项齐、拼错全 false、`PRUNE_approvedRel` `true→false`、非法 relation 走 `bad-relation` 拒绝路径，见 `docs/audits/2026-12-02-f70-relation-enum.md` |
| F71 Dart 回视图 | 1302–1332 | `v_emotion_current` 改读 + 新建 `v_relationship`；`VIEW_MATCHES_RAW_AXES= true`、门禁 23 读取全走 `v_*`、`EXTRA_BASE_TABLES` 堵前缀绕过，见 `docs/audits/2026-12-02-f71-dart-view.md` |
| F72 注入评分接线 + maxHits 截断 | 1890–1897 | `inject.js` 零调用方 → 召回主路径；同分三条按层级拉开 `0.0164/0.0097/0.0063`；`maxHits:2 → HITS=2 DROPPED=1` 丢最低分，见 `docs/audits/2026-12-02-f72-inject-wired.md` |
| F73 冷却与语境接线 + toRecord 补六列 | 1890–1897 | 冷却 `1→0.3→0.1→0.1`；语境三档 `1.3/1.0/1.5`（回指 ×1.5 实测 `0.0066→0.0098`）；`toRecord` 补投影 `scope/status/by/happenedAt/trustScore/conflictFlag`，见 `docs/audits/2026-12-02-f73-cooldown-ctx.md` |
| F74 情绪因子接线 | 1890–1897 | 构造器加 `emotionOf()` 惰性取 `ondra-emotion-core`；同侧 `mood=1.285` 使「激动」记忆从第 3 升到第 1、异侧 `0.8` 降级；`place` 类目分数不动；抛错降级不中断，见 `docs/audits/2026-12-02-f74-mood.md` |
| F75 四级渲染读数接通 | 1900–1910 | `forgetScoreOf` 从恒 1 到真读数 0.1；`salience=10→T`、`salience=95→F`（白名单优先于读数）；渲染挪到截断后，见 `docs/audits/2026-12-02-f75-render.md` |
| F76 渲染档位落到文本 | 1908–1926 | `renderMemory` 零调用方 → `hit.rendered`；长文本 91→S 49 / H 89 / T 59，F 与白名单 `changed=false`；幂等、泛化不含四位数字，见 `docs/audits/2026-12-02-f76-rendered-text.md` |
| F77 渲染接下游 + 四个真 bug | 1908–1926 | `blocks.js` 改读 `rendered`；修 hit 缺三字段、`importance` 量纲 0–100 未归一、`recency` 只认 `last_hit_at`、`forgetScoreOf` 漏 `created_at`；读数 `0.1/0.1` → `0.13/0.408`，提示词块 T 57 字 / S 63 字，见 `docs/audits/2026-12-02-f77-render-downstream.md` |
| F78 两个恒常因子查清 | 1649–1664 | `clueUniqueness` 代码正确（`1/(1+1)=0.5` 实测）、根因是 `scene`/`project` 无写入方；`openLinks` 是手册内部冲突（枚举四个值 vs 查 `concession`/`refuse`）；新增第九道门禁 `check_relation_literals.py`，反向验证注入假值 `exit=1`，见 `docs/audits/2026-12-02-f78-constant-factors.md` |
| F79 物理清理留痕 + 审计 id 碰撞 | 1790 / 1705 | `purgeExpired` 三路全断 → 写 `node-delete` + `before_hash`；`audit_id` 只哈希 target 致同毫秒同 target 碰撞（先加 action 仍撞，再加 actor+detail 才分开 `08a248`/`a5fc79`），见 `docs/audits/2026-12-02-f79-purge-audit.md` |
| F80 审计补「节点增」 | 1790 | `addFact` 写 `node-create`（事务外，回滚不留假记录）；创建 `after_hash 7be03566…` 与删除 `before_hash 7be03566…` **哈希链闭合**；`actor` 分 `system`/`user`，见 `docs/audits/2026-12-02-f80-node-create-audit.md` |
| F81 `state-transition` 落点 | 1790 / 6.3.4 | `archiveDue` 沉底不写审计 → 补 `state-transition`；**更正 F80 误判**：归档路径是通的（写的是 `status:'dormant'`，`archived` 由 `deriveFlags` 派生），缺的只是审计；40 天前沉底、昨天不动，见 `docs/audits/2026-12-02-f81-state-transition.md` |
| F82 沉底单向路 → 双向 | 1918 / 1790 | `markSeen` 只写 `last_seen_at`，沉底是单向路 → 补 `dormant→active` 回升 + 审计；实测回升发生、未标记的不动、`sealed` 不复活；哈希 `96879611↔c74c9a30` 互为镜像，见 `docs/audits/2026-12-02-f82-revive.md` |
| F83 `plugin-call` 访问留痕 | 1790 | core 开 `recordAudit()` 公开入口；`search()` 出口记命中/候选/淘汰/截断；**第二次 search 不写**——`evaluate` 有「候选为空早退」分支，移到唯一出口后两条路径都留痕，见 `docs/audits/2026-12-02-f83-plugin-call.md` |
| F84 `access-trace` 访问痕迹 | 1790 | `explain` 有 **6 个 return**（先数后改）→ 用包装层 `explainInner` 覆盖，三条路径 3 次调用 3 条痕迹；**但 `explain` 生产调用方 = 0**，链路通而不产生行，见 `docs/audits/2026-12-02-f84-access-trace.md` |
| F85 §6.3.8 提案落地缺层（判定卡） | 1730–1758 | `proposal_id`/`snapshot_checksum`/`schema_version` **全仓零命中**；`memory_revision` 有 6 行、版本链通（不跳号+`superseded_by`）；**提案实体不存在**，七条硬规则缺 1/2/3/5；不实现理由三条（无调用方/schema 需人定/与规则4冲突待裁），见 `docs/audits/2026-12-02-f85-proposal-layer.md` |
| F86 原子写入门禁（规则 6） | 1744 | 新增 `check_atomic_writes.py`：16 文件/16 处写入全走 tmp+rename；1 处空占位文件（`writeFileSync(target,"",{flag:"wx"})`）判为**误报**并登记例外；反向验证注入假写入 `exit=1`→还原 `exit=0`；接入 CI 第 9 个 python 脚本，见 `docs/audits/2026-12-02-f86-atomic-writes.md` |
| F87 规则 7 单写多读（判定卡） | 1745 | `memory_fact` 双写者 = `memory-core` + `ondra-transfer`（**Dart 侧**、p3-06 已登记未修）；本轮校正该文档实测行号 `1203/1243/1285` → `1203/1248/1290`；「同一时刻」是运行期属性，静态扫描证明不了，见 `docs/audits/2026-12-02-f87-single-writer.md` |
| F88 审计文档引用门禁 | §0.5 | 新增 `check_audit_refs.py`：19 引用/13 可定位验行号；**自身四版才有效**（find→开头锚定→后缀模糊+规范源优先→FAIL/WARN 分档）；抓到 2 处我自己的探针行号失效，改成「第 N 行（已还原）」不漂写法；反向验证 `exit=1`→`0`，见 `docs/audits/2026-12-02-f88-audit-refs.md` |
| F89 WARN 重复真因 + 门禁自抓 | §0.5 | `WARN` 打印两遍的真因是 `main()` **两个 print 循环**（不是脏字符）；门禁抓到 F88 自身文档里的失效示例 3 条 → 示例改为不匹配写法；4 道门禁全绿，见 `docs/audits/2026-12-02-f88-audit-refs.md` D 段 |

## A. 数字口径差异（只报不改，需人定稿手册）

| # | 手册行 | 条目 | 手册值 → 实测值 |
|---:|---:|---|---|
| A01 | 403/592/4670/5022 | `inject:` 数 / 测试数 | 35 / 537 → 42（宽松 43）/ 827 |
| A02 | 1194/1196/4346/4978 | 表数 / 列数 | 21 表 22 列 → 31 表 25 列 |
| A03 | 3208/3877/4135/4926 | 事实 / 原文行数 | `memory_fact` 0、`memory_raw` 288 → 6 / 310 |
| A04 | 3886/4988/2838 | 包数 | 79 → 83 |
| A05 | 181/4567/1518 | `budgetChars` | README 2600 vs 实现 12000（README 现无该字样，断言已失效） |
| A06 | 136/4663/4687/4726/4932 | WARN 154 与 D-01 | 实测 WARN 0、根因已定位结案 |
| A07 | 3817/4556 | 运行态包数 | 190 / 271 / 79 → 实测口径需统一 |
| A08 | 3435 | chat_client 行数 | 752 → 793 |
| A09 | 2038/2000 | 情绪半衰期 / tick | 手册 4h / ×0.97，源码 6h / 1440min |
| A10 | 4640/5006 | 体积线 | 6.6 MB → 实测 161.6 MB，待定 175 MB |
| A11 | 4782 | 24 条验收 | 12/12 → 表内 ✅11 / ⬜13 |
| A12 | 4902 | 快照份数 | 7 → 实测 2 |
| A13 | 4763 | 历史会话文件 | `ls` 0 → `find` 58（命令口径） |
| A14 | 1476/1487/1968 | 超预算豁免 / 1600 余量 / 四档热开关 | 源码行为与手册待裁决 |

## B. 真机演示环节（本目标整体排除，不执行）

P1-05 截图；P2-01 连续 7 天日记；P2-02 长梦；P2-04 838860 tokens；P4-01 桌宠窗口层级；
P4-02 分层 PNG；P4-03 发音试听；P4-04 手机↔桌面配对；P4-05 真实消息；P5-01 一键 IO 真机；
P5-02 观察者真机；P5-04 1000+ 消息真实导出；Android 握手 / iOS Xcode / OHOS 工具链；
dmg 装卸；三端启动；Windows 真机；10 万条压测。

## C. 需人签 / 人工裁决（只记录，不代签）

| # | 手册行 | 裁决点 |
|---:|---:|---|
| C01 | 114/1213 | `status` 加列 vs 派生视图（**已按手册加列落地，签核待补**） |
| C02 | 122/122/122 | C1/C4/C5/C11 书面接受（**已用静态门禁替代，签核待补**） |
| C03 | 2653 | 称呼表现存 17 条「直接清空」——本仓无称呼表，需确认无数据 |
| C04 | 3930 | `pinCap` 8（装箱配额）vs 10（存储上限）定稿 |
| C05 | 4420 | `git diff --stat runtime/` 判据恒真（runtime 不进版本控制），改判据 |
| C06 | 1476 | 边界超预算：抛错 vs 保留 `boundary-exempt` 日志 |
| C07 | 1553 | 大五/十轴是否实现 |
| C08 | 1625 | 衰减 SM-2 vs 手册 35 天/7 天两套算法关系 |
| C09 | 1968 | 四档热开关 vs `organ-gate` 三档统一 |
| C10 | 4047/4073 | README 三处数字统一、R@1 分母定义 |

## D. 功能缺口（可执行任务卡，按优先级）

### D0 · 记忆与注入的隔离/安全（最高）

| 卡 | 手册行 | 缺口 | 验收口径 |
|---|---|---|---|
| F01 | 2617 | 注入端未过滤 `by != 'model'` | `WHERE COALESCE(by,'model')='model'` + 审计计数 |
| F02 | 2642/2694 | `recall.search` 未接 `where`/scope，`memory_core` 无 scope 列 | 写侧 W1–W4 + 检索 `WHERE scope IN(...)` |
| F03 | 2673 | `derivedScope(item)` 纯函数缺失 | 六分支单测，`owner` 档必加 |
| **F04** ✅ 全通 | 2367 | 三处实现 + **接线已接**：`ctx.effect` 内 `ctx.get(ondra-memory-core)` → `onForgotten` → `dedupe.forgetFact`，不动 `inject:`。验证：订阅1→触发→卸载0、core 缺失不抛；`check_inject_dag` 服务键取值 423→**424**。`purgeExpired` 路径仍未覆盖。见 `docs/audits/2026-12-02-f04-dedupe-forget.md` |
| F04 | 2367 | 遗忘后 `inject-dedupe` 未删 `seen` hash | 订阅遗忘事件 + 计数 |
| F05 | 2297 | ✅ 三件套齐：`resetPrefix(reason, sid)` + `Filter.clearAll()` + `MemoryRepository.notifySessionSwitch()`/`onSessionSwitch()` | 真换会话四行 + 前缀重置 |
| F06 | 2623/2335 | ✅ 每轮 `inject.budget= entries= chars= dropped= over=` + 逐段 `inject.seg` + 逐条 `inject.drop`（原因）与 `inject.src`（`lib`/`by`） | L4 注入账 + `dropped` 摘要 |
| F07 | 2627 | ⚠️ 四条跨窗回归：1/3 做成 `tool/check_cross_window.mjs`（含反向验证）；2/4 阻塞于 L2 文件边界、L3 账号绑定未实现（门禁里 SKIP）；**新发现** `memory_fact` 不落 `chatId`，private 档无法按会话区分（WARN） | 四条跨窗回归用例 |
| F08 | 2311/2447 | ⚠️ 九项承载 7/9：新增第 5 项视角声明（`PERSPECTIVE_DISCLAIMER`/`EXTERNAL_SOURCE_DISCLAIMER` 逐字前置）+ 第 7 项 `ondra:stress` 段（order 230，皮质醇 ≥80，`stressTextOf()` 12 项边界验证）；**第 8 块 boundary 在实现八块里不存在**（第 8 是 resurface），已按手册升 `log.error('prompt.pack.boundary_missing')`；门禁 `tool/check_prompt_order.mjs` | 第 8 块 boundary 层 + 九项固定顺序 |
| F09 | 2452 | ⚠️ 九步齐 + 新增 `filter.disabled` 单步开关（4 项归一化验证）+ **③ 硬红线终止整轮**（命中 3 步 / 未命中 9 步，且硬红线自己入报告）+ 修 `run()` 被上游抛错打穿；**⑦ 情绪一致性无独立步骤**（`emotionShrink` 只管长度）、`repeat-4gram` 排在 `service-tone` 前与手册 ⑧⑨ 相反；门禁 `tool/check_filter_chain.mjs`（11 项断言 + 反向验证） | 过滤九步链 + `filter.disabled` |
| ~~F10~~ | 2383/2423/2431 | ⚠️ 判定只读 `totalTokens` 在**宿主侧**已满足（`dsh-compaction-basic` 941/946/958 三处 `totalTokens < thresholdTokens`，无三项相加）；新增第 ① 类时间线：`memory_timeline` 表（时间/事件/产物 + `session_id`）+ `appendTimeline()`/`recentTimeline()`（正序）+ 独立注入段 `ondra:timeline`（order 240，**不走记忆预算**，故不进压缩区）；「等待统计不推算」已有（`archive-state.js`）；**手动压缩入口与水位显示仍缺** |


### D1 · 情绪 / 节律规则

F11 2073 `ctxSpeed` 四路因子；F12 2077–2089 自评 + ±50% 仲裁；F13 2094 `thresholdAction` 四分支；
F14 2160 动作词 0/1/2 配额；F15 2175 七级 `priority_chain_triggered`；F16 2180 taboo 静默替换；
F17 2250 `skipRate` 确定性抽签；F18 2261 `dormant_traces` ×0.6^days；
F19 2796 proactive-gate fail-closed；F20 2804 话由顺序 promise 先于 gap；F21 2806 话由必带 refs；
F22 2808 危机 level=3 abort 当前轮。

### D2 · store / 备份 / persona

F23 1346 绝对路径校验；F24 1347 `keepSnapshots` 裁剪；F25 1348 `compactEvery` 执行点；
F26 1354 `remove`/`keys` API + ENOENT；F27 1361 `mkdir 0o700`；F28 1363 坏 JSON 改名 + warn + 8MB；
F29 1365 `today()` 本地时区；F30 1384 16 MB 分片；F31 1387 自检三退出码；

> **F30 已做（本轮）**：`ondra-snapshot` 做的是本地快照（`VACUUM INTO`，KEEP=3）——**同一台机器上的恢复点**，丢了硬盘就没了。手册 §6.2 要的是另一件事：把包拿走、切 16 MB 分片、逐片验、留 7 套，原来一行没有。已加 `snapshot/lib/pack.js`：`planChunks`（按文件边界装片，单文件超片才跨片并标 part/parts）、`verifyChunks`（**丢片与坏片分开报**，缺 sha256 不算过）、`rotateSets`（留 7 套、**永不删光**、删除列表旧到新）。门禁 `tool/check_backup_chunks.mjs`（20 项断言 + 双重反向验证）。

> **F31 已做（本轮）**：`verify()` 原本只有三态 `pass/fail/unverifiable`，**没有出口把它变成退出码**——外部脚本拿不到一个数，只能按「有没有抛错」判断，而「缺一个组件」和「整台机器环境不对」看起来一模一样、处理方式却完全不同。已加 `exitCodeOf()`（全 pass→0 / 有 fail→1 / 有 unverifiable→2 / 同时→1 / 空→2 / 未知 verdict→2）并挂进 `verify()` 返回值；门禁 `tool/check_selfcheck_exit.mjs`（9 个边界 + 非数组 + 取值域 + 出口，反向验证通过）。
F32 1394 三级降级链；F33 1399 `.migrated-from-dsh`；F34 1413 `core.md` 落盘；

> **F34 已做（本轮）**：`core.md` 全仓 **0 命中**（无文件、无引用）——`persona-loader` 读的是 `SKILL.md`（人设包，可装可换），`core.md` 是另一层：当前人格的核心，落盘只读、每轮现读注入。已加 `persona-loader/lib/core.js`：五段名 + 一行总纲、800–3500 字（按码点数，emoji 不算两个）、`CORE_MODE=0o400`、`readFresh()` 不做任何缓存、禁放情绪标签与演化判断；已接进 `index.js` 启动体检（ENOENT 静默跳过并报出实际检查路径）。门禁 `tool/check_core_md.mjs`（16 项断言）。**过程中修掉两个真 bug**：①`indexOf('我是谁')` 命中标题内部，`## ` 被当总纲；②门禁原版每次传新箭头函数，「按函数身份缓存」的违规抓不到（注入后仍 exit=0），改为同一函数变返回值后才真正会失败。

> **F33 已做（本轮）**：`.migrated-from-dsh` 全仓 **0 命中**——`data-migrate` 做的是 schema 版本迁移（`PRAGMA user_version`），不是目录文件迁移。已加 `data-migrate/lib/files.js`：四条纪律逐条实现（标记判 truthy 不判内容、只在目标更旧时覆盖且时间相同保目标、标记写 ISO 时间且非法时间标 `unknown` 不伪装成当前时间、`afterMigrate().cleanup='none'` 且**模块不导出任何删除函数**）。门禁 `tool/check_migrate_mark.mjs`（14 项断言 + 双重反向验证：无条件覆盖 / 导出删除函数）。

> **F32 已做（本轮）**：三个 store 的服务键都注册了，但**全仓没有一处按 `sqlite ?? memory ?? json` 挑过**——每个消费者自己写「拿不到 sqlite 就用别的」。已加 `boot-settle/lib/select.js`：`selectStore()` 逐级找**完整**端口（六个共性方法齐全），半残对象跳过并记明缺哪些方法；全无时 `store` 是 `null`（不是 `undefined`）、日志 error；getter 抛错不冒泡。已在启动路径真正调用。门禁 `tool/check_store_chain.mjs`（12 项断言 + 反向验证）。
F35 1425 字数门禁；F36 1427 0400 权限；F37 1430 彩球六本；F38 1453 加载期自检三类报错。

> **F37 已做（本轮）**：`彩球`/`六本`/`东西和文件` 全仓 **0 命中**（`踩过的坑` 那几处是注释里碰巧出现的词）。现有 `MEMORY_CATEGORIES`(11 个寿命类别) 与 `MEMORY_KINDS`(5 个) 不是六本。已加 `memory-core/lib/books.js`：六本判据 + `catalogEntries()` 只留 `id`/`title`（标题超 40 字截断、缺 title 时从正文取前段）+ `buildCatalog()` + `renderCatalog()`（空本不渲染）。**核心是规模不变性**：每本头 3 条定值，上界 `六本×3=18`，实测 10 条与 10 万条目录成本都是 18。**一处对不上照实标出**：「东西和文件」在 11 类别与 5 kind 里都没有对应项，暂借 `misc` 并置 `fallback: true` + `note`，渲染时写出「借 misc，边界是虚的」，不装作它有专门存储。门禁 `tool/check_books_catalog.mjs`（20 项断言；head 放开/标题不截断/fallback 改假三类反向验证全部 `exit=1`）。

> **F35/F36/F38 已做（本轮）**：字数门禁与 0400 权限在 F34 的 `core.md` 里已落地（`CORE_MIN_CHARS=800`/`CORE_MAX_CHARS=3500`/`CORE_MODE=0o400`，按码点数）。**F38 是真空白**：`SLOT_IDS` 六槽在，但 `must_contain`/`must_not_contain`/`max_chars`/`tone_markers` 全仓 **0 命中**——手册说这是「人格被改坏时能被发现」的唯一机制。已加 `persona-core/lib/selfcheck.js`：三类报错（`missing slot` 指明槽 / `forbidden token` 指明词与槽且大小写不敏感 / `{槽} too long` 给出实际与上限）+ `must_contain` 整包锚点检查+ 未知键列出。门禁 `tool/check_persona_selfcheck.mjs`（15 项断言，含「截断/替换/英译」三种坏法总和断言；四类判断各删一条做反向验证，全部 `exit=1`）。

### D3 · 遗忘 / 检索 / 评分

F39 1698 `forget_log` 表与强制写入；F40 1705 `status=deleted` 30 天回收站；F41 1709 三处 confirm；
F42 1737 `summary_hash`/`snapshot_checksum` 校验；F43 1786 dedupe 三道兜底；

> **F42 补齐（本轮）**：规则 6（原子写）已有 `check_atomic_writes.py` 覆盖；规则 7（单写多读）属运行期约束，无法静态判定。本轮补规则 1 与规则 5：`memory-core/lib/proposal-id.js`（缺键拒且**不代为生成**、形态 1–128 位受限字符集、同 ID 只落地一次、已落地集合不可用时**宁可不落地**、重复记 `dedupe` 与失败记 `discard` 分开）与 `memory-core/lib/snapshot-seal.js`（首写后只读、快照正文不可追加、`version_mark` 只可追加不可改写、无正文不许写 mark、追加返回新数组不就地改、任一侧拿不到校验和判为无法证明）。门禁 `tool/check_proposal_idempotent.mjs`（27 项断言；四类破坏 id-dedupe/id-noseen/seal-rewrite/seal-append 全部 `exit=1`）。至此 §6.3.8 七条硬规则：1/2/3/4/5/6 已实现，7（单写多读）为运行期约束。

> **F42 已做（本轮）**：`proposal_id`/`snapshot_checksum`/`summary_hash`/`schema_version` 四项全仓 **0 命中**——提案层不存在，整个 §6.3.8 硬规则组无人实现。已加 `memory-core/lib/proposal-check.js` 覆盖规则 2/3/4：三校验各自独立（每次只报被改的那一项、三项同时不符不短路）、`schema_version` 严格相等（数字 `1` ≠ `'1'`）、拿不到当前快照校验和**判拒而非放过**、审计记录七字段齐全且摘要截到 ≤200 字；`afterFailure()` 是常量：`retry/returnToAuthor/enterLock/setRejected` **四项全 false** + `audit: true`，模块不导出任何重试/退回/标 rejected 的入口。门禁 `tool/check_proposal_check.mjs`（21 项断言）。**门禁自身修过一次**：原版只查 `field === 'snapshot_checksum'`，把「拿不到」分支删掉后仍会因 `declaredSum !== actualSum` 报同一字段名，断言照过（`exit=0`）；改为断言原因文本含「拿不到」后，四类破坏（retry/rejected/snapshot-skip/summary-hash）全部 `exit=1`。
F44 1790 `audit_log.jsonl`；F45 1792 判敏打标；F46 1796 水位状态机；
F47 1848 `condition_space` 四元组；F48 1854 四路由 13 种说法；F49 1868 三级检索阈值；
F50 1892 `inject_score` 六项相乘（R-ON-15 置 0 用例）；F51 1907 四级渲染；
F52 1930 元记忆三态；F53 1940 R@1 评测工具。

### D4 · 工程与门禁

F54 2926 `services.ts` 唯一真源；F55 3992 `check_version.dart`；F56 3920–3921 门禁进 CI + 七条 SQL；
F57 3922 L4 端到端脚本；F58 2957 每插件三必测；F59 4979 G-02 出处；F60 3113 提案观察器；
F61 3125 批准哈希比对；F62 1518/4567 README 断言；F63 1796/3881 D-05 权限 644→600；
F64 4536 D-07 typecheck 真实 cordis 类型。

## 口径说明

- 一条扫描项可能对应多个手册行（如 D-01 在 3053/3876/3964 三处），合并为一张卡。
- 「需人签」不等于未做：`status` 与 C1/C4/C5/C11 已按手册实现，只差人的签字。
- 本台账只增不改：后续每完成一卡，在 §0 追加证据行，不删原条目。
