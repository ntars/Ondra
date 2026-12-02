# F87 · 规则 7「单写多读」：违反已登记，本轮只校正行号（判定卡）

日期：2026-12-02 · 台账 `F87`（手册 1745「单写多读：同一时刻只有一个写者，且只能是记忆底座」、R-ON-03）。

## A 判定

F86 结尾说规则 7 没查。本轮查。

**规则 7 已经有落点**：`tool/check_write_owners.py` 判据是「同一张表只许一个插件写」，
`TABLE_OWNERS` 硬编码归属。跑 `--report`：

```
memory_fact      ondra-memory-core, ondra-transfer    .../memory-core/lib/repository.js:394
memory_link      ondra-memory-graph, ondra-transfer   ...
memory_revision  ondra-memory-core                    .../memory-core/lib/repository.js:892
forget_log       ondra-memory-core                    .../memory-core/lib/repository.js:432
```

`memory_fact` 有**两个**写者。第一反应是「找到真违规了」，但继续查下去发现：
`ondra-transfer` 不在 `plugin-profile/node_modules/@ondra/` 里——

```
$ ls plugin-profile/node_modules/@ondra/ | grep -i transfer
[无输出]
```

它在**Dart 侧**：

```
lib/plugins/ondra-core/ondra-ui/ondra-transfer/ui/transfer_engine_io.dart
```

而这件事**已经查过、已经登记**（`docs/audits/2026-12-02-p3-06.md` §4）：

> 门禁抓到一个真问题，不是误报：`ondra-transfer` 在导入路径里直接
> `insert into memory_fact` / `update memory_fact set` / `insert into memory_link`
> ——**绕开 `ondra-memory-core` 写记忆表**，正违 R-ON-03。本卡只登记不修：
> 修法是让 transfer 改成调 `memory-core` 的服务 API，那会把「导入保真」
> （按原样搬 id 与时间戳）变成语义改动，属于独立的一张卡。

所以**规则 7 的现状是：被违反，已登记，未修，修法与理由都写清了。**

## B 动作

本轮只做一件事：**校正那份记录的实测行号**。

比对：

| 来源 | 行号 |
|---|---|
| p3-06 原文 | `1203 / 1243 / 1285` |
| 本轮 `grep -n` 实测 | `1203 / 1248 / 1290` |

后两处偏 **5 行**。`1203` 那条对得上，说明不是文件换了一份，是文件随后被改动过
（插入了几行），而文档没跟着更新。

```
$ f=lib/plugins/ondra-core/ondra-ui/ondra-transfer/ui/transfer_engine_io.dart
$ grep -n "insert into memory_fact\|update memory_fact\|insert into memory_link" "$f"
1203:        ..write('insert into memory_fact (')
1248:        ..write('update memory_fact set ')
1290:        'insert into memory_link '
```

已在 p3-06 就地改正，并注明「2026-12-02 复核时实测行号；原记录写的是 1203/1243/1285，
后两处偏 5 行，代码此后有过改动」。

## C 证据

```
$ grep -c "transfer" <TABLE_OWNERS 处>
memory_fact: {"ondra-memory-core", "ondra-transfer"}   # 显式登记，带注释说明原因

$ grep -n "insert into memory_fact|update memory_fact|insert into memory_link" transfer_engine_io.dart
1203 / 1248 / 1290
```

## D 对账

- **判定：规则 7 被违反，且违反是已知的。** 不是「没查」，也不是「已实现」。
  `TABLE_OWNERS` 给两个写者放了行，但注释写明了原因和「本卡只登记不修」——
  这是**显式豁免**，不是悄悄放行。
- PASS：行号偏差已校正（1203/1248/1290），并写明是复核实测而非直接改写。
- **未做**：`ondra-transfer` 仍直写 `memory_fact` / `memory_link`。
  修法 p3-06 已写：让 transfer 改调 `memory-core` 的服务 API。代价是「导入保真」
  （按原样搬 id 与时间戳）会变成语义改动——导入要保留迁移前的 id，
  而 `memory-core.addFact` 会自己生成 id。**这不是改几行能了的事**，要人定：
  是给内核开一个「按指定 id 写入」的内部入口（保真优先），还是接受 id 重编号（一致性优先）。
  两条路都会改动记忆表的 id 语义，不自作主张。
- 观察：规则 7 的后半句「**同一时刻**只有一个写者」是运行时属性，静态扫描证明不了。
  当前证据只能说明「写入点的归属」，不能说明「并发时真的只有一个在写」。
  SQLite `journal_mode=wal` 本身保证物理单写，但那不是手册说的意思——手册说的是
  **应用层**不该有两个组件同时持有写意图。这一层要运行期互斥证据，不在本轮能力范围。
- 观察（流程）：`TABLE_OWNERS` 的豁免是唯一让规则 7 长期违反而 CI 仍绿的地方。
  豁免本身没错（写明原因比硬拦好），但**豁免清单会腐化**：
  这次就发现豁免引用的行号已经偏了 5 行。建议给豁免加一条「引用必须带行号且能被
  门禁对拍」——这本身又是一张卡，先记下。