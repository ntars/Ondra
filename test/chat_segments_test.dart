import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/chat_client.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/speech_plan.dart';

/// W01：分条回复要变成多个气泡。
///
/// 台账现象是「81 字回答被节奏插件拆成三句，打字插件约 10.6 秒内三次调用
/// `send(文字, 段序号)`；桌面聊天只收整轮正文、只建一个气泡」。
/// 也就是说内核已经把答案切成三段送过来了，窗口把它们拼回了一段。
///
/// 这里钉住窗口这一侧：新段建新气泡、同段追加、重发同段覆盖、整轮一起收尾。
/// 假传输层的公共底座：`implements DshTransport` 要求逐个实现全部成员
/// （接口不继承默认值），所以把与分条无关的那些收在一处。
abstract class _TransportBase implements DshTransport {
  @override
  Future<void> connect() async {}

  @override
  void resetSession() {}

  @override
  void stop() {}

  @override
  void dispose() {}

  @override
  Future<void> close() async {}

  @override
  String? get modelConfigError => null;

  @override
  bool get isConnected => true;

  @override
  Stream<StepUsage> get usage => const Stream.empty();

  @override
  Stream<String> send(String text, {List<ChatAttachment> attachments = const []}) =>
      throw UnimplementedError('分条测试只走 sendChunked');
}

class _SegmentedTransport extends _TransportBase implements SegmentedTransport {
  _SegmentedTransport(this.chunks);

  final List<ChatChunk> chunks;

  @override
  Stream<ChatChunk> sendChunked(String text, {List<ChatAttachment> attachments = const []}) =>
      Stream<ChatChunk>.fromIterable(chunks);
}

class _PlainTransport extends _TransportBase {
  @override
  Stream<String> send(String text, {List<ChatAttachment> attachments = const []}) =>
      Stream<String>.fromIterable(['一句', '话']);
}

Future<void> _settle() => Future<void>.delayed(Duration.zero);

void main() {
  group('分条回复建多个气泡（W01）', () {
    test('三段各建一个气泡', () async {
      final client = ChatClient(
        transport: _SegmentedTransport(const [
          ChatChunk(segment: 0, text: '第一句。'),
          ChatChunk(segment: 1, text: '第二句。'),
          ChatChunk(segment: 2, text: '第三句。'),
        ]),
      );
      await client.send('你好');
      await _settle();
      final replies = client.messages.where((m) => m.role == ChatRole.assistant).toList();
      expect(replies.length, 3);
      expect(replies.map((m) => m.text).toList(), ['第一句。', '第二句。', '第三句。']);
    });

    test('同一段的多块追加进同一个气泡', () async {
      final client = ChatClient(
        transport: _SegmentedTransport(const [
          ChatChunk(segment: 0, text: '她说'),
          ChatChunk(segment: 0, text: '了一半'),
          ChatChunk(segment: 1, text: '第二段'),
        ]),
      );
      await client.send('你好');
      await _settle();
      final replies = client.messages.where((m) => m.role == ChatRole.assistant).toList();
      expect(replies.length, 2);
      expect(replies.first.text, '她说了一半');
      expect(replies.last.text, '第二段');
    });

    test('重发同段用覆盖而不是追加', () async {
      final client = ChatClient(
        transport: _SegmentedTransport(const [
          ChatChunk(segment: 0, text: '说错了半句'),
          ChatChunk(segment: 0, text: '说对了整句', replace: true),
        ]),
      );
      await client.send('你好');
      await _settle();
      final replies = client.messages.where((m) => m.role == ChatRole.assistant).toList();
      expect(replies.length, 1);
      expect(replies.single.text, '说对了整句');
    });

    test('收尾时所有气泡都不再转圈', () async {
      final client = ChatClient(
        transport: _SegmentedTransport(const [
          ChatChunk(segment: 0, text: 'a'),
          ChatChunk(segment: 1, text: 'b'),
        ]),
      );
      await client.send('你好');
      await _settle();
      final replies = client.messages.where((m) => m.role == ChatRole.assistant);
      expect(replies.every((m) => !m.streaming), isTrue);
    });

    test('不分条的传输层仍然只有一个气泡（降级不变形）', () async {
      final client = ChatClient(transport: _PlainTransport());
      await client.send('你好');
      await _settle();
      final replies = client.messages.where((m) => m.role == ChatRole.assistant).toList();
      expect(replies.length, 1);
      expect(replies.single.text, '一句话');
    });

    test('正文全在后面段里时不算空回答', () async {
      final client = ChatClient(
        transport: _SegmentedTransport(const [
          ChatChunk(segment: 0, text: ''),
          ChatChunk(segment: 1, text: '真正的正文'),
        ]),
      );
      final outcome = await client.send('你好');
      await _settle();
      expect(outcome, SendOutcome.sent);
      expect(client.messages.where((m) => m.role == ChatRole.assistant).map((m) => m.text),
          contains('真正的正文'));
    });
  });

  group('分条与朗读互不干扰（W01 / W10）', () {
    test('三段回答只念一次', () async {
      final speaker = _CountingSpeaker();
      final client = ChatClient(
        transport: _SegmentedTransport(const [
          ChatChunk(segment: 0, text: '第一句。'),
          ChatChunk(segment: 1, text: '第二句。'),
          ChatChunk(segment: 2, text: '第三句。'),
        ]),
        speaker: speaker,
        speakReplies: true,
      );
      await client.send('你好');
      await _settle();
      await _settle();
      expect(speaker.calls.length, 1);
      // 只念前两段，且合成一次调用。
      expect(speaker.calls.single.contains('第一句'), isTrue);
      expect(speaker.calls.single.contains('第二句'), isTrue);
      expect(speaker.calls.single.contains('第三句。'), isFalse);
    });
  });
}

class _CountingSpeaker implements SpeechSink {
  final List<String> calls = <String>[];

  @override
  Future<bool> speak(String text, {String voice = '', double rate = 0.5}) async {
    calls.add(text);
    return true;
  }

  @override
  Future<void> stop() async {}
}
