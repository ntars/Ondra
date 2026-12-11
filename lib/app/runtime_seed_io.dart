import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';

import '../plugins/ondra-core/ondra-ui/ondra-plugins/ui/profile_plugins_io.dart'
    show appendBundledPluginEntries;
import 'legacy_plugin_hashes.dart';
import 'profile_order_merge.dart';
import 'profile_patch_merge.dart';

import 'bundled_runtime.dart';
import 'home_dir.dart';
import 'version.dart';

/// 铺开结果。调用方拿它决定要不要在日志里留一行，以及要不要提示用户。
enum RuntimeSeedOutcome {
  /// 包里没有随包运行时（开发机没跑装配脚本，或用的是系统安装的内核）。
  noBundledRuntime,

  /// 用户的 `profiles/<name>` 已经存在，没动它。
  alreadyPresent,

  /// 刚从包里铺开。
  seeded,

  /// 复制失败（权限、磁盘满、包损坏）。应用照常启动，内核连接会报出真实原因。
  failed,
}

class RuntimeSeedResult {
  const RuntimeSeedResult(this.outcome, {this.targetPath, this.error});

  final RuntimeSeedOutcome outcome;
  final String? targetPath;
  final String? error;

  @override
  String toString() =>
      'RuntimeSeedResult(${outcome.name}${error == null ? '' : ': $error'})';
}

/// 内核读取 profile 时用的名字。与 `stdio_transport_io.dart` 的
/// `--profile` 参数、`tool/assemble_runtime.mjs` 的 `ONDRA_PROFILE_NAME` 三处一致。
const String ondraRuntimeProfileName = 'ondra';

/// 把随包的 profile 种子铺到 `$DSH_HOME/profiles/ondra`。
///
/// 幂等：已经有就按摘要补缺、升级仍归应用所有的文件。**同步**执行——
/// 现在它排在首帧之后，但必须在内核连接前铺好，否则会连到一个空 profile。
///
/// [dshHome] 只为测试存在：`Platform.environment` 在进程内不可改，不开口子
/// 就没法验证「铺到哪里」。生产调用一律不传，走 `ONDRA_DSH_HOME` / `~/.ondra/dsh`。
RuntimeSeedResult seedRuntimeProfile({String? dshHome}) {
  final runtime = ondraBundledRuntime;
  if (runtime == null) {
    return const RuntimeSeedResult(RuntimeSeedOutcome.noBundledRuntime);
  }
  if (!runtime.hasProfile) {
    return const RuntimeSeedResult(RuntimeSeedOutcome.noBundledRuntime);
  }

  final home =
      dshHome ??
      Platform.environment['ONDRA_DSH_HOME'] ??
      '$ondraUserHome/.ondra/dsh';
  final sep = Platform.pathSeparator;
  final target = '$home${sep}profiles$sep$ondraRuntimeProfileName';

  if (Directory(target).existsSync()) {
    // 已有安装：不覆盖已有内容（用户的插件可能是自己更新过的版本，
    // 用包里的旧快照盖回去等于把他们的更新吞掉）。
    //
    // 但「目录存在」不证明「铺设完成」——alpha.10 审查第 30 项：首次
    // 铺设中断留下的半套目录，永远停在半套。这里只做**补缺**：
    // 源快照里有、目标里没有的文件补上；两边都有、且用户没改过的旧随包
    // 文件，按逐文件摘要判断后再升级。
    final changed = <String>{};
    final manifestMissing = !File(_ownedManifestPath(target)).existsSync();
    try {
      changed.addAll(
        _fillMissing(Directory(runtime.profileDir), Directory(target)),
      );
      // W24：插件文件补进来了，还得登记进启用清单——文件在、清单里没有，
      // 内核就不加载，界面上看不出任何异常。
      changed.addAll(
        _mergePluginOrder(Directory(runtime.profileDir), Directory(target)),
      );
      changed.addAll(
        _upgradeOwnedFiles(Directory(runtime.profileDir), Directory(target)),
      );
      changed.addAll(
        _mergeLaunchPatch(Directory(runtime.profileDir), Directory(target)),
      );
    } on FileSystemException {
      // 单个文件失败不覆盖已有内容；已经完成的补缺/升级仍按 seeded 返回，
      // 下次启动会再次尝试剩下的文件。
    }
    if (changed.isNotEmpty || manifestMissing) {
      try {
        if (manifestMissing) {
          _seedOwnedSnapshot(
            target,
            runtime.profileDir,
            Directory(runtime.profileDir),
            changed,
          );
        } else {
          _updateOwnedSnapshot(target, runtime.profileDir, changed);
        }
      } on FileSystemException {
        // 摘要清单写不进去只影响下一次升级判断，不影响本次已铺开的文件。
      }
      return RuntimeSeedResult(RuntimeSeedOutcome.seeded, targetPath: target);
    }
    return RuntimeSeedResult(
      RuntimeSeedOutcome.alreadyPresent,
      targetPath: target,
    );
  }

  try {
    _copyTree(Directory(runtime.profileDir), Directory(target));
    try {
      _writeOwnedSnapshot(Directory(target), runtime.profileDir);
    } on FileSystemException {
      // 文件已经完整铺开；摘要清单失败不应把成功启动报成 failed。
    }
    return RuntimeSeedResult(RuntimeSeedOutcome.seeded, targetPath: target);
  } on FileSystemException catch (e) {
    return RuntimeSeedResult(
      RuntimeSeedOutcome.failed,
      targetPath: target,
      error: '${e.message}（${e.path ?? target}）',
    );
  }
}

