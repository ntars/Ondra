# F47-补 · 审计日志的调用侧（遗忘/恢复留痕）

日期：2026-12-02 · 承接 `docs/audits/2026-12-02-f47-f48-audit-sensitive.md`。

## A 判定

上一卡把 `audit_log.jsonl` 的写入器建好了，但**没有调用方**：`forget` / `restore` 走完只写
`forget_log`（打分账），不写 `audit_log`（操作账）。手册 §6.3.7 路径 2 要求「用户删除指定节点」
留痕 `audit_log`，§6.3.11 要求覆盖「节点增删改」——两笔账各记一半，事后无法回答「是谁删的」。

## B 动作

1. `MemoryRepository` 构造加第 5 个可选参数 `{ auditPath }`；不给就不写（测试/嵌入式不产生日志文件）。
2. 新增 `writeAudit(input)`：写失败只 `warn`，**审计故障不许拖垮记忆写路径**——
   但也不许静默，否则「审计在」变成一句谎。
3. `forget()` 成功后写 `action:'node-delete'`（actor `user`、target 事实 ID、before 正文哈希、after null）；
   `restore()` 成功后写 `action:'node-update'`（detail 标注「回收站恢复（30 天内）」）。
4. `index.js` 注入路径：库在 `<root>/user/ondra.db`，日志按手册落在 `<root>/logs/audit_log.jsonl`，
   由 `join(dirname(store.filePath), '..', 'logs', 'audit_log.jsonl')` 得到；`filePath` 为 `:memory:` 时为 null。
5. 运行态包同步。

## C 证据

```
$ ./runtime/macos-arm64/node /tmp/t-audit-callers.mjs      # 真库 .backup 副本 + 独立日志路径
AFTER_FORGET= [["node-delete","m-800f20c72d10","用户要求删除"]]
AFTER_RESTORE= [["node-delete","用户要求删除"],["node-update","回收站恢复（30 天内）"]]
FIELDS_OK= true
MODE= 600
[exit=0]
```

`FIELDS_OK= true` 表示每行恰好 8 个字段（无多余键、无缺键）。

## D 对账

- PASS：遗忘产生 `node-delete` 行、恢复产生 `node-update` 行，两条按时间顺序追加，不覆盖。
- PASS：字段数恒为 8，权限 600。
- PASS：不传 `auditPath` 时（测试默认）不产生文件，行为与改动前一致。
- PASS：`filePath` 为 `:memory:` 时不拼日志路径，避免在仓库根建出 `../logs`。
- 未做：真实插件侧的日志落盘未在运行中观测——需要一次真实会话触发遗忘才看得到
  `~/.ondra/logs/audit_log.jsonl`；本卡只在构造层验证了路径推导。
- 未做：`purgeExpired()`（30 天物理清理）**没有**写审计；如按手册「节点删除」口径它也该留痕。
- 未做：九类动作里的 `plugin-call` / `grant-change` / `proposal-reject` 仍无产生点。
- 口径：`before_hash` 只放正文哈希（`hashOf(text)`），日志里不出现原文——这与 `audit_log`
  作为「操作账」的定位一致，正文本身在 `forget_log` 的墓碑与回收站里。