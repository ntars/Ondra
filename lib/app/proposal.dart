/// 自进化：**到「提案」为止**。
///
/// ## 为什么边界必须画在这里
///
/// 「自进化」听起来该是系统自己改自己。但一个会自己改自己的系统，在它还判断不准
/// 的时候是最危险的：改错的代价由使用者承担，而错误**看不出来**——它变成新的默认行为。
///
/// 所以这条线画死：系统可以**观察自己、写提案**，不能应用提案。
/// [Proposal.canAutoApply] 恒为 `false`，不是配置项，是设计约束。
///
/// ## 提案必须带证据
///
/// 没有证据的提案等于「我觉得这里可能有问题」——那种东西多了，提案目录就没人看了。
/// 所以 [Proposal.isActionable] 要求至少一条证据（文件路径 + 现象），
/// 且渲染时会把「无证据」写在标题下面，让读者第一眼就知道该不该信。
library;

/// 提案的类型。这一栏决定该找谁看。
enum ProposalKind {
  /// 代码缺陷（行为错、越权、丢数据）。
  defect,

  /// 文档与实现不一致（手册过期、别名表不对）。
  staleDoc,

  /// 门禁/测试的覆盖缺口（有规则但抓不到）。
  gateGap,

  /// 设计层建议（不是错，是取舍可以更好）。
  design,
}

/// 一条证据。路径必填——「某处有个问题」不算证据。
class ProposalEvidence {
  const ProposalEvidence({required this.path, this.line, this.note = ''});

  /// 仓库内相对路径。
  final String path;

  /// 行号（单行）。没有具体行就留 `null`。
  final int? line;

  /// 现象描述：看到了什么、为什么算问题。
  final String note;

  /// `path:line` 或 `path`。
  String get reference => line == null ? path : '$path:$line';

  String render() {
    final head = '`$reference`';
    return note.isEmpty ? '- $head' : '- $head — $note';
  }
}

/// 提案状态。系统只能产出 [proposed]；另外两个状态**只能由人改**。
enum ProposalStatus { proposed, accepted, rejected }

/// 一份提案。
class Proposal {
  const Proposal({
    required this.id,
    required this.title,
    required this.kind,
    required this.problem,
    required this.proposal,
    this.evidence = const <ProposalEvidence>[],
    this.risk = '',
    this.status = ProposalStatus.proposed,
    this.createdAt = '2026-12-02',
  });

  /// 形如 `P-2026-12-02-001`。全仓库唯一，重复的拒绝入档。
  final String id;

  final String title;
  final ProposalKind kind;

  /// 现在是什么样、为什么算问题。
  final String problem;

  /// 建议怎么做（**不是**「已经做了什么」）。
  final String proposal;

  final List<ProposalEvidence> evidence;

  /// 不做的后果，或做它的风险。
  final String risk;

  final ProposalStatus status;

  /// `YYYY-MM-DD`。
  final String createdAt;

  /// 有没有证据。没证据的提案可以存在（记录一个怀疑），但不算「可执行提案」。
  bool get isActionable => evidence.isNotEmpty;

  /// **恒为 `false`。** 系统不应用自己的提案——这是这条边界的唯一实现。
  ///
  /// 写成 getter 而不是常量，是为了让「有人想加开关」时必须改这个文件、
  /// 看到一个讲清楚理由的注释，而不是在配置里加一行。
  bool get canAutoApply => false;

  /// 文件名：`P-2026-12-02-001-<slug>.md`。
  ///
  /// slug 保留中文（阅读友好），只把空白与路径分隔符换掉——
  /// 文件名里出现 `/` 会直接写到别的目录去。
  String get fileName => '$id-${slug(title)}.md';

