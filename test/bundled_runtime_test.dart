import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/app/bundled_runtime.dart';
import 'package:ondra/app/runtime_seed.dart';

/// 随包运行时的**解析**与**种子铺开**。
///
/// 这两个东西是「用户打开就能说话」的前提：找不到运行时，内核就起不来；
/// profile 没铺开，内核会抛 `profile "ondra" does not exist`。
///
/// 测试只跑真实产物：`runtime/<平台>-<架构>/` 由 `tool/assemble_runtime.sh`
/// 生成，没跑过装配脚本的机器上整组跳过——不该因为「没打包」就红。
void main() {
  final runtime = ondraBundledRuntime;

  group('解析随包运行时', () {
    test('装配产物存在时，三个入口路径都指向真实文件', () {
      if (runtime == null) {
        markTestSkipped('没有 runtime/ 产物（先跑 tool/assemble_runtime.sh）');
        return;
      }
      final r = runtime!;

      expect(
        File(r.nodePath).existsSync(),
        isTrue,
        reason: 'node 应存在于 ${r.nodePath}',
      );
      expect(
        File(r.dshEntry).existsSync(),
        isTrue,
        reason: 'dsh 入口应存在于 ${r.dshEntry}',
      );
      expect(r.dshEntry, endsWith('${Platform.pathSeparator}bin.js'));

      // 三者必须同源：混用「包里的 node + 系统装的 dsh」是没法排障的状态。
      expect(r.nodePath, startsWith(r.rootDir));
      expect(r.dshEntry, startsWith(r.rootDir));
    });

    test('目录名带平台前缀，且不含 .. 这类未归一化片段', () {
      if (runtime == null) {
        markTestSkipped('没有 runtime/ 产物');
        return;
      }
      final r = runtime!;

      expect(
        r.rootDir,
        contains('${Platform.operatingSystem}-'),
        reason: '目录名要与 uname 对齐（macos-arm64 / linux-x64 …）',
      );
      expect(
        r.rootDir,
        isNot(contains('..')),
        reason: '路径里的 ../ 会让错误提示看起来像拼接出错',
      );
      expect(r.rootDir, isNot(contains('//')));
    });

    test('profile 种子目录里有装配层清单', () {
      if (runtime == null) {
        markTestSkipped('没有 runtime/ 产物');
        return;
      }
      final r = runtime!;

      expect(r.hasProfile, isTrue, reason: '包里应带 profile 种子');
      // 内核读的就是 cordis.yml（+ patch）；只有目录不算。
      expect(File('${r.profileDir}/cordis.yml').existsSync(), isTrue);
      expect(Directory('${r.profileDir}/node_modules').existsSync(), isTrue);
    });
  });

  group('铺开 profile 种子', () {
    late Directory tempHome;

    setUp(() {
      tempHome = Directory.systemTemp.createTempSync('ondra-seed-test');
    });

    tearDown(() {
      if (tempHome.existsSync()) tempHome.deleteSync(recursive: true);
    });

    test('升级补进每日生活装配条目，保留用户配置并可重试', () {
      if (runtime == null) {
        markTestSkipped('没有 runtime/ 产物');
        return;
      }
      const package = '@ondra/cordis-plugin-ondra-daily-life';
      final target = '${tempHome.path}/profiles/$ondraRuntimeProfileName';
      final bundled = File('${runtime.profileDir}/cordis.patch.yml')
          .readAsStringSync();
      final patch = File('$target/cordis.patch.yml');
      final installed = File('$target/package.json');
      final owned = File('$target/.ondra-seed.json');
      expect(
        seedRuntimeProfile(dshHome: tempHome.path).outcome,
        RuntimeSeedOutcome.seeded,
      );

      final declaration = RegExp(
        r'^    - id: ondra-daily-life\r?\n(?:^      [^\r\n]*\r?\n)+',
        multiLine: true,
      );
      expect(declaration.allMatches(bundled), hasLength(1));
      final original = '${bundled.replaceFirst(declaration, '')}\n# 用户的配置备注\n';
      patch.writeAsStringSync(original);
      final metadata =
          jsonDecode(installed.readAsStringSync()) as Map<String, dynamic>;
      final snapshot = metadata['x-ondra-snapshot'] as Map<String, dynamic>;
      final oldOrder = (snapshot['order'] as List)..remove(package);
      snapshot['packages'] = oldOrder.length;
      installed.writeAsStringSync(jsonEncode(metadata));
      final baseline =
          jsonDecode(owned.readAsStringSync()) as Map<String, dynamic>;
      baseline['order'] = oldOrder;
      baseline['files']['package.json'] = sha256
          .convert(installed.readAsBytesSync())
          .toString();
      owned.writeAsStringSync(jsonEncode(baseline));

      final blocked = Directory('${patch.path}.seed.tmp')..createSync();
      seedRuntimeProfile(dshHome: tempHome.path);
      expect(patch.readAsStringSync(), original);
      expect(installed.readAsStringSync(), isNot(contains(package)));
      blocked.deleteSync();

      expect(
        seedRuntimeProfile(dshHome: tempHome.path).outcome,
        RuntimeSeedOutcome.seeded,
      );
      final merged = patch.readAsStringSync();
      expect(merged, startsWith(original));
      expect(declaration.allMatches(merged), hasLength(1));
      expect(installed.readAsStringSync(), contains(package));
      expect(
        seedRuntimeProfile(dshHome: tempHome.path).outcome,
        RuntimeSeedOutcome.alreadyPresent,
      );
      expect(patch.readAsStringSync(), merged);
    });

    test('空目录里铺一次，得到完整的 profile', () {
      if (runtime == null) {
        markTestSkipped('没有 runtime/ 产物');
        return;
      }

      final result = seedRuntimeProfile(dshHome: tempHome.path);

      // 迁移本身不写用户文件；这一轮的结果可以是 alreadyPresent。
      expect(
        result.outcome,
        anyOf(RuntimeSeedOutcome.seeded, RuntimeSeedOutcome.alreadyPresent),
      );
      final target = Directory(
        '${tempHome.path}${Platform.pathSeparator}profiles'
        '${Platform.pathSeparator}$ondraRuntimeProfileName',
      );
      expect(target.existsSync(), isTrue);
      expect(File('${target.path}/cordis.yml').existsSync(), isTrue);
      expect(
        Directory('${target.path}/node_modules/@ondra').existsSync(),
        isTrue,
        reason: '插件包必须一起过去，否则内核装配时找不到模块',
      );
    });

    test('再调一次不再复制（幂等）', () {
      if (runtime == null) {
        markTestSkipped('没有 runtime/ 产物');
        return;
      }

      expect(
        seedRuntimeProfile(dshHome: tempHome.path).outcome,
        RuntimeSeedOutcome.seeded,
      );
      expect(
        seedRuntimeProfile(dshHome: tempHome.path).outcome,
        RuntimeSeedOutcome.alreadyPresent,
      );
    });

    test('用户已有安装时不覆盖——插件更新不能被包里的旧快照吞掉', () {
      if (runtime == null) {
        markTestSkipped('没有 runtime/ 产物');
        return;
      }

      // 先铺一份
      expect(
        seedRuntimeProfile(dshHome: tempHome.path).outcome,
        RuntimeSeedOutcome.seeded,
      );

      // 模拟「用户自己更新过插件」：改掉一个文件
      final marker = File(
        '${tempHome.path}/profiles/$ondraRuntimeProfileName/cordis.yml',
      );
      marker.writeAsStringSync('# 用户自己的版本\n');

      final again = seedRuntimeProfile(dshHome: tempHome.path);

      expect(again.outcome, RuntimeSeedOutcome.alreadyPresent);
      expect(
        marker.readAsStringSync(),
        '# 用户自己的版本\n',
        reason: '目标是「用户装的那份优先」，不是「包里那份优先」',
      );
    });

    test('用户改过的文件保留，未被改动的随包旧文件会被新快照升级', () {
      if (runtime == null) {
        markTestSkipped('没有 runtime/ 产物');
        return;
      }

      expect(
        seedRuntimeProfile(dshHome: tempHome.path).outcome,
        RuntimeSeedOutcome.seeded,
      );
      final installed = File(
        '${tempHome.path}/profiles/$ondraRuntimeProfileName/desktop-model.patch.yml',
      );
      final generated = File('${runtime!.profileDir}/desktop-model.patch.yml');
      // 模拟旧发行包留下的、用户没改过的同名文件。
      installed.writeAsStringSync('{"old":true}\n');
      final target = '${tempHome.path}/profiles/$ondraRuntimeProfileName';
      final manifestFile = File('$target/.ondra-seed.json');
      final manifest =
          jsonDecode(manifestFile.readAsStringSync()) as Map<String, dynamic>;
      (manifest['files'] as Map<String, dynamic>)['desktop-model.patch.yml'] = sha256
          .convert(installed.readAsBytesSync())
          .toString();
      manifestFile.writeAsStringSync(jsonEncode(manifest));
      // 用户手改过的另一个文件必须保留。
      final userFile = File(
        '${tempHome.path}/profiles/$ondraRuntimeProfileName/cordis.yml',
      )..writeAsStringSync('# user override\n');

      final result = seedRuntimeProfile(dshHome: tempHome.path);

      // 迁移本身不写用户文件；这一轮的结果可以是 alreadyPresent。
      expect(
        result.outcome,
        anyOf(RuntimeSeedOutcome.seeded, RuntimeSeedOutcome.alreadyPresent),
      );
      expect(
        installed.readAsStringSync(),
        generated.readAsStringSync(),
        reason: '仍与上次随包种子一致的文件应被新版替换',
      );
      expect(userFile.readAsStringSync(), '# user override\n');
      expect(
        seedRuntimeProfile(dshHome: tempHome.path).outcome,
        RuntimeSeedOutcome.alreadyPresent,
      );
      expect(
        userFile.readAsStringSync(),
        '# user override\n',
        reason: '升级其他文件不能把用户改过的文件重新记成随包所有',
      );
    });

    test('无清单老安装：手改过的内置插件代码保留并补写清单', () {
      if (runtime == null) {
        markTestSkipped('没有 runtime/ 产物');
        return;
      }
      const rel =
          'node_modules/@ondra/cordis-plugin-ondra-persona-loader/lib/settings.js';
      final target = '${tempHome.path}/profiles/$ondraRuntimeProfileName';
      // 无摘要基线时，只接受内容仍匹配已知发行包的文件。
      expect(
        seedRuntimeProfile(dshHome: tempHome.path).outcome,
        RuntimeSeedOutcome.seeded,
      );
      File('$target/.ondra-seed.json').deleteSync();
      final installed = File(
        '$target/${rel.replaceAll('/', Platform.pathSeparator)}',
      );
      installed.writeAsStringSync('// 老版本插件代码\n');

      final result = seedRuntimeProfile(dshHome: tempHome.path);

      expect(result.outcome, RuntimeSeedOutcome.seeded);
      expect(installed.readAsStringSync(), '// 老版本插件代码\n');
      final manifestFile = File('$target/.ondra-seed.json');
      expect(manifestFile.existsSync(), isTrue, reason: '迁移后应写出清单');
      final manifest =
          jsonDecode(manifestFile.readAsStringSync()) as Map<String, dynamic>;
      expect(
        (manifest['files'] as Map<String, dynamic>).containsKey(rel),
        isFalse,
      );

      // 下次启动后，用户再手改这份文件也不能被下一次升级覆盖。
      installed.writeAsStringSync('// 用户改动\n');
      expect(
        seedRuntimeProfile(dshHome: tempHome.path).outcome,
        RuntimeSeedOutcome.alreadyPresent,
      );
      expect(installed.readAsStringSync(), '// 用户改动\n');
    });

    test('无清单老安装：非白名单文件即使与包内不同也保留', () {
      if (runtime == null) {
        markTestSkipped('没有 runtime/ 产物');
        return;
      }
      expect(
        seedRuntimeProfile(dshHome: tempHome.path).outcome,
        RuntimeSeedOutcome.seeded,
      );
      final target = '${tempHome.path}/profiles/$ondraRuntimeProfileName';
      File('$target/.ondra-seed.json').deleteSync();
      final userFile = File('$target/cordis.yml');
      userFile.writeAsStringSync('# 用户自己的 cordis\n');

      expect(
        seedRuntimeProfile(dshHome: tempHome.path).outcome,
        RuntimeSeedOutcome.seeded,
        reason: '清单缺失本身要在本次迁移补写',
      );
      expect(userFile.readAsStringSync(), '# 用户自己的 cordis\n');

      final manifest = jsonDecode(
        File('$target/.ondra-seed.json').readAsStringSync(),
      ) as Map<String, dynamic>;
      expect(
        (manifest['files'] as Map<String, dynamic>).containsKey('cordis.yml'),
        isFalse,
        reason: '改动过的非白名单文件不能被记成随包所有',
      );
    });

    test('1.0.2 旧清单没有模型子入口时，升级会恢复加载能力', () {
      if (runtime == null) {
        markTestSkipped('没有 runtime/ 产物');
        return;
      }
      expect(seedRuntimeProfile(dshHome: tempHome.path).outcome,
          RuntimeSeedOutcome.seeded);
      final profile = '${tempHome.path}/profiles/$ondraRuntimeProfileName';
      final package = File(
        '$profile/node_modules/@ondra/cordis-plugin-ondra-magpie/package.json',
      );
      File('test/support/magpie-package-1.0.2.json').copySync(package.path);
      File('$profile/.ondra-seed.json').deleteSync();

      expect(seedRuntimeProfile(dshHome: tempHome.path).outcome,
          RuntimeSeedOutcome.seeded);
      final exports = (jsonDecode(package.readAsStringSync()) as Map)['exports'] as Map;
      expect(exports['./user-api'], './lib/user-api.js');
      expect(seedRuntimeProfile(dshHome: tempHome.path).outcome,
          RuntimeSeedOutcome.alreadyPresent);
    });

    test('用户授权的 compatibility 与受管模型段不会被 seed 回写', () {
      if (runtime == null) {
        markTestSkipped('没有 runtime/ 产物');
        return;
      }
      expect(
        seedRuntimeProfile(dshHome: tempHome.path).outcome,
        RuntimeSeedOutcome.seeded,
      );
      final target = '${tempHome.path}/profiles/$ondraRuntimeProfileName';
      final compat = File('$target/compatibility.json');
      final patch = File('$target/cordis.patch.yml');
      const compatText = '{"@ondra/test@1.0.0":["0.2.1-rc.3"]}\n';
      const patchText = '# user model config\n';
      compat.writeAsStringSync(compatText);
      patch.writeAsStringSync(patchText);

      seedRuntimeProfile(dshHome: tempHome.path);
      expect(compat.readAsStringSync(), compatText);
      expect(patch.readAsStringSync(), patchText);
      final manifest = jsonDecode(
        File('$target/.ondra-seed.json').readAsStringSync(),
      ) as Map<String, dynamic>;
      final owned = manifest['files'] as Map<String, dynamic>;
      expect(owned.containsKey('compatibility.json'), isFalse);
      expect(owned.containsKey('cordis.patch.yml'), isFalse);
    });

    test('旧清单把用户配置记成应用所有时会迁移，且不会回写用户内容', () {
      if (runtime == null) {
        markTestSkipped('没有 runtime/ 产物');
        return;
      }
      final bundledRuntime = runtime!;
      expect(
        seedRuntimeProfile(dshHome: tempHome.path).outcome,
        RuntimeSeedOutcome.seeded,
      );
      final target = '${tempHome.path}/profiles/$ondraRuntimeProfileName';
      final manifestFile = File('$target/.ondra-seed.json');
      final manifest =
          jsonDecode(manifestFile.readAsStringSync()) as Map<String, dynamic>;
      final owned = manifest['files'] as Map<String, dynamic>;
      final compat = File('$target/compatibility.json');
      final patch = File('$target/cordis.patch.yml');
      const compatText = '{"@ondra/test@1.0.0":["0.2.1-rc.3"]}\n';
      const patchText = '# user model config\n';
      compat.writeAsStringSync(compatText);
      patch.writeAsStringSync(patchText);
      // alpha.22 及更早版本的清单：这两份文件被错误标成随包所有。
      owned['compatibility.json'] = sha256
          .convert(
            File('${bundledRuntime.profileDir}/compatibility.json')
                .readAsBytesSync(),
          )
          .toString();
      owned['cordis.patch.yml'] = sha256
          .convert(
            File('${bundledRuntime.profileDir}/cordis.patch.yml')
                .readAsBytesSync(),
          )
          .toString();
      manifestFile.writeAsStringSync(jsonEncode(manifest));

      final result = seedRuntimeProfile(dshHome: tempHome.path);

      // 迁移本身不写用户文件；这一轮的结果可以是 alreadyPresent。
      expect(
        result.outcome,
        anyOf(RuntimeSeedOutcome.seeded, RuntimeSeedOutcome.alreadyPresent),
      );
      expect(compat.readAsStringSync(), compatText);
      expect(patch.readAsStringSync(), patchText);
      final migrated =
          jsonDecode(manifestFile.readAsStringSync()) as Map<String, dynamic>;
      final migratedOwned = migrated['files'] as Map<String, dynamic>;
      expect(migratedOwned.containsKey('compatibility.json'), isFalse);
      expect(migratedOwned.containsKey('cordis.patch.yml'), isFalse);
      expect(
        seedRuntimeProfile(dshHome: tempHome.path).outcome,
        anyOf(RuntimeSeedOutcome.seeded, RuntimeSeedOutcome.alreadyPresent),
      );
      expect(compat.readAsStringSync(), compatText);
      expect(patch.readAsStringSync(), patchText);
    });
  });
}
