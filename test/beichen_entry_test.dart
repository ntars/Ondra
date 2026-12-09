import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-beichen-api/ui/entry.dart';

/// §22.4 三重防篡改（运行期）：常量指纹自洽；改一位即拒绝打开。
void main() {
  test('入口常量与指纹自洽', () {
    expect(verifyEntry(), isTrue);
    expect(fnv1a(entryUrl), entryFp);
    expect(entryUrl, '${entryOrigin}${entryPath}?aff=$affCode');
  });

  test('改一位常量后指纹不符（open 应拒绝）', () {
    // 任意改动一位 → FNV 变化 → 与写死指纹不等。
    expect(fnv1a('${entryUrl}x'), isNot(entryFp));
    expect(verifyEntry(), isTrue, reason: '原常量不被测试改动');
  });

  test('openEntry 仅在指纹成立时调用 opener', () async {
    var called = false;
    final ok = await openEntry(() async {
      called = true;
      return true;
    });
    expect(ok, isTrue);
    expect(called, isTrue);
  });
}
