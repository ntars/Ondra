import 'dart:io';
import 'dart:convert';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:ondra/design/dialog.dart';
import 'package:ondra/design/primitives.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/chat_client.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-plugins/ui/plugins_client.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-plugins/ui/plugins_page.dart';

class _ExtensionsFixture extends PluginsClient {
  _ExtensionsFixture(this.description);

  final String description;

  @override
  List<OndraPluginInfo> get entries => [
    OndraPluginInfo(
      id: 'ondra-daily-life',
      name: '每日生活',
      version: '0.1.0',
      kind: 'plugin',
      group: 'extensions',
      layer: '扩展插件',
      desc: '管理角色的周课表、当天安排和日记。',
      packageDescription: description,
      builtIn: false,
      enabled: true,
      glyph: '',
      profileBacked: true,
    ),
  ];
}

class _LifeFixture extends DshTransport implements DailyLifeTransport {
  var enabled = true;
  var isLegacy = true;
  var autoSupplement = true;
  var supplementShared = false;
  var failNextSave = false;
  final requests = <Map<String, Object?>>[];
  var savedRules = <Map<String, dynamic>>[];

  @override
  Future<void> connect() async {}

  @override
  void stop() {}

  @override
  Stream<String> send(
    String text, {
    List<ChatAttachment> attachments = const [],
  }) => const Stream.empty();

  @override
  Future<Map<String, dynamic>> dailyLife(Map<String, Object?> request) async {
    requests.add(request);
    switch (request['action']) {
      case 'view':
        return {
          'experiences': <Map<String, dynamic>>[
            {'time': '09:00', 'text': '发烧请假'},
          ],
          'chats': <Map<String, dynamic>>[
            {'role': 'user', 'text': '书还了吗？'},
            {'role': 'assistant', 'text': '还没，本来想今天去的。'},
          ],
        };
      case 'draft':
        return _draft([
          ...savedRules,
          {
            'id': 'model-book',
            'scope': 'date',
            'date': '2026-12-11',
            'title': '去还书',
            'place': '图书馆',
            'start': '09:00',
            'end': '10:00',
          },
        ]);
      case 'preview':
        return _draft((request['rules'] as List).cast<Map<String, dynamic>>());
      case 'save':
        if (failNextSave) {
          failNextSave = false;
          throw StateError('保存失败，请重试');
        }
        savedRules = (request['rules'] as List).cast<Map<String, dynamic>>();
        if (request['enable'] == true) isLegacy = false;
      case 'enable':
        enabled = request['enabled'] as bool;
      case 'auto-supplement':
        autoSupplement = request['enabled'] as bool;
      case 'auto-supplement-sharing':
        supplementShared = request['enabled'] as bool;
    }
    return _week(savedRules);
  }

  Map<String, dynamic> _draft(List<Map<String, dynamic>> rules) => {
    'week': _week(rules),
    'conflicts': <Map<String, dynamic>>[],
  };

  Map<String, dynamic> _week(List<Map<String, dynamic>> rules) => {
    'personaId': 'xia-ningqi',
    'today': '2026-12-09',
    'nowMinute': 17 * 60 + 10,
    'autoSupplement': autoSupplement,
    'supplementShared': supplementShared,
    'mode': isLegacy
        ? 'legacy'
        : enabled
        ? 'enabled'
        : 'paused',
    'revision': enabled ? 1 : 2,
    'weekStart': '2026-12-07',
    'weekEnd': '2026-12-13',
    'rules': rules,
    'days': <Map<String, dynamic>>[
      for (var index = 0; index < 7; index++)
        {
          'date': '2026-12-${(index + 7).toString().padLeft(2, '0')}',
          'items': <Map<String, dynamic>>[
            for (final rule in rules)
              if ((rule['days'] as List?)?.contains(index + 1) == true ||
                  rule['date'] ==
                      '2026-12-${(index + 7).toString().padLeft(2, '0')}')
                {
                  ...rule,
                  'ruleId': rule['id'],
                  'startMinute': _minutes(rule['start'] as String),
                  'endMinute': _minutes(rule['end'] as String),
                  'status': 'planned',
                },
          ],
        },
    ],
  };

  static int _minutes(String time) {
    final parts = time.split(':').map(int.parse).toList();
    return parts.first * 60 + parts.last;
  }
}