const String _ownedManifestName = '.ondra-seed.json';

/// 这两份文件不能按「随包所有」升级：
/// - `compatibility.json` 是用户对本机插件版本的显式授权；
/// - `cordis.patch.yml` 里有设置页写入的 APP-MANAGED MODEL 段。
/// 老安装迁移时如果把它们记成应用所有，下一次启动会把用户/设置页的
/// 登记内容悄悄抹掉（实测：修复 compatibility 后又被 seed 回写）。
/// 缺文件仍然会由 [_fillMissing] 补回，所以不会挡住首次铺设/中断续铺。
const Set<String> _userOwnedProfileFiles = {
  'compatibility.json',
  'cordis.patch.yml',
  'package.json',
};

String _ownedManifestPath(String profileTarget) =>
    '$profileTarget${Platform.pathSeparator}$_ownedManifestName';

String _normalize(String path) =>
    path.replaceAll('\\', '/').replaceAll(RegExp(r'/+'), '/');

String _sha256OfFile(File file) =>
    sha256.convert(file.readAsBytesSync()).toString();

String? _snapshotPackageCount(String profileDir) {
  try {
    final manifest = jsonDecode(
      File('$profileDir/package.json').readAsStringSync(),
    );
    if (manifest is Map) {
      final snapshot = manifest['x-ondra-snapshot'];
      if (snapshot is Map) return snapshot['packages']?.toString();
    }
  } catch (_) {}
  return null;
}

/// 读一份 `package.json` 里的快照清单。
///
/// 返回 `null` 表示**这份文件不可信**（不存在、不是 JSON、没有快照段）——
/// 与「清单是空的」是两回事，前者要问用户，后者就是没有插件。
List<String>? _snapshotOrderOf(File file) {
  if (!file.existsSync()) return null;
  try {
    final parsed = jsonDecode(file.readAsStringSync());
    if (parsed is! Map) return null;
    final snapshot = parsed['x-ondra-snapshot'];
    if (snapshot is! Map) return null;
    final order = snapshot['order'];
    if (order is! List) return null;
    return <String>[
      for (final id in order)
        if (id is String && id.trim().isNotEmpty) id,
    ];
  } catch (_) {
    return null;
  }
}

