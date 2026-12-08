import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-backup/ui/restore_consistency.dart';

void main() {
  group('恢复前跨文件引用核对（手册实测表第 3 项）', () {
    test('标题甲 + 接标题乙续写 → 报冲突', () {
      final conflicts = checkRestoreConsistency(
        restoredTexts: {'notes/a.md': '标题：甲\n正文略。\n'},
        keptTexts: {'notes/b.md': '接乙续写\n下一节。\n'},
      );
      expect(conflicts, hasLength(1));
      expect(conflicts.first.keptPath, 'notes/b.md');
      expect(conflicts.first.referencedTitle, '乙');
      expect(conflicts.first.toString(), contains('从未在该时点共同存在'));
    });

    test('续稿指向快照里的标题 → 放行', () {
      final conflicts = checkRestoreConsistency(
        restoredTexts: {'notes/a.md': '标题：甲\n正文略。\n'},
        keptTexts: {'notes/b.md': '接甲续写\n下一节。\n'},
      );
      expect(conflicts, isEmpty);
    });

    test('清单内的同名文件不参与核对（以快照为准）', () {
      final conflicts = checkRestoreConsistency(
        restoredTexts: {
          'notes/a.md': '标题：甲\n',
          'notes/b.md': '接乙续写\n',
        },
        keptTexts: {'notes/b.md': '接乙续写\n'},
      );
      expect(conflicts, isEmpty);
    });

    test('快照里没有标题信息就不猜、不拦', () {
      final conflicts = checkRestoreConsistency(
        restoredTexts: {'notes/a.md': '只有一段正文，没有标题行。\n'},
        keptTexts: {'notes/b.md': '接乙续写\n'},
      );
      expect(conflicts, isEmpty);
    });

    test('多个清单外文件各查各的', () {
      final conflicts = checkRestoreConsistency(
        restoredTexts: {'a.md': 'title: 甲\n'},
        keptTexts: {
          'b.md': '接甲续写\n',
          'c.md': '接乙续写\n',
          'd.md': '接丙续写\n',
        },
      );
      expect(conflicts.map((c) => c.keptPath), ['c.md', 'd.md']);
    });

    test('空格与英文标题都能识别', () {
      final conflicts = checkRestoreConsistency(
        restoredTexts: {'a.md': ' TITLE : Keep the light \n'},
        keptTexts: {'b.md': '接 Keep the light 续写\n'},
      );
      expect(conflicts, isEmpty);
    });
  });
}
