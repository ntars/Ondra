# F84 · `access-trace`：解释接口的访问痕迹（§6.7.2）

日期：2026-12-02 · 台账 `F84`（手册 1790）。

## A 判定

F83 补了 `plugin-call`，同时记下一个缺口：手册把「访问痕迹」**单列**，
指的是「谁读过哪条记忆」——粒度是**每条记忆一次**，不是「插件被调用一次」。

`explain(id, request)` 正是这个粒度：它回答「这条记忆为什么在 / 不在结果里」，
即「她被问起某条记忆时，查了没有、查到了什么」。它一条审计都不写。

## B 动作

用**包装层**：原函数体改名 `explainInner`，外层 `explain` 拿到结果后写一行
`access-trace`，然后原样返回。

不逐个 `return` 前面插代码，理由是本轮实测的第一步：

```
$ awk 'NR>=119 && NR<=175' .../service.js | grep -c "return"
6
```

**这个方法有 6 个 return。** 逐个补一定漏——F83 就是被 `evaluate` 的早退分支绕过去的。
包装层让「新增 return」也不可能逃出审计：以后谁改 `explainInner`，只要还是从
`explain` 出去，就绕不开。

## C 证据

```
$ ./runtime/macos-arm64/node /tmp/t-access.mjs
V1= {"found":true,"rank":1}                                    # 在结果里
V2= {"found":false,"reason":"与查询没有任何词面证据（共享二元组 0 个）…"}
V3= {"found":false,"reason":"不在语料里：id 不存在，或该条已封存…"}

  AUDIT {"target":"m-846c78883883","detail":"explain 被调用：在结果里（在候选里，且未被任何过滤条件排除）"}
  AUDIT {"target":"m-846c78883883","detail":"explain 被调用：不在结果里（与查询没有任何词面证据（共享二元组 0 个），且向量 / recognition 通道也没给出它——手册 §2.3 硬规矩①：没有词面证据的条目不进候选）"}
  AUDIT {"target":"m-doesnotexist","detail":"explain 被调用：不在结果里（不在语料里：id 不存在，或该条已封存（封存永不参与回忆），或被 maxScanRows 截断在窗口外）"}
TRACE_COUNT= 3
[exit=0]
```

三条不同的 return 路径各留一条痕迹，条数 = 3 = 调用次数。**没有漏。**

`reason` 被原样带进审计——这比只记 `found: false` 有用得多：
翻日志能直接看到「那天她为什么没想起来」，而不是只知道「没想起来」。

## D 对账

- PASS：`access-trace` 有生产者，6 个 return 全部覆盖（实测 3 次调用 3 条痕迹）。
- PASS：痕迹带结论与原因，不带正文。
- PASS：写审计失败不影响解释（`try/catch` + `warn`）。
- PASS：包装层模式让**将来新增的 return** 也自动被覆盖。
- **方法修正生效**：F83 的 D 段写下「下次加横切逻辑先数 return」，
  本轮第一步就数了（6 个），并据此选了包装层而不是逐个插。这条经验是可复用的。
- **未做**：`explain` 在生产里**没有调用方**——`grep "\.explain("` 除测试外无命中。
  也就是说这条痕迹链路是通的，但真实会话里不会产生任何一行。
  这本身是另一个缺口：手册要求「能解释某条记忆为什么在 / 不在」，但 UI 与提示词
  组装都没有调它。接 UI 属于真机演示范围，不在此处理。
- **未做**：`grant-change` / `export-delete` / `proposal-reject` 三个动作仍无生产者。
  `AUDIT_ACTIONS` 九个值，已用六个。
- 观察：`explain` 内部会再跑一次 `evaluate`（完整召回）。一次 `explain` = 一次全量召回 +
  一行审计。如果将来 UI 逐条调它（12 条 = 12 次召回），成本是现在的 12 倍。
  手册没要求批量解释接口；记在这里，等真有调用方再谈。