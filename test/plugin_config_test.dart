import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:ondra/app/keychain.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-plugins/ui/plugin_config_catalog.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-plugins/ui/plugin_config_dialog.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-settings/ui/profile_config_io.dart';

void main() {
  late Directory temp;
  late File profile;

  setUp(() {
    temp = Directory.systemTemp.createTempSync('ondra-plugin-controls-');
    profile = File('${temp.path}/cordis.patch.yml')
      ..writeAsStringSync('''
- insert:
    - id: ondra-rhythm
      name: 'test-rhythm'
      config:
        max-messages: 4
        maxCharsPerMessage: 40
    - id: bot-wechat-claw
      name: 'test-bridge'
      disabled: true
      config:
        note: keep
''');
    debugProfileConfigFileOverride = profile.path;
    Keychain.debugDshHomeOverride = temp.path;
  });

  tearDown(() {
    debugProfileConfigFileOverride = null;
    Keychain.debugDshHomeOverride = null;
    temp.deleteSync(recursive: true);
  });

  testWidgets('分条配置校验范围并原子写入多个字段，保留其他插件', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: PluginConfigDialog(
            id: 'ondra-rhythm',
            spec: pluginConfigCatalog['ondra-rhythm']!,
          ),
        ),
      ),
    );
    final max = find.widgetWithText(TextField, '最多分几条');
    final size = find.widgetWithText(TextField, '每条目标字数');
    await tester.enterText(max, '42');
    await tester.enterText(size, '24');
    await tester.tap(find.text('保存'));
    await tester.pumpAndSettle();
    expect(find.textContaining('1–4'), findsOneWidget);
    expect(readPluginConfigField('ondra-rhythm', 'maxCharsPerMessage'), '40');

    await tester.enterText(max, '2');
    await tester.tap(find.text('保存'));
    await tester.pumpAndSettle();
    expect(readPluginConfigField('ondra-rhythm', 'maxMessages'), '2');
    expect(readPluginConfigField('ondra-rhythm', 'max-messages'), isNull);
    expect(readPluginConfigField('ondra-rhythm', 'maxCharsPerMessage'), '24');
    expect(readPluginConfigField('bot-wechat-claw', 'note'), 'keep');
  });

  testWidgets('配置尚未启用的微信桥，密钥只经凭据引用交给内核', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: PluginConfigDialog(
            id: 'bot-wechat-claw',
            spec: pluginConfigCatalog['bot-wechat-claw']!,
          ),
        ),
      ),
    );
    await tester.enterText(
      find.widgetWithText(TextField, '本机桥接地址'),
      'http://127.0.0.1:9900',
    );
    await tester.enterText(
      find.widgetWithText(TextField, '桥接令牌'),
      'fixture-only-token',
    );
    await tester.tap(find.text('保存'));
    await tester.pumpAndSettle();

    final ref = readPluginConfigField('bot-wechat-claw', 'tokenRef');
    expect(ref, startsWith('ONDRA_PLUGIN_'));
    expect(await Keychain.read(ref!), 'fixture-only-token');
    expect(profile.readAsStringSync(), isNot(contains('fixture-only-token')));
    expect(profile.readAsStringSync(), contains('disabled: true'));
    expect(
      readPluginConfigField('bot-wechat-claw', 'bridgeBase'),
      'http://127.0.0.1:9900',
    );
  });
}
