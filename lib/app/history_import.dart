/// 历史可导入：**归档一个人的过去，真实对话是最好的性格语料**。
///
/// ## 为什么值得为「导入聊天记录」写这么多代码
///
/// 人格提示词写「她说话简短、不奉承、喜欢反问」，模型读到的是一句**要求**；
/// 把 3000 条真实对白给它，模型读到的是**证据**。后者能学会前者学不出来的东西：
/// 句子长度、口头禅、什么时候不接话、被夸的时候怎么岔开。
///
/// 所以这一层的目标不是「把记录存起来」，是**把记录变成可用的语料**：
/// 谁说的、什么时候、前后在聊什么，缺一个都会让语料变成散句。
///
/// ## 四个刻意的决定
///
/// 1. **格式靠内容识别，不看扩展名。** 用户导出出来的文件常叫 `聊天记录.txt`，
///    里面可能是 Telegram 的 JSON、微信的两行一组、也可能是 CSV。
/// 2. **系统消息不进语料，但也不静默丢。** 「撤回了消息」「加入了群聊」是噪声，
///    可它们进了 [ImportResult.skipped] 的计数——否则用户会以为导入漏了。
/// 3. **`[图片]` 这类占位保留，不删。** 一句话里夹着「哈哈[图片]笑死」，
///    删掉占位会改变这句话的节奏；而节奏正是要学的东西。
/// 4. **没有时间戳就留 `null`，不猜。** 猜出来的时间是假证据，
///    以后做「某天她说了什么」时会指向错的日子。
library;
import 'dart:convert';

/// 一条归档消息。
class ArchivedMessage {
  const ArchivedMessage({required this.speaker, required this.text, this.time});

  /// 说话人显示名。空字符串表示「不知道是谁」——比编一个 `unknown` 好，
  /// 因为它不会和真实昵称撞车。
  final String speaker;

  final String text;

  /// `YYYY-MM-DD HH:MM:SS` 形态的原始时间串；没有就是 `null`。
  /// **不转成 `DateTime`**：导出格式里的时区信息经常缺失，转过去就编了一个时区。
  final String? time;

  bool get hasTime => time != null && time!.isNotEmpty;

  @override
  String toString() => '${time ?? '—'} ${speaker.isEmpty ? '?' : speaker}: $text';
}

/// 导入统计。
class ImportResult {
  const ImportResult({
    required this.format,
    required this.messages,
    required this.skipped,
    required this.notes,
  });

  final HistoryFormat format;

  final List<ArchivedMessage> messages;

  /// 被跳过的条数与原因（系统消息 / 空文本 / 无法解析的行）。
  final SkippedCount skipped;

  /// 给人看的说明（例如「时间戳全缺」）。
  final List<String> notes;

  bool get isEmpty => messages.isEmpty;

  /// 说话人 → 条数（语料够不够，先看这个）。
  Map<String, int> get speakerCounts {
    final counts = <String, int>{};
    for (final message in messages) {
      counts[message.speaker] = (counts[message.speaker] ?? 0) + 1;
    }
    return counts;
  }

  /// 条数最多的说话人（多半是「她」或「他」，由人确认）。
  String? get busiestSpeaker {
    final counts = speakerCounts;
    if (counts.isEmpty) return null;
    return counts.entries.reduce((a, b) => b.value > a.value ? b : a).key;
  }
}

/// 被跳过的条数。
class SkippedCount {
  const SkippedCount({this.system = 0, this.empty = 0, this.unparsable = 0});

  final int system;
  final int empty;
  final int unparsable;

  int get total => system + empty + unparsable;

  SkippedCount operator +(SkippedCount other) => SkippedCount(
        system: system + other.system,
        empty: empty + other.empty,
        unparsable: unparsable + other.unparsable,
      );

  @override
  String toString() => '系统 $system / 空 $empty / 无法解析 $unparsable';
}

/// 支持的导出格式。
enum HistoryFormat {
  /// Telegram Desktop 的 `result.json`：`{"messages":[{"from":"…","date":"…","text":"…"}]}`
  telegramJson,

  /// 微信导出的「两行一组」：`2026-12-01 12:00:00 昵称` 换行 `内容`。
  weixinTxt,

  /// QQ 导出：`2026-12-01 12:00:00 昵称(12345)` 换行 `内容`。
  qqTxt,

  /// 通用 CSV：`time,speaker,text`（首行可以是表头）。
  genericCsv,

  /// 认不出来。
  unknown,
}

/// 格式识别：**看内容**。
class HistoryFormatDetector {
  const HistoryFormatDetector._();

