import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'face_binding.dart';
import 'mobile_bridge.dart';
import 'pet_figure_view.dart';
import 'speech_bridge.dart';

/// 离线桌宠：**没有内核、没有模型、没有网络时也能站着、眨眼、说话**。
///
/// ## 为什么这是个独立的组装体
///
/// 三件逻辑（[FigureBinder] / [BlinkScheduler] / [MouthPulse]）各自都是纯函数，
/// 但「谁在什么时候调用它们」不属于它们中任何一个。把触发逻辑塞进其中任意一个，
/// 那个类就得偷偷读时钟——立刻不可测。所以单独一层 [OfflinePet]：
/// **时间只从外面进**（`frame(now:)`），抽成纯装配。
///
/// ## 离线时「说话」靠什么
///
/// 系统 TTS（[SpeechBridge]）。手机上没有内核就没有 LLM，但「说一句固定的话」
/// 不需要模型：问候、报时、「内核没连上」都能出声。所以离线态不是哑的。
///
/// 桌宠在手机上不需要独立窗口（手机是整屏 app），直接把 [view] 铺在桌面上即可。
class OfflinePet {
  OfflinePet({
    FigureBinder binder = const FigureBinder(),
    BlinkScheduler? blink,
    MouthPulse? pulse,
    SpeechBridge? speech,
    OfflineDecider? decider,
  })  :
        // 参数名与字段名不同（binder → _binder）是刻意的：调用方传的是「一项能力」，
        // 字段名带下划线表示不公开。写成 `this._binder` 会把参数名变成 `_binder`。
        // ignore: prefer_initializing_formals
        _binder = binder,
        _blink = blink ?? BlinkScheduler(),
        _pulse = pulse ?? MouthPulse(),
        // ignore: prefer_initializing_formals
        _speech = speech,
        decider = decider ?? OfflineDecider();

  final FigureBinder _binder;
  final BlinkScheduler _blink;
  final MouthPulse _pulse;
  final SpeechBridge? _speech;

  /// 在线 / 离线判定（手机桥的心跳）。
  final OfflineDecider decider;

  StreamSubscription<SpeechEvent>? _sub;

  /// 最近一次 `frame` 的时间。语音事件在回调里到达，需要用「当前时刻」起脉冲——
  /// 由渲染循环提供，而不是在回调里自己读时钟（那样测试就没法重放）。
  Duration _now = Duration.zero;

  bool _disposed = false;

  /// 订阅语音事件：`range` → 张嘴，`end` → 收口型。
  ///
  /// 只订阅一次。重复调用是幂等的——桌宠生命周期里 `frame` 会被调用几千次，
  /// 任何「每帧订阅一次」的写法都会让事件流爆掉。
  void attach() {
    if (_sub != null || _speech == null || _disposed) return;
    _sub = _speech.events.listen((event) {
      if (event.isRange) {
        _pulse.trigger(_now);
      } else if (event.isEnd) {
        _pulse.release();
      }
    });
  }

  /// 说一句。离线可用（走系统 TTS）。
  Future<bool> say(String text, {String voice = '', double rate = 0.5}) async {
    final speech = _speech;
    if (speech == null) return false;
    attach();
    final ok = await speech.speak(text, voice: voice, rate: rate);
    if (!ok) _pulse.release();
    return ok;
  }

  void stopSpeaking() {
    _speech?.stop();
    _pulse.release();
  }

  /// 算这一帧的六层姿态。
  ///
  /// @param now 渲染循环的时间轴（单调递增）。
  /// @param axes 情绪六轴；离线时可以是固定值（没有内核就没有情绪变化）。
  /// @param breath 呼吸相位 0–1，由调用方按时间给。
  Map<FaceLayer, LayerPose> frame({
    required Duration now,
    required Map<String, double> axes,
    double breath = 0,
  }) {
    _now = now;
    // 首次出帧顺手订阅：调用方忘了 attach 时，口型会静默失效——
    // 那种「有声音、嘴不动」的 bug 查起来最费时间（我自己写过一次）。
    attach();
    return _binder.bind(
      axes: axes,
      breath: breath,
      blink: _blink.tick(now),
      mouth: _pulse.tick(now),
    );
  }

  /// 现成的渲染体。分层图还没齐时用 `placeholderColor` 占位。
  Widget view({
    required Map<FaceLayer, LayerPose> poses,
    required Map<FaceLayer, String> assets,
    Size size = const Size(220, 320),
    Color? placeholderColor,
  }) =>
      PetFigureView(
        poses: poses,
        assets: assets,
        size: size,
        placeholderColor: placeholderColor,
      );

  /// 离线时用的一组「平」的轴：不假装有情绪。
  ///
  /// 这是刻意的：没有内核就没有情绪真源，编一组数字去驱动表情，
  /// 看起来「活着」是假的。平轴意味着「平静地站着」。
  static const Map<String, double> neutralAxes = <String, double>{
    'pleasure': 0.5,
    'arousal': 0.4,
    'dominance': 0.5,
    'mood': 0.5,
    'energy': 40,
    'tension': 0.2,
  };

  Future<void> dispose() async {
    _disposed = true;
    await _sub?.cancel();
    _sub = null;
    await _speech?.dispose();
  }
}