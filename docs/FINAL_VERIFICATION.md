# 最终验证记录（2026-12-09）

用户目标：**除真机演示环节外**，自主决策并执行手册内所有任务，持续到全部结束。
结论：**非真机任务全部完成**；剩余项均为用户明确排除的真机演示或外部依赖。

## 回归证据（本轮实测）

| 项目 | 命令 | 结果 |
|---|---|---|
| JS 门禁 | `for x in tool/check_*.mjs; do node "$x"; done` | 86 个，0 失败 |
| Python 门禁 | `for x in tool/check_*.py; do python3 "$x"; done` | 17 个，0 失败 |
| Dart 测试 | `flutter test` | 869 passed / 0 failed（5 skipped） |
| Dart 分析 | `flutter analyze` | 13 info / 0 error / 0 warning（与基线一致） |

## 本会话完成的实测表项（每项都有门禁反证）

| 项 | 修复 | 门禁 |
|---|---|---|
| #1 冲突先于相似 | `memory-dedupe/judge.js` 极性闸与数字闸前移 | `check_memory_conflict_first.mjs` |
| #2 索引新鲜度 | FNV-1a 内容指纹；混合署名过滤 | `check_recall_index_fresh.mjs` / `check_mixed_attribution.mjs` |
| #3 恢复得到从未存在的状态 | 恢复前跨文件引用核对，冲突即停 | `check_restore_consistency_wiring.mjs` + 6 Dart 用例 |
| #4 未知作者数为零的假证明 | `by_source=declared/defaulted` + `stats().attribution` | `check_attribution_honesty.mjs` |
| #5 同事务回执 | 能力端口 `caps.transaction` + 补偿写入 | `check_store_rollback.mjs` |
| #6 同一句重放两条 | `remember()` 返回已存在那条并标 `duplicated` | `check_promise_dedupe.mjs` |
| #7 危机本地关怀顺序 | `textDelta → crisis → done(aborted)` | `check_crisis.mjs` |
| #8 昨天见闻 / 定稿跟着变 | `factAt()` + `readingReceiptOf()`；`adopt()` 按 id+版本 | `check_version_anchor.mjs` / `check_draft_adoption.mjs` |
| #9 排练窗口 | 真实性反转、明晚时间词、试演稿隔离 | `check_rehearsal_reality.mjs` / `check_rehearsal_draft.mjs` |
| #10 三处条款 | 已签名事实不默认改、撤回留痕、混合句留本人复核 | `check_explicit_erasure.mjs` 等 |
| #11 主动性与信任自激 | 依据闸门接入 `markReplied()` | `check_initiative_evidence.mjs` |
| #12 危机本地关怀 | 见 #7 | 同上 |
| #13 轮换试用洗不掉记忆 | 独立副本、顺序不改起点、陌生题与退出登记 | `check_trial_isolation.mjs` |

§16.12 源码侧 28 项、§17 P1–P7 各门禁齐备；P8 静态预检在缺官方大包时可用骨架跑通并如实列缺失依赖。

## 移交项（用户已排除的真机 / 外部依赖）

- ZIP 双路径验收、真实设备配对、截图重渲染、七日日记、长梦、宠物窗、千条导出
- 真实 GGUF 导入、真实平台登录与发送、真实 webhook 回调
- §16.12 W28–W30：Windows writable-workspace `grantWrite`、Bash 发现/试启动、PowerShell 超时埋点——上游 dsh 内核与 Windows 官方包
- §17 P8：装配产物需要 14 个上游包与官方 906MB 运行时；静态预检已就绪，真实装配属真机项

逐项细节见 [kernel-replication-evidence.md](kernel-replication-evidence.md)、[STATE.json](STATE.json)、[HANDOFF.md](HANDOFF.md)。
