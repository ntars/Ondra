# F81 · `state-transition` 落点：归档沉底（§6.7.2）

日期：2026-12-02 · 台账 `F81`（手册 1790、1794–1799、6.3.4 四档判据）。

## A 判定

F80 的 D 段写过一句错话，先改：

> 「`state-transition` 目前没有落点可挂……把 status 改成 `archived` 的写入方在插件里
> **找不到**（`grep "status: 'archived'"` 无结果）……**归档这条路本身可能还没接**。」

**这个判断是错的。** 我 grep 的字面量是 `status: 'archived'`，而实现写的是
`status: 'dormant'`——`archived` 是 `deriveFlags('dormant')` 派生出来的布尔位，
不是 status 的取值。归档**接了**，走的是：

```
memory-audit.sweep() → core.archiveDue(stamp) → store.update(status:'dormant', ...deriveFlags('dormant'))
```

且实现里有很细的取舍（排除 `sealed`，理由是「隔离优先于沉底」；两档窗口按 `salience`
分成 `archiveNormalDays` / `archiveImportantDays`）。

**真正缺的是审计**：`archiveDue` 沉底之后一个字都不写。

## B 动作

`archiveDue` 每条沉底写一行：

- `action: 'state-transition'`
- `actor: 'system'`
- `before: prior`（原 status）、`after: 'dormant'`
- `detail: '归档沉底：{prior} → dormant（超过归档窗口未提及）'`

## C 证据

```
$ ./runtime/macos-arm64/node /tmp/t-state.mjs
[info] 已沉底 1 条超过归档窗口的记忆（只忘不删）
SUNK= ["m-0b9fb19d2cd6"]
STATUS_old= { status: 'dormant', archived: 1 }     # 40 天前的记忆
STATUS_new= { status: 'active',  archived: 0 }     # 昨天那条不动

  AUDIT {"action":"node-create","actor":"system","target":"m-0b9fb19d2cd6","after":"a2dcd1e2e523d3b0","detail":"新增记忆（类别 place，渠道 desktop）"}
  AUDIT {"action":"node-create","actor":"system","target":"m-2c9b09e08420","after":"02ae72b2433c4fcf","detail":"新增记忆（类别 place，渠道 desktop）"}
  AUDIT {"action":"state-transition","actor":"system","target":"m-0b9fb19d2cd6","before":"96879611650f80a8","after":"c74c9a30f434ce29","detail":"归档沉底：active → dormant（超过归档窗口未提及）"}
[exit=0]
```

`before_hash` / `after_hash` 是 `'active'` 与 `'dormant'` 的指纹——状态值本身也走
`hashOf`，日志里不出现明文字符串，但能对拍。

**只沉底该沉的那一条**：40 天前那条 `archived=1`，昨天那条 `archived=0`。
两档窗口（普通 30 天 / 重要 90 天）按 `salience` 分开查，实现里没有把它们混成一个阈值。

## D 对账

- PASS：`state-transition` 有生产者，且只在真的发生状态变化时写。
- PASS：沉底判定与手册两档窗口一致（`salience < importantSalience` 走 30 天，否则 90 天）。
- PASS：`sealed` 记忆被排除在归档之外（实现里已有，不是本轮加的）——隔离优先于沉底。
- **更正（F80 的误判）**：归档路径**是通的**，缺的只是审计。写在这里，是因为
  「grep 一个猜想的字面量、没命中就下结论」这个错误本身值得记：
  正确的做法是**先找调用链**（`memory-audit.sweep` → `archiveDue`），再确认实现细节，
  而不是拿一个字符串去撞代码。
- **未做**：`state-transition` 目前只覆盖「活跃 → 沉底」这一个方向。反向的
  「沉底 → 活跃」（清晰度回升、被重新提及时浮上来）没有实现，也没有审计。
  手册 §6.4.6 说「清晰度回升可回 F/S/H」，但没说谁负责把 `dormant` 改回 `active`——
  这条链路两边都缺。
- **未做**：`archiveDue` 的沉底**不在事务里**（逐条 `store.update`）。中途失败时，
  已经沉的沉了、审计也写了、后面的没动，结果是「部分沉底」。手册没要求原子性，
  但审计行与状态更新之间仍有一个窗口：**先 update 再 writeAudit**，
  如果 writeAudit 抛错（它内部 catch 后返回 null，不抛），状态已变但没记录。
  当前 `writeAudit` 不抛，所以这个窗口很小；记在这里，不假装它不存在。
- 仍未接的审计动作（`AUDIT_ACTIONS` 九个值，已用四个）：`plugin-call` /
  `grant-change` / `export-delete` / `proposal-reject` / `access-trace`（五个）。