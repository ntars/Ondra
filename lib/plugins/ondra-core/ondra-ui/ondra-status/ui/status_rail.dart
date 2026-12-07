import 'package:material_ui/material_ui.dart' hide Text;

import '../../../../../app/i18n.dart';
import '../../../../../design/skin.dart';
import '../../../../../design/text_i18n.dart';
import '../../../../../design/tokens.dart';
import '../../ondra-chat/ui/chat_client.dart';
import 'status_body.dart';
import 'status_types.dart';

/// 右栏：状态面板。
///
/// 这一栏以前是聊天，现在**锁死成状态面板**：不论左栏选中哪一项、中栏显示
/// 什么，右栏永远是「空谷现在怎么样」。聊天搬到了中栏（左栏第一项「聊天」），
/// 于是「说话」和「看它的状态」各有固定位置，不会因为切页而互相顶掉。
///
/// 它和中栏（沉浸时）那份 [StatusBody] 读的是**同一份** [StatusSnapshot]（同一个
/// `statusSnapshotLoader`），差别只有排版：这里常驻 280，用 [StatusBody] 的窄版；
/// 展开到沉浸时宽度过 420 自动回到宽版，所以「沉浸看状态」不是另一张页面。
///
/// 它**不自带宽度**，也不认识「开 / 关」：宽度轨道（0 ↔ 280 ↔ 整张纸）由外壳的
/// `_RailTrack` 用一条动画曲线驱动，这里只负责「给定多宽，就长什么样」。
class OndraStatusRail extends StatefulWidget {
  const OndraStatusRail({super.key, this.focusAmount = 0});

  /// 0 = 常驻第三栏，1 = 沉浸（这一栏就是整页）。
  ///
  /// 只驱动左分界线的淡出：铺满整页时它不是「第三栏」，左侧就不该有分界。
  final double focusAmount;

  /// 常驻宽度，同时是**排版宽度下限**（收窄途中按这个宽度布好，由外壳裁切）。
  static const double width = 280;

  /// 表头 48，与左栏第一项、中栏标题同一条基线。
  static const double headerHeight = 48;

  /// 超过这个宽度就回到宽版排版。420 是「窄版四格总数」还能不挤在一起的上限。
  static const double _wideThreshold = 420;

  /// 宽版的阅读限宽：超出的部分左右留白居中，不让文字横跨整页。
  static const double _readWidth = 640;

  @override
  State<OndraStatusRail> createState() => _OndraStatusRailState();
}

class _OndraStatusRailState extends State<OndraStatusRail> {
  StatusSnapshot? _snapshot;

  @override
  void initState() {
    super.initState();
    chatClient.addListener(_onChatChanged);
    _load();
  }

  @override
  void dispose() {
    chatClient.removeListener(_onChatChanged);
    super.dispose();
  }

  /// 统计变化发生在整轮回答结束之后。只听在线灯会让卡片停在聊天前。
  void _onChatChanged() {
    if (!chatClient.busy) _load();
  }

  Future<void> _load() async {
    final snapshot = await statusSnapshotLoader();
    if (!mounted) return;
    setState(() => _snapshot = snapshot);
  }

  @override
  Widget build(BuildContext context) {
    final s = OndraSkin.of(context);

    return LayoutBuilder(
      builder: (context, box) {
        // 外壳给的是紧约束（宽度 = max(轨道宽度, 常驻宽度)），这里直接拿来排版。
        final width = box.maxWidth;
        final narrow = width < OndraStatusRail._wideThreshold;
        final inset = ((width - OndraStatusRail._readWidth) / 2).clamp(0.0, 1e6);
        final side = inset + (narrow ? 12.0 : 16.0);

        return Container(
          decoration: BoxDecoration(
            // 右栏铺 `#f4f7fa`：纸面上这条浅灰是「第三栏」的底色，
            // 白面板浮在上面才看得出层次。
            color: s.rail,
            border: Border(
              left: BorderSide(
                color: s.divider.withValues(alpha: 1 - widget.focusAmount),
              ),
            ),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // 表头：标题 + 在线胶囊。右 54 = 折叠键 14 + 36 + 4（和聊天栏同一条
              // 预留），否则胶囊会被那颗按钮压住一半。
              SizedBox(
                height: OndraStatusRail.headerHeight,
                child: Padding(
                  padding: const EdgeInsets.only(left: 16, right: 54),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(
                          OndraI18nScope.translate(context, '状态面板'),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: ondraText(
                            14,
                            weight: OndraWeight.control,
                            color: s.ink85,
                            height: 1,
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      AnimatedBuilder(
                        animation: chatClient,
                        builder: (context, _) =>
                            StatusLivePill(online: chatClient.connected),
                      ),
                    ],
                  ),
                ),
              ),
              Expanded(
                child: SingleChildScrollView(
                  padding: EdgeInsets.fromLTRB(side, 2, side, 20),
                  child: StatusBody(snapshot: _snapshot, narrow: narrow),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}
