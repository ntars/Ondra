/// 历史存储的条件导出：桌面落盘，浏览器只在内存。
///
/// 与 `data_root.dart` / `profile_plugins.dart` 同一模式。界面层只 import 这个
/// 文件，就能在两端拿到同一组方法。
library;

import 'chat_history.dart';
import 'chat_history_stub.dart'
    if (dart.library.io) 'chat_history_io.dart'
    as impl;

/// 默认存储：桌面是 `<数据目录>/chat/history.jsonl`，浏览器是内存。
ChatHistoryStore defaultChatHistoryStore() => impl.createChatHistoryStore();
