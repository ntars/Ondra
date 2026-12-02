import 'dart:async';

import 'package:flutter/services.dart';

/// 一次语音事件（来自 `ondra/speech` 的 `onSpeech`）。
///
/// 四种：`start` / `range` / `finish` / `cancel`。
/// `range` 是**口型时钟**——它说「马上要念这个词」，[MouthPulse] 据此张嘴。
class SpeechEvent {
  const SpeechEvent({required this.type, this.text = '', this.location = 0, this.length = 0});

  final String type;

  /// `start`/`finish`/`cancel` 时是整句；`range` 时是这一小段（一个词）。
  final String text;

  /// `range` 时该词在整句里的 UTF-16 起点。
  final int location;

  /// `range` 时该词的 UTF-16 长度。
  final int length;

  bool get isStart => type == 'start';
  bool get isRange => type == 'range';
  bool get isFinish => type == 'finish';
  bool get isCancel => type == 'cancel';

  /// 说得「结束」了（正常念完或被叫停）——两种都要收口型。
  bool get isEnd => isFinish || isCancel;

  static SpeechEvent? fromMap(Object? raw) {
    if (raw is! Map) return null;
    final type = raw['event'];
    if (type is! String || type.isEmpty) return null;
    return SpeechEvent(
      type: type,
      text: raw['text'] is String ? raw['text'] as String : '',
      location: raw['location'] is int ? raw['location'] as int : 0,
      length: raw['length'] is int ? raw['length'] as int : 0,
    );
  }

  @override
  String toString() => 'SpeechEvent($type, "$text", @$location+$length)';
}

/// 系统 TTS 的 Dart 侧把手。
///
/// 没有原生实现时所有方法降级（`speak` 返回 `false`、`stop` 什么都不做），
/// 原因与桌宠窗相同：声音是装饰，不是功能的前置条件。
class SpeechBridge {
  SpeechBridge({MethodChannel? channel}) : _channel = channel ?? const MethodChannel('ondra/speech') {
    _channel.setMethodCallHandler((call) async {
      if (call.method != 'onSpeech') return null;
      final event = SpeechEvent.fromMap(call.arguments);
      if (event != null) _events.add(event);
      return null;
    });
  }

  final MethodChannel _channel;
  final StreamController<SpeechEvent> _events = StreamController<SpeechEvent>.broadcast();

  /// 语音事件流（广播）。口型与「说完了」的收尾都从这里来。
  Stream<SpeechEvent> get events => _events.stream;

  /// 念一段话。
  ///
  /// @param voice 语音标识（`voices()` 里的 `id`）。空 = 按文本语言自动挑。
  /// @param rate 0.1–1.0 的抽象速率（系统口径，不是字/秒）。
  /// @returns 是否真的开始念；空文本或没有原生侧时 `false`。
  Future<bool> speak(String text, {String voice = '', double rate = 0.5}) async {
    if (text.trim().isEmpty) return false;
    try {
      final ok = await _channel.invokeMethod<bool>('speak', <String, Object?>{
        'text': text,
        'voice': voice,
        'rate': rate,
      });
      return ok ?? false;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    }
  }

  /// 叫停。已经在念的时候才有意义，所以返回「是否真的打断了什么」。
  Future<bool> stop() async {
    try {
      return await _channel.invokeMethod<bool>('stop') ?? false;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    }
  }

  /// 可用语音列表。
  Future<List<SpeechVoice>> voices() async {
    try {
      final raw = await _channel.invokeMethod<List<Object?>>('voices');
      if (raw == null) return const [];
      return raw
          .map((e) => SpeechVoice.fromMap(e))
          .whereType<SpeechVoice>()
          .toList(growable: false);
    } on MissingPluginException {
      return const [];
    } on PlatformException {
      return const [];
    }
  }

  Future<bool> isSpeaking() async {
    try {
      return await _channel.invokeMethod<bool>('isSpeaking') ?? false;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    }
  }

  Future<void> dispose() => _events.close();
}

/// 系统里的一支语音。
class SpeechVoice {
  const SpeechVoice({required this.id, required this.name, required this.language});

  final String id;
  final String name;

  /// BCP-47，例如 `zh-CN`。
  final String language;

  static SpeechVoice? fromMap(Object? raw) {
    if (raw is! Map) return null;
    final id = raw['id'];
    final name = raw['name'];
    final language = raw['language'];
    if (id is! String || name is! String || language is! String) return null;
    return SpeechVoice(id: id, name: name, language: language);
  }

  @override
  String toString() => '$name ($language)';
}

/// 口型脉冲：把「即将念某个词」变成一段张口曲线。
///
/// ## 为什么是脉冲而不是跟波形
///
/// 系统 TTS 不给音频缓冲（见 `SpeechBridge.swift` 的注释），所以拿不到振幅。
/// 但 `range` 事件给了「词的起点」，这足以让嘴在说话时动起来：
/// 每次 range 开一个脉冲，[attack] 内张开到 1，然后 [decay] 内线性收回 0。
///
/// 观感上这已经比「一直张嘴」真实得多，代价是**音节内部的起伏没有**。
/// 要真波形得换成能拿到 PCM 的合成器，那是另一个量级的依赖。
///
/// 纯逻辑：时间由调用方喂（`tick(Duration)`），所以可测、可回放。
class MouthPulse {
  MouthPulse({
    this.attack = const Duration(milliseconds: 40),
    this.decay = const Duration(milliseconds: 160),
    this.maxOpen = 0.9,
  });

  final Duration attack;
  final Duration decay;

  /// 脉冲峰值。不到 1 是刻意的：满张的嘴在立绘上很夸张。
  final double maxOpen;

  Duration? _startedAt;

  /// 当前是否有脉冲在跑。
  bool get isOpen => _startedAt != null;

  /// 一个 range 事件 → 一次张口。
  ///
  /// 连续两个词隔得很近时**重新起脉冲**而不是叠加：叠加会让嘴越张越大。
  void trigger(Duration now) => _startedAt = now;

  /// 说完 / 被叫停 → 立刻收口型。
  void release() => _startedAt = null;

  /// 当前张口量 0–1。
  double tick(Duration now) {
    final started = _startedAt;
    if (started == null) return 0;
    final elapsed = now - started;
    if (elapsed.isNegative) return 0;
    final attackUs = attack.inMicroseconds;
    final decayUs = decay.inMicroseconds;
    if (elapsed.inMicroseconds < attackUs) {
      return attackUs == 0 ? maxOpen : maxOpen * elapsed.inMicroseconds / attackUs;
    }
    final after = elapsed.inMicroseconds - attackUs;
    if (after >= decayUs) {
      _startedAt = null;
      return 0;
    }
    final remaining = decayUs == 0 ? 0.0 : 1 - after / decayUs;
    return maxOpen * remaining;
  }
}