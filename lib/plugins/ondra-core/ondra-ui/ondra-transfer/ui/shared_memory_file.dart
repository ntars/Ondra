import 'dart:convert';

import 'transfer_model.dart';

/// A share carries only the bodies that will be visible to the recipient.
/// The indented Markdown blocks keep even headings and comments literal.
class SharedMemoryFile {
  static const format = 'ondra.memory.share';
  static const markdownTitle = '# 空谷分享的记忆';
  static const _header = '$markdownTitle（v1）';

  static String encode(TransferFormat target, List<String> facts) {
    if (target == TransferFormat.json) {
      return const JsonEncoder.withIndent('  ')
          .convert({'format': format, 'version': 1, 'selected': facts});
    }
    if (target != TransferFormat.markdown) {
      throw const FormatException('分享文件仅支持 JSON 和 Markdown。');
    }
    final blocks = [
      for (final (index, fact) in facts.indexed) ...[
        '### 记忆 ${index + 1}',
        fact
            .replaceAll('\r\n', '\n')
            .split('\n')
            .map((line) => '    $line')
            .join('\n'),
      ],
    ];
    return '$_header\n\n${blocks.join('\n\n')}\n';
  }

  static List<String> readJson(Map<dynamic, dynamic> document) {
    if (document['format'] != format ||
        document['version'] != 1 ||
        document.length != 3 ||
        document['selected'] is! List) {
      throw const FormatException('无法识别这份记忆分享文件的格式或版本。');
    }
    return _facts(document['selected'] as List);
  }

  static List<String> readMarkdown(String document) {
    final text = document.replaceAll('\r\n', '\n');
    final blocks =
        (text.endsWith('\n') ? text.substring(0, text.length - 1) : text).split(
          '\n\n',
        );
    if (blocks.first != _header || blocks.length < 3 || blocks.length.isEven) {
      throw const FormatException('无法识别这份 Markdown 分享文件的格式或版本。');
    }
    final facts = <String>[];
    for (var i = 1; i < blocks.length; i += 2) {
      final lines = blocks[i + 1].split('\n');
      if (blocks[i] != '### 记忆 ${facts.length + 1}' ||
          lines.any((line) => !line.startsWith('    '))) {
        throw const FormatException('分享文件中的记忆段落不完整。');
      }
      facts.add(lines.map((line) => line.substring(4)).join('\n'));
    }
    return _facts(facts);
  }

  static List<String> _facts(List<dynamic> values) {
    if (values.isEmpty ||
        values.any(
          (value) =>
              value is! String ||
              value.trim().isEmpty ||
              value.contains('\u0000'),
        )) {
      throw const FormatException('分享文件须包含所选记忆的正文。');
    }
    return values.cast<String>();
  }
}
