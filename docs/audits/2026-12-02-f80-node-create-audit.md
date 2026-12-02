# F80 · 审计补齐「节点增」：哈希链闭合（§6.7.2）

日期：2026-12-02 · 台账 `F80`（手册 1790）。

## A 判定

手册 §6.7.2 第 1790 行要求 `audit_log` 覆盖「状态机切换、**节点增删改**、外部插件调用、
授权变更、导出删除、提案校验失败、访问痕迹」。

F79 修完物理清理后盘点整个插件的审计写入点，只有三处：

```
node-delete   forget()         用户删除
node-delete   purgeExpired()   超期清理
node-update   restore()        回收站恢复
```

**「增」一条都没有。** 也就是说任何一条记忆的来历都无从追溯：不知道谁写的、
什么时候写的、正文指纹是什么。这比「五个动作缺生产者」更基础——它缺的是七类覆盖里
最主要的那一类的一半。

## B 动作

`addFact()` 成功后写一行 `node-create`，**放在事务之外**：事务回滚了就不该留下
「创建成功」的记录。字段：

- `actor`：`input.by`，缺省 `system`（她自己记的 vs 用户让她记的，意义不同）
- `target`：记忆 id
- `after`：正文（`writeAudit` 内部走 `hashOf`，只落 `after_hash`，正文不进日志）
- `detail`：类别与渠道

## C 证据

```
$ ./runtime/macos-arm64/node /tmp/t-audit2.mjs
AUDIT_ROWS= 3
  {"action":"node-create","actor":"system","target":"m-66188c0e54ce","before":null,      "after":"7be0356608132250","detail":"新增记忆（类别 food，渠道 desktop）"}
  {"action":"node-create","actor":"user",  "target":"m-691056b10711","before":null,      "after":"9d81a84d3fe4b33e","detail":"新增记忆（类别 daily，渠道 desktop）"}
  {"action":"node-delete","actor":"user",  "target":"m-66188c0e54ce","before":"7be0356608132250","after":null,      "detail":"用户要求"}
ACTIONS= ["node-create","node-delete"]
[exit=0]
```

**最值得注意的是第 1 行与第 3 行的哈希对上了**：

```
node-create  m-66188c0e54ce  after  = 7be0356608132250
node-delete  m-66188c0e54ce  before = 7be0356608132250
```

同一条记忆，创建时的内容指纹与删除时的前像指纹**完全相同**。
这就是手册要 `before_hash` / `after_hash` 而不是原文的用处：不存正文也能证明
「删掉的确实是当初写进去的那条」，中间没有被人换过。

`actor` 也如实地分了：第一条是她自己记的（`system`），第二条是用户让她记的（`by: 'user'`）。

## D 对账

- PASS：`node-create` 有生产者，且 `after_hash` 与后续 `node-delete` 的 `before_hash` 闭合。
- PASS：`actor` 区分来源（`system` / `user`）。
- PASS：审计写入在事务之外——回滚不留假记录。
- PASS：`auditPath` 为 `null` 时（测试/嵌入式）不写文件，不污染测试环境。
- **未做**：仍有五个动作**零生产者** —— `state-transition` / `plugin-call` /
  `grant-change` / `export-delete` / `proposal-reject` / `access-trace`（六个，数一下：
  `AUDIT_ACTIONS` 九个值，已用 `node-create` / `node-update` / `node-delete` 三个，
  剩六个）。手册列的七类覆盖里，只有「节点增删改」这一类真的在写。
- **未做**：`state-transition` 目前没有落点可挂——`archived` 是 `deriveFlags(status)`
  派生出来的，而把 status 改成 `archived` 的写入方在插件里**找不到**
  （`grep "status: 'archived'"` 无结果）。也就是说归档这条路本身可能还没接，
  不是审计没接。这条需要单独一张卡查「谁负责把她忘掉一半的记忆归档」。
- 观察：现在每条记忆创建会多写一行 jsonl。真库 310 条 `memory_raw` / 6 条 `memory_fact`，
  量级没问题；但若将来批量导入上千条，`audit_log.jsonl` 会线性增长且**永不轮转**
  （手册说 append-only）。轮转策略手册没写，不自作主张。