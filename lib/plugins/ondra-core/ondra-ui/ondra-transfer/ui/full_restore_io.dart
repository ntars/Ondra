import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';

import '../../../../../app/active_session_directory_io.dart';
import '../../../../../app/directory_boundary_io.dart';
import '../../../../../app/full_export.dart';
import '../../../../../app/bundled_runtime.dart';
import '../../../../../app/restore_volume_io.dart';

part 'profile_window_gate_io.dart';

FileSystemEntityType _type(String path) =>
    FileSystemEntity.typeSync(path, followLinks: false);

void _checkKind(String path, FileSystemEntityType expected) {
  final type = _type(path);
  if (type != FileSystemEntityType.notFound && type != expected) {
    throw FileSystemException('资料路径的类型异常', path);
  }
}

Future<String> _digest(String path) async {
  final type = _type(path);
  if (type == FileSystemEntityType.notFound) return 'absent';
  if (type == FileSystemEntityType.file) {
    return 'f:${await sha256.bind(File(path).openRead()).first}';
  }
  if (type != FileSystemEntityType.directory) {
    throw FileSystemException('资料含链接或特殊文件', path);
  }
  final children = <String, String>{};
  await for (final item in nativeMaintenanceDirectory(
    Directory(path),
  ).list(followLinks: false)) {
    final name = item.uri.pathSegments.lastWhere((part) => part.isNotEmpty);
    children[name] = await _digest(item.path);
  }
  final names = children.keys.toList()..sort();
  return 'd:${sha256.convert(utf8.encode(jsonEncode([
    for (final name in names) [name, children[name]],
  ])))}';
}

Future<void> _copy(String from, String to) async {
  final type = _type(from);
  if (type == FileSystemEntityType.notFound) return;
  await File(to).parent.create(recursive: true);
  if (type == FileSystemEntityType.directory) {
    await copyMaintenanceTree(Directory(from), Directory(to));
  } else if (type == FileSystemEntityType.file) {
    await File(from).copy(to);
  } else {
    throw FileSystemException('资料含链接或特殊文件', from);
  }
}

/// A pending record owns two immutable editions on the local volume. A decision
/// replays an edition from its verified bytes, even after a partial live swap.
class FullRestore {
  FullRestore(this.home, this.kernel, {this.checkLegacy, this.receiptTool});
  final ({String node, String script})? receiptTool;
  final String home;
  final String kernel;
  final Future<void> Function()? checkLegacy;
  String get root => '$home/.import-recovery';
  File get personaChoice => File('$root/choose-persona');
  bool needsPersona() {
    _checkKind(personaChoice.path, FileSystemEntityType.file);
    return personaChoice.existsSync();
  }

  File get pending => File('$root/pending');
  late final _shell = _ProfileWindowGate(root);
  late final _kernel = _ProfileWindowGate(_kernelGatePath());

  String _kernelGatePath() {
    final absolute = Directory(kernel).absolute;
    final key = absolute.existsSync()
        ? absolute.resolveSymbolicLinksSync()
        : absolute.path;
    final identity = Platform.isWindows
        ? nativeMaintenancePath(key).toLowerCase()
        : key;
    return '${Directory.systemTemp.path}/ondra-profile-use/${sha256.convert(utf8.encode(identity))}';
  }

  String _path(String key, String? external) {
    if (!fullExportEntries.contains(key)) {
      throw const FormatException('恢复清单含未知项目');
    }
    final externalSession = external != null && key == 'dsh/sessions';
    var parent = externalSession ? external : home;
    _checkKind(parent, FileSystemEntityType.directory);
    final parts = externalSession ? ['sessions'] : key.split('/');
    for (final part in parts.take(parts.length - 1)) {
      parent = '$parent/$part';
      _checkKind(parent, FileSystemEntityType.directory);
    }
    final path = '$parent/${parts.last}';
    _checkKind(
      path,
      fullExportTrees.contains(key)
          ? FileSystemEntityType.directory
          : FileSystemEntityType.file,
    );
    return path;
  }

