import 'dart:convert';
import 'dart:io';

/// Magpie 自建端点的投影。
///
/// 内核侧的 `magpie` 插件监听一个环回端口，profile 里 `llm-magpie` 的
/// `baseURL` 必须**逐字**指向同一个端口，否则第一次聊天打到没人监听的地方，
/// 日志里一句错误都没有。
///
/// ## 为什么端口由 Dart 先决定，而不是内核自己挑
///
/// 内核自己挑端口（port-picker）后再落盘 `~/.ondra/magpie-endpoint.json`，
/// 只能让**下一次**启动读到——这一次的 `--patch` 已经在进程启动时定死了。
/// 用户看到的现象是「第一次打开不能用，重启一次就好了」，而且旧端口下次未必
/// 还空着。所以顺序反过来：Dart 启动内核前挑好端口，用
/// `ONDRA_MAGPIE_PORT` 环境变量告诉插件「你监听这个」，同时按同一个端口生成
/// 覆盖 patch。两边同源，不需要第二次启动。
///
/// `magpie-endpoint.json` 仍然由插件写（排障时唯一的现场证据），但 Dart
/// **不读它来决定端口**——读了就会回到「用上一次的端口」那个坑里。
class MagpieEndpoint {
  const MagpieEndpoint({
    required this.port,
    required this.baseUrl,
    this.at,
  });

  /// 监听端口。
  final int port;

  /// 完整 base URL（`http://127.0.0.1:<port>/v1`），可直接写进 `llm-magpie`。
  final String baseUrl;

  /// 插件写入这份记录的时间（毫秒）。
  final int? at;

  /// 默认端口：与 `plugin-profile/cordis.patch.yml` 里 `llm-magpie` 的装配值一致。
  static const int defaultPort = 3425;

  /// 默认端点字符串。
  static const String defaultBaseUrl = 'http://127.0.0.1:3425/v1';

  /// 是否需要覆盖：端口等于默认值视为不需要（装配值已经对了）。
  bool get needsOverride => port != defaultPort;

  /// 由端口构造。
  factory MagpieEndpoint.ofPort(int port) => MagpieEndpoint(
        port: port,
        baseUrl: 'http://127.0.0.1:$port/v1',
      );

  /// 从 UTF-8 JSON 文本解析。**永不抛**：坏文件按「没有记录」处理。
  static MagpieEndpoint? parse(String text) {
    Object? decoded;
    try {
      decoded = jsonDecode(text);
    } catch (_) {
      return null;
    }
    if (decoded is! Map) return null;
    final rawPort = decoded['port'];
    final port = rawPort is int ? rawPort : (rawPort is num ? rawPort.toInt() : null);
    if (port == null || port <= 0 || port > 65535) return null;
    final rawUrl = decoded['baseURL'] ?? decoded['baseUrl'];
    final baseUrl = rawUrl is String && rawUrl.trim().isNotEmpty
        ? rawUrl.trim()
        : 'http://127.0.0.1:$port/v1';
    // 端点必须是环回：监听在 0.0.0.0 上的「本机模型」等于把整台机器交出去。
    final host = Uri.tryParse(baseUrl)?.host ?? '';
    if (host != '127.0.0.1' && host != 'localhost') return null;
    final rawAt = decoded['at'];
    return MagpieEndpoint(
      port: port,
      baseUrl: baseUrl,
      at: rawAt is int ? rawAt : null,
    );
  }

  @override
  String toString() => 'MagpieEndpoint($baseUrl)';
}

/// 端点文件的默认路径（`~/.ondra/magpie-endpoint.json`）。
String magpieEndpointPath({String? home}) {
  final base = home ?? Platform.environment['HOME'] ?? '';
  return _join(base, ['.ondra', 'magpie-endpoint.json']);
}

String _join(String base, List<String> parts) {
  final sep = Platform.pathSeparator;
  final trimmed = base.endsWith(sep) ? base.substring(0, base.length - 1) : base;
  return [trimmed, ...parts].join(sep);
}

