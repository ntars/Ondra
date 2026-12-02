/// 记忆可继承：**多把钥匙分给不同的人**。
///
/// ## 要解决的问题不是「加密」，是「人不在了怎么办」
///
/// 记忆库只有一把钥匙时，有三种结局，全都很糟：
/// ① 钥匙只在一个人手里 —— 他忘了/走了，记忆永远打不开；
/// ② 钥匙复制给很多人 —— 任何一个人都能偷看全部；
/// ③ 钥匙存在云上 —— 那不是继承，那是托管。
///
/// 所以这里实现 **Shamir 秘密共享（k-of-n）**：
/// 主钥匙切成 n 份，任意 k 份能重组，**少于 k 份得不到任何信息**——
/// 连「离答案近了」都不行，这是信息论意义上的，不是计算意义上的。
///
/// 于是：5 把钥匙分给 5 个不同的人，任意 3 人愿意，记忆就能被交到下一个手里；
/// 单独 1 个人（或 2 个人合谋）什么也拿不到。
///
/// ## 实现口径
///
/// - 域：GF(2^8)，归约多项式 `0x11b`（AES 那个），生成元 3；
/// - 逐字节独立做一次多项式求值，系数由 `Random.secure()` 生成；
/// - 份额 = `(x, y[])`，`x` 从 1 开始（0 是秘密本身，不能当份额发出去）；
/// - 重组用 x=0 处的 Lagrange 插值。
///
/// ## 刻意的不完整
///
/// 这是**密钥分发**，不是磁盘加密。真正的「继承」还需要：
/// 主钥匙用来解 `memory.db`（SQLCipher 或信封加密）、份额本身的保存介质（纸/密码管理器）、
/// 以及一个能证明「这 k 个人确实是他们」的身份环节。这些都不在这里。
library;
import 'dart:math';

/// 一份钥匙。
class KeyShard {
  const KeyShard({
    required this.index,
    required this.threshold,
    required this.payload,
  });

  /// `x` 坐标，**从 1 开始**。0 留给秘密本身，不是合法份额。
  final int index;

  /// 重组需要几份。带上它，否则拿到 2 份无法判断「是不是还差 1 份」。
  final int threshold;

  /// `y` 值数组，长度与原始秘密一致。
  final List<int> payload;

  bool get isValid => index >= 1 && index <= 255 && threshold >= 1;

  @override
  String toString() => 'KeyShard(#$index, k=$threshold, ${payload.length}B)';

  /// 便于写进文件/打印给不同的人：`ONDRA-KEY-1/3-<base16>`。
  ///
  /// 前缀带 `k` 是为了让拿钥匙的人**自己**能看出「几份才够」，
  /// 不用去翻一份说明书。
  String encode() {
    final hex = payload.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
    return 'ONDRA-KEY-$index/$threshold-$hex';
  }

  /// 从 [encode] 的文本还原。格式不对返回 `null`（不猜）。
  static KeyShard? decode(String text) {
    final trimmed = text.trim();
    if (!trimmed.startsWith('ONDRA-KEY-')) return null;
    final rest = trimmed.substring('ONDRA-KEY-'.length);
    final dash = rest.indexOf('-');
    if (dash < 0) return null;
    final head = rest.substring(0, dash).split('/');
    if (head.length != 2) return null;
    final index = int.tryParse(head[0]);
    final threshold = int.tryParse(head[1]);
    if (index == null || threshold == null) return null;
    final hex = rest.substring(dash + 1);
    if (hex.isEmpty || hex.length.isOdd) return null;
    final payload = <int>[];
    for (var i = 0; i < hex.length; i += 2) {
      final byte = int.tryParse(hex.substring(i, i + 2), radix: 16);
      if (byte == null) return null;
      payload.add(byte);
    }
    final shard = KeyShard(index: index, threshold: threshold, payload: payload);
    return shard.isValid ? shard : null;
  }
}

/// Shamir 秘密共享。
class SecretSharing {
  const SecretSharing._();

  /// 把 [secret] 切成 [shares] 份，[threshold] 份可重组。
  ///
  /// [random] 默认 `Random.secure()`；测试里注入固定种子以复现。
  static List<KeyShard> split(
    List<int> secret, {
    required int threshold,
    required int shares,
    Random? random,
  }) {
    if (threshold < 1) throw ArgumentError.value(threshold, 'threshold', '至少 1');
    if (shares < threshold) {
      throw ArgumentError.value(shares, 'shares', '份数不能少于阈值 $threshold');
    }
    if (shares > 255) throw ArgumentError.value(shares, 'shares', 'GF(2^8) 最多 255 份');
    final rng = random ?? Random.secure();

    // 每个字节独立一条 polynomial：常数项 = 秘密字节，其余 k-1 项随机。
    final coefficients = <List<int>>[];
    for (final byte in secret) {
      final row = List<int>.filled(threshold, 0);
      row[0] = byte;
      for (var d = 1; d < threshold; d++) {
        row[d] = rng.nextInt(256);
      }
      coefficients.add(row);
    }

    final result = <KeyShard>[];
    for (var x = 1; x <= shares; x++) {
      final payload = List<int>.filled(secret.length, 0);
      for (var i = 0; i < secret.length; i++) {
        payload[i] = _evaluate(coefficients[i], x);
      }
      result.add(KeyShard(index: x, threshold: threshold, payload: payload));
    }
    return result;
  }

