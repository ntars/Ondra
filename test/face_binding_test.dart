import 'dart:math' as math;

import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-desktop-pet/ui/face_binding.dart';

/// 立绘分层的三件纯逻辑：情绪→层参数、振幅→口型、时间→眨眼。
///
/// 这三样都能做成「直接跑起来的动画」，那样就没法测了——只能截图然后肉眼看。
/// 做成纯函数之后，「愉悦时嘴角上翘」「紧张时眉毛下压」都变成本可断言的数字。
void main() {
  const binder = FigureBinder();

  Map<String, double> axes({
    double pleasure = 0.5,
    double arousal = 0.5,
    double dominance = 0.5,
    double mood = 0.5,
    double energy = 50,
    double tension = 0.5,
  }) =>
      <String, double>{
        'pleasure': pleasure,
        'arousal': arousal,
        'dominance': dominance,
        'mood': mood,
        'energy': energy,
        'tension': tension,
      };

  group('情绪 → 层参数', () {
    test('同样的输入给同样的输出（纯函数）', () {
      final a = binder.bind(axes: axes(pleasure: 0.8, tension: 0.2), breath: 0.3, blink: 0, mouth: 0.4);
      final b = binder.bind(axes: axes(pleasure: 0.8, tension: 0.2), breath: 0.3, blink: 0, mouth: 0.4);
      for (final layer in FaceLayer.values) {
        expect('${a[layer]}', '${b[layer]}', reason: '${layer.name} 两次不一致');
      }
    });

    test('六层一个不少', () {
      expect(binder.bind(axes: axes()).keys.toSet(), FaceLayer.values.toSet());
    });

    test('紧张 → 眉毛下压；放松且愉悦 → 眉毛挑高', () {
      final tense = binder.bind(axes: axes(pleasure: 0.1, tension: 0.95))[FaceLayer.brow]!;
      final relaxed = binder.bind(axes: axes(pleasure: 0.9, tension: 0.05))[FaceLayer.brow]!;
      expect(tense.dy, greaterThan(0), reason: '紧张时眉毛该往下压（dy 为正）');
      expect(relaxed.dy, lessThan(0), reason: '放松时眉毛该往上挑（dy 为负）');
    });

    test('腮红只在「愉悦且不紧张」时出现', () {
      expect(binder.bind(axes: axes(pleasure: 0.9, tension: 0.05))[FaceLayer.blush]!.opacity,
          greaterThan(0));
      expect(binder.bind(axes: axes(pleasure: 0.9, tension: 0.9))[FaceLayer.blush]!.opacity, 0,
          reason: '紧张不该有腮红');
      expect(binder.bind(axes: axes(pleasure: 0.1, tension: 0.1))[FaceLayer.blush]!.opacity, 0,
          reason: '不愉悦不该有腮红');
    });

    test('眨眼 1 → 眼层全闭；0 → 睁（arousal 高时更睁）', () {
      expect(binder.bind(axes: axes(), blink: 1)[FaceLayer.eye]!.closed, 1);
      final calm = binder.bind(axes: axes(arousal: 0.1))[FaceLayer.eye]!.closed;
      final alert = binder.bind(axes: axes(arousal: 0.9))[FaceLayer.eye]!.closed;
      expect(alert, lessThan(calm), reason: '兴奋时眼睛该比困倦时睁得大');
    });

    test('口型 open 透传且被 clamp', () {
      expect(binder.bind(axes: axes(), mouth: 0.7)[FaceLayer.mouth]!.open, 0.7);
      expect(binder.bind(axes: axes(), mouth: 3.0)[FaceLayer.mouth]!.open, 1.0);
      expect(binder.bind(axes: axes(), mouth: -1.0)[FaceLayer.mouth]!.open, 0.0);
    });

    test('嘴层的情绪位移与口型是两个量：说话时表情不丢', () {
      final happy = binder.bind(axes: axes(pleasure: 0.95, tension: 0.05), mouth: 0.6)[FaceLayer.mouth]!;
      final annoyed = binder.bind(axes: axes(pleasure: 0.05, tension: 0.95), mouth: 0.6)[FaceLayer.mouth]!;
      expect(happy.open, annoyed.open, reason: '口型一致');
      expect(happy.dy, lessThan(annoyed.dy), reason: '愉悦时嘴角上翘（dy 更小）');
    });

    test('energy 是 0–100 口径，归一化后才用', () {
      expect(FigureBinder.normEnergy(0), 0);
      expect(FigureBinder.normEnergy(50), 0.5);
      expect(FigureBinder.normEnergy(100), 1);
      expect(FigureBinder.normEnergy(300), 1, reason: '越界要夹住，不能放大到 3');
      // 呼吸幅度随 energy 走：同样相位下，能量高位移更大。
      final low = binder.bind(axes: axes(energy: 10), breath: 0.5)[FaceLayer.body]!.dy;
      final high = binder.bind(axes: axes(energy: 90), breath: 0.5)[FaceLayer.body]!.dy;
      expect(high.abs(), greaterThan(low.abs()));
    });

    test('呼吸相位 0 与 1 的位移一致（首尾接得上）', () {
      final at0 = binder.bind(axes: axes(energy: 80), breath: 0)[FaceLayer.body]!.dy;
      final at1 = binder.bind(axes: axes(energy: 80), breath: 1)[FaceLayer.body]!.dy;
      expect(at0, closeTo(at1, 1e-9));
      expect(at0, closeTo(0, 1e-9), reason: '相位 0 必须无位移，否则第一帧会跳一下');
    });

    test('未知轴名当 0，不抛（配置里多写一个键不该炸）', () {
      final poses = binder.bind(axes: <String, double>{'nonsense': 1.0});
      expect(poses.length, FaceLayer.values.length);
    });
  });

  group('振幅 → 口型', () {
    test('初始闭口', () {
      final driver = MouthDriver();
      expect(driver.level, 0);
      expect(driver.openness, 0);
    });

    test('大振幅直接到最高档，openness == 1', () {
      final driver = MouthDriver();
      expect(driver.feed(1.0), 4);
      expect(driver.openness, 1);
    });

    test('小幅抖动不换档（滞后）', () {
      final driver = MouthDriver(levels: 5, hysteresis: 0.2);
      driver.feed(0.5); // → 档 2
      final stable = driver.level;
      // 0.5 ± 0.05 换算到档位差 0.2 档，小于 hysteresis
      for (final a in [0.52, 0.48, 0.51, 0.49]) {
        driver.feed(a);
        expect(driver.level, stable, reason: '振幅 $a 不该换档');
      }
    });

    test('该闭嘴时立刻闭嘴，不走滞后', () {
      final driver = MouthDriver(levels: 5, hysteresis: 0.3);
      driver.feed(0.9);
      expect(driver.level, 4);
      expect(driver.feed(0.0), 0, reason: '说完话嘴不该还张着');
    });

    test('输入越界被 clamp', () {
      final driver = MouthDriver();
      expect(driver.feed(9.0), 4);
      expect(driver.feed(-3.0), 0);
    });

    test('gain 把偏小的振幅拉到可用范围', () {
      final quiet = MouthDriver();
      final boosted = MouthDriver(gain: 3);
      expect(quiet.feed(0.1), 0, reason: '0.1 在 5 档里够不到档 1');
      expect(boosted.feed(0.1), greaterThan(0));
    });

    test('档位少于 2 直接断言失败（构造即拒绝）', () {
      expect(() => MouthDriver(levels: 1), throwsA(isA<AssertionError>()));
    });
  });

  group('眨眼', () {
    Duration ms(int v) => Duration(milliseconds: v);

    test('间隔落在 [min, max] 内', () {
      final blink = BlinkScheduler(random: math.Random(7), minGap: ms(2000), maxGap: ms(8000));
      for (var i = 0; i < 200; i++) {
        final gap = blink.drawGap().inMilliseconds;
        expect(gap, inInclusiveRange(2000, 8000));
      }
    });

    test('同 seed 同序列（可重放）', () {
      final a = BlinkScheduler(random: math.Random(42));
      final b = BlinkScheduler(random: math.Random(42));
      for (var i = 0; i < 20; i++) {
        expect(a.drawGap(), b.drawGap());
      }
    });

    test('到点前一直是睁的', () {
      final blink = BlinkScheduler(random: math.Random(1));
      blink.schedule(Duration.zero);
      final next = blink.nextAt;
      expect(blink.tick(next - ms(1)), 0);
    });

    test('一个周期的形状：闭 → 保持 → 睁', () {
      final blink = BlinkScheduler(
        random: math.Random(1),
        closeDuration: ms(100),
        holdDuration: ms(50),
        openDuration: ms(150),
      );
      blink.schedule(Duration.zero);
      final start = blink.nextAt;
      // 闭合中段
      expect(blink.tick(start + ms(50)), closeTo(0.5, 0.01));
      // 保持
      expect(blink.tick(start + ms(120)), 1);
      // 睁开中段
      expect(blink.tick(start + ms(225)), closeTo(0.5, 0.01));
      // 结束
      expect(blink.tick(start + ms(300)), 0);
    });

    test('眨完自动排下一次，且下一次在「结束时刻 + 间隔」之后', () {
      final blink = BlinkScheduler(random: math.Random(3), minGap: ms(2000), maxGap: ms(3000));
      blink.schedule(Duration.zero);
      final first = blink.nextAt;
      blink.tick(first + ms(1000)); // 远超一个周期
      expect(blink.nextAt, greaterThan(first + ms(1000)));
    });

    test('闭合量永远在 0–1 之间', () {
      final blink = BlinkScheduler(random: math.Random(9));
      blink.schedule(Duration.zero);
      for (var t = 0; t < 6000; t += 7) {
        final v = blink.tick(ms(t));
        expect(v, inInclusiveRange(0.0, 1.0));
      }
    });

    test('第一次 tick 前没排程会自动排，不抛', () {
      final blink = BlinkScheduler(random: math.Random(5));
      expect(blink.tick(Duration.zero), 0);
      expect(blink.nextAt, greaterThan(Duration.zero));
    });
  });
}