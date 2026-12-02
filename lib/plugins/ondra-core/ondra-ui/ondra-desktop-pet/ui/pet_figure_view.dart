import 'package:material_ui/material_ui.dart';

import 'face_binding.dart';

/// 把 [LayerPose] 画出来：**六层叠在一起，每层各自位移/旋转/缩放/透明**。
///
/// ## 为什么用 `Stack` + `Transform` 而不是 Live2D / Rive
///
/// 桌宠要的动作只有四类：眨眼（眼层竖直压缩）、说话（嘴层高度变化）、
/// 皱眉（眉层上下位移）、歪头（头层旋转）。这些在 `Stack` 上都是**仿射变换**，
/// 不需要网格形变。Live2D 的代价是每帧的形变计算 + 一套专用工具链 + 一个模型师，
/// 换来的是「头发会飘」这一级别的差别——桌宠在桌面右下角 220×320 点，看不出来。
///
/// ## 分层图的约定
///
/// 六层 PNG **同尺寸、同画布、已对齐**（导出时就对齐，运行时只做小位移）。
/// 这样 `Transform` 不需要知道任何锚点，锚点统一在 [alignment]。
/// 分层图不对齐是这类实现最常见的坑：每一层都要单独调偏移，一改尺寸全乱。
class PetFigureView extends StatelessWidget {
  const PetFigureView({
    super.key,
    required this.poses,
    required this.assets,
    this.size = const Size(220, 320),
    this.alignment = Alignment.bottomCenter,
    this.placeholderColor,
  });

  /// 每层的运行时姿态（`FigureBinder.bind` 的产出）。
  final Map<FaceLayer, LayerPose> poses;

  /// 每层对应的图片资源路径。缺层的就跳过——分层图还没齐时不该整只宠物消失。
  final Map<FaceLayer, String> assets;

  /// 画布尺寸（逻辑像素）。
  final Size size;

  /// 变换锚点。默认底部居中：宠物站在地上，缩放和旋转都以脚为支点才对。
  final Alignment alignment;

  /// 没有图片资源时用来画占位块的色（调试用）。`null` = 直接不画。
  final Color? placeholderColor;

  @override
  Widget build(BuildContext context) {
    final children = <Widget>[];
    // 按枚举顺序画：body 在最下，blush 在最上。顺序就是 z 序，
    // 不靠调用方传进来的 map 顺序（那是 Hash 序，随 Dart 版本可能变）。
    for (final layer in FaceLayer.values) {
      final pose = poses[layer];
      final asset = assets[layer];
      if (pose == null) continue;
      if (asset == null && placeholderColor == null) continue;

      Widget image;
      if (asset != null) {
        image = Image.asset(
          asset,
          width: size.width,
          height: size.height,
          fit: BoxFit.contain,
          filterQuality: FilterQuality.medium,
          // 资源缺失（分层图还没导出）时静默留白：桌宠少一层能看，
          // 抛异常会让整个宠物窗白屏。
          errorBuilder: (context, error, stack) => _placeholder(),
        );
      } else {
        image = _placeholder();
      }

      // 眼层与嘴层用**裁剪**表达开合，而不是缩放：
      // 缩放会把瞳孔一起压扁，裁剪则是「眼皮盖下来」，这是两种完全不同的观感。
      if (layer == FaceLayer.eye && pose.closed > 0) {
        image = _clipByClosed(image, pose.closed);
      } else if (layer == FaceLayer.mouth && pose.open > 0) {
        image = _clipByOpen(image, pose.open);
      }

      Widget layered = Opacity(
        opacity: pose.opacity.clamp(0.0, 1.0),
        child: Transform.translate(
          offset: Offset(pose.dx, pose.dy),
          child: Transform.rotate(
            angle: pose.rotation,
            alignment: alignment,
            child: Transform.scale(
              scale: pose.scale,
              alignment: alignment,
              child: image,
            ),
          ),
        ),
      );
      children.add(SizedBox(
        key: ValueKey<FaceLayer>(layer),
        width: size.width,
        height: size.height,
        child: layered,
      ));
    }

    return SizedBox(
      width: size.width,
      height: size.height,
      child: Stack(alignment: alignment, children: children),
    );
  }

  Widget _placeholder() {
    final color = placeholderColor;
    if (color == null) return const SizedBox.shrink();
    return Container(
      width: size.width,
      height: size.height,
      color: color,
    );
  }

  /// 闭眼：从**顶部**盖下来（眼皮在上方）。
  Widget _clipByClosed(Widget child, double closed) {
    final visible = (1 - closed.clamp(0.0, 1.0));
    return ClipRect(
      child: Align(
        alignment: Alignment.topCenter,
        heightFactor: visible,
        child: SizedBox(height: size.height * visible, child: child),
      ),
    );
  }

  /// 张口：从**底部**涨上来（下唇往下走，嘴往画面下方扩）。
  ///
  /// 用顶端对齐 + `heightFactor` 会让整张嘴往上缩，看着像被压扁；
  /// 所以这里保持画布对齐，只裁出上部 `1 - open` 之外的部分——
  /// 简化成「嘴层整体按 open 的高度露出顶部」，口型表按此导出即可。
  Widget _clipByOpen(Widget child, double open) {
    final visible = (1 - 0.6 * open.clamp(0.0, 1.0));
    return ClipRect(
      child: Align(
        alignment: Alignment.topCenter,
        heightFactor: visible,
        child: SizedBox(height: size.height * visible, child: child),
      ),
    );
  }
}