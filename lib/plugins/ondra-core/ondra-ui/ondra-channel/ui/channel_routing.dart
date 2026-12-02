/// 外部通道：**官方通道优先，第三方桥兜底**。
///
/// ## 为什么「优先官方」不是偏好问题
///
/// 第三方桥（OneBot 家族：go-cqhttp / NapCat / LLOneBot）的做法是**登录你的账号**，
/// 用协议/注入把消息转出来。它有两个绕不过去的性质：
///
/// 1. **账号风险**：被平台判定为异常客户端时，封的是**用户的号**，不是插件的号；
/// 2. **随时会坏**：桥依赖特定客户端版本的内部结构，客户端一升级就可能断。
///
/// 官方通道（QQ 机器人开放平台 / 飞书开放平台 / SMTP）代价是接入麻烦、有频率限制，
/// 但封的是「机器人」，坏了有公告。所以只要有官方通道，就不该走桥。
///
/// 这一层只做**选择**与**协议编码**，不发网络请求：
/// 发请求要凭据、要网络、要限速，那属于适配器实现，不属于路由。
library;

/// 一个可接入的平台。
enum ChannelPlatform {
  /// QQ：官方有机器人开放平台；第三方桥是 OneBot。
  qq,

  /// 飞书：只有官方开放平台（没有成气候的第三方桥）。
  feishu,

  /// 邮件：官方即 SMTP/IMAP，不存在「第三方桥」这一说。
  mail,
}

/// 适配器自述。`official` 是这一层唯一关心的字段。
class ChannelAdapterInfo {
  const ChannelAdapterInfo({
    required this.id,
    required this.platform,
    required this.official,
    this.priority = 0,
  });

  /// 适配器标识（也是 `ChannelService.register(adapter)` 里的 `adapter.id`）。
  final String id;

  final ChannelPlatform platform;

  /// 是否是平台官方通道。
  final bool official;

  /// 同类型内的优先级，小的先选。默认 0。
  ///
  /// 有了它，「两个官方适配器」不再是未定义行为——按优先级取，不按注册顺序取。
  /// 注册顺序依赖 import 顺序，那是最不该被依赖的东西。
  final int priority;

  @override
  String toString() => '$id(${platform.name}${official ? '，官方' : '，第三方桥'})';
}

/// 选择结果。
class ChannelChoice {
  const ChannelChoice({required this.adapter, required this.usedFallback});

  /// 选中的适配器；`null` 表示这个平台没有任何可用通道。
  final ChannelAdapterInfo? adapter;

  /// 是否退到了第三方桥。UI 要据此显示「非官方接入」的提示——
  /// 用户有权知道自己是在用桥。
  final bool usedFallback;

  bool get hasAdapter => adapter != null;

  static const ChannelChoice none = ChannelChoice(adapter: null, usedFallback: false);

  @override
  String toString() => adapter == null
      ? 'ChannelChoice(无可用通道)'
      : 'ChannelChoice($adapter${usedFallback ? ' ← 第三方桥兜底' : ''})';
}

/// 通道选择。
///
/// 规则只有一条，但要写死：**同平台若有官方适配器，绝不选第三方桥**——
/// 哪怕第三方桥的 priority 更小。官方性是硬条件，优先级只在同类内比较。
class ChannelRouter {
  ChannelRouter([Iterable<ChannelAdapterInfo> adapters = const []]) {
    for (final adapter in adapters) {
      register(adapter);
    }
  }

  final List<ChannelAdapterInfo> _adapters = <ChannelAdapterInfo>[];

  void register(ChannelAdapterInfo adapter) => _adapters.add(adapter);

  /// 全部已注册适配器（只读视图）。
  List<ChannelAdapterInfo> get adapters => List<ChannelAdapterInfo>.unmodifiable(_adapters);

  /// 为一个平台挑通道。
  ///
  /// 排序依据：先按「是否官方」分组，组内按 `priority` 升序，同优先级按 `id`
  /// （字典序，只为了确定性——不是因为它更有意义）。
  ChannelChoice choose(ChannelPlatform platform) {
    final candidates = _adapters.where((a) => a.platform == platform).toList();
    if (candidates.isEmpty) return ChannelChoice.none;

    final official = candidates.where((a) => a.official).toList()..sort(_byPriorityThenId);
    if (official.isNotEmpty) {
      return ChannelChoice(adapter: official.first, usedFallback: false);
    }
    final bridges = candidates.where((a) => !a.official).toList()..sort(_byPriorityThenId);
    return ChannelChoice(adapter: bridges.first, usedFallback: true);
  }

  /// 所有平台的选型（设置页展示「哪些平台在用桥」用）。
  Map<ChannelPlatform, ChannelChoice> chooseAll() => <ChannelPlatform, ChannelChoice>{
        for (final platform in ChannelPlatform.values) platform: choose(platform),
      };

  static int _byPriorityThenId(ChannelAdapterInfo a, ChannelAdapterInfo b) {
    final byPriority = a.priority.compareTo(b.priority);
    return byPriority != 0 ? byPriority : a.id.compareTo(b.id);
  }
}

/// OneBot（第三方桥）的消息段。
///
/// ## 为什么要在我们这边实现 CQ 码
///
/// 桥的入站消息是 CQ 码字符串（`[CQ:at,qq=123] 你好`）。不解析它，
/// 收到的就是带方括号的原文——用户会看到 `[CQ:at,qq=123]` 这种鬼东西。
/// 而**转义规则错了比不解析更糟**：`&`、`[`、`]`、`,` 四个字符必须按规范转义，
/// 否则一句「a&b」会把整条消息切坏。
sealed class OneBotSegment {
  const OneBotSegment();

