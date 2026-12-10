/// 聊天历史的落盘与重开（W01 的前置能力）。
///
/// ## 为什么单独一个文件
///
/// `ChatMessage` 活在界面层（有 `streaming`、`placeholder` 这些瞬态字段），
/// 而落盘只该记**结束了的**事实：谁说的、说了什么、什么时候。两者混在一起，
/// 迟早会有人把 `streaming: true` 写进磁盘，重开时整屏气泡永远转圈。
///
/// ## 格式
///
/// JSONL，一行一条。选它而不是整份 JSON 数组，理由只有一个：
/// **追加写不需要读回整份文件**。聊天是持续的，整份重写在几百轮之后会变成
/// 每次说话都重写 1 MB。
///
/// 代价是「写坏一行」——所以读的时候逐行解析，坏行跳过并记下条数，
/// 不让一行坏数据带走整段历史。
library;

/// 一条落盘的历史。
class ChatHistoryRecord {
  const ChatHistoryRecord({
    required this.role,
    required this.text,
    required this.at,
    this.segments,
    this.deliveryId,
    this.sessionId,
  });

  /// `user`、`assistant`、`system`，以及新对话的 `session` 分隔记录。
  final String role;

  final String text;

  /// 毫秒时间戳（本地时钟）。
  final int at;

  /// 分条回复的各段正文（W01）。整轮一条记录，段落在里面。
  ///
  /// 这样重开历史时能还原成多个气泡，而不是把三段粘成一段——
  /// 粘起来之后，用户看到的是「一句没有停顿的长话」，那不是他当时看到的。
  final List<String>? segments;
  final String? deliveryId;
  final String? sessionId;

  Map<String, Object?> toJson() => <String, Object?>{
    'role': role,
    'text': text,
    'at': at,
    if (deliveryId != null) 'deliveryId': deliveryId,
    if (sessionId != null) 'sessionId': sessionId,
    if (segments != null && segments!.isNotEmpty) 'seg': segments,
  };

  /// 解析一行。不可信的数据一律返回 `null`（调用方据此计数）。
  static ChatHistoryRecord? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final role = raw['role'];
    final text = raw['text'];
    final at = raw['at'];
    if (role is! String || role.isEmpty) return null;
    if (text is! String) return null;
    if (at is! int) return null;
    final seg = raw['seg'];
    List<String>? segments;
    if (seg is List && seg.isNotEmpty) {
      segments = <String>[
        for (final part in seg)
          if (part is String && part.isNotEmpty) part,
      ];
      if (segments.isEmpty) segments = null;
    }
    return ChatHistoryRecord(role: role, text: text, at: at, segments: segments,
        deliveryId: raw['deliveryId'] is String ? raw['deliveryId'] as String : null,
        sessionId: raw['sessionId'] is String ? raw['sessionId'] as String : null);
  }
}

/// 读回的结果：历史 + 这次读的时候丢了多少行。
///
/// `dropped` 不是内部指标：界面要能说「有 N 行历史读不出来」。
/// 悄悄丢掉的坏行会让用户以为「前几天说的话不见了」而找不到任何解释。
class ChatHistoryLoad {
  const ChatHistoryLoad({required this.records, this.dropped = 0});

  final List<ChatHistoryRecord> records;
  final int dropped;

  bool get isEmpty => records.isEmpty;
}

/// 历史存储。两个实现：落盘（桌面）与只在内存（浏览器预览）。
abstract interface class ChatHistoryStore {
  /// 读回全部历史。文件不存在返回空，不抛错。
  Future<ChatHistoryLoad> load();

  /// 追加一轮（用户那句 + 助手那几句）。写失败不抛错。
  Future<void> append(List<ChatHistoryRecord> records);

  /// 清空（「新建对话」或隐私操作）。
  Future<void> clear();
}
