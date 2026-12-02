/// 手机桥：手机 → 本机内核的配对与在线判定。
///
/// ## 为什么需要「配对串」而不是让用户手填四个框
///
/// 手机要连的是**同一局域网里的那台电脑**，端口随机、token 每次启动都换。
/// 让人手敲 `192.168.1.23:7331` 加一串 32 位 token，等于让人放弃。
/// 所以桌面端把这三样打成一个 URI（可以画成二维码），手机扫一次就完事。
///
/// 这一层只做**解析与校验**：能连不能连是 `RemoteDshTransport` 的事
/// （`ondra-chat/ui/transport/remote_transport_io.dart`，已有 HTTP + WS 实现）。
///
/// ## 校验为什么这么严
///
/// 配对串来自二维码扫描——也就是**不可信输入**。松一点的两个真实后果：
/// 空 token 被当成「不需要认证」（等于把内核敞在局域网上）；
/// 端口越界被当成默认值（连到别的服务上，然后报一个完全无关的错）。
class BridgeEndpoint {
  const BridgeEndpoint({required this.host, required this.port, required this.token});

  final String host;
  final int port;

  /// 启动令牌。空字符串在这里是**不合法**的——见 [BridgePairing.parse]。
  final String token;

  /// 默认端口：与本机 `dsh web` 的默认监听一致。
  static const int defaultPort = 7331;

  /// `host:port`，IPv6 会带方括号。
  String get authority {
    final bracketed = host.contains(':') && !host.startsWith('[') ? '[$host]' : host;
    return '$bracketed:$port';
  }

  /// 给 `RemoteDshTransport` 用的 base URL。
  String get baseUrl => 'http://$authority';

  Uri get webSocketUri => Uri.parse('ws://$authority/api/remote.mux');

  @override
  String toString() => 'BridgeEndpoint($authority, token=${token.isEmpty ? '空' : '已设置'})';

  @override
  bool operator ==(Object other) =>
      other is BridgeEndpoint && other.host == host && other.port == port && other.token == token;

  @override
  int get hashCode => Object.hash(host, port, token);
}

/// 配对串的编解码。
class BridgePairing {
  const BridgePairing._();

  /// 方案名。用自定义 scheme 而不是 https：这不是网页，是局域网直连。
  static const String scheme = 'ondra';

  /// 解析配对串。**任何一处不对就返回 `null`**，不做「尽力而为」的修补。
  ///
  /// 合法形态：`ondra://192.168.1.23:7331?token=abc123`
  /// 也接受省略端口：`ondra://192.168.1.23?token=abc123`（落到 [BridgeEndpoint.defaultPort]）
  static BridgeEndpoint? parse(String raw) {
    final text = raw.trim();
    if (text.isEmpty) return null;
    final Uri uri;
    try {
      uri = Uri.parse(text);
    } on FormatException {
      return null;
    }
    if (uri.scheme != scheme) return null;
    // `ondra://h` 的 h 在 host 里；写成 `ondra:h` 的会在 path 里——后者不接受。
    if (uri.host.isEmpty) return null;

    // **端口必须从原始字符串读，不能用 `uri.hasPort` / `uri.port`。**
    // 实测（Dart 3.x）：`ondra://h:0?token=x` 的 `authority` 变成 `h`（端口 0 被 Uri 吞掉），
    // `hasPort == false`，`port == 0`。也就是说「用户写了非法端口」这件事
    // 在 Uri 里**看不见**，只会被悄悄当成「没写端口」。所以自己切原始文本。
    final authorityText = _authorityOf(text);
    if (authorityText == null) return null;
    final int port;
    final portText = _portTextOf(authorityText);
    if (portText == null) {
      port = BridgeEndpoint.defaultPort;
    } else {
      final parsed = int.tryParse(portText);
      if (parsed == null || parsed <= 0 || parsed > 65535) return null;
      port = parsed;
    }

    // token 必填：空 token 意味着「谁都能连」，不能靠默认值把这条路打开。
    final token = uri.queryParameters['token'] ?? '';
    if (token.trim().isEmpty) return null;

    return BridgeEndpoint(host: uri.host, port: port, token: token.trim());
  }


