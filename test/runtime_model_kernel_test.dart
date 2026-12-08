@Timeout(Duration(minutes: 2))
library;

import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/app/magpie_endpoint.dart';
import 'package:ondra/app/model_api_connection_io.dart';
import 'package:ondra/app/keychain.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/transport/stdio_transport_io.dart';

/// P1 后的「覆盖进内核」边界测试。
///
/// 旧版这里从设置页 `ModelClient` 取配置、由 Dart 写 profile 受管段；那段代码
/// 已随 §17.4.1 删除。现在覆盖由 profile 里的 magpie 插件提供，Dart 侧要保证
/// 的是：**内核进程拿到的启动参数 / DSH_HOME 指向哪一份 profile，以及那份
/// profile 里的覆盖确实在启动前就位**。插件侧的选路语义由 P2 的
/// `check_model_hub.mjs` 验；这里不伪造一个还没有的服务。
void main() {
  late String node;

  setUpAll(() async {
    final result = await Process.run('node', ['-p', 'process.execPath']);
    expect(result.exitCode, 0, reason: '协议 fixture 需要本机 Node.js');
    node = (result.stdout as String).trim();
  });

  late Directory home;

  setUp(() async {
    home = await Directory.systemTemp.createTemp('ondra-kernel-override-');
  });

  tearDown(() async {
    await home.delete(recursive: true);
  });

  List<Map<String, dynamic>> records() =>
      File('${home.path}/protocol.jsonl')
          .readAsLinesSync()
          .where((line) => line.isNotEmpty)
          .map((line) => jsonDecode(line) as Map<String, dynamic>)
          .toList();

  Map<String, dynamic> startOf(String marker) {
    final trace = records()
        .where(
          (record) => record['event'] == 'start' && record['marker'] == marker,
        )
        .toList();
    expect(trace, hasLength(1), reason: '应当正好启动一次内核：$marker');
    return trace.single;
  }

  Future<StdioDshTransport> boot({
    required String label,
    required String baseUrl,
  }) async {
    final dshHome = '${home.path}/$label-dsh';
    final profile = Directory('$dshHome/profiles/ondra')
      ..createSync(recursive: true);
    // 这就是插件侧写进 profile 的覆盖：Dart 不再解析它，只保证内核读到这一份。
    File('${profile.path}/cordis.patch.yml').writeAsStringSync('''
- insert:
    - id: llm-magpie
      name: '@ondra/cordis-plugin-ondra-magpie'
      config:
        providers:
          magpie:
            baseURL: $baseUrl
            apiKeyEnv: MAGPIE_API_KEY
''');
    final transport = StdioDshTransport(
      inheritLoginShellEnvironment: false,
      // 端口探测会真实 bind 3425：开发机同时开着另一个 Ondra 时这里会换端口，
      // 测试不该因此变红。固定成默认端口 + 不出 patch，把变量关掉。
      magpiePlan: () async => const MagpieLaunchPlan(
        endpoint: MagpieEndpoint(
          port: MagpieEndpoint.defaultPort,
          baseUrl: MagpieEndpoint.defaultBaseUrl,
        ),
        patchPath: null,
      ),
      binary: node,
      binaryArgs: [
        File('test/support/stdio_protocol_fixture.mjs').absolute.path,
        '--fixture-argument',
      ],
      environment: {
        'HOME': home.path,
        'USERPROFILE': home.path,
        'PATH': Platform.environment['PATH'] ?? '',
        if (Platform.environment['SystemRoot'] case final String root)
          'SystemRoot': root,
        'ONDRA_DSH_HOME': dshHome,
        'FIXTURE_HOME': home.path,
        'FIXTURE_MARKER': 'override-$label',
        'MAGPIE_API_KEY': 'injected-test-secret',
      },
    );
    addTearDown(transport.close);
    await transport.connect();
    expect(transport.lastError, isNull);
    return transport;
  }

  test('profile 里的模型覆盖随 --profile 与 DSH_HOME 进入内核启动参数', () async {
    const baseUrl = 'http://127.0.0.1:18081/v1';
    await boot(label: 'first', baseUrl: baseUrl);
    final start = startOf('override-first');

    expect(start['args'], ['--fixture-argument', '--profile', 'ondra']);
    expect(start['dshHome'], '${home.path}/first-dsh');
    expect(
      File('${home.path}/first-dsh/profiles/ondra/cordis.patch.yml')
          .readAsStringSync(),
      contains('baseURL: $baseUrl'),
    );
    final initialize = records()
        .where(
          (record) =>
              record['event'] == 'request' && record['method'] == 'initialize',
        )
        .single;
    expect(initialize['params']['provider'], 'magpie');
    expect(initialize['params']['model'], 'group/ntars');
  });

  test('用户填写的 API 随启动 patch 和 initialize 一起生效', () async {
    final dshHome = '${home.path}/custom-dsh';
    Keychain.debugDshHomeOverride = dshHome;
    addTearDown(() => Keychain.debugDshHomeOverride = null);
    final route = ModelApiConnection(
      'http://127.0.0.1:18081/v1',
      'custom/model',
    );
    await route.save('fixture-only', dshHome: dshHome);
    await boot(label: 'custom', baseUrl: 'http://127.0.0.1:3425/v1');
    final start = startOf('override-custom');
    expect(start['args'], [
      '--fixture-argument',
      '--profile',
      'ondra',
      '--patch',
      ModelApiConnection.patchFile(dshHome).path,
    ]);
    final params = records().singleWhere(
      (r) => r['method'] == 'initialize',
    )['params'];
    expect(params['provider'], ModelApiConnection.provider);
    expect(params['model'], route.modelId);
  });

  test('换一份 profile 覆盖后重启，内核拿到的是新地址而不是旧快照', () async {
    await boot(label: 'first', baseUrl: 'http://127.0.0.1:18081/v1');
    await boot(label: 'second', baseUrl: 'http://127.0.0.1:28082/v1');

    final first = startOf('override-first');
    final second = startOf('override-second');
    expect(first['dshHome'], isNot(second['dshHome']));
    expect(second['args'], contains('ondra'));
    expect(
      File('${home.path}/second-dsh/profiles/ondra/cordis.patch.yml')
          .readAsStringSync(),
      contains('baseURL: http://127.0.0.1:28082/v1'),
    );
    expect(
      File('${home.path}/first-dsh/profiles/ondra/cordis.patch.yml')
          .readAsStringSync(),
      isNot(contains('baseURL: http://127.0.0.1:28082/v1')),
    );
  });
}