  /// 编成 CQ 码文本。
  String encode();
}

/// 纯文本段。
class OneBotText extends OneBotSegment {
  const OneBotText(this.text);

  final String text;

  @override
  String encode() => CQCode.escapeText(text);
}

/// 结构化段（at / image / face / reply …）。
class OneBotStructured extends OneBotSegment {
  const OneBotStructured(this.type, [this.params = const <String, String>{}]);

  /// 段类型，例如 `at`、`image`、`reply`。
  final String type;

  /// 参数表（保持插入顺序，编码时按这个顺序输出）。
  final Map<String, String> params;

  @override
  String encode() {
    if (params.isEmpty) return '[CQ:$type]';
    final body = params.entries
        .map((e) => '${CQCode.escapeParam(e.key)}=${CQCode.escapeParam(e.value)}')
        .join(',');
    return '[CQ:$type,$body]';
  }

  @override
  String toString() => 'OneBotStructured($type, $params)';

  @override
  bool operator ==(Object other) =>
      other is OneBotStructured &&
      other.type == type &&
      other.params.length == params.length &&
      other.params.entries.every((e) => params[e.key] == e.value);

  @override
  int get hashCode => Object.hash(type, Object.hashAllUnordered(params.entries.map((e) => '${e.key}=${e.value}')));
}

/// CQ 码的转义与解析。
class CQCode {
  const CQCode._();

  /// 参数值里的转义：`&` `[` `]` `,` 四个。
  ///
  /// 顺序不能反：先把 `&` 换掉，否则后面替换出来的 `&#91;` 里的 `&` 会被再转义一次，
  /// 变成 `&amp;#91;`。
  static String escapeParam(String raw) => raw
      .replaceAll('&', '&amp;')
      .replaceAll('[', '&#91;')
      .replaceAll(']', '&#93;')
      .replaceAll(',', '&#44;');

  /// 纯文本段只需转义三个：`,` 在文本里是普通字符（没有参数结构）。
  static String escapeText(String raw) =>
      raw.replaceAll('&', '&amp;').replaceAll('[', '&#91;').replaceAll(']', '&#93;');

  /// 反转义（解析时用）。必须**先**处理 `&#44;` 之类再处理 `&amp;`，
  /// 否则 `&amp;#44;` 会被还原成 `,` 而不是原来的 `&#44;` 字面量。
  static String unescape(String raw) => raw
      .replaceAll('&#44;', ',')
      .replaceAll('&#91;', '[')
      .replaceAll('&#93;', ']')
      .replaceAll('&amp;', '&');

  /// 把一条 CQ 码消息解析成段列表。
  ///
  /// 不认识的段**保留为 [OneBotStructured]**（而不是丢掉）：桥会随版本加新段类型，
  /// 丢掉等于把用户内容吃掉；留着至少能原样转发。
  static List<OneBotSegment> parse(String message) {
    final segments = <OneBotSegment>[];
    final buffer = StringBuffer();
    var i = 0;
    while (i < message.length) {
      final ch = message[i];
      if (ch == '[' && _looksLikeCqStart(message, i)) {
        final end = message.indexOf(']', i);
        if (end < 0) {
          // 没有闭合的 `[`：当普通文本，不猜。
          buffer.write(ch);
          i++;
          continue;
        }
        if (buffer.isNotEmpty) {
          segments.add(OneBotText(unescape(buffer.toString())));
          buffer.clear();
        }
        final inner = message.substring(i + 1, end);
        final parsed = _parseOne(inner);
        if (parsed != null) {
          segments.add(parsed);
        } else {
          // 语法不对（例如 `[CQ:]`）：整段当文本，原样保留可诊断信息。
          buffer.write(message.substring(i, end + 1));
        }
        i = end + 1;
        continue;
      }
      buffer.write(ch);
      i++;
    }
    // 文本段也要反转义：线上传的是 `&#91;`，交给 UI 的必须是 `[`。
    // 不还原的话，用户会在聊天窗里看到 `a&#91;b` 这种东西。
    if (buffer.isNotEmpty) segments.add(OneBotText(unescape(buffer.toString())));
    return segments;
  }

  /// `[` 后面必须是 `CQ:` 才算 CQ 码的开头。否则 `[笑]` 这种正常文本会被误判。
  static bool _looksLikeCqStart(String message, int at) =>
      message.startsWith('[CQ:', at);

  static OneBotSegment? _parseOne(String inner) {
    if (!inner.startsWith('CQ:')) return null;
    final rest = inner.substring(3);
    if (rest.isEmpty) return null;
    final comma = rest.indexOf(',');
    if (comma < 0) {
      final type = rest.trim();
      if (type.isEmpty) return null;
      return OneBotStructured(type);
    }
    final type = rest.substring(0, comma).trim();
    if (type.isEmpty) return null;
    final params = <String, String>{};
    for (final pair in rest.substring(comma + 1).split(',')) {
      if (pair.isEmpty) continue;
      final eq = pair.indexOf('=');
      if (eq < 0) {
        // `[CQ:at,qq]` 这种缺等号的：不猜默认值，整段判为语法错误。
        return null;
      }
      params[unescape(pair.substring(0, eq))] = unescape(pair.substring(eq + 1));
    }
    return OneBotStructured(type, params);
  }
}