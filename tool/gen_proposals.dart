// 生成 `proposal/*.md`：把这一轮的观察落成提案。
//
// 这个脚本**只写提案、不改代码**——「自进化到提案为止」的边界就在这里。
// 用法：`dart run tool/gen_proposals.dart`
//
// 提案内容要求：每条证据都有路径与（尽量）行号，且行号必须是**核实过的**。
// 编行号比不写行号更糟：读者会照着去核对，然后发现对不上，从此不信这个目录。
import 'dart:io';

import 'package:ondra/app/proposal.dart';

const String date = '2026-12-02';

void main() {
  final store = ProposalStore();
  final drafts = <Proposal>[
    const Proposal(
      id: '', // 入档时分配
      createdAt: date,
      title: 'ondra-transfer 直接写 memory_fact / memory_link',
      kind: ProposalKind.defect,
      problem: '''
`memory_fact` 与 `memory_link` 的属主是 `ondra-memory-core`（以及 `memory-intake` / `memory-dedupe` 这几条写路径）。
`ondra-transfer` 是**导入导出**页，它自己拼 SQL 往这两张表里写：

- 导入时 `insert into memory_fact (…)`；
- 已存在同文同人时 `update memory_fact set …`（同步封存/修订/使用记录）；
- 关系边 `insert into memory_link …`。

后果不是「数据坏了」，而是**没有单一真源**：memory-core 里的不变量（salience 归一、
`last_seen_at` 的推进规则、`sealed` 的语义、去重索引）在 transfer 这条路上**一条都不走**。
两台电脑互相导入几次之后，会出现「同一个 fact 在两库的 stability 不同」，
而没有任何代码能判断哪个对。
''',
      evidence: [
        ProposalEvidence(
          path: 'lib/plugins/ondra-core/ondra-ui/ondra-transfer/ui/transfer_engine_io.dart',
          line: 1203,
          note: '`insert into memory_fact (` —— 拼 SQL 插入',
        ),
        ProposalEvidence(
          path: 'lib/plugins/ondra-core/ondra-ui/ondra-transfer/ui/transfer_engine_io.dart',
          line: 1243,
          note: '`update memory_fact set ` —— 拼 SQL 更新',
        ),
        ProposalEvidence(
          path: 'lib/plugins/ondra-core/ondra-ui/ondra-transfer/ui/transfer_engine_io.dart',
          line: 1285,
          note: '`insert into memory_link ` —— 关系边也自己写',
        ),
        ProposalEvidence(
          path: 'tool/check_write_owners.py',
          note: '门禁已把 transfer 登记为这两张表的显式例外，所以现在是「已知违规」而不是「漏检」',
        ),
      ],
      proposal: '''
两条路选一条，不要两条都走：

**A（推荐）走 memory-core 的写接口**：把「导入一条 fact」变成一次带语义的调用
（`upsertFact(sourceRawId, …)` + `mergeLinks(…)`），让不变量留在属主里。
transfer 只负责读文件、校验、分批提交。

**B 显式共享属主**：如果导入必须绕过语义（例如要原样恢复 `sealed`/`last_hit_at`），
那就在 `memory-core` 里开一个**只给 transfer 用**的 `restoreFacts()`，
并把 `TABLE_OWNERS['memory_fact']` 改成 `{memory-core, memory-intake, memory-dedupe, transfer}`。
这样门禁不再报「例外」，而是记录**两个合法属主**。
''',
      risk: '''
不做的后果：跨机迁移越多，两套不变量分叉越深；等到需要「哪边是对的」时已经无法判断。
做 A 的风险：导入路径要处理「目标库已有同 id」的冲突，可能比现在慢（逐条 vs 拼一条 SQL）；
做 B 的风险：`restoreFacts()` 一旦被别的模块顺手用上，就退化成现在的样子。
''',
    ),
    const Proposal(
      id: '', // 入档时分配
      createdAt: date,
      title: '手册 §2.1.1 别名表已过期，且「8 行垫片」不成立',
      kind: ProposalKind.staleDoc,
      problem: '''
手册 §2.1.1 给了一张「合并版键 → 运行态键」的对应表，并说切换只需要约 8 行垫片
（`ctx.provide('ondra-store-sqlite', ctx.get('store'))`）。这张表有两处不对：

**一、读取者数量与实测不符。**

| 键 | 手册 | 实测（本机 runtime profile） |
|---|---|---|
| `ondra-store-sqlite` | 23 | **26** |
| `ondra-emotion-core` | 8 | **7** |

**二、更根本的问题：两套实现不是两代打包，是两代实现。**
合并版的 `store` 面是 `write / read / snapshot / writes / path`（文件 KV），
运行态的 `store` 面是 `ensureTable / get / select / upsert / insert / update / delete / count / exec / transaction`（SQL）。
`emotion` 同理（合并版 `state/set/express/presence/breath/configure` vs 运行态六轴 API），
`modelBase` 合并版**根本没有** `complete`。

也就是说：垫片把键名接上之后，读方立刻会因为**方法不存在**而失败。
「8 行垫片」的估算把接口差异当成了命名差异。
''',
      evidence: [
        ProposalEvidence(
          path: '/Users/ntars/Temp/开发手册/Ondra-引擎开发手册.md',
          line: 690,
          note: '§2.1.1 的对应表 + 「约 8 行」垫片说法',
        ),
        ProposalEvidence(
          path: '/Users/ntars/Temp/开发手册/Ondra-引擎开发手册.md',
          line: 72,
          note: '「运行态和源码态是两套代码」——这句是对的，但下面的表按「只是改名」处理',
        ),
        ProposalEvidence(
          path: 'docs/audits/2026-12-02-p3-03.md',
          note: 'T-P3-03 的实测结论：合并构建与 runtime 是两代实现，接口不兼容',
        ),
      ],
      proposal: '''
1. 把 §2.1.1 的表更新为实测数字（26 / 7 / 5 / 21），并在表下加一句：
   **数字随版本变化，切换前必须重测**（给出重测命令）。
2. 删掉或改写「约 8 行垫片」那段：垫片只能解决键名，**不能解决接口**。
   真正的迁移前提是「逐个能力把接口对齐」，而那是按能力迁移，不是一次切换。
3. 手册既然以运行态为施工基准（`:72` 明写），§2.1.1 就该标成
   「历史记录 / 合并版仅供参考」，而不是「切换前必须做垫片」的操作指引。
''',
      risk: '''
不做的后果：有人按手册做垫片，接上之后一半功能静默失效，然后花时间去查
「为什么 store 没有 select 方法」——而这个答案手册里写错了。
''',
    ),
    const Proposal(
      id: '', // 入档时分配
      createdAt: date,
      title: '写属主门禁有两个盲区：动态表名与 Dart 侧写库',
      kind: ProposalKind.gateGap,
      problem: '''
`tool/check_write_owners.py` 的两遍扫描（先聚合 `const TABLE_X = 'name'`，再解析调用点）
只能看见**字面量常量**。两类真实存在的写入它看不见：

1. **动态拼出来的表名**：`insert into <变量>`、`'delete from ' + name`。
   门禁会认为「没有越权写」，实际上写了。
2. **Dart 侧的写库**：transfer 那份 `transfer_engine_io.dart` 里三条写入是**字符串拼的 SQL**，
   门禁压根不扫 `.dart`。这也是为什么第一版只找到 3 张表——它只扫了 JS。

这两类盲区的共同点：**门禁输出 `OK` 不代表没有越权写，只代表「没有被看见的越权写」**。
''',
      evidence: [
        ProposalEvidence(
          path: 'tool/check_write_owners.py',
          note: '两遍扫描只认 const TABLE_X = <表名> 字面量；只扫 JS/TS，不扫 Dart',
        ),
        ProposalEvidence(
          path: 'lib/plugins/ondra-core/ondra-ui/ondra-transfer/ui/transfer_engine_io.dart',
          line: 1203,
          note: 'Dart 侧拼 SQL 的写入实例（门禁看不见）',
        ),
        ProposalEvidence(
          path: 'docs/audits/2026-12-02-p3-04.md',
          note: 'T-P3-04 已把 transfer 登记为显式例外，但那是人工登记，不是门禁自己发现',
        ),
      ],
      proposal: '''
按代价从小到大：

1. **加 Dart 扫描**：把 `TS_TABLE`/`CALL_TABLE` 的正则套一份到 `.dart`，
   表名从 `'insert into X'` / `'update X set'` / `'delete from X'` 里抓。
   纯文本抓取，不需要分析 Dart AST，误报可接受（误报只是多看一行）。
2. **动态表名降级为警告**：见到 SQL 前缀跟着插值或字符串拼接时
   时输出 `WARN 无法静态判定`，退出码仍 0——**不静默**就行。
3. **例外清单进文件**：现在例外写在脚本里（`TABLE_OWNERS`），改成读
   `tool/write_owners_exceptions.yml`，每条要写理由。这样「谁批准了例外」有记录。
''',
      risk: '''
不做的后果：门禁给人「已经守住了」的错觉。这类工具最坏的状态不是没建，
是建了之后大家信它，而它漏了一整类情况。
''',
    ),
  ];

  for (final draft in drafts) {
    // id 必须在**入档那一刻**分配：在列表字面量里调 nextId() 会让三条都拿到 001，
    // 因为那时 store 还是空的。
    final proposal = draft.withId(store.nextId(date));
    if (!store.add(proposal)) {
      stderr.writeln('提案 id 冲突，跳过：${proposal.id}');
    }
  }

  final dir = Directory('proposal');
  if (!dir.existsSync()) dir.createSync(recursive: true);

  for (final proposal in store.all) {
    final file = File('${dir.path}/${proposal.fileName}');
    file.writeAsStringSync(proposal.renderMarkdown());
    stdout.writeln('写入 ${file.path}（${proposal.isActionable ? '有证据' : '无证据'}）');
  }

  // 索引：让人一眼看到「有多少条在等人决定」。
  final index = StringBuffer()
    ..writeln('# 提案目录')
    ..writeln()
    ..writeln('由系统生成，**全部未应用**。采纳与否由人决定（`canAutoApply` 恒为 false）。')
    ..writeln()
    ..writeln('| id | 类型 | 状态 | 可执行 | 标题 |')
    ..writeln('|---|---|---|---|---|');
  for (final p in store.all) {
    index.writeln(
      '| `${p.id}` | ${p.kind.name} | ${p.status.name} | '
      '${p.isActionable ? '是' : '否（缺证据）'} | [${p.title}](${p.fileName}) |',
    );
  }
  File('${dir.path}/README.md').writeAsStringSync(index.toString());
  stdout.writeln('写入 ${dir.path}/README.md（${store.all.length} 条）');
}