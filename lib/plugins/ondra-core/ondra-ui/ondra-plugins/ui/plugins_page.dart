import 'dart:async';

import 'package:material_ui/material_ui.dart' hide Text;
import 'package:ondra/plugins/ondra-extensions/ondra-daily-life/ui/daily_life_pane.dart';

import '../../../../../../app/platform_capabilities.dart';
import '../../../../../design/text_i18n.dart';

import './plugin_config_catalog.dart';
import './plugin_config_dialog.dart';
import './plugin_display_names.dart';
import './plugins_client.dart';
import './profile_plugins.dart';
import '../../../../../design/dialog.dart';
import '../../../../../design/glyph.dart';
import '../../../../../design/page_frame.dart';
import '../../../../../design/primitives.dart';
import '../../../../../design/skin.dart';
import '../../../../../design/tokens.dart';

/// 插件扩展：**按 `lib/plugins` 的四个分类归档**，不是一条平铺的长表。
///
/// 分类与目录一一对应，装进来的东西落在哪，页面上就归到哪：
///
/// | 分类 | 目录 | 规则 |
/// |---|---|---|
/// | 应用核心 | `cordis/` | 框架本体，所有插件都挂在它上面 |
/// | 核心插件 | `ondra-core/` | 随包默认加载，不可关闭 |
/// | 对话内核 | `dsh-base/` | agent 循环与会话，随包加载 |
/// | 扩展插件 | `ondra-extensions/` | 随包附带，可以关 |
/// | 自定义插件 | `ondra-custom/` | 用户自己装的（如 `dsh-xxx`），可以关 |
///
/// 空的分类也照样列出来：它回答「装进来的插件会落在哪」，藏起来反而让人以为
/// 只有这些。开关只对可关闭的分类出现——关掉框架或内核等于关掉应用本身。
class PluginsPage extends StatefulWidget {
  const PluginsPage({super.key, this.client});

  final PluginsClient? client;

  @override
  State<PluginsPage> createState() => _PluginsPageState();
}

class _PluginsPageState extends State<PluginsPage> {
  static const _dailyLifeId = 'ondra-daily-life';
  String _query = '';
  bool _dailyLifeOpen = false;
  final _search = TextEditingController();
  final _listScroll = ScrollController();
  final _extensionsGroup = GlobalKey();

  @override
  void dispose() {
    _search.dispose();
    _listScroll.dispose();
    super.dispose();
  }

  void _showExtensions() {
    final header = _extensionsGroup.currentContext;
    if (header != null) {
      Scrollable.ensureVisible(
        header,
        duration: const Duration(milliseconds: 250),
      );
    }
  }

