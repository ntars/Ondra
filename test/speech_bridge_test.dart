import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-desktop-pet/ui/speech_bridge.dart';

/// 系统 TTS 桥：协议 + 降级 + 口型脉冲。
///
/// 测不到的是「系统真的念出来了吗」——那需要音频设备与真实语音包，属真机部分。
/// 能测并且必须测的是：**没有原生侧时会不会崩**（这是 TTS 桥最常见的翻车点），
/// 以及**口型脉冲的形状**。
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const channel = MethodChannel('ondra/speech');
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

  /// 模拟原生侧往上抛事件。
  Future<void> pushEvent(Object? payload) async {
    await TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .handlePlatformMessage(
      channel.name,
      channel.codec.encodeMethodCall(MethodCall('onSpeech', payload)),
      (_) {},
    );
  }

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, null);
  });

  group('协议', () {
    test('speak 传 text/voice/rate', () async {
      answer((call) async {
        expect(call.method, 'speak');
        final args = call.arguments as Map;
        expect(args['text'], '你好');
        expect(args['voice'], 'com.apple.voice.compact.zh-CN.Tingting');
        expect(args['rate'], 0.45);
        return true;
      });
      final ok = await SpeechBridge(channel: channel).speak(
        '你好',
        voice: 'com.apple.voice.compact.zh-CN.Tingting',
        rate: 0.45,
      );
      expect(ok, isTrue);
    });

    test('空文本连原生都不问', () async {
      answer((call) async => true);
      expect(await SpeechBridge(channel: channel).speak('   '), isFalse);
      expect(calls, isEmpty);
    });

    test('voices 解析成对象，坏条目被丢掉', () async {
      answer((call) async => <Object?>[
            {'id': 'a', 'name': 'Tingting', 'language': 'zh-CN'},
            {'id': 'b'}, // 缺字段
            null,
          ]);
      final voices = await SpeechBridge(channel: channel).voices();
      expect(voices.length, 1);
      expect(voices.single.name, 'Tingting');
      expect(voices.single.language, 'zh-CN');
    });

    test('stop 如实返回原生说的布尔', () async {
      answer((call) async => true);
      expect(await SpeechBridge(channel: channel).stop(), isTrue);
    });
  });

  group('降级（没有原生侧）', () {
    test('speak/stop/voices/isSpeaking 都不抛', () async {
      answer((call) async => throw MissingPluginException('no impl'));
      final bridge = SpeechBridge(channel: channel);
      expect(await bridge.speak('你好'), isFalse);
      expect(await bridge.stop(), isFalse);
      expect(await bridge.voices(), isEmpty);
      expect(await bridge.isSpeaking(), isFalse);
    });

    test('PlatformException 同样降级', () async {
      answer((call) async => throw PlatformException(code: 'nope'));
      final bridge = SpeechBridge(channel: channel);
      expect(await bridge.speak('你好'), isFalse);
      expect(await bridge.stop(), isFalse);
    });
  });

  group('事件流', () {
    test('四种事件都能解析', () async {
      final bridge = SpeechBridge(channel: channel);
      final seen = <SpeechEvent>[];
      final sub = bridge.events.listen(seen.add);
      await pushEvent({'event': 'start', 'text': '你好世界'});
      await pushEvent({'event': 'range', 'text': '你好', 'location': 0, 'length': 2});
      await pushEvent({'event': 'finish', 'text': '你好世界'});
      await pushEvent({'event': 'cancel', 'text': '你好世界'});
      await Future<void>.delayed(Duration.zero);
      expect(seen.map((e) => e.type).toList(), ['start', 'range', 'finish', 'cancel']);
      expect(seen[1].length, 2);
      expect(seen[2].isEnd, isTrue);
      expect(seen[3].isEnd, isTrue);
      await sub.cancel();
      await bridge.dispose();
    });

    test('坏事件被丢掉，不进流', () async {
      final bridge = SpeechBridge(channel: channel);
      final seen = <SpeechEvent>[];
      final sub = bridge.events.listen(seen.add);
      await pushEvent(null);
      await pushEvent(<String, Object?>{'event': ''});
      await pushEvent('garbage');
      await pushEvent(<String, Object?>{'event': 'range', 'location': 'x'});
      await Future<void>.delayed(Duration.zero);
      expect(seen.length, 1, reason: '最后一条 event 名合法（range），只是 location 类型不对，仍可用');
      await sub.cancel();
      await bridge.dispose();
    });
  });

  group('口型脉冲', () {
    Duration ms(int v) => Duration(milliseconds: v);

    test('没触发时恒为 0', () {
      final pulse = MouthPulse();
      expect(pulse.tick(Duration.zero), 0);
      expect(pulse.isOpen, isFalse);
    });

    test('形状：张开 → 峰值 → 收回 → 归零', () {
      final pulse = MouthPulse(attack: ms(40), decay: ms(160), maxOpen: 0.9);
      pulse.trigger(Duration.zero);
      expect(pulse.tick(ms(0)), 0, reason: '起点还没张嘴');
      expect(pulse.tick(ms(20)), closeTo(0.45, 0.01));
      expect(pulse.tick(ms(40)), closeTo(0.9, 1e-9), reason: 'attack 结束到达峰值');
      expect(pulse.tick(ms(120)), closeTo(0.45, 0.02));
      expect(pulse.tick(ms(200)), 0);
      expect(pulse.isOpen, isFalse, reason: '收完自动复位');
    });

    test('峰值不到 1（满张的嘴太夸张）', () {
      final pulse = MouthPulse();
      pulse.trigger(Duration.zero);
      expect(pulse.tick(pulse.attack), lessThan(1.0));
    });

    test('连续两个词：重新起脉冲，不叠加', () {
      final pulse = MouthPulse(attack: ms(40), decay: ms(160), maxOpen: 0.9);
      pulse.trigger(Duration.zero);
      pulse.tick(ms(40));
      pulse.trigger(ms(50));
      final v = pulse.tick(ms(70));
      expect(v, lessThanOrEqualTo(0.9), reason: '叠加会越张越大');
    });

    test('release 立刻收口型（叫停时不该还张着嘴）', () {
      final pulse = MouthPulse();
      pulse.trigger(Duration.zero);
      pulse.tick(Duration.zero);
      pulse.release();
      expect(pulse.tick(const Duration(milliseconds: 10)), 0);
      expect(pulse.isOpen, isFalse);
    });

    test('整段话说完：finish 之后口型回到 0', () {
      final pulse = MouthPulse(attack: ms(40), decay: ms(160));
      // 三个词依次触发
      for (var i = 0; i < 3; i++) {
        pulse.trigger(ms(i * 100));
        pulse.tick(ms(i * 100 + 40));
      }
      pulse.release();
      expect(pulse.tick(ms(1000)), 0);
    });

    test('时间倒退（时钟被重置）不产生负值', () {
      final pulse = MouthPulse();
      pulse.trigger(ms(500));
      expect(pulse.tick(ms(100)), 0);
      expect(pulse.tick(ms(520)), greaterThanOrEqualTo(0));
    });
  });
}