/// 读端点文件；不存在或坏文件都返回 null。**只用于排障与日志**。
MagpieEndpoint? readMagpieEndpoint({String? path}) {
  final target = path ?? magpieEndpointPath();
  final file = File(target);
  if (!file.existsSync()) return null;
  try {
    return MagpieEndpoint.parse(file.readAsStringSync());
  } catch (_) {
    return null;
  }
}

/// 一次启动需要的端口决策。
///
/// `port` 要同时写进三处：覆盖 patch 的 `baseURL`、子进程的
/// `ONDRA_MAGPIE_PORT`、以及日志。三处必须同源，所以用一个对象带出去。
class MagpieLaunchPlan {
  const MagpieLaunchPlan({required this.endpoint, required this.patchPath});

  final MagpieEndpoint endpoint;

  /// 端口等于默认值时为空（不用覆盖 profile 里的装配值）。
  final String? patchPath;

  bool get needsPatch => patchPath != null;

  @override
  String toString() => 'MagpieLaunchPlan(${endpoint.baseUrl}, patch=$patchPath)';
}

/// 试绑定一个端口，成功即认为空闲。
///
/// 用真实 bind 而不是「TCP 探活」：探活只能判断「有没有人在听」，判断不了
/// 「我能不能听」——macOS 上被 firewall 拦住的端口会出现探活失败但 bind 也失败。
Future<bool> _canBind(int port) async {
  ServerSocket? socket;
  try {
    socket = await ServerSocket.bind(InternetAddress.loopbackIPv4, port, shared: false);
    return true;
  } on SocketException {
    return false;
  } finally {
    await socket?.close();
  }
}

/// 挑端口：先试默认 3425，被占就让系统给一个空闲的高位端口。
///
/// 返回的端口一定刚刚校验过空闲——但**内核真正监听前仍可能被别人抢走**，
/// 那时插件会自己再挑一次并落盘，属于已知的窄窗口，不做额外加锁。
Future<int> pickMagpiePort({
  int preferred = MagpieEndpoint.defaultPort,
  Future<bool> Function(int port)? canBind,
}) async {
  final probe = canBind ?? _canBind;
  if (await probe(preferred)) return preferred;
  ServerSocket? socket;
  try {
    // 让系统给一个空闲端口：bind(0) 之后立刻关掉，把端口号交出去。
    socket = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0, shared: false);
    return socket.port;
  } on SocketException {
    return preferred;
  } finally {
    await socket?.close();
  }
}

/// 生成覆盖 patch 的 YAML 文本。
///
/// 只覆盖 `llm-magpie` 里 `providers.magpie.baseURL` 一项：`api`、`models`、
/// `apiKeyEnv` 全部沿用 profile 里的定义，避免「两处各写一半」。
String magpieEndpointPatchYaml(MagpieEndpoint endpoint) {
  final url = endpoint.baseUrl.replaceAll("'", '');
  return '# 由 Ondra 启动时生成：magpie 没拿到默认端口 '
      '${MagpieEndpoint.defaultPort} 时的端点覆盖。\n'
      '# 删掉本文件即可回到 profile 里的静态 baseURL。\n'
      '- id: llm-magpie\n'
      "  name: '@deepseek-ai/dsh-llm-pi-ai'\n"
      '  config:\n'
      '    providers:\n'
      '      magpie:\n'
      '        baseURL: $url\n';
}

/// 写覆盖 patch 并返回路径；端口等于默认值时返回 null **并删掉旧文件**。
///
/// 删旧文件是关键：端口若从 41837 回到 3425，留着的 patch 会把请求打到一个
/// 已经没人监听的端口上，症状是「明明内核起来了却一直连不上模型」。
String? writeMagpieEndpointPatch(
  MagpieEndpoint? endpoint, {
  required String directory,
}) {
  final file = File(_join(directory, ['magpie-endpoint.patch.yml']));
  if (endpoint == null || !endpoint.needsOverride) {
    if (file.existsSync()) file.deleteSync();
    return null;
  }
  file.parent.createSync(recursive: true);
  file.writeAsStringSync(magpieEndpointPatchYaml(endpoint));
  return file.path;
}