  /// 重组。
  ///
  /// 不足 [KeyShard.threshold] 份、index 重复、长度不一致、阈值不一致 —— 一律返回 `null`。
  /// **不返回「尽力而为的结果」**：拿错的钥匙去解记忆，得到的是一堆看起来像数据的垃圾，
  /// 那种东西最危险。
  static List<int>? combine(Iterable<KeyShard> shards) {
    final list = shards.where((s) => s.isValid).toList();
    if (list.isEmpty) return null;

    final threshold = list.first.threshold;
    if (list.length < threshold) return null;
    if (list.any((s) => s.threshold != threshold)) return null;
    if (list.map((s) => s.index).toSet().length != list.length) return null;

    final length = list.first.payload.length;
    if (list.any((s) => s.payload.length != length)) return null;

    // 只用前 threshold 份：多余的份额对结果无影响（插值唯一），但算进去要处理重复点。
    final used = list.take(threshold).toList();
    final secret = List<int>.filled(length, 0);
    for (var i = 0; i < length; i++) {
      var acc = 0;
      for (var j = 0; j < used.length; j++) {
        var numerator = 1;
        var denominator = 1;
        for (var m = 0; m < used.length; m++) {
          if (m == j) continue;
          // 求 x=0 处的值：分子乘 x_m，分母乘 (x_m - x_j)；GF(2^8) 里减法就是 xor。
          numerator = _mul(numerator, used[m].index);
          denominator = _mul(denominator, used[m].index ^ used[j].index);
        }
        final coefficient = _mul(numerator, _inverse(denominator));
        acc ^= _mul(used[j].payload[i], coefficient);
      }
      secret[i] = acc & 0xff;
    }
    return secret;
  }

  /// 在 GF(2^8) 上求多项式的值（Horner）。
  static int _evaluate(List<int> coefficients, int x) {
    var acc = 0;
    for (var i = coefficients.length - 1; i >= 0; i--) {
      acc = _mul(acc, x) ^ coefficients[i];
    }
    return acc & 0xff;
  }

  /// GF(2^8) 乘法，归约多项式 0x11b（与 AES 相同）。
  static int _mul(int a, int b) {
    var x = a & 0xff;
    var y = b & 0xff;
    var product = 0;
    while (y != 0) {
      if (y & 1 != 0) product ^= x;
      x <<= 1;
      if (x & 0x100 != 0) x ^= 0x11b;
      y >>= 1;
    }
    return product & 0xff;
  }

  /// 逆元：`a^254`（域有 255 个非零元，所以 a^255 = 1）。0 没有逆元。
  static int _inverse(int a) {
    if (a == 0) throw ArgumentError.value(a, 'a', '0 在 GF(2^8) 中没有逆元');
    var result = 1;
    var base = a & 0xff;
    var exponent = 254;
    while (exponent > 0) {
      if (exponent & 1 != 0) result = _mul(result, base);
      base = _mul(base, base);
      exponent >>= 1;
    }
    return result;
  }
}

/// 谁拿着哪一把。这是「分给不同的人」的记录部分——钥匙本身靠人保管，这里只记账。
class KeyHolder {
  const KeyHolder({required this.name, required this.relation, required this.shard});

  final String name;

  /// 与记忆主人的关系（家属 / 朋友 / 律师 / 托管人）。只用于展示与审计。
  final String relation;

  final KeyShard shard;

  @override
  String toString() => '$name（$relation）持有 ${shard.index}';
}

/// 继承安排。
///
/// 它只回答一个可验证的问题：**眼下这几个人里面，凑得够吗？**
class InheritancePlan {
  InheritancePlan({required this.threshold, required this.holders});

  /// 需要几把钥匙。
  final int threshold;

  final List<KeyHolder> holders;

  /// 够不够重组。
  bool get canRecover => holders.length >= threshold && holders.map((h) => h.shard.index).toSet().length == holders.length;

  /// 还差几个人。
  int get missingHolders => threshold - holders.length < 0 ? 0 : threshold - holders.length;

  /// 凑够时试着重组；不够返回 `null`。
  List<int>? recover() => canRecover
      ? SecretSharing.combine(holders.map((h) => h.shard).toList())
      : null;

  String describe() => canRecover
      ? '当前 ${holders.length} 人，够（需要 $threshold 人）。'
      : '当前 ${holders.length} 人，还差 $missingHolders 人（需要 $threshold 人）。';
}