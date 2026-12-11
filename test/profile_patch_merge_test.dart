import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/app/profile_patch_merge.dart';
import 'package:yaml/yaml.dart';

void main() {
  test('only an enabled, non-default legacy model address is used', () {
    String patch(String address, {bool disabled = false}) =>
        '''
- insert:
    - id: llm-magpie
      name: '@deepseek-ai/dsh-llm-pi-ai'
      disabled: $disabled
      config:
        providers:
          magpie:
            baseURL: $address
''';
    expect(
      hasCustomDesktopModelRoute(patch('http://127.0.0.1:3425/v1')),
      isFalse,
    );
    expect(
      hasCustomDesktopModelRoute(patch('http://localhost:3425/v1')),
      isFalse,
    );
    expect(
      hasCustomDesktopModelRoute(patch('http://127.0.0.1:38991/v1')),
      isTrue,
    );
    expect(
      hasCustomDesktopModelRoute(patch('https://model.example/v1')),
      isTrue,
    );
    expect(
      hasCustomDesktopModelRoute(
        patch('https://model.example/v1', disabled: true),
      ),
      isFalse,
    );
  });

  test(
    'adds new plugins in their original group and preserves local entries',
    () {
      const seed = """- insert:
    - id: first
      name: alpha
    - id: new-end
      name: end
- insert:
    - id: new-start
      name: start
    - id: second
      name: beta
""";
      const current = """- insert:
    - id: first
      name: alpha
      config: {model: custom-model}
    - id: user-extra
      name: custom
- insert:
    # Local configuration
    - id: second
      name: beta""";
      final result = mergeLaunchPatch(seed, current, {'alpha', 'beta'});
      final parsed = loadYaml(result);
      List<String> ids(int group) => [
        for (final row in parsed[group]['insert']) row['id'] as String,
      ];
      expect(ids(0), ['first', 'new-end', 'user-extra']);
      expect(ids(1), ['new-start', 'second']);
      expect(result, contains('# Local configuration'));
      expect(result, contains('custom-model'));
      expect(mergeLaunchPatch(seed, result, {'alpha', 'beta'}), result);
    },
  );
}
