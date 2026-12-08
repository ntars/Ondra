import 'dart:io';

/// Create a private scratch directory on the parent's volume. Dart's Windows
/// createTemp can report ERROR_PATH_NOT_FOUND for an existing long parent.
/// Keep the caller's spelling for manifests and pickers.
Future<Directory> createMaintenanceTemp(Directory parent, String prefix) async {
  try {
    return await parent.createTemp(prefix);
  } on PathNotFoundException catch (error) {
    if (!Platform.isWindows ||
        error.osError?.errorCode != 3 ||
        !await parent.exists()) {
      rethrow;
    }
    final staging = await nativeMaintenanceDirectory(parent).createTemp(prefix);
    final basename = staging.path.split(r'\').last;
    return Directory('${parent.path}${Platform.pathSeparator}$basename');
  }
}

/// Some Windows directory APIs apply different path-length limits to listing
/// and temp creation. Keep this representation inside filesystem operations.
String nativeMaintenancePath(String path) {
  if (!Platform.isWindows) return path;
  final absolute = File(path).absolute;
  final spelling = absolute.path.replaceAll('/', r'\');
  if (spelling.startsWith(r'\\?\') || spelling.startsWith(r'\\.\')) {
    return spelling;
  }
  final ordinary = absolute.uri.normalizePath().toFilePath(windows: true);
  return ordinary.startsWith(r'\\')
      ? r'\\?\UNC\' + ordinary.substring(2)
      : r'\\?\' + ordinary;
}

Directory nativeMaintenanceDirectory(Directory directory) =>
    Directory(nativeMaintenancePath(directory.path));

/// Copy ordinary files and directories into a private staging area. Derive
/// each destination name from the entry itself; Windows may enumerate the
/// same source with a different absolute prefix than the caller supplied.
Future<void> copyMaintenanceTree(Directory source, Directory target) async {
  if (FileSystemEntity.isLinkSync(source.path)) {
    throw FileSystemException('不复制符号链接', source.path);
  }
  await target.create(recursive: true);
  await for (final entry in nativeMaintenanceDirectory(
    source,
  ).list(followLinks: false)) {
    final name = entry.uri.pathSegments.lastWhere((s) => s.isNotEmpty);
    final destination = '${target.path}/$name';
    if (entry is Directory) {
      await copyMaintenanceTree(entry, Directory(destination));
    } else if (entry is File) {
      await entry.copy(destination);
    } else {
      throw FileSystemException('不复制符号链接或特殊文件', entry.path);
    }
  }
}

String _directoryKey(String path) {
  final ordinary = Directory(path).absolute.uri.normalizePath().toFilePath();
  return Platform.isWindows ? ordinary.toLowerCase() : ordinary;
}

/// 比较尚未创建的目录位置。两个目录都存在时可先解析真实路径。
bool sameDirectoryPath(String first, String second) =>
    _directoryKey(first) == _directoryKey(second);

/// 两个已经解析的绝对路径是否相等，或目标在根目录内。
bool directoryContains(String root, String target) {
  final base = _directoryKey(root);
  final candidate = _directoryKey(target);
  final separator = Platform.pathSeparator;
  final prefix = base.endsWith(separator) ? base : '$base$separator';
  return candidate == base || candidate.startsWith(prefix);
}