  String? _otherPending() {
    final marker = File('${_kernel.directory}/restore.owner');
    _checkKind(marker.path, FileSystemEntityType.file);
    if (!marker.existsSync()) return null;
    final owner = marker.readAsStringSync();
    if (sameDirectoryPath(owner, root)) return null;
    if (File('$owner/pending').existsSync() || !Directory(owner).existsSync()) {
      return owner;
    }
    return null;
  }

  Future<T> exclusive<T>(Future<T> Function() action) => _shell.exclusive(
    () => _kernel.exclusive(() async {
      await checkLegacy?.call();
      if (_otherPending() != null) throw StateError('共享内核还有另一项未完成的还原');
      return action();
    }),
  );

  Future<RestoreState?> startup() async {
    try {
      _checkKind(home, FileSystemEntityType.directory);
      return await _shell.shared(
        () => _kernel.shared(() {
          final owner = _otherPending();
          if (owner != null) {
            return Future.value(RestoreState('共享内核正在等待恢复。请先处理 $owner。'));
          }
          if (_type(pending.path) != FileSystemEntityType.notFound) {
            return inspect();
          }
          checkedExternalSessionHome(home, kernel);
          _kernel.enter();
          try {
            _shell.enter();
          } catch (_) {
            _kernel.leave();
            rethrow;
          }
          if (needsPersona()) {
            return Future.value(
              RestoreState(
                '资料已还原。请确认接下来聊天使用的人设。',
                choosePersona: true,
                preferredPersona: personaChoice.readAsStringSync(),
              ),
            );
          }
          return Future<RestoreState?>.value(null);
        }, create: true),
        create: true,
      );
    } catch (e) {
      return RestoreState('资料仍在使用或无法读取，聊天已暂停。\n$e');
    }
  }

  void close() {
    _kernel.leave();
    _shell.leave();
  }

  Future<int> _receipts(String oldUser, [String? incomingUser]) async {
    if (![
      'ondra.db',
      'jsonl-store/memory_tombstone.jsonl',
      'transfer-withdrawals.json',
    ].any((key) => File('$oldUser/$key').existsSync())) {
      return 0;
    }
    final runtime = ondraBundledRuntime;
    final tool =
        receiptTool ??
        (runtime == null
            ? null
            : (
                node: runtime.nodePath,
                script:
                    '${runtime.profileDir}/node_modules/@ondra/cordis-plugin-ondra-memory-core/lib/transfer-withdrawals.js',
              ));
    if (tool == null) throw StateError('无法启动随包内核核对撤回记录。');
    final result = await Process.run(
      tool.node,
      [
        tool.script,
        incomingUser == null ? 'inspect' : 'merge',
        oldUser,
        ?incomingUser,
      ],
      stdoutEncoding: utf8,
      stderrEncoding: utf8,
    );
    if (result.exitCode != 0) {
      throw StateError('无法核实旧资料的撤回记录，请保留两份资料。${result.stderr}');
    }
    return (jsonDecode(result.stdout as String) as Map)['count'] as int;
  }