  static HistoryFormat detect(String content) {
    final head = content.trimLeft();
    if (head.startsWith('{') || head.startsWith('[')) {
      try {
        final decoded = jsonDecode(content);
        if (decoded is Map && decoded['messages'] is List) return HistoryFormat.telegramJson;
        if (decoded is List) return HistoryFormat.telegramJson;
      } on FormatException {
        // 不是合法 JSON，往下试别的。
      }
    }

    final lines = _nonEmptyLines(content);
    if (lines.isEmpty) return HistoryFormat.unknown;

    // CSV：首行含逗号，且第一行像 `time,speaker,text` 或每行逗号数一致。
    final firstCommaCount = ','.allMatches(lines.first).length;
    if (firstCommaCount >= 2) {
      final upper = lines.first.toLowerCase();
      final looksHeader = upper.contains('time') || upper.contains('speaker') || upper.contains('text');
      final consistent = lines.take(20).where((l) => ','.allMatches(l).length == firstCommaCount).length;
      if (looksHeader || consistent >= (lines.length < 20 ? lines.length : 20) - 1) {
        return HistoryFormat.genericCsv;
      }
    }

    // 微信 / QQ：偶数行是「时间 + 昵称」，奇数行是内容。
    final headerCandidate = lines.length >= 2 ? lines[0] : '';
    if (_timestampPrefix.hasMatch(headerCandidate)) {
      final withQqNumber = RegExp(r'\s\S+\(\d+\)\s*$').hasMatch(headerCandidate);
      return withQqNumber ? HistoryFormat.qqTxt : HistoryFormat.weixinTxt;
    }
    return HistoryFormat.unknown;
  }

  /// `2026-12-01 12:00:00` / `2026/12/01 12:00` / `2026-12-01 12:00` 开头的行。
  static final RegExp _timestampPrefix =
      RegExp(r'^\d{4}[-/]\d{1,2}[-/]\d{1,2}(\s+\d{1,2}:\d{2}(:\d{2})?)?\s');

  static List<String> _nonEmptyLines(String content) =>
      content.split(RegExp(r'\r?\n')).where((l) => l.trim().isNotEmpty).toList();
}

/// 导入器。
class HistoryImporter {
  const HistoryImporter();

  /// 解析整份导出。
  ///
  /// [format] 给了就按它解析；没给就识别。
  ImportResult parse(String content, {HistoryFormat? format}) {
    final resolved = format ?? HistoryFormatDetector.detect(content);
    final notes = <String>[];
    if (resolved == HistoryFormat.unknown) {
      notes.add('认不出格式：把前 3 行贴出来看看，或者明确指定格式。');
      return ImportResult(
        format: resolved,
        messages: const <ArchivedMessage>[],
        skipped: const SkippedCount(),
        notes: notes,
      );
    }

    return switch (resolved) {
      HistoryFormat.telegramJson => _parseTelegram(content, notes),
      HistoryFormat.weixinTxt || HistoryFormat.qqTxt => _parseTwoLine(content, notes),
      HistoryFormat.genericCsv => _parseCsv(content, notes),
      HistoryFormat.unknown => throw StateError('不可能到达'),
    };
  }

  // ── Telegram ────────────────────────────────────────────────────────
  ImportResult _parseTelegram(String content, List<String> notes) {
    var system = 0;
    var empty = 0;
    var unparsable = 0;
    final messages = <ArchivedMessage>[];
    dynamic decoded;
    try {
      decoded = jsonDecode(content);
    } on FormatException {
      notes.add('JSON 解析失败。');
      return ImportResult(
        format: HistoryFormat.telegramJson,
        messages: const <ArchivedMessage>[],
        skipped: const SkippedCount(unparsable: 1),
        notes: notes,
      );
    }
    final rawList = decoded is Map ? decoded['messages'] : decoded;
    if (rawList is! List) {
      notes.add('JSON 里没有 messages 数组。');
      return ImportResult(
        format: HistoryFormat.telegramJson,
        messages: const <ArchivedMessage>[],
        skipped: const SkippedCount(unparsable: 1),
        notes: notes,
      );
    }

    for (final item in rawList) {
      if (item is! Map) {
        unparsable++;
        continue;
      }
      // `type: "service"` 是系统消息（加入群、改名、置顶）。
      if (item['type'] == 'service') {
        system++;
        continue;
      }
      final text = _telegramTextOf(item['text']);
      if (text.isEmpty) {
        empty++;
        continue;
      }
      final from = item['from'];
      final date = item['date'];
      messages.add(ArchivedMessage(
        speaker: from is String ? from.trim() : '',
        text: text,
        time: date is String && date.trim().isNotEmpty ? date.trim() : null,
      ));
    }

    final withTime = messages.where((m) => m.hasTime).length;
    if (messages.isNotEmpty && withTime == 0) {
      notes.add('所有消息都没有时间戳：语料能用，但无法按天归档。');
    } else if (withTime > 0 && withTime < messages.length) {
      notes.add('${messages.length - withTime} 条没有时间戳，已按原样保留（未填）。');
    }
    return ImportResult(
      format: HistoryFormat.telegramJson,
      messages: messages,
      skipped: SkippedCount(system: system, empty: empty, unparsable: unparsable),
      notes: notes,
    );
  }