/// 从环境变量读用户指定的端口（`ONDRA_MAGPIE_PORT`）。
///
/// 为什么要有这条：默认端口 3425 被别的进程占住时，第一版的做法是「让系统随便给一个」
/// ——端口每次启动都可能变。用户若在路由器 / 防火墙 / 别的工具里放行过一个固定端口，
/// 这个「随机」就等于每次都失效，而他没有任何地方能指定。
///
/// 只认 1..65535 的十进制整数；坏值当作没写（不抛、不猜）。
int? preferredPortFromEnv(Map<String, String>? env) {
  final raw = env?['ONDRA_MAGPIE_PORT'];
  if (raw == null) return null;
  final text = raw.trim();
  if (text.isEmpty) return null;
  final port = int.tryParse(text);
  if (port == null || port < 1 || port > 65535) return null;
  return port;
}

/// 读用户手写的端口文件（`~/.ondra/magpie-port`，单行十进制）。
///
/// 环境变量是给脚本与排障用的，普通用户不会去动；而「端口被占想换个固定的」
/// 是界面上一句话就能想到的事，得有个不用重启终端就能改的地方。一个单行文本
/// 文件最合适：没有格式、没有键名、改错了就当没写。
///
/// **文件存在但内容坏掉时不退回随机端口**——那会让「我明明写了 3426」变成
/// 「她每次都在别的端口上」，比不写更难受。坏文件按「没写」处理并留空，
/// 由调用方决定要不要提示。
int? readPreferredPortFile({String? directory}) {
  final home = directory ?? _homeDir();
  if (home.isEmpty) return null;
  final file = File(_join(home, ['magpie-port']));
  if (!file.existsSync()) return null;
  try {
    final text = file.readAsStringSync().trim();
    if (text.isEmpty) return null;
    final port = int.tryParse(text.split(RegExp(r'\s+')).first);
    if (port == null || port < 1 || port > 65535) return null;
    return port;
  } catch (_) {
    return null;
  }
}

/// 一次算清启动要用的端口与 patch。**永不抛**。
///
/// `directory` 通常是 `~/.ondra`；`canBind` 仅供测试注入。
/// `env` 用来读用户指定的端口（`ONDRA_MAGPIE_PORT`），优先级高于默认值：
/// 「用户说了算，用户没说才用默认，默认被占才随机」。
Future<MagpieLaunchPlan> planMagpieLaunch({
  String? directory,
  int preferred = MagpieEndpoint.defaultPort,
  Future<bool> Function(int port)? canBind,
  Map<String, String>? env,
}) async {
  // 优先级：环境变量（脚本/排障）> 用户端口文件 > 调用方给的默认值。
  // 三个来源都只给「首选」，被占时仍然退回系统空闲端口——否则用户写了个占用中
  // 的端口，内核就永远起不来了。
  final requested = preferredPortFromEnv(env) ??
      readPreferredPortFile(directory: directory ?? _homeDir());
  final port = await pickMagpiePort(preferred: requested ?? preferred, canBind: canBind);
  final endpoint = MagpieEndpoint.ofPort(port);
  try {
    final home = directory ?? _homeDir();
    final patch = home.isEmpty ? null : writeMagpieEndpointPatch(endpoint, directory: home);
    return MagpieLaunchPlan(endpoint: endpoint, patchPath: patch);
  } catch (_) {
    // 端点覆盖是「让首次聊天能用」的加速器，写不进去就退回装配值，不挡内核启动。
    return MagpieLaunchPlan(endpoint: endpoint, patchPath: null);
  }
}

String _homeDir() {
  final home = Platform.environment['HOME'];
  if (home == null || home.isEmpty) return '';
  return _join(home, ['.ondra']);
}
