import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:ondra/app/desktop_picker.dart';
import 'package:ondra/app/i18n.dart';
import 'package:ondra/design/theme.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-browser/ui/web_view_io.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;

  test('原生多选保留换行、中文和文件名末尾空格', () async {
    const channel = MethodChannel('ondra/file-picker');
    const paths = ['/tmp/有 空格.png', '/tmp/a\nb.png', '/tmp/尾部空格 '];
    messenger.setMockMethodCallHandler(channel, (call) async {
      expect(call.method, 'files');
      return paths;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    expect(await DesktopPicker.pickFiles(prompt: '选择图片'), paths);
  }, skip: !Platform.isMacOS);

  testWidgets('刷新向当前 Mac 视图发送命令，变更白名单仍重建视图', (tester) async {
    final ids = <int>[];
    final methods = <String>[];
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
    messenger.setMockMethodCallHandler(SystemChannels.platform_views, (
      call,
    ) async {
      if (call.method == 'create') {
        final id = call.arguments['id'] as int;
        ids.add(id);
        messenger.setMockMethodCallHandler(MethodChannel('ondra/webview/$id'), (
          call,
        ) async {
          methods.add('$id:${call.method}');
          return null;
        });
      }
      return null;
    });
    try {
      Widget page(int reload, List<String> rules) => OndraI18nScope(
        child: MaterialApp(
          theme: ondraTheme(Brightness.light),
          home: Scaffold(
            body: OndraWebView(
              url: 'https://example.org/first',
              allowedSites: rules,
              reloadTick: reload,
            ),
          ),
        ),
      );
      await tester.pumpWidget(page(0, ['https://example.org']));
      await tester.pump();
      final id = ids.single;
      expect(methods, contains('$id:start'));
      await tester.pumpWidget(page(1, ['https://example.org']));
      await tester.pump();
      expect(ids, [id]);
      expect(methods, contains('$id:reload'));
      await tester.pumpWidget(page(1, []));
      await tester.pump();
      expect(methods, contains('$id:stop'));
      expect(ids, hasLength(2));
    } finally {
      await tester.pumpWidget(const SizedBox());
      await tester.pump();
      messenger.setMockMethodCallHandler(SystemChannels.platform_views, null);
      for (final id in ids) {
        messenger.setMockMethodCallHandler(
          MethodChannel('ondra/webview/$id'),
          null,
        );
      }
      debugDefaultTargetPlatformOverride = null;
    }
  });
}