  void _closeDailyLife() {
    setState(() => _dailyLifeOpen = false);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _showExtensions();
    });
  }

  Future<void> _edit(OndraPluginInfo entry, PluginConfigSpec spec) async {
    final changed = await OndraDialog.show<bool>(
      context,
      PluginConfigDialog(id: entry.id, spec: spec),
    );
    if (changed == true && mounted) {
      OndraToast.show(context, '已保存。重启空谷后生效。', ok: true);
    }
  }

  @override
  void initState() {
    super.initState();
    final plugins = widget.client ?? pluginsClient;
    if (plugins.readRuntime != null) unawaited(plugins.load());
  }

  static const List<_Group> _groups = [
    _Group('framework', '应用核心', 'cordis/'),
    _Group('core', '核心插件', 'ondra-core/'),
    _Group('kernel', '对话内核', 'dsh-base/'),
    _Group('extensions', '扩展插件', 'ondra-extensions/'),
    _Group('custom', '自定义插件', 'ondra-custom/'),
  ];

  @override
  Widget build(BuildContext context) {
    final s = OndraSkin.of(context);

    final plugins = widget.client ?? pluginsClient;
    return AnimatedBuilder(
      animation: plugins,
      builder: (context, _) {
        if (_dailyLifeOpen) {
          return OndraPage(
            key: const ValueKey('daily-life-detail'),
            title: pluginDisplayName(_dailyLifeId, '每日生活'),
            scroll: false,
            actions: [
              OndraSmallButton(
                label: '返回插件扩展',
                filled: false,
                onTap: _closeDailyLife,
              ),
            ],
            child: const Material(
              type: MaterialType.transparency,
              child: DailyLifePane(),
            ),
          );
        }
        final entries = plugins.entries.where((entry) {
          if (_query.isEmpty) return true;
          final title = pluginConfigCatalog[entry.id]?.title ?? '';
          final name = pluginDisplayName(entry.id, entry.name);
          return '$name ${entry.name} ${entry.id} $title'
              .toLowerCase()
              .contains(_query);
        }).toList();

        return OndraPage(
          key: const ValueKey('plugins-list'),
          title: '插件扩展',
          scroll: false,
          padding: EdgeInsets.zero,
          actions: [
            if (entries.any((entry) => entry.group == 'extensions'))
              OndraSmallButton(
                label: '跳到扩展插件',
                filled: false,
                onTap: _showExtensions,
              ),
          ],
          subtitle: _query.isNotEmpty
              ? '${entries.length} 项匹配'
              : entries.isEmpty
              ? '清单未加载'
              // W25：「配置启用」与「实际启动」必须分开说。合成一句会让
              // 「108 项已启用、实际却关着持续命令行」看起来完全正常。
              : '${entries.length} 项 · ${plugins.enabledCount} 项配置启用 · '
                    '${pluginRuntimeSummary([for (final e in entries) (enabled: e.enabled, runtime: e.runtime)])}',
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (plugins.entries.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.fromLTRB(28, 0, 28, 14),
                  child: OndraField(
                    controller: _search,
                    hint: '搜索插件',
                    height: 40,
                    fontSize: 13,
                    prefixIcon: Glyph(Glyphs.search, size: 16, color: s.ink40),
                    onChanged: (text) {
                      if (_listScroll.hasClients) _listScroll.jumpTo(0);
                      setState(() => _query = text.trim().toLowerCase());
                    },
                  ),
                ),
              Expanded(
                child: OndraScroll(
                  controller: _listScroll,
                  thumbVisibility: true,
                  padding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
                  child: _pluginList(s, entries, plugins),
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _pluginList(
    OndraSkin s,
    List<OndraPluginInfo> entries,
    PluginsClient plugins,
  ) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      if (plugins.error != null)
        Padding(
          padding: const EdgeInsets.fromLTRB(8, 0, 8, 10),
          child: Text(
            plugins.error!,
            style: ondraText(11, color: s.ink40, height: 16 / 11),
          ),
        ),
      if (plugins.notice != null)
        Padding(
          padding: const EdgeInsets.fromLTRB(8, 0, 8, 10),
          child: Text(
            plugins.notice!,
            style: ondraText(11, color: s.ink40, height: 16 / 11),
          ),
        ),
      for (var g = 0; g < _groups.length; g++)
        if (_query.isEmpty ||
            entries.any((entry) => entry.group == _groups[g].key)) ...[
          if (g > 0) const SizedBox(height: 22),
          _GroupHeader(
            key: _groups[g].key == 'extensions' ? _extensionsGroup : null,
            group: _groups[g],
            count: entries.where((e) => e.group == _groups[g].key).length,
          ),
          ..._rowsOf(s, entries, _groups[g].key, plugins),
        ],
      const SizedBox(height: 22),
      Text(
        '启动状态来自当前内核，开关表示下次启动采用的设置。'
        '身份、路径、持久化存储、人设与运行时等基础项受保护；'
        '仍被已启用插件依赖的条目会拒绝关闭。\n'
        '开关只修改本机 profile 的完整条目，下次重启内核后生效。'
        '不会自动重启或中断对话；请等待当前回复完成后再重启应用。',
        style: ondraText(11, color: s.ink30, height: 16 / 11),
      ),
    ],
  );

  List<Widget> _rowsOf(
    OndraSkin s,
    List<OndraPluginInfo> entries,
    String key,
    PluginsClient plugins,
  ) {
    final items = entries.where((e) => e.group == key).toList();
    if (items.isEmpty) {
      return [
        Padding(
          padding: const EdgeInsets.fromLTRB(8, 2, 8, 0),
          child: Text(
            '暂无插件',
            style: ondraText(12, color: s.ink25, height: 18 / 12),
          ),
        ),
      ];
    }
    return [
      for (var i = 0; i < items.length; i++) ...[
        if (i > 0) _InsetHairline(color: s.lineFaint),
        _row(items[i], plugins),
      ],
    ];
  }

  Widget _row(OndraPluginInfo entry, PluginsClient plugins) {
    final spec = pluginConfigCatalog[entry.id];
    final canConfigureDailyLife =
        entry.id == _dailyLifeId &&
        entry.profileBacked &&
        entry.enabled &&
        ondraCapabilities.localModel;
    return _PluginRow(
      key: ValueKey(entry.id),
      entry: entry,
      onChanged: plugins.saving
          ? null
          : (value) => plugins.toggle(entry.id, value),
      onConfigure: canConfigureDailyLife
          ? () => setState(() => _dailyLifeOpen = true)
          : entry.profileBacked && spec != null && ondraCapabilities.localModel
          ? () => _edit(entry, spec)
          : null,
    );
  }
}

/// 一个分类：标签 + 目录名 + 条数。目录名用等宽感的灰字，和标签的层级分开。
class _Group {
  const _Group(this.key, this.label, this.path);

  final String key;
  final String label;
  final String path;
}

class _GroupHeader extends StatelessWidget {
  const _GroupHeader({super.key, required this.group, required this.count});

  final _Group group;
  final int count;

  @override
  Widget build(BuildContext context) {
    final s = OndraSkin.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
      child: Row(
        children: [
          Text(
            group.label,
            style: ondraText(
              11,
              weight: 600,
              color: s.ink60,
              height: 14 / 11,
              spacing: 0.3,
            ),
          ),
          const SizedBox(width: 6),
          Text(
            group.path,
            style: ondraText(10, color: s.ink25, height: 14 / 10),
          ),
          const Spacer(),
          Text(
            '$count 项',
            style: ondraText(10, color: s.ink25, height: 14 / 10),
          ),
        ],
      ),
    );
  }
}

/// 让出图标宽度的发丝线：8 内距 + 30 图标 + 12 间距。
class _InsetHairline extends StatelessWidget {
  const _InsetHairline({required this.color});

  final Color color;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(left: 50),
      child: OndraHairline(color: color),
    );
  }
}

