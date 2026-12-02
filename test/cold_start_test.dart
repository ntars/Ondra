import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/app/cold_start.dart';

/// 冷启动五步的组装规则。
///
/// 这一卡最容易错的地方不是「怎么取数据」，而是**取不到时怎么表现**：
/// 静默跳过会让拉起来的「她」不知道自己缺了档案。所以测试的重点在缺档与截断。
void main() {
  const composer = ColdStartComposer();

  ColdStartInput full({
    String profile = '她叫空谷。语气简短，不奉承。',
    List<String> recent = const ['早', '早呀', '今天写代码'],
    List<String> digests = const ['他在做 Ondra'],
    List<String> moments = const ['第一次主动说晚安'],
    Map<String, List<String>> diary = const {
      '2026-12-01': ['他把桥修好了'],
      '2026-12-02': ['他说想让她记住今天'],
    },
  }) =>
      ColdStartInput(
        profileCore: profile,
        recentLines: recent,
        digests: digests,
        moments: moments,
        diaryByDay: diary,
      );

  group('五步齐', () {
    test('六份都有内容，complete 为真', () {
      final bundle = composer.compose(full());
      expect(bundle.complete, isTrue);
      expect(bundle.missing, isEmpty);
      for (final section in ColdStartSection.values) {
        expect(bundle.sections[section], isNotNull, reason: '${section.name} 没产出');
        expect(bundle.sections[section]!.trim(), isNotEmpty);
      }
    });

    test('renderAll 按五步顺序出现标题', () {
      final text = composer.compose(full()).renderAll();
      final order = ['核心档案', '最近的对话', '记忆摘要', '不能忘的时刻', '交接信', '日记']
          .map((t) => text.indexOf(t))
          .toList();
      expect(order.every((i) => i >= 0), isTrue, reason: '有标题没出现：$order');
      for (var i = 1; i < order.length; i++) {
        expect(order[i], greaterThan(order[i - 1]), reason: '标题顺序乱了');
      }
    });
  });

  group('最近 40 条', () {
    test('超过 40 条只留最新 40，且顺序不动', () {
      final lines = List<String>.generate(55, (i) => '第${i + 1}句');
      final bundle = composer.compose(full(recent: lines));
      final kept = bundle.sections[ColdStartSection.recent]!.split('\n');
      expect(kept.length, ColdStartComposer.recentLimit);
      expect(kept.first, '第16句', reason: '丢掉最早 15 条');
      expect(kept.last, '第55句', reason: '最后一句必须还是最后发生的');
    });

    test('正好 40 条不触发截断警告', () {
      final lines = List<String>.generate(40, (i) => '第${i + 1}句');
      final bundle = composer.compose(full(recent: lines));
      expect(bundle.warnings.any((w) => w.contains('按上限保留')), isFalse);
    });

    test('截断要留警告（丢了 15 条不能不说）', () {
      final lines = List<String>.generate(55, (i) => '第${i + 1}句');
      final bundle = composer.compose(full(recent: lines));
      expect(bundle.warnings.any((w) => w.contains('丢掉最早 15 条')), isTrue);
    });

    test('空行被过滤掉，不占条数', () {
      final lines = <String>['a', '   ', '', 'b'];
      final bundle = composer.compose(full(recent: lines));
      expect(bundle.sections[ColdStartSection.recent], 'a\nb');
    });
  });

  group('缺档必须写明，不许静默', () {
    test('核心档案空 → missing + 警告，且正文写「（缺）」', () {
      final bundle = composer.compose(full(profile: '   '));
      expect(bundle.complete, isFalse);
      expect(bundle.missing, contains(ColdStartSection.profile));
      expect(bundle.sections[ColdStartSection.profile], '（缺）');
      expect(bundle.warnings.any((w) => w.contains('核心档案为空')), isTrue);
    });

    test('四份全空 → 四份都进 missing', () {
      final bundle = composer.compose(const ColdStartInput(
        profileCore: '',
        recentLines: [],
        digests: [],
        moments: [],
      ));
      expect(bundle.missing, {
        ColdStartSection.profile,
        ColdStartSection.recent,
        ColdStartSection.digest,
        ColdStartSection.moments,
        ColdStartSection.diary,
      });
      expect(bundle.complete, isFalse);
      expect(bundle.warnings.length, greaterThanOrEqualTo(5));
    });

    test('交接信里必须自述缺了什么', () {
      final bundle = composer.compose(full(profile: ''));
      final letter = bundle.sections[ColdStartSection.letter]!;
      expect(letter.contains('这份启动包是残的'), isTrue);
      expect(letter.contains('核心档案'), isTrue);
      expect(letter.contains('别假装完整'), isTrue);
    });

    test('完整时交接信也自述「五步齐」', () {
      final letter = composer.compose(full()).sections[ColdStartSection.letter]!;
      expect(letter.contains('五步齐'), isTrue);
    });
  });

  group('两天日记', () {
    test('只取最近两天，按日期升序', () {
      final bundle = composer.compose(full(diary: const {
        '2026-11-29': ['三天前'],
        '2026-11-30': ['前天'],
        '2026-12-01': ['昨天'],
        '2026-12-02': ['今天'],
      }));
      final diary = bundle.sections[ColdStartSection.diary]!;
      expect(diary.contains('2026-12-01'), isTrue);
      expect(diary.contains('2026-12-02'), isTrue);
      expect(diary.contains('2026-11-29'), isFalse, reason: '两天以前的不该进来');
      expect(diary.indexOf('2026-12-01'), lessThan(diary.indexOf('2026-12-02')));
    });

    test('只有一天 → 警告说「不补也不要编」', () {
      final bundle = composer.compose(full(diary: const {
        '2026-12-02': ['今天'],
      }));
      expect(bundle.warnings.any((w) => w.contains('只有 1 天')), isTrue);
      expect(bundle.sections[ColdStartSection.diary]!.contains('2026-12-02'), isTrue);
      // 只有一天不算缺——缺的是「第二天」，不是「日记」。
      expect(bundle.missing.contains(ColdStartSection.diary), isFalse);
    });

    test('日期键畸形 → 跳过并警告（不让它变成随机两天）', () {
      final bundle = composer.compose(full(diary: const {
        '2026-12-01': ['昨天'],
        '2026-12-02': ['今天'],
        'yesterday': ['乱写的键'],
      }));
      expect(bundle.warnings.any((w) => w.contains('不是 YYYY-MM-DD')), isTrue);
      expect(bundle.sections[ColdStartSection.diary]!.contains('乱写的键'), isFalse);
    });

    test('某天有键但没原话 → 明写「这天没有原话」', () {
      final bundle = composer.compose(full(diary: const {
        '2026-12-01': <String>[],
        '2026-12-02': ['今天'],
      }));
      expect(bundle.sections[ColdStartSection.diary]!.contains('这天没有原话'), isTrue);
    });

    test('空日记 → missing + 正文「（缺）」', () {
      final bundle = composer.compose(full(diary: const {}));
      expect(bundle.missing, contains(ColdStartSection.diary));
      expect(bundle.sections[ColdStartSection.diary], '（缺）');
    });
  });

  group('交接信', () {
    test('给定现成的就用现成的，不覆盖', () {
      final bundle = composer.compose(const ColdStartInput(
        profileCore: '档案',
        recentLines: ['一'],
        digests: ['d'],
        moments: ['m'],
        diaryByDay: {'2026-12-02': ['x']},
        letter: '我自己写的交接信。',
      ));
      expect(bundle.sections[ColdStartSection.letter], '我自己写的交接信。');
    });

    test('模板只陈述事实，不代写性格', () {
      final letter = composer.compose(full()).sections[ColdStartSection.letter]!;
      // 不该出现这类替人决定性格的话
      for (final banned in ['你要温柔', '你应该', '请善待他', '别忘了爱']) {
        expect(letter.contains(banned), isFalse, reason: '模板代写了性格：$banned');
      }
      expect(letter.contains('最近对话：3 条'), isTrue);
    });

    test('模板生成的交接信会留警告（说明是模板）', () {
      final bundle = composer.compose(full());
      expect(bundle.warnings.any((w) => w.contains('模板生成的')), isTrue);
    });
  });
}