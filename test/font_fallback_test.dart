import 'package:flutter/services.dart' show rootBundle;
import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/design/tokens.dart';

/// 字体随包的三条硬判据。旧版测的是「缺字体不崩」，现在文件入库了，
/// 要测的换成「它真的在包里、名字对得上、回退链仍然可用」。
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('字体资产在包内，且是完整版而非子集', () async {
    final bytes = await rootBundle.load(ondraFontAsset);
    expect(bytes.lengthInBytes, greaterThan(15 * 1024 * 1024),
        reason: '官方原版约 20 MB；掉到几百 KB 说明被子集化了');
  });

  test('默认档家族名与 pubspec 的 family 一致', () {
    expect(ondraFontFamily, 'MiSans');
  });

  test('回退链非空，且不含 MiSans 自己', () {
    expect(ondraFontFallback, isNotEmpty);
    expect(ondraFontFallback, isNot(contains(ondraFontFamily)));
  });
}