  /// 渲染成 Markdown。结构固定：类型 → 现状 → 证据 → 建议 → 风险。
  String renderMarkdown() {
    final buffer = StringBuffer()
      ..writeln('---')
      ..writeln('id: $id')
      ..writeln('kind: ${kind.name}')
      ..writeln('status: ${status.name}')
      ..writeln('created: $createdAt')
      ..writeln('actionable: $isActionable')
      ..writeln('---')
      ..writeln()
      ..writeln('# $title')
      ..writeln();

    if (!isActionable) {
      buffer
        ..writeln('> **无证据**：这条只是怀疑，不是结论。要它变成可执行提案，先补一条证据。')
        ..writeln();
    }

    buffer
      ..writeln('## 现状')
      ..writeln(problem.trim())
      ..writeln()
      ..writeln('## 证据');

    if (evidence.isEmpty) {
      buffer.writeln('（无）');
    } else {
      for (final item in evidence) {
        buffer.writeln(item.render());
      }
    }

    buffer
      ..writeln()
      ..writeln('## 建议')
      ..writeln(proposal.trim());

    if (risk.trim().isNotEmpty) {
      buffer
        ..writeln()
        ..writeln('## 风险 / 不做的后果')
        ..writeln(risk.trim());
    }

    buffer
      ..writeln()
      ..writeln('---')
      ..writeln()
      ..writeln('由系统生成，**未应用**。是否采纳由人决定。');

    return buffer.toString();
  }

  /// 换一个 id（入档前由 [ProposalStore.nextId] 分配）。
  ///
  /// 单独一个方法而不是 `copyWith(id:)`：id 一旦入档就不能改，
  /// 所以「改 id」只应该发生在**入档之前**，用另一个名字提醒这一点。
  Proposal withId(String newId) => Proposal(
        id: newId,
        title: title,
        kind: kind,
        problem: problem,
        proposal: proposal,
        evidence: evidence,
        risk: risk,
        status: status,
        createdAt: createdAt,
      );

  Proposal copyWith({ProposalStatus? status}) => Proposal(
        id: id,
        title: title,
        kind: kind,
        problem: problem,
        proposal: proposal,
        evidence: evidence,
        risk: risk,
        status: status ?? this.status,
        createdAt: createdAt,
      );

  /// 标题 → 文件名片段。
  static String slug(String title) {
    final cleaned = title
        .trim()
        // 半角路径分隔符必须换掉（会写到别的目录），全角标点也换：
        // 文件名里带 `§「」，：` 在终端里难打、在链接里要转义，收益为零。
        .replaceAll(RegExp(r'[\s/\\:*?"<>|§「」『』，。：；、（）【】《》！？～·]+'), '-')
        .replaceAll(RegExp(r'-{2,}'), '-')
        .replaceAll(RegExp(r'^-|-$'), '');
    // 空标题不能让文件名叫 `.md`（隐藏文件，列表里看不见）。
    return cleaned.isEmpty ? 'untitled' : cleaned;
  }
}

/// 提案的入档规则（内存版）。
///
/// 真正的落盘是调用方的事（`proposal/*.md`）；这里管的是**能不能进**：
/// id 唯一、状态只能人改。
class ProposalStore {
  ProposalStore([Iterable<Proposal> seed = const <Proposal>[]]) {
    for (final proposal in seed) {
      add(proposal);
    }
  }

  final Map<String, Proposal> _byId = <String, Proposal>{};

  List<Proposal> get all =>
      _byId.values.toList()..sort((a, b) => a.id.compareTo(b.id));

  /// 可执行提案（有证据的）。
  List<Proposal> get actionable => all.where((p) => p.isActionable).toList();

  Proposal? byId(String id) => _byId[id];

  /// 入档。id 重复返回 `false`（**不覆盖**：改历史提案内容等于伪造记录）。
  bool add(Proposal proposal) {
    if (_byId.containsKey(proposal.id)) return false;
    if (proposal.canAutoApply) {
      // 到不了这里（getter 恒 false），但留着这行是为了让「曾经有人想放开」留下痕迹。
      return false;
    }
    _byId[proposal.id] = proposal;
    return true;
  }

  /// 由人改状态。系统不调用这条路。
  bool setStatus(String id, ProposalStatus status, {required bool byHuman}) {
    if (!byHuman) return false;
    final existing = _byId[id];
    if (existing == null) return false;
    _byId[id] = existing.copyWith(status: status);
    return true;
  }

  /// 下一个可用序号（同一天内递增）。
  String nextId(String date) {
    final prefix = 'P-$date-';
    var max = 0;
    for (final id in _byId.keys) {
      if (!id.startsWith(prefix)) continue;
      final n = int.tryParse(id.substring(prefix.length));
      if (n != null && n > max) max = n;
    }
    return '$prefix${(max + 1).toString().padLeft(3, '0')}';
  }
}