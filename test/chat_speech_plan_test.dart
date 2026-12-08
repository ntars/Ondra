import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/speech_plan.dart';

/// W10：朗读接线。
///
/// 台账现象是「开启朗读后模型已答完、日记已存双方消息，但 `ondra-tts-gate` 与
/// 语音合成调用次数均为 0；单独调用两者可正常工作」。也就是**判定与生成都在，
/// 聊天链路没调它**——和 W17 / W18 同一个形状。
///
/// 这里钉住三件事：
/// 1. 念哪几段（只念前两段，空行分段，段内单换行不算分段）；
/// 2. 一条回答只念一次（分条回复 / 刷新 / 翻历史都不重复）；
/// 3. 没念成要把去重键还回去（否则「开了朗读却没声音」不可恢复）。
void main() {
  group('朗读计划（W10）', () {
    test('只念前两段', () {
      final plan = planSpeech('第一段\n\n第二段\n\n第三段');
      expect(plan, ['第一段', '第二段']);
    });

    test('段内单个换行不算分段', () {
      final plan = planSpeech('她说了一句话\n又接了一句\n\n第二段');
      expect(plan.length, 2);
      expect(plan.first, '她说了一句话\n又接了一句');
    });

    test('超过两段的段落计数', () {
      final long = List.generate(6, (i) => '第 $i 段').join('\n\n');
      expect(planSpeech(long, maxParagraphs: 3).length, 3);
      expect(planSpeech(long).length, 2);
    });

    test('关掉开关时不出计划', () {
      expect(planSpeech('有内容', enabled: false), isEmpty);
    });

    test('空回答与纯空白不出计划', () {
      expect(planSpeech(''), isEmpty);
      expect(planSpeech('   \n\n  \n'), isEmpty);
    });

    test('合并成一次 speak 的正文', () {
      final joined = joinSpeech(['第一段', '第二段']);
      expect(joined, '第一段\n第二段');
      expect(joined.contains('\n\n'), isFalse);
    });
  });

  group('朗读去重账本（W10）', () {
    test('同一个键只认一次', () {
      final ledger = SpeechLedger();
      expect(ledger.claim('turn-1'), isTrue);
      expect(ledger.claim('turn-1'), isFalse);
      expect(ledger.length, 1);
    });

    test('不同轮次各认一次（同一句话在不同轮次是两次真实的表达）', () {
      final ledger = SpeechLedger();
      expect(ledger.claim('turn-1'), isTrue);
      expect(ledger.claim('turn-2'), isTrue);
      expect(ledger.length, 2);
    });

    test('空键不认', () {
      final ledger = SpeechLedger();
      expect(ledger.claim(''), isFalse);
    });

    test('没念成可以还回去，之后能重试', () {
      final ledger = SpeechLedger();
      expect(ledger.claim('turn-1'), isTrue);
      ledger.forget('turn-1');
      expect(ledger.has('turn-1'), isFalse);
      expect(ledger.claim('turn-1'), isTrue);
    });

    test('容量上限后丢最旧的', () {
      final ledger = SpeechLedger(capacity: 2);
      ledger.claim('a');
      ledger.claim('b');
      ledger.claim('c');
      expect(ledger.length, 2);
      expect(ledger.has('a'), isFalse);
      expect(ledger.has('c'), isTrue);
    });

    test('清空后全部忘记', () {
      final ledger = SpeechLedger();
      ledger.claim('a');
      ledger.clear();
      expect(ledger.length, 0);
      expect(ledger.claim('a'), isTrue);
    });
  });
}