  /// Telegram 的 `text` 可能是字符串，也可能是 `[{type:text,text:…}, …]` 数组。
  static String _telegramTextOf(dynamic text) {
    if (text is String) return text.trim();
    if (text is List) {
      final parts = <String>[];
      for (final block in text) {
        if (block is String) {
          parts.add(block);
        } else if (block is Map && block['text'] is String) {
          parts.add(block['text'] as String);
        }
      }
      return parts.join().trim();
    }
    return '';
  }

  // ── 微信 / QQ 两行一组 ───────────────────────────────────────────────
  ImportResult _parseTwoLine(String content, List<String> notes) {
    var system = 0;
    var empty = 0;
    var unparsable = 0;
    final messages = <ArchivedMessage>[];
    final lines = content.split(RegExp(r'\r?\n'));

    var i = 0;
    while (i < lines.length) {
      final line = lines[i];
      final header = HistoryFormatDetector._timestampPrefix.firstMatch(line);
      if (header == null) {
        if (line.trim().isEmpty) {
          i++;
          continue;
        }
        // 既不是时间行也不是紧跟内容——说明这份导出有多行消息或格式不同。
        unparsable++;
        i++;
        continue;
      }
      final stamp = header.group(0)!.trim();
      final speaker = line.substring(header.end).trim();
      // 内容行：从下一非空行开始，直到遇到下一个时间行。
      var j = i + 1;
      final body = <String>[];
      while (j < lines.length && !HistoryFormatDetector._timestampPrefix.hasMatch(lines[j])) {
        if (lines[j].trim().isNotEmpty) body.add(lines[j]);
        j++;
      }
      final text = body.join('\n').trim();
      i = j;

      if (_isSystemText(text)) {
        system++;
        continue;
      }
      if (text.isEmpty) {
        empty++;
        continue;
      }
      messages.add(ArchivedMessage(speaker: _stripQqNumber(speaker), text: text, time: stamp));
    }

    if (messages.isEmpty && lines.any((l) => l.trim().isNotEmpty)) {
      notes.add('一条也没解析出来：确认这份导出是「时间+昵称」换行「内容」的形态。');
    }
    return ImportResult(
      format: HistoryFormat.weixinTxt,
      messages: messages,
      skipped: SkippedCount(system: system, empty: empty, unparsable: unparsable),
      notes: notes,
    );
  }

  static String _stripQqNumber(String speaker) =>
      speaker.replaceFirst(RegExp(r'\s*\(\d+\)\s*$'), '').trim();

  /// 微信/QQ 把系统提示也当成一条「消息」写出来。
  ///
  /// 判定要**窄**：早期版本用 `contains('邀请')`，结果把「邀请他吃饭」也当系统消息删掉了。
  /// 宁可漏掉一条系统提示（它只是噪声），也不能吃掉一句真实对话。
  static bool _isSystemText(String text) {
    for (final start in _systemStarts) {
      if (text.startsWith(start)) return true;
    }
    for (final phrase in _systemPhrases) {
      if (text.contains(phrase)) return true;
    }
    return false;
  }

  static const List<String> _systemStarts = [
    '撤回了一条消息',
    '你已添加了',
    '以上是打招呼',
    '开启了朋友验证',
    '修改群名为',
    '该消息已过期',
  ];

  static const List<String> _systemPhrases = [
    '加入了群聊',
    '邀请你加入了群聊',
    '移出了群聊',
  ];