/// 把新插件补进用户清单（W24）。返回被改动的相对路径。
///
/// 三份清单：旧版默认（上次记录的 `order`）、新版默认（源快照）、
/// 用户当前（目标 `package.json`）。判定规则见 [mergePluginOrder]。
///
/// 先追加装配条目，再登记包清单。中途失败时，下次启动可继续补登记。
/// 写入走「临时文件 → 解析回验 → 原子替换」：清单被写坏一次，内核就起不来，
/// 而用户手里没有第二份可回滚的清单。
List<String> _mergeLaunchPatch(Directory source, Directory target) {
  const name = 'cordis.patch.yml';
  final file = File('${target.path}/$name');
  final seed = File('${source.path}/$name');
  final previous = _snapshotOrderOf(File('${target.path}/package.json'));
  if (!file.existsSync() || !seed.existsSync() || previous == null) return const [];
  final current = file.readAsStringSync();
  final updated = mergeLaunchPatch(seed.readAsStringSync(), current, previous.toSet());
  if (updated == current) return const [];
  final scratch = target.createTempSync('.ondra-seed-');
  try {
    final next = File('${scratch.path}/patch')..writeAsStringSync(updated, flush: true);
    if (file.readAsStringSync() != current) return const [];
    final backup = File('${file.path}.pre-upgrade');
    if (!backup.existsSync()) file.copySync(backup.path);
    next.renameSync(file.path);
    return const [name];
  } finally {
    scratch.deleteSync(recursive: true);
  }
}

List<String> _mergePluginOrder(Directory source, Directory target) {
  final sep = Platform.pathSeparator;
  const rel = 'package.json';
  final targetFile = File('${target.path}$sep$rel');
  final sourceFile = File('${source.path}$sep$rel');
  final sourceOrder = _snapshotOrderOf(sourceFile);
  final currentOrder = _snapshotOrderOf(targetFile);
  // 任何一边读不出来就不动：宁可新插件晚一轮生效，也不要把清单写坏。
  if (sourceOrder == null || currentOrder == null) return const [];

  List<String> oldDefaults = const [];
  String? ownedPackageHash;
  try {
    final manifest = jsonDecode(
      File(_ownedManifestPath(target.path)).readAsStringSync(),
    );
    if (manifest is Map && manifest['order'] is List) {
      oldDefaults = <String>[
        for (final id in manifest['order'] as List)
          if (id is String && id.trim().isNotEmpty) id,
      ];
    }
    if (manifest is Map && manifest['files'] is Map) {
      final value = manifest['files'][rel];
      if (value is String) ownedPackageHash = value;
    }
  } catch (_) {
    oldDefaults = const [];
  }

  // Old installations may predate the ownership manifest. Recognize
  // untouched factory order, while keeping hand-edited lists authoritative.
  const knownOrderHashes = {
    'ae369718c3056c15bd8f93ad89f0ee0b65e01e00b4982bdb45fba71e0ce86c0f',
    'ce657604b47304797516a3ca1011ac1ee40fc5dfa8e69460848640d1f2dc2008',
  };
  if (oldDefaults.isEmpty &&
      knownOrderHashes.contains(sha256.convert(utf8.encode(currentOrder.join('\n'))).toString())) {
    oldDefaults = currentOrder;
  }

  final merge = mergePluginOrder(
    oldDefaults: oldDefaults,
    newDefaults: sourceOrder,
    current: currentOrder,
  );
  if (!merge.changed) return const [];

  final changed = <String>[];
  try {
    final raw = jsonDecode(targetFile.readAsStringSync());
    if (raw is! Map) return const [];
    final snapshot = raw['x-ondra-snapshot'];
    if (snapshot is! Map) return const [];
    const patch = 'cordis.patch.yml';
    final targetPatch = File('${target.path}$sep$patch');
    final bundledPatch = File('${source.path}$sep$patch');
    if (targetPatch.existsSync() && bundledPatch.existsSync()) {
      final original = targetPatch.readAsStringSync();
      final appended = appendBundledPluginEntries(
        current: original,
        bundled: bundledPatch.readAsStringSync(),
        packages: merge.added.toSet(),
      );
      if (appended != original) {
        final temp = File('${targetPatch.path}.seed.tmp');
        temp.writeAsStringSync(appended, flush: true);
        temp.renameSync(targetPatch.path);
        changed.add(patch);
      }
    }
    snapshot['order'] = merge.order;
    snapshot['packages'] = merge.order.length;
    final useStock =
        ownedPackageHash == _sha256OfFile(targetFile) &&
        jsonEncode(merge.order) == jsonEncode(sourceOrder);
    final text = useStock
        ? sourceFile.readAsStringSync()
        : '${const JsonEncoder.withIndent('  ').convert(raw)}\n';
    final temp = File('${target.path}$sep.ondra-package.json.tmp');
    temp.writeAsStringSync(text, flush: true);
    // 回验：写坏了的清单比没写的清单危险得多（内核直接起不来）。
    final check = jsonDecode(temp.readAsStringSync());
    final after = (check is Map ? check['x-ondra-snapshot'] : null);
    if (after is! Map ||
        (after['order'] as List?)?.length != merge.order.length) {
      temp.deleteSync();
      return changed;
    }
    temp.renameSync(targetFile.path);
    changed.add(rel);
  } on FileSystemException {
    // 用户配置仍留在原文件，下一次启动可以继续登记。
  } on FormatException {
    // 现有结构超出安全合并范围时保留当前装配层。
  }
  return changed;
}

