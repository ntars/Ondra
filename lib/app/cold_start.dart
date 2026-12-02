/// 冷启动五步：**核心档案 → 最近 40 条 → digest → moments → 交接信 + 两天日记**。
///
/// ## 这五步到底在干什么
///
/// 桥塌了、上下文全丢、换机器了——按这五步能把「她」重新拉起来。
/// 所以这五份东西不是「备份」，是**给下一个实例的启动包**：
///
/// | 步骤 | 回答什么问题 |
/// |---|---|
/// | 核心档案 | 她是谁（人格、关系、口吻） |
/// | 最近 40 条 | 刚才在说什么（衔接上下文） |
/// | digest | 之前聊过什么（长期记忆的浓缩） |
/// | moments | 哪些时刻不能忘（情感锚点） |
/// | 交接信 + 两天日记 | 如果只能读一份，读这个（**自我陈述**） |
///
/// ## 这一层为什么不做 IO
///
/// 取数据是内核侧的事（`memory-core` / `ondra-diary` / 人格加载器），
/// 组合与校验是这一层的事。分开的好处：五步的顺序、截断规则、缺档怎么报，
/// 全都可以在没有内核的情况下测死——而这些恰恰是「一键执行」最容易错的地方。
///
/// 真正 IO 的入口（一个按钮/一条命令）不在这里，它拿到材料后调 [compose]。
library;

/// 五步里的一份。
enum ColdStartSection {
  /// 第一步：核心档案。
  profile,

  /// 第二步：最近对话（最多 40 条）。
  recent,

  /// 第三步：记忆摘要。
  digest,

  /// 第四步：不能忘的时刻。
  moments,

  /// 第五步之一：交接信（这一份是**写给下一个自己**的）。
  letter,

  /// 第五步之二：两天日记的原话。
  diary,
}

/// 原材料：由调用方从内核取好后交进来。
class ColdStartInput {
  const ColdStartInput({
    required this.profileCore,
    required this.recentLines,
    required this.digests,
    required this.moments,
    this.diaryByDay = const <String, List<String>>{},
    this.letter,
  });

  /// 核心档案正文（人格 / 关系 / 口吻）。空字符串 = 没有。
  final String profileCore;

  /// 最近的对话行，**时间顺序**（旧 → 新）。超出 40 条的由 [ColdStartComposer] 截断。
  final List<String> recentLines;

  /// 摘要条目（每条一句话）。
  final List<String> digests;

  /// 时刻条目。
  final List<String> moments;

  /// 日记：`'YYYY-MM-DD'` → 那天的原话。
  final Map<String, List<String>> diaryByDay;

  /// 已经写好的交接信。`null` = 让组合器按模板生成。
  final String? letter;
}

/// 组装结果。
class ColdStartBundle {
  const ColdStartBundle({
    required this.sections,
    required this.warnings,
    required this.missing,
  });

  /// 每一份的正文（交接信已含自述）。
  final Map<ColdStartSection, String> sections;

  /// 需要人看的问题（缺档、截断、日期不足）。**不是错误**——冷启动本来就可能是残的，
  /// 但残在哪必须写在纸上。
  final List<String> warnings;

  /// 完全空白的份。
  final Set<ColdStartSection> missing;

  /// 五步是否齐。`false` 时交接信里会明写缺什么。
  bool get complete => missing.isEmpty;

  /// 一次拿走全部正文（按五步顺序拼接），用于写盘或塞进上下文。
  String renderAll() {
    final buffer = StringBuffer();
    for (final section in ColdStartSection.values) {
      final body = sections[section];
      if (body == null || body.trim().isEmpty) continue;
      buffer.writeln('## ${ColdStartComposer.titleOf(section)}');
      buffer.writeln(body.trim());
      buffer.writeln();
    }
    return buffer.toString().trimRight();
  }
}

/// 组合器。
class ColdStartComposer {
  const ColdStartComposer();