  Future<String> prepare(
    String source, {
    String? routes,
    String? persona,
  }) async {
    if (_type(pending.path) != FileSystemEntityType.notFound) {
      throw StateError('请先处理上一次还原');
    }
    final external = checkedExternalSessionHome(home, kernel);
    final destination = await createMaintenanceTemp(Directory(root), 'import-');
    final id = destination.uri.pathSegments.lastWhere((s) => s.isNotEmpty);
    final saved = <String, Map<String, String>>{};
    final marker = RestoreVolumeMarker(external, id, destination.path);
    var published = false;
    try {
      marker.create();
      for (final edition in RestoreEdition.values) {
        final folder = '${destination.path}/${edition.name}';
        await Directory(folder).create();
        final entries = <String, String>{};
        for (final key in fullExportEntries) {
          final original = edition == RestoreEdition.old
              ? _path(key, external)
              : '$source/$key';
          final copy = '$folder/$key';
          if (edition == RestoreEdition.incoming) {
            var parent = source;
            for (final part in key.split('/')..removeLast()) {
              parent = '$parent/$part';
              _checkKind(parent, FileSystemEntityType.directory);
            }
            _checkKind(
              original,
              fullExportTrees.contains(key)
                  ? FileSystemEntityType.directory
                  : FileSystemEntityType.file,
            );
          }
          await _copy(original, copy);
          entries[key] = await _digest(copy);
          if (await _digest(original) != entries[key]) {
            throw FileSystemException('复制期间资料已改变', original);
          }
        }
        saved[edition.name] = entries;
      }
      if (!saved['incoming']!.values.any((s) => s != 'absent')) {
        throw const FormatException('没有可还原的数据');
      }
      final count = await _receipts('${destination.path}/old/user');
      await File('${destination.path}/record.json').writeAsString(
        jsonEncode({
          'external': external,
          'editions': saved,
          'needsOwner': count > 0,
          'routes': ?routes,
          'persona': ?persona,
        }),
        flush: true,
      );
      final next = File('${destination.path}/pending.next');
      await next.writeAsString(id, flush: true);
      final owner = File('${_kernel.directory}/restore.owner');
      await owner.writeAsString(root, flush: true);
      await next.rename(pending.path);
      published = true;
      return id;
    } finally {
      if (!published) {
        marker.discard();
        await destination.delete(recursive: true);
      }
    }
  }

  String _currentId() {
    _checkKind(pending.path, FileSystemEntityType.file);
    final id = pending.readAsStringSync();
    if (!RegExp(r'^import-[a-zA-Z0-9_-]+$').hasMatch(id)) {
      throw const FormatException('恢复编号无效');
    }
    _checkKind('$root/$id', FileSystemEntityType.directory);
    return id;
  }

  Map _record(String id) {
    if (id != _currentId()) throw StateError('恢复记录已改变，请重新检查');
    final path = '$root/$id/record.json';
    _checkKind(path, FileSystemEntityType.file);
    return jsonDecode(File(path).readAsStringSync()) as Map;
  }

  Future<void> _verify(String id, Map record, RestoreEdition side) async {
    final external = checkedExternalSessionHome(home, kernel);
    if (record['external'] != external) throw StateError('请接回原资料盘并恢复原内核路径');
    RestoreVolumeMarker(external, id, '$root/$id').check();
    final editions = record['editions'] as Map;
    final entries = editions[side.name] as Map;
    if (entries.length != fullExportEntries.length) {
      throw const FormatException('恢复清单不完整');
    }
    final folder = '$root/$id/${side.name}';
    _checkKind(folder, FileSystemEntityType.directory);
    for (final key in fullExportEntries) {
      var parent = folder;
      for (final part in key.split('/')..removeLast()) {
        parent = '$parent/$part';
        _checkKind(parent, FileSystemEntityType.directory);
      }
      if (await _digest('$folder/$key') != entries[key]) {
        throw FileSystemException('副本校验失败', '$folder/$key');
      }
    }
  }

  String routeNotice(String id) {
    if (!RegExp(r'^import-[a-zA-Z0-9_-]+$').hasMatch(id)) return '';
    return (jsonDecode(File('$root/$id/record.json').readAsStringSync())
                as Map)['routes']
            as String? ??
        '';
  }

  Future<RestoreState> inspect() async {
    final id = _currentId();
    final record = _record(id);
    final choices = <RestoreEdition>[];
    final issues = <String>{};
    for (final side in RestoreEdition.values) {
      try {
        await _verify(id, record, side);
        choices.add(side);
      } catch (e) {
        issues.add('$e');
      }
    }
    return RestoreState(
      [
        record['needsOwner'] == true
            ? '本机资料有已撤回的记忆。请确认这两份资料是否属于同一个人。'
            : '上次还原中断。请选一份资料继续使用。',
        ...issues,
      ].join('\n'),
      needsOwner: record['needsOwner'] == true,
      id: id,
      choices: choices,
      locations: [
        for (final side in RestoreEdition.values) '$root/$id/${side.name}',
      ],
    );
  }