/// 只替换仍与上次随包种子逐字节一致、且新快照确实不同的文件。
///
/// 清单缺失时按官方旧版文件摘要识别，保留用户改过的脚本。
List<String> _upgradeOwnedFiles(Directory source, Directory target) {
  final manifest = File(_ownedManifestPath(target.path));
  Map<String, Object?> parsed;
  var migrateLegacyManifest = false;
  if (manifest.existsSync()) {
    try {
      parsed = jsonDecode(manifest.readAsStringSync()) as Map<String, Object?>;
    } catch (_) {
      return const [];
    }
  } else {
    parsed = {'files': _legacyOwnedHashes(source, target)};
    migrateLegacyManifest = true;
  }
  final rawFiles = parsed['files'];
  if (rawFiles is! Map) return const [];
  // alpha.22 之前，这两份文件被错误记成随包所有。清单里只要出现旧键就
  // 迁移；哪怕当前文件丢失、稍后才由 [_fillMissing] 补回，也不能再留下
  // 被应用接管的旧记录，否则下一次升级会把用户配置重新吞掉。
  final hasLegacyKeys = rawFiles.keys.any(
    (key) => _userOwnedProfileFiles.contains(key),
  );
  if (hasLegacyKeys) {
    final migratedFiles = <String, Object?>{
      for (final entry in rawFiles.entries)
        if (!_userOwnedProfileFiles.contains(entry.key)) entry.key: entry.value,
    };
    rawFiles.clear();
    rawFiles.addAll(migratedFiles);
    migrateLegacyManifest = true;
  }
  final replaced = <String>[];
  void walk(Directory dir) {
    for (final entity in dir.listSync(followLinks: false)) {
      final rel = _normalize(entity.path.substring(source.path.length + 1));
      if (entity is Directory) {
        walk(entity);
        continue;
      }
      if (entity is! File) continue;
      final destination = File(
        '${target.path}${Platform.pathSeparator}${rel.replaceAll('/', Platform.pathSeparator)}',
      );
      if (!destination.existsSync()) continue;
      final ownedHash = rawFiles[rel];
      if (ownedHash is! String) continue;
      if (rel == 'package.json') {
        final before = _snapshotOrderOf(destination);
        final after = _snapshotOrderOf(entity);
        // 启用清单由 _mergePluginOrder 管理。即使登记暂时失败，也要留待下次重试。
        if (before != null &&
            after != null &&
            jsonEncode(before) != jsonEncode(after)) {
          continue;
        }
      }
      if (_sha256OfFile(destination) != ownedHash) {
        // 用户改过或自己升级过：保留本地版本。
        continue;
      }
      if (_sha256OfFile(entity) == ownedHash) continue;
      _copyFileContents(entity, destination);
      replaced.add(rel);
    }
  }

  walk(source);
  if (migrateLegacyManifest && manifest.existsSync()) {
    _updateOwnedSnapshot(target.path, source.path, const <String>{});
  }
  return replaced;
}

