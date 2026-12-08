import 'dart:async';

import 'package:flutter/services.dart';

/// 朗读计划：从一整段回答里挑出「念哪几段」。
///
/// ## 为什么不把整段回答直接念
///
/// 念完一整屏没人听，中途打断又很怪。手册 §「朗读」的口径是**只念前两段**：
/// 开场两句最能代表人设，后面多半是解释与列举。
///
/// ## 为什么按空行分段，而不是按句号
///
/// 按句号切会把「……对吧。」这种半句拆成两段，念出来中间会有一个奇怪的停顿。
/// 空行是作者亲手画的段落边界，信任它比信任标点稳。
///
/// 段内的单个换行**不算分段**（那是被宽度折断的同一段）。
List<String> planSpeech(
  String answer, {
  bool enabled = true,
  int maxParagraphs = 2,
}) {
  if (!enabled) return const <String>[];
  if (maxParagraphs <= 0) return const <String>[];
  final paragraphs = answer
      .split(RegExp(r'\n\s*\n'))
      .map((p) => p.trim())
      .where((p) => p.isNotEmpty)
      .toList(growable: false);
  if (paragraphs.isEmpty) return const <String>[];
  // 只有标点/空白的段落也念不出东西，`where` 上面已经挡掉了纯空白，
  // 这里再挡一次「念出来没人听得懂」的段落没有意义——纯标点保留，
  // 因为它至少给了语气。
  return paragraphs.take(maxParagraphs).toList(growable: false);
}

/// 把计划好的段落合成**一次** speak 的正文。
///
/// 一次而不是多次：多次调用会被平台排成队列，用户中途按停止只能停掉当前那句，
/// 后面几句照样念出来——那与「停止」的意思相反。
String joinSpeech(List<String> paragraphs) => paragraphs.join('\n');

/// 朗读去重账本。
///
/// 一条回答只该念一次。会重复的场合有三个：分条回复（同一条回答被切成多段送达）、
/// 界面刷新（重建了消息对象）、翻历史（重新渲染）。
///
/// 用「轮次键」而不是「正文哈希」：同一句话在不同轮次是两次真实的表达，
/// 用正文哈希会把第二次也吞掉。
class SpeechLedger {
  SpeechLedger({this.capacity = 64});

  /// 记多少条。超过后丢最旧的——它只是个去重窗口，不是档案。
  final int capacity;

  final List<String> _keys = <String>[];

  /// 记一次并回答「这次该不该念」。**首次为真**。
  bool claim(String key) {
    if (key.isEmpty) return false;
    if (_keys.contains(key)) return false;
    _keys.add(key);
    if (_keys.length > capacity) _keys.removeAt(0);
    return true;
  }

  /// 这次是否已经念过（只查不记）。
  bool has(String key) => _keys.contains(key);

  /// 撤销一次 claim（没念成时还回去）。
  ///
  /// 没有这一步，「开了朗读却没声音」会变成一条**不可恢复**的状态：
  /// 那一轮已经被记账，之后既不会重试，界面上也看不到任何原因。
  void forget(String key) => _keys.remove(key);

  /// 已经记了多少条（自检用）。
  int get length => _keys.length;

  /// 清空。换会话时调。
  void clear() => _keys.clear();
}

/// 朗读的去处：只要能「说一句」和「停下」。
///
/// 抽成接口是为了让聊天客户端可测：`ChatSpeaker` 持有平台通道，
/// 而通道不能跨库实现（私有成员），测试里只能塞一个假把手。
abstract interface class SpeechSink {
  Future<bool> speak(String text, {String voice, double rate});
  Future<void> stop();
}

/// 系统 TTS 的 Dart 侧把手（只用到「说一句 / 停下」）。
///
/// 与桌宠窗用同一个渠道（`ondra/speech`），但**不 import 桌宠的类**：
/// 两个插件的生命周期互不隶属，桌宠可以单独卸载。
///
/// 没有原生实现时全部降级：`speak` 返回 `false`。声音是装饰，
/// 不是功能的前置条件——朗读失败绝不能让一条已经显示出来的回答变成错误。
class ChatSpeaker implements SpeechSink {
  ChatSpeaker({MethodChannel? channel})
      : _channel = channel ?? const MethodChannel('ondra/speech');

  final MethodChannel _channel;

  /// 念一段。返回是否真的念了。
  @override
  Future<bool> speak(String text, {String voice = '', double rate = 0.5}) async {
    if (text.trim().isEmpty) return false;
    try {
      final ok = await _channel.invokeMethod<bool>('speak', <String, Object?>{
        'text': text,
        'voice': voice,
        'rate': rate,
      });
      return ok ?? false;
    } catch (_) {
      // 平台没有实现、权限被拒、引擎崩了：一律当作「没念」。
      return false;
    }
  }

  /// 叫停。
  @override
  Future<void> stop() async {
    try {
      await _channel.invokeMethod<void>('stop');
    } catch (_) {}
  }
}