  Future<String> apply(
    String id,
    RestoreEdition selected, {
    bool? sameOwner,
  }) async {
    final record = _record(id);
    await _verify(id, record, selected);
    final external = record['external'] as String?;
    final marker = RestoreVolumeMarker(external, id, '$root/$id');
    Directory? projection;
    String? projectedDigest;
    if (selected == RestoreEdition.incoming && record['needsOwner'] == true) {
      if (sameOwner == null) throw StateError('请先确认两份资料是否属于同一个人。');
      if (sameOwner) {
        await _verify(id, record, RestoreEdition.old);
        projection = await createMaintenanceTemp(
          Directory('$root/$id'),
          '.same-owner-',
        );
        final user = '${projection.path}/user';
        await _copy('$root/$id/incoming/user', user);
        await _receipts('$root/$id/old/user', user);
        projectedDigest = await _digest(user);
      }
    }
    for (final key in fullExportEntries) {
      marker.check();
      // API routes belong to the receiving installation. Keep its local model
      // configuration even when choosing incoming chats and memories.
      final side = key == 'models.json' ? RestoreEdition.old : selected;
      final src = key == 'user' && projection != null
          ? '${projection.path}/user'
          : '$root/$id/${side.name}/$key';
      final target = _path(key, external);
      final expected = key == 'user' && projection != null
          ? projectedDigest
          : (record['editions'][side.name] as Map)[key];
      if (await _digest(target) == expected) continue;
      final parent = File(target).parent;
      await parent.create(recursive: true);
      final work = await createMaintenanceTemp(parent, '.ondra-swap-');
      final next = '${work.path}/next';
      await _copy(src, next);
      if (await _digest(next) != expected) {
        throw FileSystemException('恢复前校验失败', src);
      }
      marker.check();
      final type = _type(target);
      if (type == FileSystemEntityType.file) {
        await File(target).rename('${work.path}/previous');
      }
      if (type == FileSystemEntityType.directory) {
        await Directory(target).rename('${work.path}/previous');
      }
      if (_type(next) == FileSystemEntityType.file) {
        await File(next).rename(target);
      }
      if (_type(next) == FileSystemEntityType.directory) {
        await Directory(next).rename(target);
      }
      await work.delete(recursive: true);
    }
    // Verify the entire edition before allowing startup, including entries that
    // should now be absent. A failed verification leaves both editions intact.
    for (final key in fullExportEntries) {
      final side = key == 'models.json' ? RestoreEdition.old : selected;
      final expected = key == 'user' && projection != null
          ? projectedDigest
          : record['editions'][side.name][key];
      if (await _digest(_path(key, external)) != expected) {
        throw FileSystemException('还原后校验失败', key);
      }
    }
    marker.check();
    if (selected == RestoreEdition.incoming) {
      final roles = Directory('$home/personas');
      final packs = Directory('$home/user/personas');
      if ([roles, packs].any(
        (dir) =>
            dir.existsSync() && dir.listSync(followLinks: false).isNotEmpty,
      )) {
        _checkKind(personaChoice.path, FileSystemEntityType.file);
        await personaChoice.writeAsString(
          record['persona'] is String ? record['persona'] as String : '',
          flush: true,
        );
      }
    }
    await pending.delete();
    try {
      await projection?.delete(recursive: true);
    } on FileSystemException {
      /* A complete local archive remains. */
    }
    try {
      marker.discard();
      final owner = File('${_kernel.directory}/restore.owner');
      if (owner.existsSync() && owner.readAsStringSync() == root) {
        await owner.delete();
      }
    } on FileSystemException {
      // The verified edition has already been committed. The next process can
      // identify a stale marker by its completed journal.
    }
    return '$root/$id/old';
  }
}
