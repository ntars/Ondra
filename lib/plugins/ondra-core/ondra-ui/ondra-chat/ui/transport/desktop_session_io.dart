import 'dart:convert';
import 'dart:io';

import '../chat_history.dart';

/// One active desktop session per kernel home. The kernel reads the same pointer.
class DesktopSession {
  DesktopSession(String home) : pointer = File('$home/desktop-session');
  final File pointer;
  static final _legacyId = RegExp(r'^ondra-(\d+)-\d+$');

  String? saved(String workspace) {
    if (pointer.existsSync()) {
      final id = pointer.readAsStringSync().trim();
      if (_legacyId.hasMatch(id)) return id;
    }
    // v1.0.2 created timestamped sessions but never saved the last desktop id.
    // DSH groups session directories by the canonical working directory.
    final cwd = Directory(workspace).resolveSymbolicLinksSync();
    final readable = cwd
        .replaceAll(RegExp(r'[/\\:]+'), '-')
        .codeUnits
        .map((unit) {
          final ch = String.fromCharCode(unit);
          return RegExp(r'^[A-Za-z0-9._-]$').hasMatch(ch)
              ? ch
              : '~${unit.toRadixString(16).toUpperCase().padLeft(4, '0')}';
        })
        .join()
        .replaceFirst(RegExp(r'^-+'), '');
    final name = readable.isEmpty ? 'root' : readable;
    final project = Directory(
      '${pointer.parent.path}/sessions/--${name.length > 251 ? name.substring(0, 251) : name}--',
    );
    if (!project.existsSync()) return null;
    String? latest;
    var stamp = -1;
    for (final entity
        in project.listSync(followLinks: false).whereType<Directory>()) {
      final id = entity.uri.pathSegments.where((s) => s.isNotEmpty).last;
      final match = _legacyId.firstMatch(id);
      if (match == null) continue;
      final at = int.tryParse(match[1]!) ?? -1;
      if (at > stamp &&
          entity
              .listSync(followLinks: false)
              .whereType<File>()
              .any(
                (f) =>
                    RegExp(r'^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$')
                        .hasMatch(f.uri.pathSegments.last),
              )) {
        stamp = at;
        latest = id;
      }
    }
    return latest;
  }

  void select(String id) {
    pointer.parent.createSync(recursive: true);
    final temp = File('${pointer.path}.$pid.tmp');
    temp.writeAsStringSync(id, flush: true);
    temp.renameSync(pointer.path);
  }

  Iterable<ChatHistoryRecord> replay(String id) sync* {
    final locator = File('${pointer.path}.inbox');
    if (!locator.existsSync()) return;
    final file = File(locator.readAsStringSync().trim());
    if (!file.existsSync()) return;
    final contents = file.readAsStringSync();
    if (contents.trim().isEmpty) return;
    final state = jsonDecode(contents);
    if (state is! Map || state['outbox'] is! List) return;
    for (final entry in state['outbox'] as List) {
      if (entry is! Map ||
          entry['conversationId'] != id ||
          entry['desktopSegments'] is! List) {
        continue;
      }
      final record = delivery(entry, entry['desktopSegments']);
      if (record != null) yield record;
    }
  }

  static ChatHistoryRecord? delivery(Map data, Object? parts) {
    final id = data['id'];
    final text = data['text'];
    final at = data['at'];
    final sessionId = data['conversationId'];
    if (id is! String ||
        id.isEmpty ||
        sessionId is! String ||
        sessionId.isEmpty ||
        text is! String ||
        text.trim().isEmpty ||
        at is! int) {
      return null;
    }
    final segments = parts is List
        ? parts.whereType<String>().where((s) => s.isNotEmpty).toList()
        : null;
    return ChatHistoryRecord(
      role: 'assistant',
      text: text,
      at: at,
      deliveryId: id,
      sessionId: sessionId,
      segments: segments == null || segments.isEmpty ? [text] : segments,
    );
  }
}
