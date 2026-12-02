# F79 · 物理清理留痕 + 审计 id 碰撞（§6.7.2）

日期：2026-12-02 · 台账 `F79`（手册 1790、1705）。

## A 判定

手册 §6.7.2 第 1790 行：「全系统只有一份 `logs/audit_log.jsonl`，append-only，
字段 `audit_id / ts / actor / action / target / detail / before_hash / after_hash`。
覆盖：状态机切换、**节点增删改**、外部插件调用、授权变更、导出删除、提案校验失败、访问痕迹。」

`purgeExpired()` 是「回收站超 30 天物理清理」——**数据真的没了**的那条路径，
它删 `memory_fact` 行，同时删掉 `forget_log` 那一行。也就是说：

- 删之前：`forget_log` 里有一条墓碑，能查到「什么时候、按什么规则忘的」；
- 删之后：`memory_fact` 没了、`forget_log` 没了、`audit_log` 没有行。

**三条路全断**。一条记忆从世界上消失，没有任何记录说它存在过。

## B 动作

1. `purgeExpired()` 每条清理写一行 `audit`：`action: 'node-delete'`、`actor: 'system'`、
   `detail` 带原文字数与遗忘规则、`before` 传原文（`writeAudit` 内部走 `hashOf`，
   只落 `before_hash`，正文不进日志）。
2. 删之前从 `memory_fact` 取一次正文——`forget_log` 没有 `text` 列，删完就再也拿不到。
3. 顺带修 `audit_id` 的碰撞（见下）。

## C 证据

```
$ ./runtime/macos-arm64/node /tmp/t-purge.mjs
BEFORE_PURGE fact= 1  log= 1  audit= 1     # forget() 已写一条
PURGED= 1
AFTER_PURGE  fact= 0  log= 0               # 两条路都断了
AUDIT_ROWS= 2
  {"audit_id":"a-1796215187179-08a248","actor":"user","action":"node-delete","target":"m-4059f6ff0015","detail":"test-purge","before_hash":"9f61fbceb14f8659","after_hash":null}
  {"audit_id":"a-1796215187179-a5fc79","actor":"system","action":"node-delete","target":"m-4059f6ff0015","detail":"回收站超 30 天物理清理（原文 15 字，规则 user-forget）","before_hash":"9f61fbceb14f8659","after_hash":null}
[exit=0]
```

`fact` 与 `log` 都归零之后，`audit` 里仍留着 `before_hash: 9f61fbceb14f8659`——
**这条记忆存在过**这件事有了唯一凭证。两行 `before_hash` 相同是对的（同一条记忆），
`audit_id` 不同也是对的（两次不同的操作）。

## 发现的第二个缺陷：`audit_id` 碰撞

`buildAuditEntry` 原本是 `a-${ts}-${hashOf(target).slice(0,6)}`，注释还写着
「确定性、可复算，不用随机数」。实际跑出来两条**完全不同**的记录：

```
{"audit_id":"a-1796215163274-e9ec95","actor":"user",  "detail":"test-purge", ...}
{"audit_id":"a-1796215163274-e9ec95","actor":"system","detail":"回收站超 30 天物理清理…", ...}
```

同一毫秒、同一条记忆，「用户删除」和「超期清理」算出**完全相同的 id**。
两行不同的事故在日志里长得像同一条，谁先谁后就再也分不出来。

修法经过两次：
1. 先把 `action` 纳入哈希 —— **仍然碰撞**，因为两条都是 `node-delete`。
2. 改为 `action|target|actor|detail` —— 输入相同仍得同一 id（确定性保留），
   输入不同必得不同 id。实测 `08a248` / `a5fc79`。

## D 对账

- PASS：物理清理现在留痕（`AUDIT_ROWS=2`，其中一条是新增的）。
- PASS：`before_hash` 有值、正文不进日志（`hashOf` 走 sha256 前 16 位）。
- PASS：`audit_id` 在「同毫秒 + 同 target + 同 action」下也不再碰撞。
- PASS：生产侧确实传了 `auditPath`（`index.js:131`：`join(dirname(dbPath),'..','logs','audit_log.jsonl')`），
  不是只在测试里生效。
- **未做**：`audit_log` 的 `plugin-call` / `grant-change` / `proposal-reject` /
  `state-transition` / `access-trace` **五个动作仍无生产者**。手册 1790 列的七类覆盖范围里，
  当前只有「节点增删改」这一类真的在写。这是一整张卡的量，不在本轮。
- **未做**：`~/.ondra/logs/audit_log.jsonl` 在真实会话里从未被观测到。路径算得出来、
  代码也接上了，但「实际跑起来有没有这个文件」要真机确认——属于真机演示范围。
- 观察：修 `audit_id` 会让**已有的旧日志**和新日志 id 规则不一致。真库当前没有
  `audit_log.jsonl`（从未生成），所以没有历史数据受影响；如果别处有，新旧 id 不可比。