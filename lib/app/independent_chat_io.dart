import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';

import 'bundled_runtime.dart';
import 'home_dir.dart';

/// A second desktop process keeps the existing app and kernel data paths scoped
/// to one library for their whole lifetime, including background jobs.
class IndependentChat {
  const IndependentChat._();

  static const _flag = 'ONDRA_INDEPENDENT_CHAT';
  static const _lockName = '.ondra-independent.lock';
  static RandomAccessFile? _lock;

  static bool get active => Platform.environment[_flag] == '1';

  static bool get supported =>
      Platform.isWindows || Platform.isMacOS || Platform.isLinux;

  static Future<Directory> _directory() async {
    final support = await getApplicationSupportDirectory();
    return Directory('${_resolved(support)}/independent-chat');
  }

  static Future<bool> exists() async {
    if (!supported || active) return false;
    try {
      final directory = await _directory();
      return File('${directory.path}/$_lockName').existsSync();
    } catch (_) {
      return false;
    }
  }

  static Future<void> open() async {
    if (!supported || active || ondraBundledRuntime == null) {
      throw StateError('无法打开独立聊天，请使用包含内核的空谷桌面版。');
    }
    final directory = await _directory();
    final root = _resolved(directory);
    if (!_samePath(root, directory.absolute.path)) {
      throw StateError('独立聊天目录指向了其他位置，已停止打开。');
    }
    final env = Platform.environment;
    final oldPaths = [
      ondraUserDataRoot,
      env['ONDRA_HOME'],
      env['ONDRA_DSH_HOME'],
      env['DSH_HOME'],
      env['ONDRA_WORKSPACE_ROOT'],
    ];
    for (final path in oldPaths.whereType<String>()) {
      if (path.trim().isEmpty) continue;
      final old = _resolved(Directory(path));
      if (_contains(root, old) || _contains(old, root)) {
        throw StateError('独立聊天目录与现有资料目录重叠，无法打开。');
      }
    }
    await Process.start(
      Platform.resolvedExecutable,
      const [],
      workingDirectory: File(Platform.resolvedExecutable).parent.path,
      environment: environmentFor(root, env),
      includeParentEnvironment: false,
      mode: ProcessStartMode.detached,
    );
  }

  /// Use a fresh runtime configuration, even if the original shortcut sets
  /// overrides for an external data disk, a kernel or its model.
  @visibleForTesting
  static Map<String, String> environmentFor(
    String root,
    Map<String, String> parent,
  ) {
    const inherited = {
      'PATH',
      'SYSTEMROOT',
      'WINDIR',
      'COMSPEC',
      'PATHEXT',
      'SYSTEMDRIVE',
      'TEMP',
      'TMP',
      'TMPDIR',
      'LANG',
      'LC_ALL',
      'LANGUAGE',
      'TZ',
      'DISPLAY',
      'WAYLAND_DISPLAY',
      'XAUTHORITY',
      'XDG_RUNTIME_DIR',
      'DBUS_SESSION_BUS_ADDRESS',
    };
    final data = '$root/.ondra';
    return {
      for (final entry in parent.entries)
        if (inherited.contains(entry.key.toUpperCase())) entry.key: entry.value,
      _flag: '1',
      'HOME': root,
      'USERPROFILE': root,
      'APPDATA': '$root/appdata',
      'LOCALAPPDATA': '$root/localappdata',
      'XDG_CONFIG_HOME': '$root/config',
      'XDG_CACHE_HOME': '$root/cache',
      'XDG_DATA_HOME': '$root/data',
      'XDG_STATE_HOME': '$root/state',
      'ONDRA_HOME': data,
      'ONDRA_DSH_HOME': '$data/dsh',
      'DSH_HOME': '$data/dsh',
      'ONDRA_WORKSPACE_ROOT': '$data/workspace',
    };
  }

  /// Claim the independent library before any preferences, history or kernel
  /// state are opened. The OS releases the lock on exit, including crashes.
  static void claim() {
    if (!active || _lock != null) return;
    final home = Directory(ondraUserHome);
    final workingPaths = [
      home,
      Directory(ondraUserDataRoot),
      Directory('$ondraUserDataRoot/dsh'),
      Directory('$ondraUserDataRoot/workspace'),
    ];
    for (final directory in workingPaths) {
      if (!_samePath(directory.absolute.path, _resolved(directory))) {
        throw StateError('独立聊天目录指向了其他位置，已停止打开。');
      }
    }
    home.createSync(recursive: true);
    final file = File('${home.path}/$_lockName');
    final type = FileSystemEntity.typeSync(file.path, followLinks: false);
    if (type == FileSystemEntityType.notFound && home.listSync().isNotEmpty) {
      throw StateError('独立聊天目录已被其他资料占用，无法打开。');
    }
    if (type != FileSystemEntityType.notFound &&
        (type != FileSystemEntityType.file ||
            !_samePath(file.absolute.path, file.resolveSymbolicLinksSync()))) {
      throw StateError('独立聊天目录无法安全打开。');
    }
    final handle = file.openSync(mode: FileMode.append);
    try {
      handle.lockSync(FileLock.exclusive);
      _lock = handle;
    } on FileSystemException {
      handle.closeSync();
      throw StateError('独立聊天窗口已经打开，请切换到那个窗口。');
    }
  }

  static String _resolved(Directory directory) {
    final absolute = Directory.fromUri(directory.absolute.uri.normalizePath());
    if (absolute.existsSync()) return absolute.resolveSymbolicLinksSync();
    final parent = absolute.parent;
    if (parent.path == absolute.path) return absolute.path;
    final parentPath = _resolved(parent);
    final name = absolute.uri.pathSegments.lastWhere((part) => part.isNotEmpty);
    final sep = parentPath.endsWith(Platform.pathSeparator)
        ? ''
        : Platform.pathSeparator;
    return '$parentPath$sep$name';
  }

  static String _comparisonKey(String path) {
    final normalized = path
        .replaceAll(r'\', '/')
        .replaceFirst(RegExp(r'/+$'), '');
    return Platform.isWindows ? normalized.toLowerCase() : normalized;
  }

  static bool _samePath(String left, String right) =>
      _comparisonKey(left) == _comparisonKey(right);

  static bool _contains(String parent, String child) {
    final base = _comparisonKey(parent);
    final path = _comparisonKey(child);
    return path == base || path.startsWith('$base/');
  }
}
