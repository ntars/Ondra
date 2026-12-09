import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/chat_client.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/chat_history.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/chat_history_io.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/chat_history_stub.dart';

/// W01 的前置能力：聊天历史要能落盘、能重开。
///
/// 查证时发现手册 W01 的验收「重开历史仍有三个气泡」前提不成立——
/// `ChatClient._messages` 只在内存里，进程重启即空。这里补上那一层，
/// 并钉住三件事：
/// 1. 只记**结束了的**一轮（正在生成的不算事实）；
/// 2. 分条回答按段落还原成多个气泡，不粘成一段；
/// 3. 坏行跳过并计数，一行坏数据不许带走整段历史。
void main() {
  late Directory temp;

  setUp(() async {
    temp = await Directory.systemTemp.createTemp('ondra-chat-history');
  });

  tearDown(() async {
    if (!temp.existsSync()) return;
    // Windows 上文件句柄释放、杀软扫描都可能让删除短暂失败（errno 32）。
    // 退避重试几次，别把「恰好这一刻还被占用」当成用例失败。
    for (var attempt = 0; ; attempt++) {
      try {
        await temp.delete(recursive: true);
        return;
      } on FileSystemException {
        if (attempt >= 5) rethrow;
        await Future<void>.delayed(const Duration(milliseconds: 100));
      }
    }
  });

  JsonlChatHistoryStore storeAt(String name) =>
      JsonlChatHistoryStore(path: '${temp.path}/$name');

  group('JSONL 落盘（W01 前置）', () {
    test('追加读回，顺序不变', () async {
      final store = storeAt('a.jsonl');
      await store.append([
        const ChatHistoryRecord(role: 'user', text: '你好', at: 1),
        const ChatHistoryRecord(role: 'assistant', text: '在', at: 2),
      ]);
      final loaded = await store.load();
      expect(loaded.records.length, 2);
      expect(loaded.records.first.text, '你好');
      expect(loaded.dropped, 0);
    });

    test('文件不存在时返回空，不抛错', () async {
      final loaded = await storeAt('none.jsonl').load();
      expect(loaded.isEmpty, isTrue);
    });

    test('坏行跳过并计数（一行坏数据不带走走整段历史）', () async {
      final path = '${temp.path}/bad.jsonl';
      await File(path).writeAsString(
        '{"role":"user","text":"第一句","at":1}\n'
        '这不是 JSON\n'
        '{"role":"assistant","text":"第二句","at":2}\n',
      );
      final loaded = await JsonlChatHistoryStore(path: path).load();
      expect(loaded.records.length, 2);
      expect(loaded.dropped, 1);
    });

    test('缺字段的记录算坏行', () async {
      final path = '${temp.path}/partial.jsonl';
      await File(path).writeAsString(
        '{"role":"user","at":1}\n'
        '{"text":"没有角色","at":2}\n'
        '{"role":"user","text":"完整","at":3}\n',
      );
      final loaded = await JsonlChatHistoryStore(path: path).load();
      expect(loaded.records.length, 1);
      expect(loaded.dropped, 2);
    });

    test('段落往返不丢', () async {
      final store = storeAt('seg.jsonl');
      await store.append([
        const ChatHistoryRecord(
          role: 'assistant',
          text: '第一段\n\n第二段',
          at: 1,
          segments: ['第一段', '第二段'],
        ),
      ]);
      final loaded = await store.load();
      expect(loaded.records.single.segments, ['第一段', '第二段']);
    });

    test('清空之后读回空', () async {
      final store = storeAt('clear.jsonl');
      await store.append([const ChatHistoryRecord(role: 'user', text: 'x', at: 1)]);
      await store.clear();
      expect((await store.load()).isEmpty, isTrue);
    });

    test('超过上限时压缩，只留最近的', () async {
      final store = JsonlChatHistoryStore(
        path: '${temp.path}/cap.jsonl',
        maxRecords: 3,
      );
      for (var i = 0; i < 6; i += 1) {
        await store.append([
          ChatHistoryRecord(role: 'user', text: '第 $i 句', at: i),
        ]);
      }
      final loaded = await store.load();
      expect(loaded.records.length, 3);
      expect(loaded.records.last.text, '第 5 句');
    });

    test('单行里带换行的正文不会撕成两行', () async {
      final store = storeAt('nl.jsonl');
      await store.append([
        const ChatHistoryRecord(role: 'assistant', text: '第一行\n第二行', at: 1),
      ]);
      final raw = await File('${temp.path}/nl.jsonl').readAsString();
      expect(const LineSplitter().convert(raw).where((l) => l.trim().isNotEmpty).length, 1);
      expect((await store.load()).records.single.text, '第一行\n第二行');
    });
  });

  group('ChatClient 接历史（W01 前置）', () {
    Future<void> settle() => Future<void>.delayed(Duration.zero);

    /// 等这一轮的落盘真的完成。
    ///
    /// `ChatClient._persistTurn` 在发送路径上是 `unawaited`——磁盘慢不该卡住
    /// 一句话，这是对的。代价是测试不能靠固定次数的 `settle()` 猜时序：那是
    /// 在赌 IO 完成得够快。同一份 sha 上 main 的 gates 绿、tag 的 gates 红
    /// （852 通过 / 1 失败 / 21 跳过），就是赌输的那一次。
    /// 现在等的是 `lastPersist` 本身，不再猜。
    Future<void> settled(ChatClient client) async {
      final pending = client.lastPersist;
      if (pending != null) await pending;
    }

    test('一轮结束后落盘 user + assistant', () async {
      final store = storeAt('client.jsonl');
      final client = ChatClient(transport: _EchoTransport(), history: store);
      await client.send('你好');
      await settled(client);
      final loaded = await store.load();
      expect(loaded.records.map((r) => r.role).toList(), ['user', 'assistant']);
      expect(loaded.records.first.text, '你好');
      expect(loaded.records.last.text, '一句话');
    });

    test('重开后历史能还原（这是 W01 验收真正缺的那一环）', () async {
      final store = storeAt('restore.jsonl');
      final first = ChatClient(transport: _EchoTransport(), history: store);
      await first.send('你好');
      await settled(first);

      // 模拟进程重启：新客户端、同一份磁盘历史。
      final second = ChatClient(transport: _EchoTransport(), history: store);
      await second.restoreHistory();
      final texts = second.messages.map((m) => m.text).toList();
      expect(texts, contains('你好'));
      expect(texts, contains('一句话'));
    });

    test('分条回答重开后仍是三个气泡', () async {
      final store = storeAt('restore-seg.jsonl');
      final first = ChatClient(transport: _ThreeSegmentsTransport(), history: store);
      await first.send('你好');
      await settled(first);

      final second = ChatClient(transport: _EchoTransport(), history: store);
      await second.restoreHistory();
      final replies = second.messages.where((m) => m.role == ChatRole.assistant).toList();
      expect(replies.map((m) => m.text).toList(), ['第一句。', '第二句。', '第三句。']);
    });

    test('restoreHistory 幂等：读过就不再读，不冲掉新消息', () async {
      final store = storeAt('idem.jsonl');
      await store.append([
        const ChatHistoryRecord(role: 'user', text: '旧的', at: 1),
      ]);
      final client = ChatClient(transport: _EchoTransport(), history: store);
      await client.restoreHistory();
      await client.send('新的');
      await settled(client);
      await client.restoreHistory();
      // 第二次调用不该把「新的」那轮再插一遍，也不该把刚发的顶掉。
      expect(
        client.messages.where((m) => m.text == '旧的').length,
        1,
      );
      expect(client.messages.where((m) => m.text == '新的').length, 1);
    });

    test('失败的一轮不落盘（只记结束了的）', () async {
      final store = storeAt('fail.jsonl');
      final client = ChatClient(transport: _FailingTransport(), history: store);
      await client.send('你好');
      // 失败的一轮根本不进 `_persistTurn`，没有 future 可等；
      // 这里能等到的只有「确实没有落盘这件事」——所以断言本身就是判据。
      await settled(client);
      final loaded = await store.load();
      expect(loaded.records.where((r) => r.role == 'assistant'), isEmpty);
    });

    test('坏行数量会报出来（用户能看到「有几行读不出来」）', () async {
      final path = '${temp.path}/dropped.jsonl';
      await File(path).writeAsString(
        '{"role":"user","text":"好的","at":1}\n垃圾\n',
      );
      final client = ChatClient(
        transport: _EchoTransport(),
        history: JsonlChatHistoryStore(path: path),
      );
      await client.restoreHistory();
      expect(client.historyDropped, 1);
    });

    test('clearHistory 连磁盘一起清', () async {
      final store = storeAt('wipe.jsonl');
      final client = ChatClient(transport: _EchoTransport(), history: store);
      await client.send('你好');
      await settle();
      await settle();
      await client.clearHistory();
      expect(client.messages, isEmpty);
      expect((await store.load()).isEmpty, isTrue);
    });

    test('内存实现（浏览器）行为一致，只是关掉就没了', () async {
      final store = MemoryChatHistoryStore();
      final client = ChatClient(transport: _EchoTransport(), history: store);
      await client.send('你好');
      await settle();
      await settle();
      expect((await store.load()).records.length, 2);
    });
  });
}

class _EchoTransport implements DshTransport {
  @override
  Future<void> connect() async {}
  @override
  Stream<String> send(String text, {List<ChatAttachment> attachments = const []}) =>
      Stream<String>.fromIterable(['一句话']);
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
}

class _ThreeSegmentsTransport extends _EchoTransport implements SegmentedTransport {
  @override
  Stream<ChatChunk> sendChunked(String text, {List<ChatAttachment> attachments = const []}) =>
      Stream<ChatChunk>.fromIterable(const [
        ChatChunk(segment: 0, text: '第一句。'),
        ChatChunk(segment: 1, text: '第二句。'),
        ChatChunk(segment: 2, text: '第三句。'),
      ]);
}

class _FailingTransport extends _EchoTransport {
  @override
  Stream<String> send(String text, {List<ChatAttachment> attachments = const []}) =>
      Stream<String>.error(StateError('模型挂了'));
}
