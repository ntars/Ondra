import 'profile_plugins_stub.dart'
    if (dart.library.io) 'profile_plugins_io.dart'
    as impl;

/// 一个插件「实际有没有跑起来」（W25）。
///
/// 与 [ProfilePluginEntry.enabled] 是两件事，必须分开显示：
/// **配置里启用**只说明装配层写了它，**实际启动**要看内核那一侧。
///
/// 台账里的现象正是这两件事被合成一列：页面显示 108 项「已启用」，而 Windows
/// 上的实际配置已经关掉了 `persistent-bash`——用户看到的是一个自相矛盾的界面。
enum PluginRuntimeState {
  /// 连不上内核 / 内核没报告这一项。**这是诚实的默认值**，不是「没在跑」。
  unknown,

  /// 内核报告已加载。
  running,

  /// 配置启用但内核没加载（依赖缺失、启动时抛错、被后续层关掉）。
  stopped,

  /// 被平台策略挡住（Windows 沙箱授权不足时持续命令行就是这种）。
  policyBlocked,
}

/// 这一状态该怎么显示。
///
/// 刻意不把 [PluginRuntimeState.unknown] 说成「未启用」：那是在编一个数据让界面
/// 看起来完整，而用户会据此去排查一个根本不存在的故障。
String pluginRuntimeLabel(PluginRuntimeState state) => switch (state) {
  PluginRuntimeState.unknown => '运行状态未知',
  PluginRuntimeState.running => '已启动',
  PluginRuntimeState.stopped => '配置启用，但没启动',
  PluginRuntimeState.policyBlocked => '被 Windows 策略禁用',
};

/// 页面副标题里的运行状态一句话（W25）。
///
/// 三种口径，按严重程度选出唯一一句：
/// 1. 有配置启用却没启动的 → 先报这个（这是用户真正会去查的）
/// 2. 全都不确定（连不上内核）→ 说「运行状态未知」，不说「0 项启动」
/// 3. 都正常 → 说「全部已启动」
/// 摘要只需要「配置里启用没有」和「实际跑没跑」两件事。
///
/// 用记录类型而不是直接吃 [ProfilePluginEntry]：页面上用的是
/// `OndraPluginInfo`（多一层界面信息），两个模型不该为了这一句话互相依赖。
typedef PluginRuntimeView = ({bool enabled, PluginRuntimeState runtime});

bool pluginRuntimeMismatch(PluginRuntimeView view) =>
    view.enabled &&
    (view.runtime == PluginRuntimeState.stopped ||
        view.runtime == PluginRuntimeState.policyBlocked);

String pluginRuntimeSummary(List<PluginRuntimeView> entries) {
  if (entries.isEmpty) return '运行状态未知';
  final stuck = entries.where(pluginRuntimeMismatch).length;
  if (stuck > 0) return '$stuck 项配置启用但没启动';
  if (entries.every((e) => e.runtime == PluginRuntimeState.unknown)) {
    return '运行状态未知';
  }
  final running = entries
      .where((e) => e.runtime == PluginRuntimeState.running)
      .length;
  final blocked = entries
      .where((e) => e.runtime == PluginRuntimeState.policyBlocked)
      .length;
  if (blocked > 0) return '$running 项已启动 · $blocked 项被策略禁用';
  return '$running 项已启动';
}

/// 装配层声明，不是运行时加载状态。版本与简介来自本机 package.json。
class ProfilePluginEntry {
  const ProfilePluginEntry({
    required this.id,
    required this.package,
    required this.version,
    required this.desc,
    required this.enabled,
    this.blockedReason,
    this.runtime = PluginRuntimeState.unknown,
  });

  final String id;
  final String package;
  final String version;
  final String desc;
  final bool enabled;

  /// 必要基础依赖、插件组或不能安全编辑的条目不给开关。
  final String? blockedReason;

  /// 实际运行状态（W25）。默认 [PluginRuntimeState.unknown]：没有内核的答复时
  /// 不许替它回答。界面据此单列一栏，与「配置启用」分开。
  final PluginRuntimeState runtime;

  /// 两个数字会不会对不上——对不上时界面该提示「配置与运行不一致」。
  bool get mismatch =>
      enabled && (runtime == PluginRuntimeState.stopped || runtime == PluginRuntimeState.policyBlocked);
}

/// 既按 id 也按包名保护，避免更换装配 id 后绕过保护。
String? profilePluginProtection(String id, String package) {
  const foundations = {
    'cordis',
    'dsh-base',
    'ondra-identity',
    'ondra-path-layout',
    'ondra-store',
    'ondra-storage',
    'ondra-store-sqlite',
    'ondra-store-json',
    'ondra-memory-core',
    'ondra-persona',
    'ondra-runtime',
    'ondra-process-host',
    'ondra-boot-settle',
    'ondra-config-schema',
    'ondra-privacy',
    'magpie',
    'ondra-dialogue',
    'ondra-dialogue-protocol',
  };
  final packageId = package.startsWith('@ondra/cordis-plugin-')
      ? package.substring('@ondra/cordis-plugin-'.length)
      : package;
  bool necessary(String value) =>
      foundations.contains(value) ||
      value.startsWith('ondra-persona-') ||
      value.startsWith('ondra-runtime-') ||
      value.startsWith('dsh-runtime') ||
      value == '@deepseek-ai/dsh' ||
      value.startsWith('@deepseek-ai/dsh-') ||
      value.startsWith('@cordisjs/');
  if (necessary(id) || necessary(packageId)) return '必要基础依赖，不允许在此启停';
  // 真正的 profile 默认关闭此后端：启用会抢占 sqlite，导致记忆只留在内存。
  if (id == 'ondra-store-memory' || packageId == 'ondra-store-memory') {
    return '内存后端会与持久化存储冲突，不允许在此启用';
  }
  return null;
}

class ProfilePluginWriteResult {
  const ProfilePluginWriteResult.success() : error = null;
  const ProfilePluginWriteResult.failure(this.error);

  final String? error;
  bool get ok => error == null;
}

/// 未安装 profile 返回空；读取失败或不支持的结构抛错，由 UI 如实呈现。
Future<List<ProfilePluginEntry>> readProfilePlugins() =>
    impl.readProfilePlugins();

/// 完整条目块的可逆启停；保存前重新校验基础项与显式 inject 依赖。
/// 不重启内核：调用者须说明下次重启生效，不得中断进行中的对话。
Future<ProfilePluginWriteResult> updateProfilePluginEnabled(
  String id,
  bool enabled,
) => impl.updateProfilePluginEnabled(id, enabled);

/// 保留已有布尔接口；界面使用上面的详细结果显示拒绝/写盘失败原因。
Future<bool> setProfilePluginEnabled(String id, bool enabled) async =>
    (await updateProfilePluginEnabled(id, enabled)).ok;

Future<String?> readBundledKernelVersion() => impl.readBundledKernelVersion();
