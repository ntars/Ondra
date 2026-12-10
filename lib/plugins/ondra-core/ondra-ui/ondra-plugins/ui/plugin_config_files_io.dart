import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';

import '../../../../../../app/home_dir.dart';
import '../../ondra-settings/ui/profile_config.dart';

void validatePluginPath(String path, {bool directory = false}) {
  final exists = directory
      ? Directory(path).existsSync()
      : File(path).existsSync();
  if (!exists) throw FormatException(directory ? '找不到该目录' : '找不到该文件');
}

Future<String> importPluginWorldbook(String source) async {
  final file = File(source);
  if (await file.length() > 8 * 1024 * 1024) {
    throw const FormatException('世界书须小于 8 MB');
  }
  final bytes = await file.readAsBytes();
  final doc = jsonDecode(utf8.decode(bytes));
  final entries = doc is Map ? doc['entries'] : doc;
  if (entries is! List || entries.any((entry) => entry is! Map)) {
    throw const FormatException('世界书须为条目列表，或包含 entries 列表的 JSON 对象');
  }
  final configured = readPluginConfigField('ondra-path-layout', 'root');
  final customRoot = configured?.trim();
  final fromEnv = Platform.environment['ONDRA_HOME']?.trim();
  final root = customRoot != null && customRoot.isNotEmpty
      ? (customRoot.startsWith('~/')
            ? '$ondraUserHome/${customRoot.substring(2)}'
            : customRoot)
      : (fromEnv == null || fromEnv.isEmpty ? ondraUserDataRoot : fromEnv);
  final dir = Directory('$root/user');
  await dir.create(recursive: true);
  final name =
      'worldbook-${sha256.convert(bytes).toString().substring(0, 12)}.json';
  final target = File('${dir.path}/$name');
  if (await target.exists()) return name;
  final stage = await dir.createTemp('.worldbook-');
  try {
    final temporary = await File('${stage.path}/import.json')
        .writeAsBytes(bytes, flush: true);
    await temporary.rename(target.path);
  } finally {
    await stage.delete(recursive: true);
  }
  return name;
}
