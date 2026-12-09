import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/app/magpie_endpoint.dart';

void main() {
  late Directory temp;

  setUp(() {
    temp = Directory.systemTemp.createTempSync('ondra-magpie-endpoint-');
  });

  tearDown(() {
    if (temp.existsSync()) temp.deleteSync(recursive: true);
  });

  group('MagpieEndpoint.parse', () {
    test('解析插件落盘的完整记录', () {
      final parsed = MagpieEndpoint.parse(
        jsonEncode({'port': 41837, 'baseURL': 'http://127.0.0.1:41837/v1', 'at': 1700000000000}),
      );
      expect(parsed, isNotNull);
      expect(parsed!.port, 41837);
      expect(parsed.baseUrl, 'http://127.0.0.1:41837/v1');
      expect(parsed.at, 1700000000000);
      expect(parsed.needsOverride, isTrue);
    });

    test('端口是默认值时不认为需要覆盖', () {
      final parsed = MagpieEndpoint.parse(
        jsonEncode({'port': 3425, 'baseURL': 'http://127.0.0.1:3425/v1'}),
      );
      expect(parsed!.needsOverride, isFalse);
    });

    test('缺 baseURL 时按端口拼（插件只写了 port 也不会瞎指）', () {
      final parsed = MagpieEndpoint.parse(jsonEncode({'port': 40000}));
      expect(parsed!.baseUrl, 'http://127.0.0.1:40000/v1');
    });

    test('坏 JSON 返回 null 而不是抛', () {
      expect(MagpieEndpoint.parse('{not json'), isNull);
      expect(MagpieEndpoint.parse(''), isNull);
      expect(MagpieEndpoint.parse('[]'), isNull);
    });

    test('端口越界或缺失返回 null', () {
      expect(MagpieEndpoint.parse(jsonEncode({'port': 0})), isNull);
      expect(MagpieEndpoint.parse(jsonEncode({'port': 70000})), isNull);
      expect(MagpieEndpoint.parse(jsonEncode({'baseURL': 'http://127.0.0.1:1/v1'})), isNull);
    });

    test('端点不是环回时拒绝（本机模型只该监听环回）', () {
      expect(
        MagpieEndpoint.parse(jsonEncode({'port': 41837, 'baseURL': 'http://0.0.0.0:41837/v1'})),
        isNull,
      );
      expect(
        MagpieEndpoint.parse(jsonEncode({'port': 41837, 'baseURL': 'http://10.0.0.5:41837/v1'})),
        isNull,
      );
    });

    test('localhost 也接受', () {
      final parsed = MagpieEndpoint.parse(
        jsonEncode({'port': 41837, 'baseURL': 'http://localhost:41837/v1'}),
      );
      expect(parsed, isNotNull);
    });
  });

  group('magpieEndpointPath', () {
    test('默认落在 ~/.ondra/magpie-endpoint.json', () {
      final path = magpieEndpointPath(home: '/home/tester');
      // 路径拼接走 Platform.pathSeparator（Windows 上是 `\`），断言也用平台方法，
      // 否则这条用例只在 POSIX 上成立。
      expect(
        path,
        '/home/tester${Platform.pathSeparator}.ondra'
        '${Platform.pathSeparator}magpie-endpoint.json',
      );
    });
  });

  group('readMagpieEndpoint', () {
    test('文件不存在时返回 null', () {
      expect(readMagpieEndpoint(path: '${temp.path}/nope.json'), isNull);
    });

    test('读到插件写的真实内容', () {
      final file = File('${temp.path}/magpie-endpoint.json')
        ..writeAsStringSync(jsonEncode({'port': 41837, 'baseURL': 'http://127.0.0.1:41837/v1'}));
      final endpoint = readMagpieEndpoint(path: file.path);
      expect(endpoint?.port, 41837);
    });

    test('坏文件返回 null（不挡内核启动）', () {
      final file = File('${temp.path}/bad.json')..writeAsStringSync('{"port":');
      expect(readMagpieEndpoint(path: file.path), isNull);
    });
  });

  group('magpieEndpointPatchYaml', () {
    test('只覆盖 llm-magpie 的 baseURL 一项', () {
      final yaml = magpieEndpointPatchYaml(
        const MagpieEndpoint(port: 41837, baseUrl: 'http://127.0.0.1:41837/v1'),
      );
      expect(yaml, contains('id: llm-magpie'));
      expect(yaml, contains("name: '@deepseek-ai/dsh-llm-pi-ai'"));
      expect(yaml, contains('baseURL: http://127.0.0.1:41837/v1'));
      // 不该顺手改别的字段：api / apiKeyEnv 都留在 profile 里。
      expect(yaml, isNot(contains('apiKeyEnv')));
      expect(yaml, isNot(contains('api: openai-completions')));
      expect(yaml, isNot(contains('mode:')));
    });

    test('注释里说明怎么还原', () {
      final yaml = magpieEndpointPatchYaml(
        const MagpieEndpoint(port: 41837, baseUrl: 'http://127.0.0.1:41837/v1'),
      );
      expect(yaml, contains('删掉本文件'));
      expect(yaml, contains('3425'));
    });
  });

  group('writeMagpieEndpointPatch', () {
    test('端口不是默认值时写文件并返回路径', () {
      final path = writeMagpieEndpointPatch(
        const MagpieEndpoint(port: 41837, baseUrl: 'http://127.0.0.1:41837/v1'),
        directory: temp.path,
      );
      expect(path, isNotNull);
      expect(File(path!).existsSync(), isTrue);
      expect(File(path).readAsStringSync(), contains('41837'));
    });

    test('端点为空时不写文件', () {
      expect(writeMagpieEndpointPatch(null, directory: temp.path), isNull);
      expect(File('${temp.path}/magpie-endpoint.patch.yml').existsSync(), isFalse);
    });

    test('端口回到默认值时删掉旧 patch（否则会一直打到旧端口）', () {
      writeMagpieEndpointPatch(
        const MagpieEndpoint(port: 41837, baseUrl: 'http://127.0.0.1:41837/v1'),
        directory: temp.path,
      );
      final stale = File('${temp.path}/magpie-endpoint.patch.yml');
      expect(stale.existsSync(), isTrue);

      final path = writeMagpieEndpointPatch(
        const MagpieEndpoint(port: 3425, baseUrl: 'http://127.0.0.1:3425/v1'),
        directory: temp.path,
      );
      expect(path, isNull);
      expect(stale.existsSync(), isFalse);
    });

    test('目录不存在时自动建', () {
      final nested = '${temp.path}/a/b';
      final path = writeMagpieEndpointPatch(
        const MagpieEndpoint(port: 41837, baseUrl: 'http://127.0.0.1:41837/v1'),
        directory: nested,
      );
      expect(path, isNotNull);
      expect(File(path!).existsSync(), isTrue);
    });
  });

  group('pickMagpiePort', () {
    test('默认端口空闲时就用默认端口', () async {
      final port = await pickMagpiePort(canBind: (port) async => port == 3425);
      expect(port, 3425);
    });

    test('默认端口被占时换成系统给的端口（不是 3425）', () async {
      var asked = <int>[];
      final port = await pickMagpiePort(canBind: (port) async {
        asked.add(port);
        return false;
      });
      expect(asked, [3425]);
      expect(port, isNot(3425));
      expect(port, greaterThan(0));
    });

    test('canBind 只问一次默认端口（问两次说明逻辑在乱试）', () async {
      var calls = 0;
      await pickMagpiePort(canBind: (port) async {
        calls += 1;
        return false;
      });
      expect(calls, 1);
    });
  });

  group('自定义端口（W07）', () {
    test('环境变量指定端口就用它（不再问默认值）', () async {
      final asked = <int>[];
      final plan = await planMagpieLaunch(
        directory: temp.path,
        env: const {'ONDRA_MAGPIE_PORT': '3426'},
        canBind: (port) async {
          asked.add(port);
          return true;
        },
      );
      expect(asked, [3426]);
      expect(plan.endpoint.port, 3426);
      expect(plan.endpoint.baseUrl, 'http://127.0.0.1:3426/v1');
      expect(plan.patchPath, isNotNull);
    });

    test('用户端口文件次优先（环境变量没写时）', () async {
      File('${temp.path}/magpie-port').writeAsStringSync('4555\n');
      final asked = <int>[];
      final plan = await planMagpieLaunch(
        directory: temp.path,
        env: const {},
        canBind: (port) async {
          asked.add(port);
          return true;
        },
      );
      expect(asked, [4555]);
      expect(plan.endpoint.port, 4555);
    });

    test('环境变量盖过端口文件', () async {
      File('${temp.path}/magpie-port').writeAsStringSync('4555');
      final asked = <int>[];
      final plan = await planMagpieLaunch(
        directory: temp.path,
        env: const {'ONDRA_MAGPIE_PORT': '4600'},
        canBind: (port) async {
          asked.add(port);
          return true;
        },
      );
      expect(asked, [4600]);
      expect(plan.endpoint.port, 4600);
    });

    test('指定的端口被占时仍然起得来（退回系统空闲端口）', () async {
      final plan = await planMagpieLaunch(
        directory: temp.path,
        env: const {'ONDRA_MAGPIE_PORT': '3427'},
        canBind: (port) async => false,
      );
      expect(plan.endpoint.port, isNot(3427));
      expect(plan.endpoint.port, greaterThan(0));
    });

    test('坏端口值当没写（不猜、不抛）', () {
      expect(preferredPortFromEnv(const {'ONDRA_MAGPIE_PORT': 'abc'}), isNull);
      expect(preferredPortFromEnv(const {'ONDRA_MAGPIE_PORT': '0'}), isNull);
      expect(preferredPortFromEnv(const {'ONDRA_MAGPIE_PORT': '70000'}), isNull);
      expect(preferredPortFromEnv(const {'ONDRA_MAGPIE_PORT': ' 3425 '}), 3425);
      expect(preferredPortFromEnv(const {}), isNull);
      expect(preferredPortFromEnv(null), isNull);
    });

    test('端口文件坏掉时当没写', () {
      for (final bad in ['', '  ', 'abc', '0', '-1', '99999']) {
        File('${temp.path}/magpie-port').writeAsStringSync(bad);
        expect(readPreferredPortFile(directory: temp.path), isNull, reason: '值「$bad」应被拒');
      }
      File('${temp.path}/magpie-port').writeAsStringSync('3428  # 注：多余内容');
      expect(readPreferredPortFile(directory: temp.path), 3428);
    });

    test('端口文件不存在时返回 null', () {
      expect(readPreferredPortFile(directory: temp.path), isNull);
    });
  });

  group('planMagpieLaunch', () {
    test('端口等于默认值时不出 patch（装配值已经对了）', () async {
      final plan = await planMagpieLaunch(
        directory: temp.path,
        canBind: (port) async => true,
      );
      expect(plan.endpoint.port, 3425);
      expect(plan.patchPath, isNull);
      expect(File('${temp.path}/magpie-endpoint.patch.yml').existsSync(), isFalse);
    });

    test('端口不是默认值时出 patch，且与 endpoint 同源', () async {
      final plan = await planMagpieLaunch(
        directory: temp.path,
        canBind: (port) async => false,
      );
      expect(plan.needsPatch, isTrue);
      expect(plan.patchPath, isNotNull);
      final text = File(plan.patchPath!).readAsStringSync();
      expect(text, contains('baseURL: ${plan.endpoint.baseUrl}'));
      expect(text, contains('${plan.endpoint.port}'));
    });

    test('端口回到默认值时删掉上一次的 patch', () async {
      writeMagpieEndpointPatch(
        const MagpieEndpoint(port: 41837, baseUrl: 'http://127.0.0.1:41837/v1'),
        directory: temp.path,
      );
      final stale = File('${temp.path}/magpie-endpoint.patch.yml');
      expect(stale.existsSync(), isTrue);
      final plan = await planMagpieLaunch(
        directory: temp.path,
        canBind: (port) async => true,
      );
      expect(plan.patchPath, isNull);
      expect(stale.existsSync(), isFalse);
    });

    test('目录为空串时仍然给出端口决策（只是不落 patch）', () async {
      final plan = await planMagpieLaunch(directory: '', canBind: (port) async => true);
      expect(plan.endpoint.port, 3425);
      expect(plan.patchPath, isNull);
    });
  });
}