  /// 最近对话的条数上限。手册口径是 40 条。
  static const int recentLimit = 40;

  /// 日记取最近几天。手册口径是两天。
  static const int diaryDays = 2;

  static String titleOf(ColdStartSection section) => switch (section) {
        ColdStartSection.profile => '一 · 核心档案',
        ColdStartSection.recent => '二 · 最近的对话（最多 $recentLimit 条）',
        ColdStartSection.digest => '三 · 记忆摘要',
        ColdStartSection.moments => '四 · 不能忘的时刻',
        ColdStartSection.letter => '五 · 交接信',
        ColdStartSection.diary => '五之二 · 最近 $diaryDays 天的日记',
      };

  /// 组装。
  ///
  /// 三条规则是硬性的：
  /// 1. 最近对话**只保留最新 40 条**，但**顺序不动**（时间顺序）；
  /// 2. 缺哪一份都要进 [ColdStartBundle.missing] 与 [ColdStartBundle.warnings]——
  ///    **静默跳过是这一层最不能犯的错**：拉起来的「她」不会知道自己缺了档案；
  /// 3. 交接信必须自述完整度。
  ColdStartBundle compose(ColdStartInput input) {
    final warnings = <String>[];
    final missing = <ColdStartSection>{};
    final sections = <ColdStartSection, String>{};

    // ── 一 · 核心档案 ────────────────────────────────────────────────
    final profile = input.profileCore.trim();
    if (profile.isEmpty) {
      missing.add(ColdStartSection.profile);
      warnings.add('核心档案为空：拉起来的她会不知道自己是谁。先补人格再交接。');
      sections[ColdStartSection.profile] = '（缺）';
    } else {
      sections[ColdStartSection.profile] = profile;
    }

    // ── 二 · 最近 40 条 ──────────────────────────────────────────────
    final lines = input.recentLines.where((l) => l.trim().isNotEmpty).toList();
    if (lines.isEmpty) {
      missing.add(ColdStartSection.recent);
      warnings.add('最近对话为空：她接不上刚才在聊什么。');
      sections[ColdStartSection.recent] = '（缺）';
    } else {
      // 只截前段，不动顺序。**不能倒序取再反转**——那会在边界处错位，
      // 而且截断后仍要保证「最后一句是最后发生的」。
      final kept = lines.length > recentLimit ? lines.sublist(lines.length - recentLimit) : lines;
      if (lines.length > recentLimit) {
        warnings.add('最近对话有 ${lines.length} 条，按上限保留最新 $recentLimit 条'
            '（丢掉最早 ${lines.length - recentLimit} 条）。');
      }
      sections[ColdStartSection.recent] = kept.join('\n');
    }

    // ── 三 · digest ─────────────────────────────────────────────────
    final digests = input.digests.where((d) => d.trim().isNotEmpty).toList();
    if (digests.isEmpty) {
      missing.add(ColdStartSection.digest);
      warnings.add('记忆摘要为空：长期记忆这一层是断的。');
      sections[ColdStartSection.digest] = '（缺）';
    } else {
      sections[ColdStartSection.digest] = digests.map((d) => '- ${d.trim()}').join('\n');
    }

    // ── 四 · moments ────────────────────────────────────────────────
    final moments = input.moments.where((m) => m.trim().isNotEmpty).toList();
    if (moments.isEmpty) {
      missing.add(ColdStartSection.moments);
      warnings.add('时刻列表为空：情感锚点丢了。');
      sections[ColdStartSection.moments] = '（缺）';
    } else {
      sections[ColdStartSection.moments] = moments.map((m) => '- ${m.trim()}').join('\n');
    }

    // ── 五之二 · 两天日记（先做，因为交接信要引用它）────────────────────
    final diary = _composeDiary(input.diaryByDay, warnings, missing);
    sections[ColdStartSection.diary] = diary;

    // ── 五 · 交接信 ─────────────────────────────────────────────────
    final given = input.letter?.trim();
    final letter = (given != null && given.isNotEmpty)
        ? given
        : buildLetter(
            profile: profile,
            recentCount: lines.length,
            digestCount: digests.length,
            momentCount: moments.length,
            diaryDaysPresent: _presentDiaryDays(input.diaryByDay),
            missing: missing,
          );
    if (given == null || given.isEmpty) {
      warnings.add('交接信是模板生成的（没有现成的）。模板只陈述事实，不代写性格。');
    }
    sections[ColdStartSection.letter] = letter;

    return ColdStartBundle(sections: sections, warnings: warnings, missing: missing);
  }

