import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-desktop-pet/ui/face_binding.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-desktop-pet/ui/pet_figure_view.dart';

/// 分层渲染：画几层、按什么顺序、闭眼/张口时怎么裁。
///
/// 图片资源本身不进测试（这里没有立绘 PNG，也不该为了测试造一堆假图）：
/// 用 `placeholderColor` 让每层画一个色块，测的是**层的装配逻辑**。
/// 「画出来像不像」是 `T-P4-02` 的真机部分，见审计 §4。
void main() {
  const binder = FigureBinder();

  Map<String, double> axes({double pleasure = 0.5, double tension = 0.5}) =>
      <String, double>{
        'pleasure': pleasure,
        'arousal': 0.5,
        'dominance': 0.5,
        'mood': 0.5,
        'energy': 50,
        'tension': tension,
      };

  testWidgets('六层姿态全给 → 画六个层', (tester) async {
    final poses = binder.bind(axes: axes());
    await tester.pumpWidget(
      MaterialApp(
        home: PetFigureView(poses: poses, assets: const {}, placeholderColor: Colors.blue),
      ),
    );
    expect(find.byType(Opacity), findsNWidgets(FaceLayer.values.length));
  });

  testWidgets('只有部分层有资源 → 只画那几层，不缺整只', (tester) async {
    final poses = binder.bind(axes: axes());
    await tester.pumpWidget(
      MaterialApp(
        home: PetFigureView(
          poses: poses,
          assets: const <FaceLayer, String>{FaceLayer.body: 'assets/pet/body.png'},
        ),
      ),
    );
    expect(find.byType(Opacity), findsOneWidget);
  });

  testWidgets('既没资源也没占位色 → 空画布，不抛', (tester) async {
    final poses = binder.bind(axes: axes());
    await tester.pumpWidget(
      MaterialApp(home: PetFigureView(poses: poses, assets: const {})),
    );
    expect(find.byType(Opacity), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('层序固定为枚举顺序（body 在下、blush 在上）', (tester) async {
    final poses = binder.bind(axes: axes());
    await tester.pumpWidget(
      MaterialApp(
        home: PetFigureView(poses: poses, assets: const {}, placeholderColor: Colors.blue),
      ),
    );
    // 每层都带 ValueKey(layer)，所以层序可以直接按 Stack.children 读出来，
    // 不靠「位移不同」这种间接判据（body 与 blush 的 dy 都可能为 0）。
    final stack = tester.widget<Stack>(find.byType(Stack).first);
    final order = stack.children
        .map((w) => (w as SizedBox).key)
        .whereType<ValueKey<FaceLayer>>()
        .map((k) => k.value)
        .toList();
    expect(order, FaceLayer.values, reason: '绘制顺序必须与枚举一致，否则腮红会被头盖住');
  });

  testWidgets('闭眼 → 眼层被裁（出现 ClipRect）', (tester) async {
    final poses = binder.bind(axes: axes(), blink: 0.8);
    expect(poses[FaceLayer.eye]!.closed, greaterThan(0));
    await tester.pumpWidget(
      MaterialApp(
        home: PetFigureView(poses: poses, assets: const {}, placeholderColor: Colors.blue),
      ),
    );
    expect(find.byType(ClipRect), findsWidgets);
  });

  testWidgets('张口 → 嘴层被裁', (tester) async {
    final poses = binder.bind(axes: axes(), mouth: 0.7);
    expect(poses[FaceLayer.mouth]!.open, greaterThan(0));
    await tester.pumpWidget(
      MaterialApp(
        home: PetFigureView(poses: poses, assets: const {}, placeholderColor: Colors.blue),
      ),
    );
    expect(find.byType(ClipRect), findsWidgets);
  });

  testWidgets('腮红透明 → Opacity 如实反映（0 时整层不可见）', (tester) async {
    final poses = binder.bind(axes: axes(pleasure: 0.1, tension: 0.1)); // 腮红应为 0
    expect(poses[FaceLayer.blush]!.opacity, 0);
    await tester.pumpWidget(
      MaterialApp(
        home: PetFigureView(poses: poses, assets: const {}, placeholderColor: Colors.blue),
      ),
    );
    final opacities = tester.widgetList<Opacity>(find.byType(Opacity)).toList();
    expect(opacities.any((o) => o.opacity == 0), isTrue);
  });

  testWidgets('尺寸按参数来，不自己定', (tester) async {
    final poses = binder.bind(axes: axes());
    await tester.pumpWidget(
      MaterialApp(
        home: Center(
          child: PetFigureView(
            poses: poses,
            assets: const {},
            size: const Size(120, 200),
            placeholderColor: Colors.blue,
          ),
        ),
      ),
    );
    final size = tester.getSize(find.byType(PetFigureView));
    expect(size.width, 120);
    expect(size.height, 200);
  });
}