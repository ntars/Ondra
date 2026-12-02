# F83 · `plugin-call` / 访问痕迹：召回调用留痕（§6.7.2）

日期：2026-12-02 · 台账 `F83`（手册 1790）。

## A 判定

手册 §6.7.2：「覆盖：状态机切换、节点增删改、**外部插件调用**、授权变更、导出删除、
提案校验失败、**访问痕迹**」。

`ondra-memory-recall` 是每轮提示词组装时被 `prompt-inject` **外部调用**的服务。
不记这一行，事后只能看到「这一轮带出了这几条」，看不到「谁在什么时候问过、问了几次、
问空了没有」。审计文件只有一份、由内核持有——别的插件不该各写各的路径，所以先在
`memory-core` 开一个公开入口 `recordAudit()`，再由召回调用。

## B 动作

1. `MemoryRepository.recordAudit(input)`：对外暴露 `writeAudit`（同一份文件、同一套字段）。
2. `RecallRepository.search()` 出口写一行 `plugin-call`：命中数 / 候选数 / 被注入评分淘汰数 /
   截断数 / 耗时。**只记计数不记正文。**

## C 证据

第一版把审计写在 `evaluate()` 的主路径上，结果：

```
$ ./runtime/macos-arm64/node /tmp/t-plugin-call.mjs
HITS1= 1  HITS2= 0
  AUDIT {"action":"node-create",...}
  AUDIT {"action":"plugin-call","detail":"search 被调用：命中 1 条 / 候选 1 条 / ..."}
ACTIONS= ["node-create","plugin-call"]      ← 两次 search，只有一条 plugin-call
```

**第二次没写。** 因为 `evaluate()` 有一条「候选为空就早退」的分支
（`corpus` 扫不到任何东西时直接 `return`），把主路径整个绕过去了。
而「查了但什么都没查到」恰恰是最该有记录的一种——用户问了、她没想起来。

移到 `search()` 的唯一出口后：

```
  AUDIT {"action":"plugin-call","detail":"search 被调用：命中 1 条 / 候选 1 条 / 淘汰 0 条 / 截断 0 条 / 0ms"}
  AUDIT {"action":"plugin-call","detail":"search 被调用：命中 0 条 / 候选 0 条 / 淘汰 0 条 / 截断 0 条 / 0ms"}
ACTIONS= ["node-create","plugin-call"]
[exit=0]
```

两条都在，包括命中 0 的那次。

## D 对账

- PASS：`plugin-call` 有生产者，且两条路径（有命中 / 空手）都留痕。
- PASS：审计只记计数，不落正文（`before`/`after` 传 `null`）。
- PASS：写审计失败不影响召回（`try/catch` + `log.warn`）。
- **踩坑记录（第三次同类）**：这已经是第三次「把代码插在一个看起来是主路径的地方，
  结果另一条早退分支绕过去」——
  F77 是 `forgetScoreOf` 重建行漏字段，F81 是 grep 错字面量，这次是早退分支。
  **共同点：都是在「我以为的唯一路径」上打补丁。**
  下次给任何函数加横切逻辑（审计、日志、计数），第一步应该是**数这个函数有几个 return**，
  而不是先找最像主路径的那一行。
- **未做**：`access-trace` 仍无独立生产者。本卡的 `plugin-call` 覆盖了「插件被调用」，
  但手册把「访问痕迹」单列，指的是「谁读过哪条记忆」——粒度更细（每条记忆一次）。
  当前 `explain(id)` 也没写审计，所以「她被问起某条记忆时到底查了哪几遍」还查不到。
  这一条需要另一个落点（`explain` 出口），不在本轮。
- **未做**：审计量随会话轮数线性增长且**永不轮转**（手册说 append-only，没给轮转策略）。
  每轮至少一行 `plugin-call`，一天几百行；`audit_log.jsonl` 会持续变大。
  轮转/归档策略手册没写，不自作主张。
- 仍需接的审计动作（`AUDIT_ACTIONS` 九个值，已用五个）：`grant-change` /
  `export-delete` / `proposal-reject` / `access-trace`（四个）。