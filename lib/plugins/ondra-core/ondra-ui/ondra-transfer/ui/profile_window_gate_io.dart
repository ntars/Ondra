part of 'full_restore_io.dart';

class _LockBusy implements Exception {
  const _LockBusy();
}

/// The shell and kernel can live on different volumes and be shared
/// independently. Each store uses the same admission protocol.
class _ProfileWindowGate {
  _ProfileWindowGate(this.directory);
  final String directory;
  static final _writing = <String>{};
  static final _localWindows = <String>{};
  static final _windowName = RegExp(r'^window-[0-9]+\.lock$');
  static const busy = '另一个窗口正在处理导入，请稍后重新检查。';
  static const closeOthers = '另一个空谷窗口正在使用这份资料。请先关闭使用这份资料的其他窗口，再重试还原。';
  ({String path, RandomAccessFile handle})? _window;

  String get _key => Directory(directory).resolveSymbolicLinksSync();

  static bool _contended(FileSystemException error) {
    final code = error.osError?.errorCode;
    // Windows ERROR_LOCK_VIOLATION, or POSIX EACCES/EAGAIN.
    return Platform.isWindows
        ? code == 33
        : code == 13 || code == 11 || code == 35;
  }

  RandomAccessFile _lock(File file, FileLock mode, FileMode openMode) {
    _checkKind(file.path, FileSystemEntityType.file);
    final handle = file.openSync(mode: openMode);
    try {
      handle.lockSync(mode);
      return handle;
    } on FileSystemException catch (error) {
      handle.closeSync();
      if (_contended(error)) throw const _LockBusy();
      rethrow;
    }
  }

  RandomAccessFile? _trySlot(String path) {
    // POSIX releases this process's locks if *any* handle to the file closes.
    if (_localWindows.contains(path)) return null;
    try {
      return _lock(File(path), FileLock.exclusive, FileMode.append);
    } on _LockBusy {
      return null;
    }
  }

  // Called inside shared(). A slot is reusable after an orderly exit or a crash.
  void enter() {
    if (_window != null) return;
    final key = _key;
    for (var slot = 1; ; slot++) {
      final path = '$key/window-$slot.lock';
      final handle = _trySlot(path);
      if (handle != null) {
        _localWindows.add(path);
        _window = (path: path, handle: handle);
        return;
      }
    }
  }

  void leave() {
    final window = _window;
    if (window == null) return;
    window.handle.closeSync();
    _localWindows.remove(window.path);
    _window = null;
  }

  T shared<T>(T Function() action, {required bool create}) {
    final lock = File('$directory/write.lock');
    _checkKind(directory, FileSystemEntityType.directory);
    if (create) {
      Directory(directory).createSync(recursive: true);
    } else if (_type(lock.path) == FileSystemEntityType.notFound) {
      return action();
    }
    if (_writing.contains(_key)) throw const FormatException(busy);
    final RandomAccessFile handle;
    try {
      handle = _lock(
        lock,
        FileLock.shared,
        create ? FileMode.append : FileMode.read,
      );
    } on _LockBusy {
      throw const FormatException(busy);
    }
    try {
      return action();
    } finally {
      handle.closeSync();
    }
  }

  Future<T> exclusive<T>(Future<T> Function() action) async {
    _checkKind(directory, FileSystemEntityType.directory);
    Directory(directory).createSync(recursive: true);
    final key = _key;
    if (!_writing.add(key)) throw const FormatException(closeOthers);
    RandomAccessFile? handle;
    try {
      try {
        handle = _lock(
          File('$directory/write.lock'),
          FileLock.exclusive,
          FileMode.append,
        );
      } on _LockBusy {
        throw const FormatException(closeOthers);
      }
      // New windows cannot enter. Our own slot stays locked, including when
      // two active windows request exclusivity simultaneously.
      for (final entry in nativeMaintenanceDirectory(
        Directory(key),
      ).listSync(followLinks: false)) {
        final name = entry.uri.pathSegments.lastWhere((s) => s.isNotEmpty);
        if (!_windowName.hasMatch(name)) continue;
        final path = '$key/$name';
        if (path == _window?.path) continue;
        final probe = _trySlot(path);
        if (probe == null) throw const FormatException(closeOthers);
        probe.closeSync();
      }
      return await action();
    } finally {
      handle?.closeSync();
      _writing.remove(key);
    }
  }
}
