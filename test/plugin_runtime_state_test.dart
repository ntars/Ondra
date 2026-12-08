import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-plugins/ui/profile_plugins.dart';

/// W25：配置启用 ≠ 实际启动。
///
/// 台账现象：「页面显示 108 项配置启用，Windows 最终配置却关闭了 `persistent-bash`；
/// 页面读到的清单少算后续覆盖配置」。这一列被合成一句，界面就会自相矛盾。
///
/// 这里钉的是口径：没有内核答复时说「运行状态未知」，不许把「没测到」画成「没启动」，
/// 也不许把「配置里开着」说成「已启动」。
void main() {
  group('运行状态口径（W25）', () {
    test('连不上内核时说未知，不说 0 项启动', () {
      final summary = pluginRuntimeSummary([
        (enabled: true, runtime: PluginRuntimeState.unknown),
        (enabled: false, runtime: PluginRuntimeState.unknown),
      ]);
      expect(summary, '运行状态未知');
      expect(summary.contains('0 项'), isFalse);
    });

    test('配置启用但没启动的项优先报出来', () {
      final summary = pluginRuntimeSummary([
        (enabled: true, runtime: PluginRuntimeState.running),
        (enabled: true, runtime: PluginRuntimeState.stopped),
        (enabled: true, runtime: PluginRuntimeState.stopped),
      ]);
      expect(summary, '2 项配置启用但没启动');
    });

    test('被策略禁用也算「没启动」（persistent-bash 那种）', () {
      final summary = pluginRuntimeSummary([
        (enabled: true, runtime: PluginRuntimeState.policyBlocked),
      ]);
      expect(summary, '1 项配置启用但没启动');
    });

    test('配置里本来就关着的项不算不一致', () {
      expect(
        pluginRuntimeMismatch((enabled: false, runtime: PluginRuntimeState.stopped)),
        isFalse,
      );
      final summary = pluginRuntimeSummary([
        (enabled: false, runtime: PluginRuntimeState.stopped),
        (enabled: true, runtime: PluginRuntimeState.running),
      ]);
      expect(summary, '1 项已启动');
    });

    test('全部启动如实说', () {
      final summary = pluginRuntimeSummary([
        (enabled: true, runtime: PluginRuntimeState.running),
        (enabled: true, runtime: PluginRuntimeState.running),
      ]);
      expect(summary, '2 项已启动');
    });

    test('有被策略禁用但没配置启用的项时单独数出来', () {
      final summary = pluginRuntimeSummary([
        (enabled: true, runtime: PluginRuntimeState.running),
        (enabled: false, runtime: PluginRuntimeState.policyBlocked),
      ]);
      // 关着的项被策略禁用不构成「配置与运行不一致」，但要让人看见它被挡住了。
      expect(summary.contains('策略禁用'), isTrue);
    });

    test('空清单说未知，不报错', () {
      expect(pluginRuntimeSummary(const []), '运行状态未知');
    });
  });

  group('状态文案（W25）', () {
    test('未知不许说成「未启用」', () {
      final label = pluginRuntimeLabel(PluginRuntimeState.unknown);
      expect(label, '运行状态未知');
      expect(label.contains('未启用'), isFalse);
    });

    test('四种状态各有各的说法，互不混淆', () {
      final labels = PluginRuntimeState.values.map(pluginRuntimeLabel).toSet();
      expect(labels.length, PluginRuntimeState.values.length);
    });

    test('被策略禁用要说出「Windows 策略」', () {
      expect(pluginRuntimeLabel(PluginRuntimeState.policyBlocked), '被 Windows 策略禁用');
    });
  });
}
