import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-plugins/ui/plugin_layers.dart';

/// W25 读取侧：后续层的覆盖必须折进去。
///
/// 台账现象是「页面显示 108 项配置启用，Windows 最终配置却关闭了
/// `persistent-bash`」。页面只读了 profile 根那份 patch，而内核会按顺序折叠
/// 多份（bundle 自带 + 根 + `--patch` 叠加），后面的层能关掉前面的条目。
///
/// 这里钉住解析与折叠两条：
/// 1. `- id: x` + 块内 `disabled: true` 能被认出来；
/// 2. 后面的层覆盖前面的层（顺序即语义）。
void main() {
  group('单层解析（W25 读取侧）', () {
    test('块式 disabled: true', () {
      final layer = parseLayerOverrides('''
- id: persistent-bash
  name: '@ondra/cordis-plugin-persistent-bash'
  disabled: true
''');
      expect(layer.disabled, {'persistent-bash'});
      expect(layer.enabled, isEmpty);
    });

    test('块式 disabled: false 算打开', () {
      final layer = parseLayerOverrides('''
- id: diary
  disabled: false
''');
      expect(layer.enabled, {'diary'});
    });

    test('没写 disabled 的条目不影响启停', () {
      final layer = parseLayerOverrides('''
- id: chat
  name: '@ondra/cordis-plugin-ondra-chat'
''');
      expect(layer.isEmpty, isTrue);
    });

    test('多个条目各自归属（不会串到下一个 id 上）', () {
      final layer = parseLayerOverrides('''
- id: a
  disabled: true
- id: b
  name: '@ondra/cordis-plugin-b'
''');
      expect(layer.disabled, {'a'});
      expect(layer.disabled.contains('b'), isFalse);
    });

    test('注释与空行不影响', () {
      final layer = parseLayerOverrides('''
# 这一行被注释掉了 - id: ghost
- id: real
  # disabled: true   ← 注释里的不算
  disabled: true
''');
      expect(layer.disabled, {'real'});
    });

    test('受管模型段的流式条目能解析且不误判启停', () {
      final layer = parseLayerOverrides('''
- insert:
    - {id: app-managed-model, name: '@ondra/cordis-plugin-app-managed-model'}
''');
      expect(layer.isEmpty, isTrue);
    });

    test('流式条目带 disabled 也认', () {
      final layer = parseLayerOverrides('''
- insert:
    - {id: x, disabled: true}
''');
      expect(layer.disabled, {'x'});
    });

    test('引号包住的 id 去引号', () {
      final layer = parseLayerOverrides('''
- id: "quoted-id"
  disabled: true
''');
      expect(layer.disabled, {'quoted-id'});
    });
  });

  group('多层折叠（W25 读取侧）', () {
    test('后面的层关掉前面的启用', () {
      final state = foldLayerOverrides([
        parseLayerOverrides('''
- id: persistent-bash
  disabled: false
''', layer: 'base'),
        parseLayerOverrides('''
- id: persistent-bash
  disabled: true
''', layer: 'windows-overlay'),
      ]);
      expect(state['persistent-bash'], isFalse);
    });

    test('反过来：后面的层也能重新打开', () {
      final state = foldLayerOverrides([
        parseLayerOverrides('- id: x\n  disabled: true\n', layer: 'base'),
        parseLayerOverrides('- id: x\n  disabled: false\n', layer: 'user'),
      ]);
      expect(state['x'], isTrue);
    });

    test('没被任何层提到的 id 不在结果里（交给它自己声明的值）', () {
      final state = foldLayerOverrides([
        parseLayerOverrides('- id: a\n  disabled: true\n', layer: 'base'),
      ]);
      expect(state.containsKey('b'), isFalse);
    });

    test('三层都提到同一个 id 时以最后一层为准', () {
      final state = foldLayerOverrides([
        parseLayerOverrides('- id: x\n  disabled: false\n', layer: '1'),
        parseLayerOverrides('- id: x\n  disabled: true\n', layer: '2'),
        parseLayerOverrides('- id: x\n  disabled: true\n', layer: '3'),
      ]);
      expect(state['x'], isFalse);
    });

    test('空层列表返回空（不编造默认值）', () {
      expect(foldLayerOverrides(const []), isEmpty);
    });
  });
}
