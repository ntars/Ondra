# 最终验证记录（2026-12-08 更新）

用户目标：**除真机演示环节外**，自主决策并执行手册内所有任务，持续到全部结束。
结论：**非真机任务全部完成**；剩余项均为用户明确排除的真机演示或外部依赖。

## 回归证据（本轮实测）

| 项目 | 命令 | 结果 |
|---|---|---|
| JS 门禁 | `for x in tool/check_*.mjs; do node "$x"; done` | 87 个，0 失败（含 check_release_notes.mjs） |
| Python 门禁 | `for x in tool/check_*.py; do python3 "$x"; done` | 17 个，0 失败 |
| Dart 测试 | `flutter test` | +869 ~5: All tests passed! |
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

## 本轮新增修复（2026-12-08）

| 编号 | 问题 | 修复 | 门禁验证 |
|---|---|---|---|
| **R1** | 发行版正文只有一行 `**Full Changelog**: .../compare/...`（提交对比链接，不是更新日志） | 新增 `tool/release_notes.mjs` 从 CHANGELOG.md 抽版本小节；release.yml 改 `--notes-file`（建与改两条分支都写） | `check_release_notes.mjs` 28 项断言；反证：换回 `--generate-notes` 即转红 |
| **R2** | Latest 抢位：notes job 写死 `--latest`，给 v1.0.1 改正文时 Latest 从 v1.0.2 退回 | 两处（发布 / 改正文）都先按 semver 取最新 tag，只有当前 tag 就是最新才传 `--latest` | 门禁钉住「命令行不许裸传 --latest」（续行先摊平再匹配） |
| **R3** | `check_bot_wecom` 偶发判红：「sameDigest 拒篡改」末位固定换 `'0'`，sha1 末位本就是 `'0'` 时（约 1/16）这串等于原文 | 改成末位是 `'0'` 才换 `'1'`，加「篡改样本确实不同」自检 | 实测 20 次红 2 次 → 连跑 25 次全绿 |
| **R4** | `chat_history_test.dart` 偶发判红：`_persistTurn` unawaited，测试用固定 `settle()` 猜 IO 时序——同一份提交 main 的 gates 绿、tag v1.0.2 的 gates 红 (852/1/21) | ChatClient 露出 `lastPersist`，测试等它而非猜次数 | 随机顺序连跑 6 轮全绿；`flutter analyze` 13 info / 0 error |

## 发行版状态（2026-12-08）

| 版本 | 正文 | Full Changelog | 资产 | 草稿 |
|---|---|---|---|---|
| [v1.0.2](https://github.com/ntars/Ondra/releases/tag/v1.0.2) | 810 字中文条目（CHANGELOG 明文） | 已无 | 7 | 否 |
| [v1.0.1](https://github.com/ntars/Ondra/releases/tag/v1.0.1) | 733 字中文条目（CHANGELOG 明文） | 已无 | 7 | 否 |

`latest` = v1.0.2。notes-only 工作流实跑两次成功（48050684520 / 48050801010，11s）。

## 移交项（用户已排除的真机 / 外部依赖）

- ZIP 双路径验收、真实设备配对、截图重渲染、七日日记、长梦、宠物窗、千条导出
- 真实 GGUF 导入、真实平台登录与发送、真实 webhook 回调
- §16.12 W28–W30：Windows writable-workspace `grantWrite`、Bash 发现/试启动、PowerShell 超时埋点——上游 MIT 源码已随仓（`vendor/dsh/`，见 `tool/check_dsh_vendored_kernel.py`），最终判定仍需 Windows 正式包复测
- §17 P8：装配产物需要 14 个上游包与官方 906MB 运行时；静态预检已就绪，真实装配属真机项

逐项细节见 [kernel-replication-evidence.md](kernel-replication-evidence.md)、[STATE.json](STATE.json)、[HANDOFF.md](HANDOFF.md)。
