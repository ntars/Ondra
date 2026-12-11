import 'package:yaml/yaml.dart';

// The runtime's !!js tag marks scalar expressions. Preserve all offsets
// while inspecting YAML structure; the original bytes are copied verbatim.
dynamic _parseLaunchPatch(String text) => loadYaml(
  text.replaceAllMapped(
    RegExp(r'(:[ \t]+)!!js(?=[ \t])'),
    (m) => '${m[1]}    ',
  ),
);

/// Keep configured and explicitly removed entries. Copy newly shipped entries
/// at their factory position, preserving local text, comments and model URLs.
String mergeLaunchPatch(
  String seed,
  String current,
  Set<String> previousPackages,
) {
  if (current == seed) return current;
  try {
    final incoming = _parseLaunchPatch(seed);
    final installed = _parseLaunchPatch(current);
    if (incoming is! YamlList || installed is! YamlList) return current;
    Map<String, YamlMap> entries(YamlList document) {
      final items = <String, YamlMap>{};
      for (final patch in document) {
        final insert = patch is YamlMap ? patch['insert'] : null;
        if (insert is! YamlList) continue;
        for (final row in insert.whereType<YamlMap>()) {
          final id = row['id'];
          if (id is String) {
            if (items.containsKey(id)) {
              throw FormatException('duplicate id $id');
            }
            items[id] = row;
          }
        }
      }
      return items;
    }

    final defaults = entries(incoming);
    final local = entries(installed);
    if (local.isEmpty || defaults.isEmpty) return current;
    final newline = current.contains('\r\n') ? '\r\n' : '\n';
    final edits = <int, String>{};
    int lineStart(String text, int offset) =>
        text.lastIndexOf('\n', offset - 1) + 1;
    for (final patch in incoming.whereType<YamlMap>()) {
      final insert = patch['insert'];
      if (insert is! YamlList) continue;
      final keys = insert
          .whereType<YamlMap>()
          .map((row) => row['id'])
          .whereType<String>()
          .toList();
      for (var i = 0; i < keys.length; i++) {
        final id = keys[i];
        final row = defaults[id]!;
        if (local.containsKey(id) ||
            previousPackages.contains(row['name']) ||
            RegExp(
              r'^\s*(?:# ondra-plugin-off: |#\s*)\s*- id:\s*' +
                  RegExp.escape(id) +
                  r'\s*$',
              multiLine: true,
            ).hasMatch(current)) {
          continue;
        }
        final next = keys.skip(i + 1).where(local.containsKey).firstOrNull;
        final before = next == null ? null : local[next];
        final previous = keys.take(i).where(local.containsKey).lastOrNull;
        if (before == null && previous == null) continue;
        int offset;
        if (before != null) {
          offset = lineStart(current, before.span.start.offset);
        } else {
          // A YAML block map's span often ends at the next item's dash.
          final end = local[previous]!.span.end.offset;
          final start = lineStart(current, end);
          if (current.substring(start, end).trim().isEmpty) {
            offset = start;
          } else {
            final nextLine = current.indexOf('\n', end);
            offset = nextLine < 0 ? current.length : nextLine + 1;
          }
        }
        final src = seed
            .substring(
              lineStart(seed, row.span.start.offset),
              row.span.end.offset,
            )
            .trimRight();
        final block = src.replaceAll(RegExp(r'\r?\n'), newline);
        edits.update(
          offset,
          (old) => '$old$block$newline',
          ifAbsent: () => '$block$newline',
        );
      }
    }
    var result = current;
    for (final offset in edits.keys.toList()..sort((a, b) => b.compareTo(a))) {
      final prefix = offset > 0 && current[offset - 1] != '\n' ? newline : '';
      result = result.replaceRange(offset, offset, '$prefix${edits[offset]}');
    }
    // Old factories supplied an additional gateway with its own config
    // override. Keep custom config intact in the local pre-upgrade file.
    if (defaults.containsKey('magpie') &&
        local.containsKey('ondra-llm-gateway')) {
      final rows = entries(_parseLaunchPatch(result) as YamlList);
      final old = rows['ondra-llm-gateway']!;
      if (rows.containsKey('magpie') &&
          old['name'] == '@ondra/cordis-plugin-ondra-llm-gateway') {
        final start = lineStart(result, old.span.start.offset);
        final end = old.span.end.offset;
        final lastLine = lineStart(result, end);
        final stop = result.substring(lastLine, end).trim().isEmpty
            ? lastLine
            : end;
        result = result.replaceRange(start, stop, newline);
        result = result.replaceAll(
          RegExp(
            r'^- \{"id":"ondra-llm-gateway","name":"@ondra/cordis-plugin-ondra-llm-gateway".*\}\r?$',
            multiLine: true,
          ),
          '',
        );
        result = result.replaceAllMapped(
          RegExp(r'^(\s*)- ondra-llm-gateway(\s*(?:#.*)?)$', multiLine: true),
          (m) => '${m[1]}- magpie${m[2]}',
        );
      }
    }
    final validated = _parseLaunchPatch(result);
    if (validated is! YamlList) return current;
    entries(validated);
    return result;
  } on FormatException {
    return current;
  }
}

/// An explicitly edited legacy provider remains usable on upgrade. The old
/// factory loopback placeholder never counts as a configured model source.
bool hasCustomDesktopModelRoute(String patch) {
  try {
    final document = _parseLaunchPatch(patch);
    if (document is! YamlList) return false;
    for (final operation in document.whereType<YamlMap>()) {
      final insert = operation['insert'];
      if (insert is! YamlList) continue;
      for (final row in insert.whereType<YamlMap>()) {
        if (row['id'] != 'llm-magpie' ||
            row['name'] != '@deepseek-ai/dsh-llm-pi-ai' ||
            row['disabled'] == true) {
          continue;
        }
        final config = row['config'];
        final providers = config is YamlMap ? config['providers'] : null;
        final magpie = providers is YamlMap ? providers['magpie'] : null;
        if (magpie is! YamlMap || magpie['baseURL'] is! String) continue;
        final uri = Uri.tryParse(magpie['baseURL'] as String);
        if (uri == null ||
            !{'http', 'https'}.contains(uri.scheme) ||
            uri.host.isEmpty) {
          continue;
        }
        return uri.port != 3425 ||
            !{'127.0.0.1', 'localhost', '::1'}.contains(uri.host);
      }
    }
  } on FormatException {
    return false;
  }
  return false;
}
