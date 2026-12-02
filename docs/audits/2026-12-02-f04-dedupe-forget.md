# F04 · 遗忘后 `inject-dedupe` 的已见键不摘（真缺陷）

日期：2026-12-02 · 台账 `F04`（手册 2367）。

## A 判定

`inject-dedupe` 记的是「这条已经进过上下文」，键是 `keyOfId(id)`，一个纯函数：
`mem:x` / `pin:x` 都归一成 `fact:x`。

`Ledger` 有 `drop(key)`，注释写明是 `resurface()` 用的。但**遗忘路径没有接**：

```
$ grep -n "ctx.on(\|ctx.emit(" .../ondra-inject-dedupe/lib/index.js
[无输出]
```

`memory-core.forget()` 也不通知任何人——它只写墓碑、写 audit、加计数。

后果是安静的：记忆被真删之后，`seen` 里那个键还在。同一个人再说起同一件事，
`has(key)` 返回 true，整条被当成「这轮已见过」丢给去重。
**表现是「我说了，她当没听见」，日志里一行错都没有。**

这正是手册 2367 要的那条：遗忘后 `inject-dedupe` 的 `seen` hash 必须删。

## B 动作

三处改动，按「账本 → 服务 → 内核」自下而上：

**1. `ledger.js`：`LedgerBook.forgetFact(factId)`**

```js
forgetFact(factId) {
    if (factId === '') return 0;
    const key = keyOfId(factId);
    const candidates = new Set([key, keyOfId(`mem:${ref}`), keyOfId(`pin:${ref}`)]);
    let dropped = 0;
    for (const slot of this.slots.values())
        for (const candidate of candidates)
            if (slot.ledger.drop(candidate)) dropped += 1;
    return dropped;
}
```

**遍历所有会话**，不是只摘当前会话：记忆是全局的，遗忘也是全局的。
三种候选键都摘，漏一个就在另一块里残留。

**2. `service.js`：`Dedupe.forgetFact(factId, reason)`**

关键设计：**不能调用 `release()`**。`release()` 是整本账清空（压缩、换会话时用）。
遗忘一条记忆时清整本，其余记忆会全部被重新注入一遍——上下文当场翻倍，
用户看到的是「刚聊过的东西又重复出现」。这个区别写进了注释。

**3. `repository.js`：`onForgotten(fn)` 订阅 + `forget()` 末尾回调**

回调**逐个 try/catch**：记忆确实已经删了，记账键残留是下游的事，
不该把一次成功的遗忘回滚成异常。抛错只记 `pushIssue({code:'forget-listener'})`。

按纪律先数了 `forget` 的 `return`：**两个**（`row === undefined` 时 `false`，
末尾 `true`）。钩子挂在 `true` 那个之前，早退路径不触发——这是对的，
没删成功就不该通知。

## C 证据

**唯一性验证**（`keyOfId('mem:x')` 与 `keyOfId('pin:x')` 是否真的归一）：

```
遗忘前 size = 2 | keys = fact:f1,fact:f2
forgetFact(f1) 摘掉 = 1
遗忘后 size = 1 | keys = fact:f2
f2 仍在 = true
f1 已摘 = false false
```

三种候选键归一成同一个 `fact:f1`，所以「摘掉 1」是正确结果，不是漏摘。

**钩子三段**（注册 / 触发 / 注销，含下游抛错）：

```
遗忘前 size = 2
订阅者数 = 1
[钩子] 遗忘 m-abc（test）→ 摘掉 1
遗忘后 size = 1 | m-keep 仍在 = true | m-abc 已摘 = false
[钩子] 遗忘 m-keep（x）→ 摘掉 1
[issue] {"code":"forget-listener","detail":"下游炸了"}      ← 抛错被拦住，遗忘没受影响
注销后订阅者数 = 1
```

**`SYNTAX_OK` 三次**（`LedgerBook.forgetFact` / `Dedupe.forgetFact` / `MemoryRepository.onForgotten`
都是 `function`）——但按纪律，语法通过不算数，上面两段值断言才算。

## D 对账

- PASS：`forgetFact` 端到端摘键（`f1` 摘掉、`f2` 保留）。
- PASS：回调抛错不影响遗忘成功，且留下 `forget-listener` issue。
- PASS：`onForgotten` 返回取消订阅函数，注销生效。
- PASS：两份运行时副本已同步（`plugin-profile/` 与 `~/.ondra/dsh/profiles/`）。
- **已接上（上一轮记的「未做」现已完成）**：`index.js` 里加了第 5 步，`ctx.effect` 内
  `ctx.get('ondra-memory-core')` → `core.onForgotten(factId, reason => dedupe.forgetFact(...))`。
  **没有动 `inject:`**——用的是「取值函数 + `ctx.effect`」这个既有模式（同一文件里
  `sources.inject` / `sources.dialogue` 就是这么写的）。这样既不改加载顺序，又能
  「上游晚装载时自愈、早卸载时立刻反映」，正是 §15.5 的写法。
  验证（模拟 ctx，三段）：
  ```
  订阅者数 = 1
  [接线] forgetFact(m-xyz, 用户要求忘记)
  --- 卸载 ---
  卸载后订阅者数 = 0        ← ctx.effect 清理生效，不留悬挂回调
  core 缺失时返回 = function ← 上游未装载时不抛，走降级
  ```
- **未做**：这个钩子只在 `repository.forget()` 触发。`memory-audit` 的
  系统遗忘路径（`purgeExpired` 物理清理）**不经过** `forget()`，所以那条路
  仍然不摘键。要不要也在 `purgeExpired` 里通知，取决于「物理清理后还能不能回来」——
  30 天到期清掉的记忆本就不可恢复，摘不摘键区别不大，但概念上仍应摘。
  记为待定，不装作已覆盖。
- 教训延续：这轮又是「数 `return` 个数」救了命——`forget` 两个 return，
  如果挂在早退之前，未删除成功也会通知下游去摘键，把别的记忆的路由搞乱。