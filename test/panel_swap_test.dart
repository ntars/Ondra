import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/app/keychain.dart';
import 'package:ondra/app/ondra_app.dart';
import 'package:ondra/app/platform_actions.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-backup/ui/backup_actions.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-backup/ui/backup_model.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-logs/ui/log_page.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-logs/ui/log_types.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-memory/ui/memory_page.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-memory/ui/memory_types.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-status/ui/status_body.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-status/ui/status_rail.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-status/ui/status_types.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-transfer/ui/transfer_actions.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-transfer/ui/transfer_model.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/ambient_rail.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ui/chassis.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ui/registry.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ui/shell_state.dart';

import 'support/form_factor.dart';

/// 中栏 / 右栏的分工守卫。
///
/// 这一次改动把两块内容对调了：**聊天搬到中栏，右栏锁死成状态面板**。
/// 对调最容易坏的地方不是首屏，而是「切页之后」——左栏一动，中栏该换、
/// 右栏不该动。所以这里断言的顺序是：先证明对调成立，再证明右栏钉死，
/// 最后证明中栏换页时聊天没被拆掉（草稿还在）。
void main() {
  setUp(() {
    // 这些页与右栏在 initState / 监听里读本机文件或起子进程；widget 测试
    // 的时钟是 fake_async，真实子进程的定时器走不完，会判「Timer is pending」。
    memorySnapshotLoader = () async =>
        const MemorySnapshot(facts: [], links: [], note: '测试环境');
    logEntriesLoader = (LogKind kind, {int maxLines = 200}) async =>
        const <LogEntry>[];
    PlatformActions.probe = const PlatformActionsProbe();
    backupOverviewLoader = () async =>
        BackupOverview.empty.copyWithNote('测试环境');
    statusSnapshotLoader = () async => StatusSnapshot.empty;
    transferLoader = () async => TransferSnapshot.empty;
    Keychain.existsProbe = (_) async => false;
  });

  Future<void> pumpShell(WidgetTester tester, Size size) async {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(const OndraApp());
    // 跳过启动屏（700ms 后切主壳）。
    await tester.pump(const Duration(milliseconds: 900));
  }

  ShellState stateOf(WidgetTester tester) =>
      ShellScope.of(tester.element(find.byType(OndraChassis)));

  testWidgets('首屏：中栏是聊天，右栏是状态面板', (tester) async {
    await pumpShell(tester, const Size(960, 660));

    // 右栏那一槽里装的是状态面板，不是聊天。
    expect(
      find.descendant(
        of: find.byKey(OndraChassis.railSlotKey),
        matching: find.byType(OndraStatusRail),
      ),
      findsOneWidget,
    );
    expect(
      find.descendant(
        of: find.byKey(OndraChassis.railSlotKey),
        matching: find.byType(OndraAmbientRail),
      ),
      findsNothing,
    );

    // 聊天在中栏：输入框与表头都在（左栏第一项点开看到的就是它）。
    expect(find.byType(OndraAmbientRail), findsOneWidget);
    expect(find.text('想聊点什么？'), findsOneWidget);
    // 左栏第一项的名字已经叫「聊天」——点开看到的是对话，名字得对得上。
    expect(OndraRegistry.byId(OndraRegistry.chatId)?.label, '聊天');
    expect(tester.takeException(), isNull);
  }, variant: desktopFormFactor);

  testWidgets('切到记忆星图：中栏换页，右栏仍是状态面板', (tester) async {
    await pumpShell(tester, const Size(960, 660));

    stateOf(tester).activeId = 'memory';
    await tester.pump(const Duration(milliseconds: 250));

    // 中栏：记忆星图盖上来。
    expect(
      find.descendant(
        of: find.byKey(OndraChassis.railSlotKey),
        matching: find.byType(MemoryPage),
      ),
      findsNothing,
    );
    expect(find.byType(MemoryPage), findsOneWidget);

    // 右栏：一点没动。锁死的意思就是「左栏和中栏显示什么都与它无关」。
    expect(
      find.descendant(
        of: find.byKey(OndraChassis.railSlotKey),
        matching: find.byType(OndraStatusRail),
      ),
      findsOneWidget,
    );
    expect(find.text('状态面板'), findsWidgets);
    expect(tester.takeException(), isNull);
  }, variant: desktopFormFactor);

  testWidgets('中栏换页不拆聊天：没发出去的草稿还在', (tester) async {
    await pumpShell(tester, const Size(960, 660));

    await tester.enterText(find.byType(TextField).first, '这句话还没发出去');
    await tester.pump();

    stateOf(tester).activeId = 'memory';
    await tester.pump(const Duration(milliseconds: 250));
    stateOf(tester).activeId = OndraRegistry.chatId;
    await tester.pump(const Duration(milliseconds: 250));

    // 聊天是常驻底层、功能页只是盖上来，所以 EntityState 没被销毁，
    // 输入框里的字跟着回来。若哪天改成「选中项替换中栏」，这条会立刻红。
    expect(find.text('这句话还没发出去'), findsOneWidget);
    expect(tester.takeException(), isNull);
  }, variant: desktopFormFactor);

  testWidgets('右栏状态面板读的是 statusSnapshotLoader，不是写死的数', (tester) async {
    // 取数那一层从页面搬到了右栏，所以「换一个 loader，屏上数字就变」这件事
    // 必须在右栏上验一遍：搬过去忘了接线，界面会安静地显示一排破折号。
    statusSnapshotLoader = () async => const StatusSnapshot(
      facts: 12,
      raws: 34,
      links: 2,
      archived: 0,
      rawsLastDay: 3,
      sessions: 7,
      plugins: 79,
      dbBytes: 1024,
      backupCount: 4,
      backupBytes: 2048,
      sources: [],
      metrics: [MetricReading(label: '记忆', hint: '测试', value: '12 条')],
    );

    await tester.pumpWidget(
      const MaterialApp(
        home: Center(
          child: SizedBox(
            width: OndraStatusRail.width,
            height: 600,
            child: OndraStatusRail(),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // 总数四个格子都要是 loader 给的值。
    for (final value in ['12', '7', '4', '79']) {
      expect(find.text(value), findsOneWidget, reason: '缺了读数 $value');
    }
    expect(find.textContaining('12 条'), findsWidgets);
  }, variant: desktopFormFactor);

  testWidgets('右栏常驻 280 下窄版不溢出、读数一样齐', (tester) async {
    // 读数用**真实形状**的：带千分位的值、带说明的长句、六轴情绪。
    // 这条用例的第一版喂的是空读数，于是「一行塞不下名字+说明+数值」的溢出
    // 在测试里完全看不见，只有截图上的黄黑条纹才发现得了。
    statusSnapshotLoader = () async => StatusSnapshot(
      facts: 1284,
      raws: 3910,
      links: 226,
      archived: 12,
      rawsLastDay: 18,
      sessions: 37,
      plugins: 79,
      dbBytes: 8 * 1024 * 1024,
      backupCount: 6,
      backupBytes: 41 * 1024 * 1024,
      sources: const [
        StatusSource(
          label: '记忆库',
          detail: '~/.ondra/user/ondra.db',
          count: 1284,
          online: true,
        ),
        StatusSource(
          label: '对话存档',
          detail: '~/.ondra/user/sessions',
          count: 37,
          unit: '份',
          online: true,
        ),
      ],
      metrics: const [
        MetricReading(
          label: '记忆',
          hint: '226 条关联把它们连成网',
          value: '1,284 条 / 1,102 件',
          ratio: 0.62,
        ),
        MetricReading(
          label: '重复度',
          hint: '2 条在重复已经知道的说法',
          value: '7 条 / 5 件',
          ratio: 0.28,
        ),
      ],
      emotion: EmotionReading(
        label: '平静',
        pleasure: 0.5,
        arousal: 0.45,
        dominance: 0.5,
        mood: 0.476,
        energy: 56,
        tension: 0.072,
        at: DateTime(2026, 12, 2, 13, 11),
      ),
    );

    // 直接把状态栏喂成 280 宽、600 高——三栏里它常驻就是这个尺寸。
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) {
            return const Center(
              child: SizedBox(
                width: OndraStatusRail.width,
                height: 600,
                child: OndraStatusRail(),
              ),
            );
          },
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 100));

    // 表头与四块面板都在：窄版不是「少显示几块」，是同一份读数换个排法。
    expect(find.text('状态面板'), findsOneWidget);
    expect(find.text('生命体征'), findsOneWidget);
    expect(find.text('此刻情绪'), findsOneWidget);
    expect(find.text('监测源'), findsOneWidget);
    // 四个总数在 280 里排成两行两格，两格并排仍然读得出「条记忆 / 份对话」。
    expect(find.text('条记忆'), findsOneWidget);
    expect(find.text('份对话'), findsOneWidget);
    expect(find.text('份备份'), findsOneWidget);
    expect(find.text('个插件'), findsOneWidget);
    // 长数值在 280 里必须自己收（省略号），而不是把 Row 撑破。
    expect(find.textContaining('1,284 条 / 1,102 件'), findsOneWidget);
    // 情绪副标题一条说完「哪一种、什么时候」。
    expect(find.textContaining('平静 · 13:11'), findsOneWidget);
    // 溢出不抛异常：RenderFlex overflow 在这里会直接变成一条错误。
    expect(tester.takeException(), isNull);
  }, variant: desktopFormFactor);
}
