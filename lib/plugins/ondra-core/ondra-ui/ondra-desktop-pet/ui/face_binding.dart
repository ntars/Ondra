import 'dart:math' as math;

/// 立绘的「层」：一张立绘切成若干净图，每层一个槽位。
///
/// 顺序就是 z 序（先画的在下面）。这不是 Live2D：没有网格形变、没有骨骼，
/// 只有「哪一层、偏移多少、透明度多少」。成本差两个量级，而桌宠要的效果
/// （眨眼、说话、皱眉、歪头）全在这几层里。
enum FaceLayer {
  /// 身体 / 衣服：几乎不动，只在呼吸时轻微缩放。
  body,

  /// 头：歪头的旋转作用在这一层。
  head,

  /// 眉毛：情绪最直接的表达（皱眉 / 挑高）。
  brow,

  /// 眼睛：眨眼与「看向哪」。
  eye,

  /// 嘴：口型的唯一载体。
  mouth,

  /// 腮红 / 高光：情绪浓时的点缀，透明度渐变。
  blush,
}

/// 一层的静态描述：路径 + 基准位移（分层图导出时对齐用）。
class LayerSpec {
  const LayerSpec({required this.layer, required this.asset, this.dx = 0, this.dy = 0});

  final FaceLayer layer;
  final String asset;

  /// 基准位移（逻辑像素）。分层导出时各层在原图上的偏移，渲染时先加上它。
  final double dx;
  final double dy;
}

/// 一层的**运行时**姿态：在 [LayerSpec] 的基准位移之上再叠表情驱动的量。
class LayerPose {
  const LayerPose({
    required this.layer,
    this.dx = 0,
    this.dy = 0,
    this.rotation = 0,
    this.scale = 1,
    this.opacity = 1,
    /// 嘴层的张口量（0 闭 1 全开）。其它层恒为 0。
    this.open = 0,
    /// 眼层的闭合量（0 睁 1 闭）。其它层恒为 0。
    this.closed = 0,
  });

  final FaceLayer layer;
  final double dx;
  final double dy;

  /// 弧度。只有头层用。
  final double rotation;
  final double scale;
  final double opacity;
  final double open;
  final double closed;

  LayerPose copyWith({double? dx, double? dy, double? rotation, double? scale, double? opacity,
      double? open, double? closed}) =>
      LayerPose(
        layer: layer,
        dx: dx ?? this.dx,
        dy: dy ?? this.dy,
        rotation: rotation ?? this.rotation,
        scale: scale ?? this.scale,
        opacity: opacity ?? this.opacity,
        open: open ?? this.open,
        closed: closed ?? this.closed,
      );

  @override
  String toString() => 'LayerPose(${layer.name}, dx=$dx, dy=$dy, rot=$rotation, '
      'scale=$scale, op=$opacity, open=$open, closed=$closed)';
}

/// 情绪六轴 → 层参数。
///
/// ## 为什么是一次纯函数映射，不是一套动画系统
///
/// 桌宠每帧要的是「这些层在这个瞬间长什么样」。做成纯函数有三个好处：
/// 可测（同样的输入必须给同样的输出）、可回放（录下轴值就能重演表情）、
/// 不会自己跑（没有 Ticker 就不会悄悄漂移）。
///
/// ## 轴的口径来自 `ondra-emotion-core`
///
/// `pleasure / arousal / dominance / mood / tension` 是 0–1，
/// `energy` 是 0–100（手册口径，不是笔误）。这里只做「读轴 → 算层参数」，
/// 不发明新的情绪模型——否则会出现两套情绪真源。
class FigureBinder {
  const FigureBinder();

  /// 归一化后的 energy（0–1）。输入口径是 0–100。
  static double normEnergy(double energy) => (energy / 100).clamp(0.0, 1.0);

