import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/app/keychain.dart';
import 'package:ondra/app/model_api_connection_io.dart';

void main() {
  test('保存、重新打开和切回自动连接，同一服务可沿用密钥', () async {
    final home = Directory.systemTemp.createTempSync('ondra-model-api-');
    Keychain.debugDshHomeOverride = home.path;
    addTearDown(() {
      Keychain.debugDshHomeOverride = null;
      home.deleteSync(recursive: true);
    });
    final first = ModelApiConnection('https://one.example/v1/', 'a/b');
    await first.save('test-only-key', dshHome: home.path);
    final reopened = ModelApiConnection.load(home.path)!;
    expect(reopened.modelId, 'a/b');
    expect(reopened.baseUrl, 'https://one.example/v1');
    final patch = ModelApiConnection.patchFile(home.path).readAsStringSync();
    expect(patch, isNot(contains('test-only-key')));
    final entries = jsonDecode(patch) as List;
    final route = entries[0]['config']['providers'][ModelApiConnection.provider];
    final source = entries[1]['insert'].single;
    expect(source['name'], '@ondra/cordis-plugin-ondra-magpie/user-api');
    expect(source['inject'], ['llm', 'magpie']);
    expect(source['config']['model'], reopened.modelId);
    expect(await Keychain.read(route['apiKeyEnv'] as String), 'test-only-key');

    await ModelApiConnection(first.baseUrl, 'c').save('', dshHome: home.path);
    await expectLater(
      ModelApiConnection(
        'https://two.example/v1',
        'd',
      ).save('', dshHome: home.path),
      throwsFormatException,
    );
    expect(ModelApiConnection.load(home.path)!.modelId, 'c');
    ModelApiConnection.useAutomatic(home.path);
    expect(ModelApiConnection.load(home.path), isNull);
  });
}
