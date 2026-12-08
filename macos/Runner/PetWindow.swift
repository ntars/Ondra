import Cocoa

/// 桌宠窗：**待在图标层之下**，不是浮在所有窗口之上。
///
/// ## 为什么这件事只能在这一侧做
///
/// 「桌面图标之下」是窗口服务器（WindowServer）的层级概念：`CGWindowLevelForKey(.desktopIconWindow)`
/// 给出 Finder 桌面图标所在的层号，把窗口放到它**下面一层**，桌宠就会：
///
/// - 被桌面图标盖住（图标仍然清晰可点，不被宠物挡）；
/// - 被所有普通窗口盖住（切到别的应用就看不到它，符合「它长在桌面上」而不是「它飘在屏幕上」）；
/// - 但**压在壁纸之上**（壁纸在 `kCGDesktopWindowLevel`，比图标层低得多，所以看得见）。
///
/// Flutter 侧做不到这件事：`window_manager` 之类的插件只暴露「置顶/置底」，
/// 「置底」会掉到壁纸之下（看不见），拿不到「壁纸与图标之间」这一层。
///
/// ## 三个必须一起设的属性
///
/// 1. `level`：层号。差一层都不行——等于图标层会挡住图标点击，高于图标层就是浮窗。
/// 2. `collectionBehavior`：`.canJoinAllSpaces`（切 Space 跟着走）+ `.stationary`（不随 Exposé 移动）
///    + `.ignoresCycle`（不出现在 ⌘` 轮换里，它是桌面的一部分不是窗口）。
/// 3. `ignoresMouseEvents = true`：桌宠不吃点击。否则桌面上那块区域永远点不到图标，
///    而「点不到图标」比「看不到宠物」严重得多。
///
/// ## 它不认识 Flutter
///
/// 这一版只放一张静态图（`NSImageView`），不嵌 Flutter 引擎：一个额外的引擎实例要几十 MB 常驻内存，
/// 而这一层要 24 小时开着。立绘分层与口型是 `T-P4-02` 的事，那时再决定要不要为动画升到 Flutter 层。
final class PetWindow: NSWindow {
  /// 桌宠层号：**桌面图标层 − 1**。
  ///
  /// 写成计算属性而不是魔数：`kCGDesktopIconWindowLevel` 在不同 macOS 版本上不保证不变，
  /// 而「比图标低一层」这个语义是稳的。
  static var levelBelowDesktopIcons: NSWindow.Level {
    let icons = CGWindowLevelForKey(.desktopIconWindow)
    return NSWindow.Level(rawValue: Int(icons) - 1)
  }

  /// 默认尺寸（点）。立绘按高度铺满，宽度按比例。
  static let defaultSize = NSSize(width: 220, height: 320)

  private let imageView = NSImageView()

  /// 桌宠永远不当 key 窗：它不是能「有焦点」的东西，抢焦点会让主窗失去输入。
  override var canBecomeKey: Bool { false }

  /// 同上。`canBecomeMain` 是 get-only 属性，只能 override。
  override var canBecomeMain: Bool { false }

  init() {
    super.init(
      contentRect: NSRect(origin: .zero, size: PetWindow.defaultSize),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    configure()
  }

  /// 一次把「桌宠窗」该有的样子全设好。**重复调用是安全的**，
  /// 因为 AppKit 会在若干时机（上屏、换 Space、唤醒）把部分属性重置。
  func configure() {
    level = PetWindow.levelBelowDesktopIcons
    collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary]
    isOpaque = false
    backgroundColor = .clear
    hasShadow = false
    ignoresMouseEvents = true
    isMovable = false
    isMovableByWindowBackground = false
    // 无边框窗默认仍会抢 key —— 明确不要。这两个属性是 get-only，
    // 只能在子类里 override（直接赋值编译不过：canBecomeMain is get-only）。
    // 桌宠不该出现在屏幕共享/录屏的窗口列表里时，这一行可换成 .none；
    // 现在是「跟着桌面一起被录」，与壁纸同类。
    sharingType = .none

    if imageView.superview == nil {
      let host = NSView(frame: NSRect(origin: .zero, size: PetWindow.defaultSize))
      host.wantsLayer = true
      host.layer?.backgroundColor = NSColor.clear.cgColor
      imageView.frame = host.bounds
      imageView.autoresizingMask = [.width, .height]
      imageView.imageScaling = .scaleProportionallyUpOrDown
      imageView.imageAlignment = .alignCenter
      host.addSubview(imageView)
      contentView = host
    }
  }

  /// 换图。传 `nil` 等于清空（窗口仍留着，只是透明）。
  func setImage(_ image: NSImage?) {
    imageView.image = image
  }

  /// 放到某块屏幕的右下角（`inset` 是距屏幕边缘的留白）。
  ///
  /// 用 `visibleFrame` 而不是 `frame`：后者含菜单栏与 Dock，
  /// 照 `frame` 摆会让宠物的下半身常年压在 Dock 底下。
  func placeAtBottomRight(of screen: NSScreen?, inset: CGFloat = 24) {
    guard let screen else { return }
    let visible = screen.visibleFrame
    let size = PetWindow.defaultSize
    let origin = NSPoint(
      x: visible.maxX - size.width - inset,
      y: visible.minY + inset
    )
    setFrame(NSRect(origin: origin, size: size), display: true)
  }
}