import 'package:flutter/services.dart';

/// 桌面层号的一次查询结果。
///
/// 三个数字都来自窗口服务器，不是我们自己算的：
/// `desktopIconLevel` 是 Finder 桌面图标所在的层，`level` 是我们这扇窗**实际**所在的层。
/// 判据只有一条：`level < desktopIconLevel`——低了才叫「在图标之下」，
/// 低了不止一层就是「掉进壁纸里看不见」。所以 [isExactlyBelowDesktopIcons] 要求**恰好低一层**。
class PetPlacement {
  const PetPlacement({
    required this.level,
    required this.desktopIconLevel,
    required this.expectedLevel,
    this.visible = false,
  });

  final int level;
  final int desktopIconLevel;
  final int expectedLevel;
  final bool visible;

  /// 恰好比图标层低 [PetWindowBridge.levelGap] 层。
  bool get isExactlyBelowDesktopIcons => level == desktopIconLevel - PetWindowBridge.levelGap;

  /// 至少比图标层低——先保证「没挡住图标」。
  bool get isBelowDesktopIcons => level < desktopIconLevel;

  static PetPlacement? fromMap(Object? raw) {
    if (raw is! Map) return null;
    final level = raw['level'];
    final icons = raw['desktopIconLevel'];
    final expected = raw['expectedLevel'];
    if (level is! int || icons is! int || expected is! int) return null;
    return PetPlacement(
      level: level,
      desktopIconLevel: icons,
      expectedLevel: expected,
      visible: raw['visible'] == true,
    );
  }

  @override
  String toString() =>
      'PetPlacement(level=$level, desktopIconLevel=$desktopIconLevel, '
      'expected=$expectedLevel, visible=$visible)';
}

/// 桌宠窗的 Dart 侧把手。
///
/// ## 为什么不是「一个 Flutter widget」
///
/// 「在桌面图标之下」是窗口服务器的层级，Flutter 的绘制管不到窗口的 z 序。
/// 所以桌宠是一个**独立的原生窗**（`macos/Runner/PetWindow.swift`），
/// Dart 这侧只发四个命令：显示、隐藏、换图、自检。
///
/// ## 没有原生实现时怎么办
///
/// 返回 `null`，不抛异常。桌宠是装饰：在 Linux/Windows/Web 上（以及还没接原生侧的构建里）
/// 少一只宠物不影响任何功能，而抛异常会让调用点在启动流程里炸掉。
class PetWindowBridge {
  PetWindowBridge({MethodChannel? channel})
      : _channel = channel ?? const MethodChannel('ondra/pet');

  final MethodChannel _channel;

  /// 桌宠与桌面图标层之间的固定层数差。
  ///
  /// **这个数字必须与 `PetWindow.levelBelowDesktopIcons` 里的 `- 1` 一致**，
  /// 否则 Dart 侧的自检会对着一个正确的窗口报「层级不对」。
  /// `test/pet_window_test.dart` 会读 Swift 源码来钉住这条一致性。
  static const int levelGap = 1;

  /// 显示桌宠（重复调用是安全的：原生侧复用同一个窗）。
  ///
  /// @returns 摆放结果；没有原生实现时 `null`。
  Future<PetPlacement?> show() => _invokePlacement('show');

  /// 隐藏桌宠，窗对象留着（下次显示不用重建）。
  Future<void> hide() async {
    try {
      await _channel.invokeMethod<void>('hide');
    } on MissingPluginException {
      // 没有原生侧：本来就没显示，什么都不用做。
    } on PlatformException {
      // 原生侧报错（窗被系统回收等）。桌宠消失不算故障，吞掉。
    }
  }

  /// 换图。
  ///
  /// @param path 本机 PNG 绝对路径。
  /// @returns 是否真的换上了；文件不存在或没有原生实现时 `false`。
  Future<bool> setImage(String path) async {
    if (path.isEmpty) return false;
    try {
      final result = await _channel.invokeMethod<bool>('setImage', path);
      return result ?? false;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    }
  }

  /// 自检：读回窗口**实际**的层号与图标层号。
  ///
  /// 这是「在图标之下」这件事唯一可核对的证据——不能靠肉眼看截图
  /// （壁纸颜色相近时人眼分不出『挡在图标前』和『在图标后』）。
  Future<PetPlacement?> describe() => _invokePlacement('describe');

  Future<PetPlacement?> _invokePlacement(String method) async {
    try {
      final raw = await _channel.invokeMethod<Object?>(method);
      return PetPlacement.fromMap(raw);
    } on MissingPluginException {
      return null;
    } on PlatformException {
      return null;
    }
  }
}