/// 插件图标：**统一用空谷自己的应用图标**（白底圆角 + 标记），
/// 只有 dsh 内核例外——它是上游的内核，用官方图标，一眼能和空谷的区分开。
class _PluginIcon extends StatelessWidget {
  const _PluginIcon({required this.kind});

  final String kind;

  @override
  Widget build(BuildContext context) {
    final s = OndraSkin.of(context);
    return Container(
      width: 30,
      height: 30,
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(7),
        // 白底图标在白底卡片上会「浮不起来」，靠一圈发丝线定边界。
        border: Border.all(color: s.lineFaint),
      ),
      child: kind == 'kernel'
          ? Image.asset(
              'assets/icons/dsh.png',
              width: 30,
              height: 30,
              fit: BoxFit.cover,
              filterQuality: FilterQuality.high,
            )
          : const Glyph(Glyphs.plugin, size: 30),
    );
  }
}

class _PluginRow extends StatefulWidget {
  const _PluginRow({
    super.key,
    required this.entry,
    required this.onChanged,
    this.onConfigure,
  });

  final OndraPluginInfo entry;
  final ValueChanged<bool>? onChanged;
  final VoidCallback? onConfigure;

  @override
  State<_PluginRow> createState() => _PluginRowState();
}

class _PluginRowState extends State<_PluginRow> {
  bool _hover = false;

  void _showDescription() {
    final entry = widget.entry;
    final skin = OndraSkin.of(context);
    unawaited(
      OndraDialog.show<void>(
        context,
        OndraDialog(
          title: pluginDisplayName(entry.id, entry.name),
          width: 480,
          content: SelectionArea(
            child: Text(
              entry.fullDescription.isEmpty
                  ? '此插件没有提供说明。'
                  : entry.fullDescription,
              style: ondraText(13, color: skin.ink60, height: 20 / 13),
            ),
          ),
          actions: const [OndraDialogButton(label: '关闭')],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final s = OndraSkin.of(context);
    final e = widget.entry;
    final name = pluginDisplayName(e.id, e.name);

    return InkWell(
      onTap: _showDescription,
      onHover: (hover) => setState(() => _hover = hover),
      borderRadius: BorderRadius.circular(OndraRadius.md),
      hoverColor: Colors.transparent,
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 120),
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 9),
        decoration: BoxDecoration(
          color: _hover ? s.fillHover : Colors.transparent,
          borderRadius: BorderRadius.circular(OndraRadius.md),
        ),
        child: Row(
          children: [
            _PluginIcon(kind: e.kind),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Flexible(
                        child: Text(
                          name,
                          style: ondraText(
                            13,
                            weight: 500,
                            color: e.enabled ? s.ink : s.ink60,
                            height: 18 / 13,
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                      Text(
                        e.version == '-' ? '版本未知' : 'v${e.version}',
                        style: ondraText(10, color: s.ink25, height: 18 / 10),
                      ),
                    ],
                  ),
                  const SizedBox(height: 2),
                  if (e.runtime != PluginRuntimeState.unknown)
                    Text(switch (e.runtime) {
                      PluginRuntimeState.running => '内核已启动',
                      PluginRuntimeState.stopped => '内核未启动',
                      PluginRuntimeState.policyBlocked => '平台策略已关闭',
                      PluginRuntimeState.unknown => '',
                    }, style: ondraText(11, color: s.ink60)),
                  Text(
                    e.desc,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: ondraText(12, color: s.ink60, height: 17 / 12),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 10),
            if (widget.onConfigure != null) ...[
              Semantics(
                label: '配置${pluginConfigCatalog[e.id]?.title ?? name}',
                child: OndraSmallButton(
                  label: '配置',
                  height: 28,
                  filled: false,
                  onTap: widget.onConfigure,
                ),
              ),
              const SizedBox(width: 8),
            ],
            // 框架 / 内核 / 核心插件：显示状态而不是开关；扩展与自定义才给开关。
            if (e.switchable)
              OndraSwitch(value: e.enabled, onChanged: widget.onChanged)
            else
              Tooltip(
                message: e.blockedReason ?? '随包清单项，没有独立的装配开关',
                child: Text(
                  e.profileBacked
                      ? (e.enabled ? '已启用 · 受保护' : '已禁用 · 受保护')
                      : '随包声明',
                  style: ondraText(11, color: s.ink30, height: 18 / 11),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