/// 当前种子或已知旧发行包中可以逐字核实的文件才记为随包所有。
Map<String, String> _legacyOwnedHashes(Directory source, Directory target) {
  final files = <String, String>{};
  for (final bundled in source.listSync(recursive: true, followLinks: false).whereType<File>()) {
    final rel = _normalize(bundled.path.substring(source.path.length + 1));
    if (_userOwnedProfileFiles.contains(rel)) continue;
    final installed = File('${target.path}/$rel');
    if (!installed.existsSync()) continue;
    final installedHash = _sha256OfFile(installed);
    if (_sha256OfFile(bundled) == installedHash) {
      files[rel] = installedHash;
      continue;
    }
    final known = legacyPluginHashes[rel];
    if (known == null) continue;
    try {
      final normalized = installed.readAsStringSync().replaceAll('\r\n', '\n');
      if (known.contains(sha256.convert(utf8.encode(normalized)).toString())) {
        files[rel] = installedHash;
      }
    } on FormatException { /* a non-text or user-edited file is user-owned */ }
  }
  return files;
}

/// 老安装迁移时写一份保守归属表。
///
/// 只认白名单与本次确实写入的文件；摘要不同的其他文件归用户，下一轮也不会被覆盖。
void _seedOwnedSnapshot(
  String target,
  String source,
  Directory sourceDir,
  Iterable<String> changed,
) {
  final files = _legacyOwnedHashes(sourceDir, Directory(target));
  for (final rel in changed) {
    if (_userOwnedProfileFiles.contains(rel)) continue;
    final file = File(
      '$target${Platform.pathSeparator}'
      '${rel.replaceAll('/', Platform.pathSeparator)}',
    );
    if (file.existsSync()) files[rel] = _sha256OfFile(file);
  }
  for (final rel in _userOwnedProfileFiles) {
    files.remove(rel);
  }
  _writeOwnedManifest(target, source, files);
}

/// 记录随包快照的归属与文件摘要。
///
/// 只替换「上次确实由本应用铺开、且此后没有被用户改过」的文件。用户自己
/// 升级或手改的插件文件摘要不同，继续保留；半套安装缺的文件由补缺先补上。
void _writeOwnedSnapshot(Directory target, String source) {
  final files = <String, String>{};
  void walk(Directory dir) {
    for (final entity in dir.listSync(followLinks: false)) {
      final rel = _normalize(entity.path.substring(target.path.length + 1));
      if (rel == _ownedManifestName) continue;
      if (_userOwnedProfileFiles.contains(rel)) continue;
      if (entity is Directory) {
        walk(entity);
      } else if (entity is File) {
        files[rel] = _sha256OfFile(entity);
      }
    }
  }

  walk(target);
  _writeOwnedManifest(target.path, source, files);
}

/// 只更新本次确实由随包快照写下的文件摘要。
///
/// 用户改过的文件不能因为一次别的文件升级就被重新记成“随包所有”，否则
/// 下一次升级会把用户版本盖掉。
void _updateOwnedSnapshot(
  String target,
  String source,
  Iterable<String> changed,
) {
  final files = <String, String>{};
  final manifest = File(_ownedManifestPath(target));
  if (manifest.existsSync()) {
    try {
      final parsed = jsonDecode(manifest.readAsStringSync());
      if (parsed is Map && parsed['files'] is Map) {
        for (final entry in (parsed['files'] as Map).entries) {
          if (entry.key is String && entry.value is String) {
            files[entry.key as String] = entry.value as String;
          }
        }
      }
    } catch (_) {
      // 旧清单损坏时从空清单重建，只记录本次确认写入的文件。
    }
  }
  for (final rel in changed) {
    if (_userOwnedProfileFiles.contains(rel)) continue;
    final file = File(
      '$target${Platform.pathSeparator}'
      '${rel.replaceAll('/', Platform.pathSeparator)}',
    );
    if (!file.existsSync()) continue;
    final hash = _sha256OfFile(file);
    if (rel == 'package.json') {
      // 合并过的清单可能含用户改动。只有随包原文才归应用管理。
      final bundled = File('$source${Platform.pathSeparator}$rel');
      if (!bundled.existsSync() || _sha256OfFile(bundled) != hash) continue;
    }
    files[rel] = hash;
  }
  for (final rel in _userOwnedProfileFiles) {
    files.remove(rel);
  }
  _writeOwnedManifest(target, source, files);
}

