import 'chat_history.dart';

/// 浏览器预览：只存在内存里，关掉页面就没了。
///
/// 如实降级而不是假装成功：这里没有文件系统，「历史已经保存」是一句假话。
/// 界面上的表现是「重开就没有了」，与 `ondraDataRoot` 给一句「不在本机」同源。
class MemoryChatHistoryStore implements ChatHistoryStore {
  MemoryChatHistoryStore([List<ChatHistoryRecord>? seed])
    : _records = List<ChatHistoryRecord>.of(seed ?? const []);

  final List<ChatHistoryRecord> _records;

  @override
  Future<ChatHistoryLoad> load() async =>
      ChatHistoryLoad(records: List<ChatHistoryRecord>.of(_records));

  @override
  Future<void> append(List<ChatHistoryRecord> records) async {
    _records.addAll(records);
  }

  @override
  Future<void> clear() async => _records.clear();
}

/// 浏览器：只在内存。调用方拿到的是同一个接口，行为上只是「关掉就没了」。
ChatHistoryStore createChatHistoryStore() => MemoryChatHistoryStore();