  /// 从原始配对串里切出 `host[:port]` 那一段（scheme 之后、路径/查询/片段之前）。
  static String? _authorityOf(String text) {
    final schemeAt = text.indexOf('://');
    if (schemeAt < 0) return null;
    final rest = text.substring(schemeAt + 3);
    final cut = rest.indexOf(RegExp(r'[/?#]'));
    final authority = cut < 0 ? rest : rest.substring(0, cut);
    return authority.isEmpty ? null : authority;
  }

  /// 取端口部分。没写端口返回 `null`；写了就原样返回（**不校验**，交给调用方）。
  ///
  /// IPv6 写成 `[fe80::1]:7331`，所以只在最后一个 `]` 之后找 `:`。
  static String? _portTextOf(String authority) {
    final close = authority.lastIndexOf(']');
    final tail = close >= 0 ? authority.substring(close + 1) : authority;
    final colon = tail.lastIndexOf(':');
    if (colon < 0) return null;
    return tail.substring(colon + 1);
  }

  /// 编回配对串（桌面端展示二维码用）。
  static String encode(BridgeEndpoint endpoint) {
    final uri = Uri(
      scheme: scheme,
      host: endpoint.host,
      port: endpoint.port,
      queryParameters: <String, String>{'token': endpoint.token},
    );
    return uri.toString();
  }
}

/// 在线 / 离线判定。
///
/// ## 为什么不能只看「上一次请求成不成功」
///
/// 手机切到后台、锁屏、换 WiFi，连接都会断，但**断的那一刻没人会告诉你**。
/// 只在发送失败时才判离线，用户会先看到一次「发送中…」再看到报错。
/// 所以这里用心跳：最近一次成功通信的时刻 + 超时窗口 = 在线。
///
/// 纯逻辑：时间由调用方喂，所以可以测边界（正好等于超时算不算离线）。
class OfflineDecider {
  OfflineDecider({
    this.heartbeatTimeout = const Duration(seconds: 15),
  });

  /// 超过这么久没有任何成功通信，判离线。
  final Duration heartbeatTimeout;

  Duration? _lastSeen;

  /// 是否曾经连上过。
  ///
  /// **必须是独立的布尔**：它不能用 `_lastSeen != null` 表示，因为
  /// `noteUnreachable()` 会把 `_lastSeen` 清掉——那样「连过又断了」会被
  /// 判成「从没连过」，UI 文案也就变成误导性的「还没连接」。
  bool _everConnected = false;

  /// 没连过与连上过又断了，UI 文案不一样
  /// （「还没连上」vs「连接断开，正在重试」）。
  bool get everConnected => _everConnected;

  /// 最近一次成功通信的时刻。
  Duration? get lastSeen => _lastSeen;

  /// 记一次成功通信（任何一次 RPC / 心跳回包都算）。
  void noteReachable(Duration now) {
    _lastSeen = now;
    _everConnected = true;
  }

  /// 断线为**立即**离线：链路已经明确断了，不用等心跳超时。
  void noteUnreachable() => _lastSeen = null;

  /// 在 [now] 这个时刻是否算离线。
  ///
  /// 边界：`now - lastSeen == heartbeatTimeout` 时**仍算在线**——
  /// 正好卡在阈值上就判死，会让 UI 在临界点反复闪「已断开」。
  bool isOffline(Duration now) {
    final seen = _lastSeen;
    if (seen == null) return true;
    final silence = now - seen;
    if (silence.isNegative) return false; // 时钟被重置，不据此判离线
    return silence > heartbeatTimeout;
  }

  /// 距上次通信多久没声音（诊断/UI 文案用）。
  Duration silenceFor(Duration now) {
    final seen = _lastSeen;
    if (seen == null) return Duration.zero;
    final silence = now - seen;
    return silence.isNegative ? Duration.zero : silence;
  }
}