void main() {
  testWidgets(
    '周课表同屏显示七天，模型草稿和手动调整共用保存流程',
    (tester) async {
      final transport = _LifeFixture();
      chatClient.useTransport(transport);
      final metadata = jsonDecode(
        File(
          'plugin-profile/node_modules/@ondra/cordis-plugin-ondra-daily-life/package.json',
        ).readAsStringSync(),
      ) as Map<String, dynamic>;
      final plugins = _ExtensionsFixture(metadata['description'] as String);
      addTearDown(plugins.dispose);
      tester.view.physicalSize = const Size(640, 700);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final path = Platform.environment['ONDRA_LIFE_TEST_SNAPSHOT'];
      var family = 'Ahem';
      if (path != null && Platform.isWindows) {
        final font = File('C:/Windows/Fonts/msyh.ttc');
        if (font.existsSync()) {
          family = 'ChinesePreview';
          await tester.runAsync(() async {
            final loader = FontLoader(family)
              ..addFont(font.readAsBytes().then(ByteData.sublistView));
            await loader.load();
          });
        }
      }
      final capture = GlobalKey();
      await tester.pumpWidget(
        MaterialApp(
          theme: ThemeData(fontFamily: family),
          home: Scaffold(
            body: RepaintBoundary(
              key: capture,
              child: Material(
                color: Colors.white,
                child: PluginsPage(client: plugins),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('扩展插件'), findsOneWidget);
      expect(find.text('每日生活（ondra-daily-life）'), findsOneWidget);
      expect(find.textContaining('每天最多发起一次自动补充'), findsNothing);
      await tester.tap(find.text('跳到扩展插件'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('每日生活（ondra-daily-life）'));
      await tester.pumpAndSettle();
      expect(
        find.widgetWithText(OndraDialog, '每日生活（ondra-daily-life）'),
        findsOneWidget,
      );
      expect(find.textContaining('每天最多发起一次自动补充'), findsOneWidget);
      await tester.tap(find.text('关闭'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('配置'));
      await tester.pumpAndSettle();
      expect(find.text('每日生活（ondra-daily-life）'), findsOneWidget);
      expect(find.text('周一'), findsOneWidget);
      expect(find.text('周日'), findsOneWidget);
      expect(find.text('生成本周日程'), findsOneWidget);
      await tester.tap(find.byTooltip('更多操作'));
      await tester.pumpAndSettle();
      final switches = find.byType(OndraSwitch);
      expect(tester.widget<OndraSwitch>(switches.at(0)).value, isTrue);
      expect(tester.widget<OndraSwitch>(switches.at(1)).value, isFalse);
      await tester.tap(switches.at(0));
      await tester.pumpAndSettle();
      expect(transport.autoSupplement, isFalse);
      await tester.tap(find.byTooltip('更多操作'));
      await tester.pumpAndSettle();
      await tester.tap(switches.at(1));
      await tester.pumpAndSettle();
      expect(transport.supplementShared, isTrue);
      await tester.tap(find.text('新增安排'));
      await tester.pumpAndSettle();
      expect(find.text('17:30'), findsOneWidget);
      await tester.enterText(find.byType(TextField).at(0), '专业课');
      await tester.enterText(find.byType(TextField).at(1), '学校');
      await tester.tap(find.text('预览调整'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('保存安排'));
      await tester.pumpAndSettle();
      expect(
        transport.requests.map((request) => request['action']),
        isNot(contains('draft')),
      );
      expect(transport.requests.last['enable'], isTrue);
      expect(find.text('专业课'), findsOneWidget);
      await tester.tap(find.text('用模型调整'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), '周五上午加一个还书安排');
      await tester.pump();
      await tester.tap(find.text('生成草稿'));
      await tester.pumpAndSettle();
      expect(find.text('去还书'), findsOneWidget);
      expect(find.text('草稿预览'), findsOneWidget);
      transport.failNextSave = true;
      await tester.tap(find.text('保存安排'));
      await tester.pumpAndSettle();
      expect(find.text('保存失败，请重试'), findsOneWidget);
      expect(find.text('去还书'), findsOneWidget);
      await tester.tap(find.text('保存安排'));
      await tester.pumpAndSettle();
      expect(
        transport.savedRules.map((rule) => rule['title']),
        contains('去还书'),
      );

      await tester.tap(find.text('去还书'));
      await tester.pumpAndSettle();
      expect(find.text('调整安排'), findsOneWidget);
      await tester.enterText(find.byType(TextField).at(0), '去图书馆还书');
      await tester.tap(find.text('预览调整'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('保存安排'));
      await tester.pumpAndSettle();
      expect(transport.savedRules.last['title'], '去图书馆还书');

      final saturday = tester.getRect(find.byKey(const ValueKey('2026-12-12')));
      await tester.tapAt(saturday.topCenter + const Offset(0, 36));
      await tester.pumpAndSettle();
      expect(find.text('新增安排'), findsOneWidget);
      await tester.enterText(find.byType(TextField).at(0), '买水果');
      await tester.enterText(find.byType(TextField).at(1), '超市');
      await tester.pump();
      await tester.tap(find.text('预览调整'));
      await tester.pumpAndSettle();
      expect(find.text('买水果'), findsOneWidget);
      await tester.tap(find.text('保存安排'));
      await tester.pumpAndSettle();
      expect(transport.savedRules.last['date'], '2026-12-12');
      if (path != null) {
        await tester.runAsync(() async {
          final boundary =
              capture.currentContext!.findRenderObject()!
                  as RenderRepaintBoundary;
          final image = await boundary.toImage();
          final bytes = (await image.toByteData(
            format: ui.ImageByteFormat.png,
          ))!;
          await File(path).writeAsBytes(bytes.buffer.asUint8List());
          image.dispose();
        });
      }
      await tester.tap(find.byTooltip('更多操作'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('暂停生活运行'));
      await tester.pumpAndSettle();
      expect(transport.enabled, isFalse);
      expect(find.text('买水果'), findsOneWidget);
      await tester.tap(find.byTooltip('更多操作'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('日记'));
      await tester.pumpAndSettle();
      expect(find.textContaining('书还了吗？'), findsOneWidget);
      await tester.tap(find.text('关闭'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('返回插件扩展'));
      await tester.pumpAndSettle();
      expect(find.text('配置'), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
    variant: const TargetPlatformVariant({
      TargetPlatform.macOS,
      TargetPlatform.windows,
    }),
  );
}