void _writeOwnedManifest(
  String target,
  String source,
  Map<String, String> files,
) {
  // 记录出厂清单，才能在下次升级区分用户移除的插件和后来新增的插件。
  final order = _snapshotOrderOf(File('$source${Platform.pathSeparator}package.json'));
  File(_ownedManifestPath(target)).writeAsStringSync(
    '${const JsonEncoder.withIndent('  ').convert({'seededBy': 'Ondra', 'appVersion': '$ondraVersion+$ondraBuild', 'source': _normalize(source), 'snapshot': _snapshotPackageCount(source), 'order': ?order, 'files': files})}\n',
    flush: true,
  );
}

/// 递归复制，保留符号链接。
///
/// 不跟随链接的理由：pnpm 装的 profile 里 `node_modules/@ondra/*` 可能是指向
/// 别处的链接。跟随会把目标内容整棵复制进来（体积翻倍且失去升级语义），
/// 不复制又会丢包。原样搬过去才对。
/// 只补目标里缺失的文件；两边都有的不覆盖。返回补上的相对路径。
List<String> _fillMissing(Directory from, Directory to, {String? root}) {
  root ??= from.path;
  final filled = <String>[];
  for (final entity in from.listSync(followLinks: false)) {
    final name = entity.path.split(Platform.pathSeparator).last;
    final destination = '${to.path}${Platform.pathSeparator}$name';
    if (entity is Directory) {
      final child = Directory(destination);
      if (!child.existsSync()) child.createSync(recursive: true);
      filled.addAll(_fillMissing(entity, child, root: root));
    } else if (entity is Link) {
      final targetType = FileSystemEntity.typeSync(destination);
      if (targetType == FileSystemEntityType.notFound) {
        Link(destination).createSync(entity.targetSync());
        filled.add(_normalize(entity.path.substring(root.length + 1)));
      }
    } else if (entity is File) {
      if (!File(destination).existsSync()) {
        _copyFileContents(entity, File(destination));
        filled.add(_normalize(entity.path.substring(root.length + 1)));
      }
    }
  }
  return filled;
}

void _copyTree(Directory from, Directory to) {
  to.createSync(recursive: true);
  for (final entity in from.listSync(followLinks: false)) {
    final name = entity.path.split(Platform.pathSeparator).last;
    final destination = '${to.path}${Platform.pathSeparator}$name';

    if (entity is Link) {
      Link(destination).createSync(entity.targetSync());
    } else if (entity is Directory) {
      _copyTree(entity, Directory(destination));
    } else if (entity is File) {
      _copyFileContents(entity, File(destination));
    }
  }
}

void _copyFileContents(File source, File destination) {
  source.copySync(destination.path);
  // 可执行位：插件包里有 shell 脚本与原生小工具，丢了位就跑不起来。
  // `File.copySync` 只搬内容不搬权限，得自己补。
  //
  // 掩到 0xFFF：Dart 的 `FileStat.mode` 带文件类型位（如 0o100644），
  // 直接丢给 chmod 会被当成非法八进制串。Windows 上这段会抛异常，忽略即可。
  try {
    final perm = source.statSync().mode & 0xFFF;
    if (perm & 0x49 != 0) {
      Process.runSync('chmod', [perm.toRadixString(8), destination.path]);
    }
  } on Object {
    // 改不动就算了：多数文件不需要可执行位。
  }
}
