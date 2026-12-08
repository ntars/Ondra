import 'dart:io';

import 'directory_boundary_io.dart';
import 'full_export.dart';

/// A fresh installation can lack its default dsh directory. A missing custom
/// directory may be an unplugged disk and must never fall back to old history.
String? resolveSessionHome(String dataRoot, String dshHome) {
  final kernel = Directory(dshHome);
  if (!kernel.isAbsolute) {
    throw FileSystemException(
      '请用完整路径配置 ONDRA_DSH_HOME，以便桌面和内核使用同一份会话',
      dshHome,
    );
  }
  final type = FileSystemEntity.typeSync(dshHome, followLinks: false);
  if (type == FileSystemEntityType.directory) {
    return kernel.resolveSymbolicLinksSync();
  }
  if (type == FileSystemEntityType.notFound &&
      sameDirectoryPath(dshHome, '$dataRoot/dsh')) {
    return null;
  }
  throw FileSystemException('当前内核资料目录不可用，请检查资料盘', dshHome);
}

/// Preserve the default v1 transaction layout. For a custom history root,
/// check that replacing either tree cannot move the other tree or its backups.
String? checkedExternalSessionHome(String dataRoot, String dshHome) {
  final actual = resolveSessionHome(dataRoot, dshHome);
  if (actual == null || sameDirectoryPath(dshHome, '$dataRoot/dsh')) {
    return null;
  }
  final shell = Directory(dataRoot);
  final root = shell.existsSync()
      ? shell.resolveSymbolicLinksSync()
      : shell.path;
  final sessions = '$actual/sessions';
  // A replaced tree must never contain the other store or its runtime profile.
  final managed = [
    ...fullExportTrees.where((tree) => tree != 'dsh/sessions'),
    ...fullExportFiles,
    'backups',
    '.import-recovery',
  ];
  if (directoryContains(sessions, root) ||
      managed.any(
        (name) =>
            directoryContains('$root/$name', actual) ||
            directoryContains(sessions, '$root/$name'),
      )) {
    throw FileSystemException(
      '当前内核资料目录与桌面数据的恢复路径重叠，继续操作可能夹带内核配置或本机旧资料。',
      dshHome,
    );
  }
  return actual;
}
