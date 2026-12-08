import 'dart:convert';
import 'dart:io';

/// A pending restore must find the original external session disk again even
/// if Windows has assigned its former drive letter to another volume.
class RestoreVolumeMarker {
  const RestoreVolumeMarker(this.directory, this.id, this.record);
  final String? directory;
  final String id;
  final String record;

  String? get path => directory == null ? null : '$directory/.ondra-import-$id';
  String get _text => '$id\n$directory/sessions\n$record';

  File? _file() {
    final name = path;
    if (name == null) return null;
    final type = FileSystemEntity.typeSync(name, followLinks: false);
    if (type != FileSystemEntityType.notFound &&
        type != FileSystemEntityType.file) {
      throw FileSystemException('资料盘标记类型异常', name);
    }
    return File(name);
  }

  File? create({bool resume = false}) {
    final file = _file();
    if (file == null) return null;
    if (resume && file.existsSync() && file.readAsStringSync() == _text) {
      return null;
    }
    file.createSync(exclusive: true);
    file.writeAsStringSync(_text, flush: true);
    return file;
  }

  void discard() {
    final file = _file();
    if (file != null && file.existsSync() && file.readAsStringSync() == _text) {
      file.deleteSync();
    }
  }

  void check() {
    final file = _file();
    if (file != null &&
        (!file.existsSync() ||
            file.readAsStringSync(encoding: latin1).split('\n').first != id)) {
      throw FileSystemException('未找到这次导入在原资料盘上留下的标记', file.path);
    }
  }
}
