import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-desktop-pet/ui/pet_window.dart';

/// 桌宠窗的 Dart 侧：四个命令 + 一条「层级必须恰好低一层」的判据。
///
/// 这组测试能测的部分很明确：**通道协议**（参数、返回值、异常降级）与
/// **层级判据的算法**。测不到的部分同样明确：窗口服务器到底把窗摆在哪一层——
/// 那要真机（`/tmp` 里没有 Finder 的桌面图标层）。所以判据写成
/// 「用原生报回来的两个数字算」，而不是「读一个常量然后相信它」。
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const channel = MethodChannel('ondra/pet');
  late List<MethodCall> calls;

  setUp(() {
    calls = <MethodCall>[];
  });

  void answer(Future<Object?> Function(MethodCall call) handler) {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) {
      calls.add(call);
      return handler(call);
    });
  }

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, null);
  });

  Map<String, Object?> placement({required int level, required int icons, bool visible = true}) =>
      <String, Object?>{
        'level': level,
        'desktopIconLevel': icons,
        'expectedLevel': icons - PetWindowBridge.levelGap,
        'visible': visible,
      };

  group('层级判据', () {
    test('恰好低一层 → 在图标之下', () {
      const icons = 20;
      final p = PetPlacement.fromMap(placement(level: icons - 1, icons: icons))!;
      expect(p.isExactlyBelowDesktopIcons, isTrue);
      expect(p.isBelowDesktopIcons, isTrue);
      expect(p.visible, isTrue);
    });

    test('与图标同层 → 判红（会挡住图标点击）', () {
      const icons = 20;
      final p = PetPlacement.fromMap(placement(level: icons, icons: icons))!;
      expect(p.isExactlyBelowDesktopIcons, isFalse);
      expect(p.isBelowDesktopIcons, isFalse,
          reason: '同层就是浮在图标上，桌宠吃掉的点击会落到宠物身上');
    });

    test('高于图标层 → 判红（那就是浮窗了）', () {
      const icons = 20;
      final p = PetPlacement.fromMap(placement(level: icons + 3, icons: icons))!;
      expect(p.isBelowDesktopIcons, isFalse);
    });

    test('低两层 → 在图标之下但掉进壁纸里', () {
      const icons = 20;
      final p = PetPlacement.fromMap(placement(level: icons - 2, icons: icons))!;
      expect(p.isBelowDesktopIcons, isTrue);
      expect(p.isExactlyBelowDesktopIcons, isFalse,
          reason: '低过头会掉到壁纸之下，看不见');
    });

    test('字段缺失或类型不对 → null，不猜', () {
      expect(PetPlacement.fromMap(null), isNull);
      expect(PetPlacement.fromMap(<String, Object?>{}), isNull);
      expect(PetPlacement.fromMap(<String, Object?>{'level': '20'}), isNull);
      expect(PetPlacement.fromMap(<String, Object?>{'level': 19, 'desktopIconLevel': 20}), isNull,
          reason: 'expectedLevel 缺失时不拼一个默认值');
    });
  });

  group('通道协议', () {
    test('show → 发 show，解析摆放结果', () async {
      answer((call) async {
        expect(call.method, 'show');
        expect(call.arguments, isNull);
        return placement(level: 19, icons: 20);
      });
      final result = await PetWindowBridge(channel: channel).show();
      expect(result, isNotNull);
      expect(result!.level, 19);
      expect(calls.single.method, 'show');
    });

    test('hide → 发 hide', () async {
      answer((call) async => null);
      await PetWindowBridge(channel: channel).hide();
      expect(calls.single.method, 'hide');
    });

    test('setImage → 传路径，返回原生给的布尔', () async {
      answer((call) async {
        expect(call.method, 'setImage');
        expect(call.arguments, '/tmp/pet.png');
        return true;
      });
      expect(await PetWindowBridge(channel: channel).setImage('/tmp/pet.png'), isTrue);
    });

    test('setImage → 原生说 false 时如实返回 false', () async {
      answer((call) async => false);
      expect(await PetWindowBridge(channel: channel).setImage('/tmp/missing.png'), isFalse);
    });

    test('setImage → 空路径连原生都不问', () async {
      answer((call) async => true);
      expect(await PetWindowBridge(channel: channel).setImage(''), isFalse);
      expect(calls, isEmpty);
    });

    test('没有原生实现（MissingPluginException）→ null / false，不抛', () async {
      answer((call) async => throw MissingPluginException('no impl'));
      final bridge = PetWindowBridge(channel: channel);
      expect(await bridge.show(), isNull);
      expect(await bridge.describe(), isNull);
      expect(await bridge.setImage('/tmp/pet.png'), isFalse);
      await bridge.hide(); // 不该抛
      expect(calls.length, 4);
    });

    test('原生报错（PlatformException）→ 同样降级', () async {
      answer((call) async => throw PlatformException(code: 'boom'));
      final bridge = PetWindowBridge(channel: channel);
      expect(await bridge.show(), isNull);
      expect(await bridge.setImage('/tmp/pet.png'), isFalse);
      await bridge.hide();
    });

    test('describe → 返回实际层号，供自检', () async {
      answer((call) async {
        expect(call.method, 'describe');
        return placement(level: 19, icons: 20, visible: true);
      });
      final p = await PetWindowBridge(channel: channel).describe();
      expect(p!.isExactlyBelowDesktopIcons, isTrue);
    });
  });

  group('跨语言一致性', () {
    // 这两侧各写了一份「低一层」。任何一侧改了数字，这里就要红——
    // 否则会出现「原生窗摆对了、Dart 自检说不对」这种最难查的错。
    test('Swift 侧用 desktopIconWindow − 1，Dart 侧 levelGap == 1', () {
      final swift = File('macos/Runner/PetWindow.swift');
      expect(swift.existsSync(), isTrue, reason: '找不到 PetWindow.swift，路径改了要同步改这条测试');
      final source = swift.readAsStringSync();
      expect(source.contains('CGWindowLevelForKey(.desktopIconWindow)'), isTrue,
          reason: 'Swift 侧必须按图标层算，不能写死魔数');
      expect(RegExp(r'Int\(icons\)\s*-\s*1\b').hasMatch(source), isTrue,
          reason: 'Swift 侧必须严格低一层');
      expect(PetWindowBridge.levelGap, 1);
    });

    test('桌宠窗设了不吃点击、不抢 key、不随 Exposé 移动', () {
      final source = File('macos/Runner/PetWindow.swift').readAsStringSync();
      for (final needle in [
        'ignoresMouseEvents = true',
        'override var canBecomeKey: Bool { false }',
        'override var canBecomeMain: Bool { false }',
        '.canJoinAllSpaces',
        '.stationary',
        '.ignoresCycle',
      ]) {
        expect(source.contains(needle), isTrue, reason: '缺少 $needle：桌宠会变成一块点不到的浮窗');
      }
    });
  });
}