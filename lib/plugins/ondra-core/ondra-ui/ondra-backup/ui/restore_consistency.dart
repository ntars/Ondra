/// 恢复前的一致性核对（手册实测表第 3 项）。
///
/// 手册实测：先备份「标题甲」→ 改成「标题乙」→ 新增「接标题乙续写」。
/// 恢复旧快照后标题是甲、续稿仍指向乙——两者从未在该时点共同存在。
/// 逐文件检查都说得通：错的是**没核对跨文件引用**。
///
/// 这里只做一件事：快照里的标题与清单外文件引用的标题对不上时报告冲突，
/// 让恢复在切换之前停住。判断不了（快照里没有标题）就不猜、不拦。
class RestoreConflict {
  final String keptPath;
  final String referencedTitle;
  final String reason;

  const RestoreConflict({
    required this.keptPath,
    required this.referencedTitle,
    required this.reason,
  });

  @override
  String toString() => '$keptPath：接「$referencedTitle」续写，$reason';
}

final RegExp _titleLine = RegExp(
  r'^\s*(?:标题|title)\s*[:：]\s*(.+)$',
  caseSensitive: false,
);
final RegExp _continuation = RegExp(r'接\s*(.+?)\s*续写');

/// [restoredTexts] 是快照里的正文（路径 → 文本），[keptTexts] 是磁盘上
/// 清单外文件当前的正文。清单内的同名路径以快照为准，不参与引用核对。
List<RestoreConflict> checkRestoreConsistency({
  required Map<String, String> restoredTexts,
  required Map<String, String> keptTexts,
}) {
  final titles = <String>{};
  for (final text in restoredTexts.values) {
    for (final line in text.split('\n')) {
      final match = _titleLine.firstMatch(line);
      if (match != null) titles.add(match.group(1)!.trim());
    }
  }
  // 快照里没有标题信息：无从判断，不能凭一个「续写」就拦下恢复。
  if (titles.isEmpty) return const <RestoreConflict>[];

  final conflicts = <RestoreConflict>[];
  for (final entry in keptTexts.entries) {
    if (restoredTexts.containsKey(entry.key)) continue;
    for (final match in _continuation.allMatches(entry.value)) {
      final title = match.group(1)!.trim();
      if (title.isEmpty || titles.contains(title)) continue;
      conflicts.add(RestoreConflict(
        keptPath: entry.key,
        referencedTitle: title,
        reason: '但快照里的标题是 ${titles.join(' / ')}（两者从未在该时点共同存在）',
      ));
    }
  }
  return conflicts;
}
