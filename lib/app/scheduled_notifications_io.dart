import 'dart:io';

import '../plugins/ondra-core/ondra-ui/ondra-settings/ui/settings_client.dart';
import 'notifier.dart';

/// Identifiers come from a committed kernel delivery, never a model prompt.
/// The marker also coordinates desktop windows reading the same local profile.
class ScheduledNotifications {
  ScheduledNotifications(this.directory, {this.submit = _submit});

  final Directory directory;
  final Future<String?> Function(String title) submit;
  final _handled = <String, String>{};

  Map<String, String> get seen => Map.unmodifiable(_handled);

  static Future<String?> _submit(String title) async {
    if (!settingsClient.boolean('general.notify')) return 'muted';
    final accepted = await Notifier.tryShow(
      title: '空谷提醒',
      body: title,
      sound: settingsClient.boolean('general.notifySound'),
    );
    return accepted ? 'accepted' : null;
  }

  Future<void> consume(List<dynamic> receipts) async {
    final retry = <String>{};
    for (final receipt in receipts) {
      if (receipt case {
        'id': final String task,
        'messageId': final String message,
        'title': final String title,
        'at': final String at,
      }) {
        if (!RegExp(r'^schedule-[a-f0-9-]{36}$').hasMatch(task) ||
            !RegExp(r'^[a-f0-9-]{36}$').hasMatch(message) ||
            retry.contains(task) ||
            _handled[task] == message ||
            DateTime.tryParse(at) == null) {
          continue;
        }
        await directory.create(recursive: true);
        final marker = File('${directory.path}/$task');
        final file = await marker.open(mode: FileMode.append);
        try {
          await file.lock(FileLock.exclusive);
          await file.setPosition(0);
          final previous = String.fromCharCodes(
            await file.read(await file.length()),
          );
          final words = previous.split(' ');
          final last = words.length >= 2 ? DateTime.tryParse(words[0]) : null;
          if (last != null && last.isAfter(DateTime.parse(at))) continue;
          if (words.length >= 2 && words[1] == message) {
            _handled[task] = message;
            continue;
          }
          final status = await submit(title);
          if (status == null) {
            retry.add(task);
            continue;
          }
          await file.truncate(0);
          await file.setPosition(0);
          await file.writeString('$at $message $status');
          await file.flush();
          _handled[task] = message;
        } finally {
          await file.close();
        }
      }
    }
  }
}
