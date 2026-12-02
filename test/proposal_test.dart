import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/app/proposal.dart';

/// 自进化到「提案」为止。
///
/// 三件必须钉死的事：
/// 1. **系统不能应用提案**（`canAutoApply` 恒 false，`setStatus` 要 `byHuman`）；
/// 2. **无证据的提案不算可执行**；
/// 3. **id 不可覆盖**（改历史提案等于伪造记录）。
void main() {
  Proposal sample({
    String id = 'P-2026-12-02-001',
    String title = '某些写入绕过了属主',
    ProposalKind kind = ProposalKind.defect,
    List<ProposalEvidence> evidence = const [
      ProposalEvidence(path: 'lib/x/y.dart', line: 1203, note: '直接 update'),
    ],
    String risk = '数据一致性没有单一真源。',
  }) =>
      Proposal(
        id: id,
        title: title,
        kind: kind,
        problem: '现在某处直接写别人的表。',
        proposal: '把写入收回到属主模块。',
        evidence: evidence,
        risk: risk,
      );

  group('边界：到提案为止', () {
    test('canAutoApply 恒为 false（有证据也一样）', () {
      expect(sample().canAutoApply, isFalse);
      expect(sample(evidence: const []).canAutoApply, isFalse);
    });

    test('setStatus 不带 byHuman 一律拒绝', () {
      final store = ProposalStore([sample()]);
      expect(store.setStatus('P-2026-12-02-001', ProposalStatus.accepted, byHuman: false),
          isFalse);
      expect(store.byId('P-2026-12-02-001')!.status, ProposalStatus.proposed);
    });

    test('人改才生效', () {
      final store = ProposalStore([sample()]);
      expect(store.setStatus('P-2026-12-02-001', ProposalStatus.accepted, byHuman: true),
          isTrue);
      expect(store.byId('P-2026-12-02-001')!.status, ProposalStatus.accepted);
    });

    test('改不存在的 id 返回 false', () {
      final store = ProposalStore();
      expect(store.setStatus('P-2099-01-01-999', ProposalStatus.rejected, byHuman: true),
          isFalse);
    });
  });

  group('证据', () {
    test('没证据 → 不算可执行', () {
      expect(sample(evidence: const []).isActionable, isFalse);
      expect(sample().isActionable, isTrue);
    });

    test('渲染时无证据会被写在标题下，第一眼就能看出来', () {
      final md = sample(evidence: const []).renderMarkdown();
      expect(md.contains('> **无证据**'), isTrue);
      expect(md.indexOf('无证据'), lessThan(md.indexOf('## 现状')),
          reason: '警告必须在前，不能藏在文末');
      expect(md.contains('actionable: false'), isTrue);
    });

    test('有证据时 front matter 标 actionable: true', () {
      expect(sample().renderMarkdown().contains('actionable: true'), isTrue);
    });

    test('证据引用带行号', () {
      const e = ProposalEvidence(path: 'a/b.dart', line: 42, note: '看到直接写');
      expect(e.reference, 'a/b.dart:42');
      expect(e.render(), '- `a/b.dart:42` — 看到直接写');
    });

    test('证据没有行号也成立', () {
      const e = ProposalEvidence(path: 'a/b.md');
      expect(e.reference, 'a/b.md');
      expect(e.render(), '- `a/b.md`');
    });
  });

  group('入档', () {
    test('id 重复被拒绝，且不覆盖原内容', () {
      final store = ProposalStore([sample()]);
      final dup = sample(title: '完全不同的另一件事');
      expect(store.add(dup), isFalse);
      expect(store.all.length, 1);
      expect(store.byId('P-2026-12-02-001')!.title, '某些写入绕过了属主',
          reason: '改历史提案等于伪造记录');
    });

    test('actionable 只列有证据的', () {
      final store = ProposalStore([
        sample(),
        sample(id: 'P-2026-12-02-002', evidence: const []),
      ]);
      expect(store.all.length, 2);
      expect(store.actionable.length, 1);
    });

    test('按 id 升序（稳定输出，便于 diff）', () {
      final store = ProposalStore([
        sample(id: 'P-2026-12-02-003'),
        sample(id: 'P-2026-12-02-001'),
        sample(id: 'P-2026-12-02-002'),
      ]);
      expect(store.all.map((p) => p.id).toList(),
          ['P-2026-12-02-001', 'P-2026-12-02-002', 'P-2026-12-02-003']);
    });

    test('nextId 同日递增并补零', () {
      final store = ProposalStore([sample(id: 'P-2026-12-02-007')]);
      expect(store.nextId('2026-12-02'), 'P-2026-12-02-008');
      expect(store.nextId('2026-12-03'), 'P-2026-12-03-001');
    });

    test('畸形 id 不影响 nextId', () {
      final store = ProposalStore([sample(id: 'P-2026-12-02-abc')]);
      expect(store.nextId('2026-12-02'), 'P-2026-12-02-001');
    });
  });

  group('文件名', () {
    test('空格与路径分隔符被换掉', () {
      expect(Proposal.slug('a b/c'), 'a-b-c');
      expect(Proposal.slug('a\\b:c'), 'a-b-c');
    });

    test('中文保留', () {
      expect(Proposal.slug('某些写入绕过了属主'), '某些写入绕过了属主');
    });

    test('连续分隔符折叠、首尾去掉', () {
      expect(Proposal.slug('  a / / b  '), 'a-b');
    });

    test('空标题不产生隐藏文件', () {
      expect(Proposal.slug('   '), 'untitled');
      expect(sample(title: '///').fileName.endsWith('-untitled.md'), isTrue);
    });

    test('完整文件名形如 id-slug.md', () {
      expect(sample().fileName, 'P-2026-12-02-001-某些写入绕过了属主.md');
    });
  });

  group('渲染结构', () {
    test('五段齐全且顺序固定', () {
      final md = sample().renderMarkdown();
      final order = ['# 某些写入绕过了属主', '## 现状', '## 证据', '## 建议', '## 风险']
          .map(md.indexOf)
          .toList();
      expect(order.every((i) => i >= 0), isTrue);
      for (var i = 1; i < order.length; i++) {
        expect(order[i], greaterThan(order[i - 1]));
      }
    });

    test('结尾明写「未应用」', () {
      expect(sample().renderMarkdown().contains('**未应用**'), isTrue);
    });

    test('没有风险段就不出现空标题', () {
      final md = sample(risk: '  ').renderMarkdown();
      expect(md.contains('## 风险'), isFalse);
    });

    test('kind 落到 front matter', () {
      expect(sample(kind: ProposalKind.staleDoc).renderMarkdown().contains('kind: staleDoc'),
          isTrue);
    });
  });
}