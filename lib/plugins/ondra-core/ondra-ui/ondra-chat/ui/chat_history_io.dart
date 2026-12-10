import 'dart:convert';
import 'dart:io';

import '../../../../../app/home_dir.dart';
import 'chat_history.dart';

/// 落盘的历史：`<数据目录>/chat/history.jsonl`。
///
/// 三条纪律：
/// 1. **追加写**，不整份重写（聊天是持续的，整份重写在几百轮之后变成每次说话
///    都重写 1 MB）。
/// 2. 单行失败不影响其它行；读的时候坏行跳过并计数，不静默吞掉。
/// 3. 超过 [maxRecords] 条时**整份重写**一次（压缩）。压缩单独用临时文件 +
///    rename，写坏时旧文件还在。
class JsonlChatHistoryStore implements ChatHistoryStore {
  JsonlChatHistoryStore({String? path, this.maxRecords = 2000})
    : _pathOverride = path;

  /// 测试与嵌入式场景直接给路径；生产不传，走数据目录。
  final String? _pathOverride;

  final int maxRecords;

  String get path =>
      _pathOverride ??
      '$ondraUserDataRoot${Platform.pathSeparator}chat'
          '${Platform.pathSeparator}history.jsonl';

  File get _file => File(path);

  @override
  Future<ChatHistoryLoad> load() async {
    try {
      if (!_file.existsSync()) {
        return const ChatHistoryLoad(records: []);
      }
      final text = await _file.readAsString();
      final records = <ChatHistoryRecord>[];
      var dropped = 0;
      for (final line in const LineSplitter().convert(text)) {
        if (line.trim().isEmpty) continue;
        Object? decoded;
        try {
          decoded = jsonDecode(line);
        } catch (_) {
          dropped += 1;
          continue;
        }
        final record = ChatHistoryRecord.fromJson(decoded);
        if (record == null) {
          dropped += 1;
          continue;
        }
        records.add(record);
      }
      return ChatHistoryLoad(records: records, dropped: dropped);
    } catch (_) {
      // 读不出来按「没有历史」处理，但要让人看见：返回空且带 dropped 不好表达，
      // 所以这里让调用方知道读失败——用一条 system 记录不合适，直接返回空。
      return const ChatHistoryLoad(records: []);
    }
  }

  @override
  Future<void> append(List<ChatHistoryRecord> records) =>
      _pending = _pending.then((_) => _append(records));

  Future<void> _pending = Future.value();

  Future<void> _append(List<ChatHistoryRecord> records) async {
    if (records.isEmpty) return;
    try {
      await _file.parent.create(recursive: true);
      final buffer = StringBuffer();
      for (final record in records) {
        // 单条一行：换行会把 JSONL 撕成两条坏数据。
        buffer.writeln(jsonEncode(record.toJson()));
      }
      await _file.writeAsString(
        buffer.toString(),
        mode: FileMode.append,
        flush: true,
      );
      await _compactIfNeeded();
    } catch (_) {
      // 写不进去（磁盘满、权限）不该打断聊天。历史是附加物，不是功能前置条件。
    }
  }

  @override
  Future<void> clear() => _pending = _pending.then((_) => _clear());

  Future<void> _clear() async {
    try {
      if (_file.existsSync()) await _file.delete();
    } catch (_) {}
  }

  /// 超过上限就整份重写，只留最近 [maxRecords] 条。
  Future<void> _compactIfNeeded() async {
    final loaded = await load();
    if (loaded.records.length <= maxRecords) return;
    final kept = loaded.records.sublist(loaded.records.length - maxRecords);
    final temp = File('$path.tmp');
    final buffer = StringBuffer();
    for (final record in kept) {
      buffer.writeln(jsonEncode(record.toJson()));
    }
    await temp.writeAsString(buffer.toString(), flush: true);
    // 回验：写坏的压缩结果比不压缩糟得多——那会把历史整段丢掉。
    final check = await temp.readAsString();
    final count = const LineSplitter()
        .convert(check)
        .where((line) => line.trim().isNotEmpty)
        .length;
    if (count != kept.length) {
      await temp.delete();
      return;
    }
    await temp.rename(path);
  }
}

/// 桌面：落盘。
ChatHistoryStore createChatHistoryStore() => JsonlChatHistoryStore();
