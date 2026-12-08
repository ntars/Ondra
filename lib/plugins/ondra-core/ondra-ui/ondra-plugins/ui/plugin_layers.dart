/// 装配层的「后续覆盖」折叠（W25 读取侧）。
///
/// ## 为什么页面需要这一层
///
/// 台账现象：插件页显示 108 项配置启用，而 Windows 上的最终配置已经关掉了
/// `persistent-bash`。页面只读了 profile 根那份 `cordis.patch.yml`，而内核实际
/// 会按顺序折叠**多份** patch：`package.json` 里 `dsh.profile.bundles` 指向的
/// 每个 bundle 自带一份，再加 profile 根那份，再加 `--patch` 叠加的那几份。
///
/// 后者可以关掉前者的条目（`- id: x` + `disabled: true`）。页面少了这一步，
/// 就会把「后面被关掉」的项报成「启用」。
///
/// ## 这里只做只读折叠
///
/// 写入（开关）仍然走原来那个逐行可逆的解析器：它要保证「只改目标字节、
/// 其余原样保留」。折叠视图只回答一个问题——**最终到底是启用还是关闭**。
library;

/// 一份 patch 对启停的影响。
class PluginLayerOverrides {
  const PluginLayerOverrides({
    required this.layer,
    required this.disabled,
    required this.enabled,
  });

  /// 层名（文件名或 bundle 名），出问题时要能指回是哪一层关的。
  final String layer;

  /// 这一层明确关掉的 id。
  final Set<String> disabled;

  /// 这一层明确打开的 id。
  final Set<String> enabled;

  bool get isEmpty => disabled.isEmpty && enabled.isEmpty;

  @override
  String toString() =>
      'PluginLayerOverrides($layer, disabled: ${disabled.length}, enabled: ${enabled.length})';
}

/// 从一份 patch 文本里读出「谁被关了、谁被开了」。
///
/// 只认两种写法，够用且不会误伤：
/// - 块式：`- id: x` 之后、同一层级缩进更深的地方出现 `disabled: true`
/// - 流式：`- {id: x, disabled: true}` 这种受管模型段（不参与启停，但解析不报错）
///
/// **不解析 insert 列表里的完整条目**：那由原来的解析器负责，这里只补「覆盖」。
PluginLayerOverrides parseLayerOverrides(String source, {String layer = ''}) {
  final disabled = <String>{};
  final enabled = <String>{};
  String? current;
  var currentIndent = -1;

  int indentOf(String line) => line.length - line.trimLeft().length;

  for (final raw in source.split('\n')) {
    final line = raw.replaceAll('\r', '');
    if (line.trim().isEmpty) continue;
    if (line.trimLeft().startsWith('#')) continue;
    final trimmed = line.trim();
    final indent = indentOf(line);

    // 新条目开始：`- id: x` 或 `- {id: x, ...}`
    final blockId = RegExp(r'^-\s+id:\s*(\S+)\s*$').firstMatch(trimmed);
    if (blockId != null) {
      current = _unquote(blockId.group(1)!);
      currentIndent = indent;
      continue;
    }
    final flow = RegExp(r'^-\s*\{(.*)\}\s*$').firstMatch(trimmed);
    if (flow != null) {
      final body = flow.group(1)!;
      // 两种写法都认：受管模型段是 JSON（键值都带引号），手写的是裸标量。
      final idMatch =
          RegExp(r'"id"\s*:\s*"([^"]+)"').firstMatch(body) ??
          RegExp(r'(?:^|,)\s*id\s*:\s*([^,}\s]+)').firstMatch(body);
      final offMatch =
          RegExp(r'"disabled"\s*:\s*(true|false)').firstMatch(body) ??
          RegExp(r'(?:^|,)\s*disabled\s*:\s*(true|false)').firstMatch(body);
      if (idMatch != null && offMatch != null) {
        final id = _unquote(idMatch.group(1)!);
        (offMatch.group(1) == 'true' ? disabled : enabled).add(id);
      }
      current = null;
      continue;
    }

    // 块内字段：只在比 `- id` 更深的位置生效。
    if (current != null && indent > currentIndent) {
      final disabledField = RegExp(r'^disabled:\s*(true|false)\s*$').firstMatch(trimmed);
      if (disabledField != null) {
        (disabledField.group(1) == 'true' ? disabled : enabled).add(current);
        continue;
      }
      // 同级的新字段（如 config:）不结束条目；更浅的缩进才结束。
      continue;
    }
    if (current != null && indent <= currentIndent && !trimmed.startsWith('-')) {
      current = null;
    }
  }

  return PluginLayerOverrides(
    layer: layer,
    disabled: disabled,
    enabled: enabled,
  );
}

String _unquote(String value) {
  final trimmed = value.trim();
  if (trimmed.length >= 2 &&
      ((trimmed.startsWith("'") && trimmed.endsWith("'")) ||
          (trimmed.startsWith('"') && trimmed.endsWith('"')))) {
    return trimmed.substring(1, trimmed.length - 1);
  }
  return trimmed;
}

/// 按装载顺序折叠所有覆盖层，得到每个 id 的**最终**启停状态。
///
/// 后面的层覆盖前面的层。没有被任何层提到的 id 不在结果里（由调用方按
/// 「它自己声明的 enabled」处理）。
Map<String, bool> foldLayerOverrides(List<PluginLayerOverrides> layers) {
  final finalState = <String, bool>{};
  for (final layer in layers) {
    for (final id in layer.enabled) {
      finalState[id] = true;
    }
    for (final id in layer.disabled) {
      finalState[id] = false;
    }
  }
  return finalState;
}