  /// 一次算完全部层。
  ///
  /// @param axes 六轴原始值（key 与 `emotion-core` 的 `AXES` 同名）。
  /// @param breath 呼吸相位 0–1（由调用方按时间给，便于测试时定死）。
  /// @param blink 眨眼闭合量 0–1（由 [BlinkScheduler] 给）。
  /// @param mouth 张口量 0–1（由 [MouthDriver] 给）。
  Map<FaceLayer, LayerPose> bind({
    required Map<String, double> axes,
    double breath = 0,
    double blink = 0,
    double mouth = 0,
  }) {
    double axis(String name) => (axes[name] ?? 0).clamp(0.0, 1.0);

    final pleasure = axis('pleasure');
    final arousal = axis('arousal');
    final dominance = axis('dominance');
    final tension = axis('tension');
    final energy = normEnergy(axes['energy'] ?? 0);

    // 呼吸：一个完整周期的正弦，幅度随 energy 走（困了就几乎不呼吸）。
    // 0.5 - 0.5cos 让相位 0 时位移为 0，出图第一帧不会「跳一下」。
    final breathPhase = 0.5 - 0.5 * math.cos(2 * math.pi * breath.clamp(0.0, 1.0));
    final breathAmp = 1.5 + 2.0 * energy;

    // 眉毛：紧张/低愉悦 → 皱（dy 下压 + 向中间靠）。愉悦且放松 → 挑高。
    final browDrop = (tension * 0.8 + (1 - pleasure) * 0.6 - 0.3).clamp(-1.0, 1.0);

    // 眼睛：眨眼是主线；arousal 高时睁得更大（但不会超过物理上限）。
    final eyeOpen = (1 - blink.clamp(0.0, 1.0)) * (0.85 + 0.15 * arousal);

    // 头：愉悦 → 轻微歪头；dominance 高 → 抬一点。
    final headTilt = (pleasure - 0.5) * 0.12 + (arousal - 0.5) * 0.04;

    // 腮红：只在「愉悦且不紧张」时出现，且是渐变不是开关。
    final blush = (pleasure * (1 - tension) - 0.35).clamp(0.0, 1.0);

    return <FaceLayer, LayerPose>{
      FaceLayer.body: LayerPose(
        layer: FaceLayer.body,
        dy: -breathPhase * breathAmp,
        scale: 1 + breathPhase * 0.004,
      ),
      FaceLayer.head: LayerPose(
        layer: FaceLayer.head,
        dy: -breathPhase * breathAmp * 0.6,
        rotation: headTilt,
      ),
      FaceLayer.brow: LayerPose(
        layer: FaceLayer.brow,
        dy: browDrop * 2.5,
        dx: -browDrop * 1.5,
        opacity: 1,
      ),
      FaceLayer.eye: LayerPose(
        layer: FaceLayer.eye,
        closed: 1 - eyeOpen.clamp(0.0, 1.0),
        dx: (1 - dominance) * 1.2,
      ),
      FaceLayer.mouth: LayerPose(
        layer: FaceLayer.mouth,
        open: mouth.clamp(0.0, 1.0),
        // 嘴角：愉悦上翘、紧张下压。这是「表情」与「口型」唯一的交叠处，
        // 所以分成两个量：open 管说话，dy 管情绪。
        dy: ((tension - pleasure) * 2.0).clamp(-2.0, 2.0),
      ),
      FaceLayer.blush: LayerPose(
        layer: FaceLayer.blush,
        opacity: blush,
      ),
    };
  }
}

/// 音频振幅 → 口型档位。
///
/// ## 为什么不是「振幅直接当张口量」
///
/// 直接映射会抖：语音的振幅帧间跳变很大，嘴会像通电一样颤。
/// 这里做两件事：**量化到档位**（像 GIF 的口型表）与**滞后**（小幅变化不换档）。
///
/// 档位数与滞后阈值都是显式参数，不藏在代码里——`T-P4-03` 接 TTS 时
/// 要按真实音频调它们。
class MouthDriver {
  MouthDriver({
    this.levels = 5,
    this.hysteresis = 0.08,
    this.gain = 1.0,
  }) : assert(levels >= 2, '档位少于 2 就没有「口型」可言');

  /// 档位数（含闭口档 0）。
  final int levels;

