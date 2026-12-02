import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/app/inheritance.dart';

/// 多把钥匙分给不同的人。
///
/// 数学部分必须**穷举验证**而不是抽一两个例子：Shamir 的错误只在
/// 「某些组合」下暴露（比如插值分母撞 0），抽样测不出来。
void main() {
  List<int> secretOf(int length) => List<int>.generate(length, (i) => (i * 37 + 11) & 0xff);

  group('k-of-n 正确性', () {
    test('3-of-5：十种三元组合全部能恢复', () {
      final secret = secretOf(32);
      final shards = SecretSharing.split(secret, threshold: 3, shares: 5);
      expect(shards.length, 5);
      for (var a = 0; a < 5; a++) {
        for (var b = a + 1; b < 5; b++) {
          for (var c = b + 1; c < 5; c++) {
            final recovered = SecretSharing.combine([shards[a], shards[b], shards[c]]);
            expect(recovered, isNotNull, reason: '${a + 1},${b + 1},${c + 1} 凑不齐');
            expect(recovered, secret, reason: '组合 ${a + 1},${b + 1},${c + 1} 恢复错误');
          }
        }
      }
    });

    test('2-of-2 与 5-of-5 边界都对', () {
      final secret = secretOf(8);
      final two = SecretSharing.split(secret, threshold: 2, shares: 2);
      expect(SecretSharing.combine(two), secret);

      final five = SecretSharing.split(secret, threshold: 5, shares: 5);
      expect(SecretSharing.combine(five), secret);
    });

    test('多给的份额不影响结果（插值唯一）', () {
      final secret = secretOf(16);
      final shards = SecretSharing.split(secret, threshold: 3, shares: 6);
      expect(SecretSharing.combine(shards), secret, reason: '全部 6 份也要能恢复');
    });
  });

  group('不够就是不够', () {
    test('少一份 → null（不返回尽力而为的垃圾）', () {
      final shards = SecretSharing.split(secretOf(16), threshold: 3, shares: 5);
      expect(SecretSharing.combine([shards[0], shards[1]]), isNull);
      expect(SecretSharing.combine([shards[0]]), isNull);
      expect(SecretSharing.combine(const <KeyShard>[]), isNull);
    });

    test('单份不等于原文（份额不泄露）', () {
      final secret = secretOf(32);
      final shards = SecretSharing.split(secret, threshold: 3, shares: 5);
      for (final shard in shards) {
        expect(shard.payload, isNot(secret), reason: '第 ${shard.index} 份竟然就是原文');
      }
    });

    test('index 重复 → null（同一把钥匙被算两次不算两人）', () {
      final shards = SecretSharing.split(secretOf(8), threshold: 3, shares: 5);
      expect(SecretSharing.combine([shards[0], shards[0], shards[1]]), isNull);
    });

    test('阈值不一致的份额混用 → null', () {
      final a = SecretSharing.split(secretOf(8), threshold: 2, shares: 4);
      final b = SecretSharing.split(secretOf(8), threshold: 3, shares: 4);
      expect(SecretSharing.combine([a[0], a[1], b[2]]), isNull);
    });

    test('长度不一致 → null', () {
      final a = SecretSharing.split(secretOf(8), threshold: 2, shares: 3);
      final b = SecretSharing.split(secretOf(9), threshold: 2, shares: 3);
      expect(SecretSharing.combine([a[0], b[1]]), isNull);
    });
  });

  group('参数校验', () {
    test('threshold < 1 拒绝', () {
      expect(() => SecretSharing.split(const [1], threshold: 0, shares: 3), throwsArgumentError);
    });

    test('份数少于阈值拒绝（否则永远重组不出来）', () {
      expect(() => SecretSharing.split(const [1], threshold: 4, shares: 3), throwsArgumentError);
    });

    test('超过 255 份拒绝（GF(2^8) 只有 255 个非零 x）', () {
      expect(() => SecretSharing.split(const [1], threshold: 2, shares: 256), throwsArgumentError);
    });

    test('threshold = 1 是退化情形：每份都等于原文', () {
      final secret = secretOf(4);
      final shards = SecretSharing.split(secret, threshold: 1, shares: 3);
      for (final shard in shards) {
        expect(shard.payload, secret);
      }
      expect(SecretSharing.combine([shards[2]]), secret);
    });

    test('空秘密 → 空份额（不崩）', () {
      final shards = SecretSharing.split(const <int>[], threshold: 2, shares: 3);
      expect(shards.length, 3);
      expect(shards.first.payload, isEmpty);
      expect(SecretSharing.combine(shards.take(2)), isEmpty);
    });
  });

  group('随机性', () {
    test('两次分割的份额不同（系数是随机的）', () {
      final secret = secretOf(16);
      final a = SecretSharing.split(secret, threshold: 3, shares: 3);
      final b = SecretSharing.split(secret, threshold: 3, shares: 3);
      expect(a.first.payload, isNot(b.first.payload));
      // 但都能恢复出同一个秘密
      expect(SecretSharing.combine(a), secret);
      expect(SecretSharing.combine(b), secret);
    });

    test('注入固定种子 → 结果可复现（调试要能重放）', () {
      final s1 = SecretSharing.split(secretOf(8), threshold: 3, shares: 3, random: Random(42));
      final s2 = SecretSharing.split(secretOf(8), threshold: 3, shares: 3, random: Random(42));
      expect(s1.map((s) => s.payload).toList(), s2.map((s) => s.payload).toList());
    });

    test('大秘密往返（2KB）', () {
      final secret = List<int>.generate(2048, (i) => i & 0xff);
      final shards = SecretSharing.split(secret, threshold: 4, shares: 7);
      expect(SecretSharing.combine(shards.take(4)), secret);
    });
  });

  group('份额的文本形态', () {
    test('encode/decode 往返', () {
      final shard = SecretSharing.split(secretOf(8), threshold: 2, shares: 3).first;
      final text = shard.encode();
      expect(text.startsWith('ONDRA-KEY-1/2-'), isTrue);
      final back = KeyShard.decode(text);
      expect(back, isNotNull);
      expect(back!.index, shard.index);
      expect(back.threshold, shard.threshold);
      expect(back.payload, shard.payload);
      final other = SecretSharing.split(secretOf(8), threshold: 2, shares: 2);
      // 不同批的份额凑在一起：长度、阈值都合法，所以**这里会算出一个结果**——
      // 但那不是任何人的原文。这正是为什么密钥必须配一个校验值（见审计 §4）。
      expect(SecretSharing.combine([back, other[1]]), isNot(secretOf(8)));
    });

    test('前缀里带 k，拿钥匙的人自己就能看出几份才够', () {
      final shard = SecretSharing.split(secretOf(4), threshold: 3, shares: 5)[2];
      expect(shard.encode().startsWith('ONDRA-KEY-3/3-'), isTrue);
    });

    test('畸形文本一律 null', () {
      for (final bad in [
        '',
        'ONDRA-KEY-',
        'ONDRA-KEY-1',
        'ONDRA-KEY-1/2',
        'ONDRA-KEY-1/2-',
        'ONDRA-KEY-1/2-zz',
        'ONDRA-KEY-1/2-abc',
        'KEY-1/2-00',
        'ONDRA-KEY-0/2-00',
        'ONDRA-KEY-1/0-00',
      ]) {
        expect(KeyShard.decode(bad), isNull, reason: '不该接受：$bad');
      }
    });
  });

  group('分给不同的人', () {
    test('3 人够、2 人不够', () {
      final secret = secretOf(16);
      final shards = SecretSharing.split(secret, threshold: 3, shares: 5);
      final plan3 = InheritancePlan(threshold: 3, holders: [
        KeyHolder(name: '阿岚', relation: '家属', shard: shards[0]),
        KeyHolder(name: '老周', relation: '朋友', shard: shards[1]),
        KeyHolder(name: '陈律师', relation: '律师', shard: shards[2]),
      ]);
      expect(plan3.canRecover, isTrue);
      expect(plan3.recover(), secret);
      expect(plan3.describe(), contains('够'));

      final plan2 = InheritancePlan(threshold: 3, holders: [
        KeyHolder(name: '阿岚', relation: '家属', shard: shards[0]),
        KeyHolder(name: '老周', relation: '朋友', shard: shards[1]),
      ]);
      expect(plan2.canRecover, isFalse);
      expect(plan2.missingHolders, 1);
      expect(plan2.recover(), isNull);
      expect(plan2.describe(), contains('还差 1 人'));
    });

    test('同一个人被登记两次不算两个人', () {
      final shards = SecretSharing.split(secretOf(8), threshold: 2, shares: 3);
      final plan = InheritancePlan(threshold: 2, holders: [
        KeyHolder(name: '阿岚', relation: '家属', shard: shards[0]),
        KeyHolder(name: '阿岚', relation: '家属', shard: shards[0]),
      ]);
      expect(plan.canRecover, isFalse);
      expect(plan.recover(), isNull);
    });

    test('人数超阈值时 missingHolders 是 0 不是负数', () {
      final shards = SecretSharing.split(secretOf(8), threshold: 2, shares: 4);
      final plan = InheritancePlan(threshold: 2, holders: [
        for (var i = 0; i < 4; i++)
          KeyHolder(name: '人$i', relation: '朋友', shard: shards[i]),
      ]);
      expect(plan.missingHolders, 0);
      expect(plan.recover(), isNotNull);
    });
  });
}