  // ── CSV ─────────────────────────────────────────────────────────────
  ImportResult _parseCsv(String content, List<String> notes) {
    final lines = content.split(RegExp(r'\r?\n')).where((l) => l.trim().isNotEmpty).toList();
    var empty = 0;
    var unparsable = 0;
    final messages = <ArchivedMessage>[];
    if (lines.isEmpty) {
      return ImportResult(
        format: HistoryFormat.genericCsv,
        messages: const <ArchivedMessage>[],
        skipped: const SkippedCount(),
        notes: notes,
      );
    }
    var start = 0;
    final upper = lines.first.toLowerCase();
    final namedHeader = upper.contains('time') || upper.contains('speaker') || upper.contains('text');
    // 表头不一定叫 time/speaker/text（可能叫 t/s/x）：**第一格不是时间形状就当表头**。
    // 否则表头会被当成一条消息导入，用户看到的第一条永远是 `t s x`。
    final firstCellIsTime =
        HistoryFormatDetector._timestampPrefix.hasMatch('${_splitCsvLine(lines.first).first} ');
    if (namedHeader || !firstCellIsTime) {
      start = 1;
    }
    for (var i = start; i < lines.length; i++) {
      final cells = _splitCsvLine(lines[i]);
      if (cells.length < 3) {
        unparsable++;
        continue;
      }
      final text = cells.sublist(2).join(',').trim();
      if (text.isEmpty) {
        empty++;
        continue;
      }
      messages.add(ArchivedMessage(
        speaker: cells[1].trim(),
        text: text,
        time: cells[0].trim().isEmpty ? null : cells[0].trim(),
      ));
    }
    notes.add('按 `time,speaker,text` 读：第 2 列以后都算正文（正文里的逗号不会被切断）。');
    return ImportResult(
      format: HistoryFormat.genericCsv,
      messages: messages,
      skipped: SkippedCount(empty: empty, unparsable: unparsable),
      notes: notes,
    );
  }

  /// 极简 CSV 切分：支持双引号包裹与 `""` 转义，够用于聊天导出。
  static List<String> _splitCsvLine(String line) {
    final cells = <String>[];
    final buffer = StringBuffer();
    var quoted = false;
    for (var i = 0; i < line.length; i++) {
      final ch = line[i];
      if (quoted) {
        if (ch == '"') {
          if (i + 1 < line.length && line[i + 1] == '"') {
            buffer.write('"');
            i++;
          } else {
            quoted = false;
          }
        } else {
          buffer.write(ch);
        }
      } else if (ch == '"') {
        quoted = true;
      } else if (ch == ',') {
        cells.add(buffer.toString());
        buffer.clear();
      } else {
        buffer.write(ch);
      }
    }
    cells.add(buffer.toString());
    return cells;
  }
}

/// 一段语料：目标说话人的一句话 + 它的上下文。
class CorpusTurn {
  const CorpusTurn({required this.line, this.before = const [], this.after = const []});

  /// 目标说话人说的这一句。
  final String line;

  /// 前面几句（旧 → 新）。
  final List<String> before;

  /// 后面几句（旧 → 新）。
  final List<String> after;

  /// 渲染成「对话片段」，可直接塞进人格语料文件。
  String render() {
    final buffer = StringBuffer();
    for (final line in before) {
      buffer.writeln('> $line');
    }
    buffer.writeln('**$line**');
    for (final line in after) {
      buffer.writeln('> $line');
    }
    return buffer.toString().trimRight();
  }
}

/// 语料构造：**真实对话要带上下文**。
class CorpusBuilder {
  const CorpusBuilder();

  /// 抽取 [speaker] 说的话，前后各留 [context] 句。
  ///
  /// 为什么不只留孤立句子：一句话的意思一半在上下文里。
  /// 「嗯」单独看是敷衍，跟在「今天升职了」后面是高兴。
  List<CorpusTurn> build(
    List<ArchivedMessage> messages, {
    required String speaker,
    int context = 2,
    int maxTurns = 500,
  }) {
    final turns = <CorpusTurn>[];
    for (var i = 0; i < messages.length && turns.length < maxTurns; i++) {
      if (messages[i].speaker != speaker) continue;
      final before = <String>[];
      for (var j = i - context; j < i; j++) {
        if (j < 0) continue;
        before.add(messages[j].text);
      }
      final after = <String>[];
      for (var j = i + 1; j <= i + context && j < messages.length; j++) {
        after.add(messages[j].text);
      }
      turns.add(CorpusTurn(line: messages[i].text, before: before, after: after));
    }
    return turns;
  }

  /// 语料够不够用。
  ///
  /// 门槛写成一个可判断的事实而不是感觉：**少于 [minimumTurns] 段就该说「样本太少」**，
  /// 而不是把 20 句对话当人格喂进去、然后奇怪她怎么学不像。
  static const int minimumTurns = 50;

  bool isEnough(List<CorpusTurn> turns) => turns.length >= minimumTurns;

  String describeEnough(List<CorpusTurn> turns) => isEnough(turns)
      ? '${turns.length} 段语料，够用。'
      : '${turns.length} 段语料，少于 $minimumTurns：样本太少，学出来会像别人。';
}