  /// 换档所需的振幅差。小于它就留在当前档。
  final double hysteresis;

  /// 前置增益：麦克风/播放音量普遍偏小，先用它拉到可用范围。
  final double gain;

  int _level = 0;

  /// 当前档位（0 = 闭口，`levels - 1` = 最大）。
  int get level => _level;

  /// 当前张口量 0–1（= 档位 / 最大档），渲染直接用它。
  double get openness => _level / (levels - 1);

  /// 喂一帧振幅（0–1，超出会被 clamp）。
  ///
  /// @returns 换档后的档位（没换档就返回当前档，便于调用方判断要不要重绘）。
  int feed(double amplitude) {
    final a = (amplitude * gain).clamp(0.0, 1.0);
    final target = (a * (levels - 1)).round().clamp(0, levels - 1);
    // 滞后：只有明显变化才换档。目标是 0（该闭嘴）时不设门槛，
    // 否则会「说完话嘴还张着」。
    if (target == 0 || (_level - target).abs() / (levels - 1) >= hysteresis) {
      _level = target;
    }
    return _level;
  }

  void reset() => _level = 0;
}

/// 眨眼：随机间隔 + 一段固定形状的闭合曲线。
///
/// ## 为什么不是「每 X 秒眨一次」
///
/// 等间隔眨眼一眼就是机器（人眼的间隔在 2–8 秒之间抖，偶尔连眨两下）。
/// 但也不能真随机到「1 秒眨 5 次」——所以间隔是区间内的均匀分布，
/// 且两次之间有硬下限。
///
/// 随机源与时钟都可注入：测试要能重放同一串间隔。
class BlinkScheduler {
  BlinkScheduler({
    math.Random? random,
    this.minGap = const Duration(seconds: 2),
    this.maxGap = const Duration(seconds: 8),
    this.closeDuration = const Duration(milliseconds: 90),
    this.holdDuration = const Duration(milliseconds: 40),
    this.openDuration = const Duration(milliseconds: 120),
  })  : assert(maxGap > minGap),
        _random = random ?? math.Random();

  /// 眨眼全过程：闭合 + 保持 + 睁开。
  static const Duration totalDuration =
      Duration(milliseconds: 90 + 40 + 120);

  final math.Random _random;
  final Duration minGap;
  final Duration maxGap;
  final Duration closeDuration;
  final Duration holdDuration;
  final Duration openDuration;

  Duration? _nextAt;
  Duration _startedAt = Duration.zero;

  /// 下一次该眨的时刻（相对调用方的时间轴）。
  Duration get nextAt => _nextAt ?? Duration.zero;

  /// 抽一次间隔。区间两端都取得到。
  Duration drawGap() {
    final span = maxGap.inMilliseconds - minGap.inMilliseconds;
    final extra = span <= 0 ? 0 : _random.nextInt(span + 1);
    return Duration(milliseconds: minGap.inMilliseconds + extra);
  }

  /// 安排第一次（或重新安排）眨眼。
  void schedule(Duration now) {
    _nextAt = now + drawGap();
  }

  /// 推进到 [now]，返回这一帧的闭合量 0–1（0 = 睁着）。
  ///
  /// 到点后自动排下一次，调用方不用管状态机。
  double tick(Duration now) {
    final next = _nextAt;
    if (next == null) {
      schedule(now);
      return 0;
    }
    if (now < next) return 0;

    final elapsed = now - next;
    final total = closeDuration + holdDuration + openDuration;
    if (elapsed >= total) {
      schedule(now);
      return 0;
    }
    _startedAt = next;
    if (elapsed < closeDuration) {
      // 闭合：0 → 1
      return elapsed.inMicroseconds / closeDuration.inMicroseconds;
    }
    if (elapsed < closeDuration + holdDuration) {
      return 1;
    }
    // 睁开：1 → 0
    final opening = elapsed - closeDuration - holdDuration;
    return 1 - opening.inMicroseconds / openDuration.inMicroseconds;
  }

  /// 上一次眨眼的起始时刻（诊断用）。
  Duration get lastBlinkStart => _startedAt;
}