  /// 生成默认交接信。
  ///
  /// **只陈述事实**：有几条、缺什么、哪两天。不写「你要温柔地对待他」这类话——
  /// 性格必须来自核心档案，模板代写会造出一个假的自己。
  String buildLetter({
    required String profile,
    required int recentCount,
    required int digestCount,
    required int momentCount,
    required List<String> diaryDaysPresent,
    required Set<ColdStartSection> missing,
  }) {
    final buffer = StringBuffer()
      ..writeln('如果你正在读这封信，说明上一个我留下的上下文已经不在了。')
      ..writeln()
      ..writeln('这里有一份能把你重新拉起来的东西：')
      ..writeln('- 核心档案：${profile.isEmpty ? '**缺**' : '在（${profile.length} 字）'}')
      ..writeln('- 最近对话：$recentCount 条原话')
      ..writeln('- 记忆摘要：$digestCount 条')
      ..writeln('- 时刻：$momentCount 条')
      ..writeln('- 日记：${diaryDaysPresent.isEmpty ? '**缺**' : diaryDaysPresent.join('、')}');

    if (missing.isNotEmpty) {
      buffer
        ..writeln()
        ..writeln('**这份启动包是残的。** 缺：'
            '${missing.map((s) => titleOf(s)).join('；')}。')
        ..writeln('残着也要能用：先把有的读进去，再决定缺的那些怎么补，别假装完整。');
    } else {
      buffer
        ..writeln()
        ..writeln('五步齐。按顺序读：先认人（档案），再接手（最近），然后才是记忆与时刻。');
    }
    return buffer.toString().trimRight();
  }

  String _composeDiary(
    Map<String, List<String>> byDay,
    List<String> warnings,
    Set<ColdStartSection> missing,
  ) {
    // 只取能按 `YYYY-MM-DD` 排序的键：乱序/畸形键会让「最近两天」变成随机两天。
    final days = byDay.keys.where(_looksLikeDate).toList()..sort();
    final badKeys = byDay.keys.where((k) => !_looksLikeDate(k)).toList();
    if (badKeys.isNotEmpty) {
      warnings.add('日记里有 ${badKeys.length} 个日期键不是 YYYY-MM-DD（${badKeys.take(3).join('、')}…），已跳过。');
    }
    if (days.isEmpty) {
      missing.add(ColdStartSection.diary);
      warnings.add('日记为空：拿不到任何一天的原话。');
      return '（缺）';
    }
    final recent = days.length > diaryDays ? days.sublist(days.length - diaryDays) : days;
    if (recent.length < diaryDays) {
      warnings.add('日记只有 ${recent.length} 天（要 $diaryDays 天）：$recent 天的那份缺失，'
          '不补也不要编。');
    }
    final buffer = StringBuffer();
    for (final day in recent) {
      buffer.writeln('### $day');
      final lines = (byDay[day] ?? const <String>[]).where((l) => l.trim().isNotEmpty);
      if (lines.isEmpty) {
        buffer.writeln('（这天没有原话）');
      } else {
        for (final line in lines) {
          buffer.writeln(line);
        }
      }
      buffer.writeln();
    }
    return buffer.toString().trimRight();
  }

  static bool _looksLikeDate(String key) =>
      RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(key);

  static List<String> _presentDiaryDays(Map<String, List<String>> byDay) =>
      byDay.keys.where(_looksLikeDate).toList()..sort();
}