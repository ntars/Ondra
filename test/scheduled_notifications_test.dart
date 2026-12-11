import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/app/scheduled_notifications_io.dart';

void main() {
  test('failed native submission is retried in order and accepted receipts survive restart', () async {
    final home = await Directory.systemTemp.createTemp('ondra-reminders-');
    addTearDown(() => home.delete(recursive: true));
    const task = 'schedule-00000000-0000-0000-0000-000000000001';
    const first = '00000000-0000-0000-0000-000000000002';
    const second = '00000000-0000-0000-0000-000000000003';
    final deliveries = [
      {
        'id': task,
        'messageId': first,
        'at': '2026-01-01T23:59:50Z',
        'title': 'one',
      },
      {
        'id': task,
        'messageId': second,
        'at': '2026-01-02T00:01:00Z',
        'title': 'two',
      },
    ];
    final attempts = <String>[];
    var available = false;
    Future<String?> send(String title) async {
      attempts.add(title);
      return available ? 'accepted' : null;
    }

    final desktop = ScheduledNotifications(home, submit: send);
    await desktop.consume(deliveries);
    expect(attempts, ['one']);
    expect(desktop.seen, isEmpty);
    available = true;
    await desktop.consume(deliveries);
    final reopened = ScheduledNotifications(home, submit: send);
    await reopened.consume(deliveries);
    expect(attempts, ['one', 'one', 'two']);
    expect(reopened.seen[task], second);
  });
}
