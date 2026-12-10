@Timeout(Duration(minutes: 3))
library;

import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/chat_client.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/chat_history_io.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/transport/stdio_transport_io.dart';

void main() {
  final runtime = Platform.environment['ONDRA_TEST_RUNTIME'];
  test('随包桌面内核保存课表，普通聊天读取当天日程', () async {
    final home = await Directory.systemTemp.createTemp('ondra-daily-life-');
    final model = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final origin = 'http://127.0.0.1:${model.port}';
    final drafts = <List<dynamic>>[];
    final chats = <List<dynamic>>[];
    StdioDshTransport? transport;
    ChatClient? client;
    try {
      model.listen((request) async {
        final response = request.response;
        response.headers.contentType = ContentType.json;
        if (!request.uri.path.endsWith('/chat/completions')) {
          response.write('{"data":[{"id":"group/ntars"}]}');
          await response.close();
          return;
        }
        final body = jsonDecode(await utf8.decoder.bind(request).join()) as Map;
        final messages = body['messages'] as List<dynamic>;
        final text = jsonEncode(messages);
        final drafting = text.contains('按角色和用户要求拟生活表');
        final String output;
        if (drafting) {
          drafts.add(messages);
          output = jsonEncode({
            'upsert': [
              {
                'scope': 'date',
                'date': '2026-12-08',
                'title': '还书',
                'place': '图书馆',
                'start': '15:00',
                'end': '16:00',
                'needsResult': true,
              },
            ],
          });
        } else {
          chats.add(messages);
          output = '还没，本来想今天去的。';
        }
        if (body['stream'] == true) {
          response.headers.contentType = ContentType(
            'text',
            'event-stream',
            charset: 'utf-8',
          );
          for (final (delta, stop) in [
            ({'role': 'assistant', 'content': output}, null),
            (<String, String>{}, 'stop'),
          ]) {
            response.write(
              'data: ${jsonEncode({
                'id': 'daily-life-test',
                'object': 'chat.completion.chunk',
                'created': 1,
                'model': 'group/ntars',
                'choices': [
                  {'index': 0, 'delta': delta, 'finish_reason': stop},
                ],
              })}\n\n',
            );
          }
          response.write('data: [DONE]\n\n');
        } else {
          response.write(
            jsonEncode({
              'choices': [
                {
                  'message': {'role': 'assistant', 'content': output},
                },
              ],
            }),
          );
        }
        await response.close();
      });

      final node = '$runtime/${Platform.isWindows ? 'node.exe' : 'node'}';
      final seed = await Process.run(node, [
        File('test/support/desktop_daily_life_profile.mjs').absolute.path,
        home.path,
        '$origin/v1',
      ]);
      expect(seed.exitCode, 0, reason: seed.stderr.toString());
      transport = StdioDshTransport(
        binary: node,
        binaryArgs: [
          '--require',
          File('test/support/desktop_daily_life_clock.cjs').absolute.path,
          '$runtime/dsh/lib/bin.js',
          '--patch',
          '$runtime/security.patch.yml',
        ],
        environment: {
          for (final key in [
            'SystemRoot',
            'WINDIR',
            'ComSpec',
            'PATH',
            'TEMP',
            'TMP',
            'PATHEXT',
          ])
            if (Platform.environment[key] case final String value) key: value,
          'HOME': home.path,
          'USERPROFILE': home.path,
          'APPDATA': home.path,
          'LOCALAPPDATA': home.path,
          'ONDRA_HOME': '${home.path}/.ondra',
          'ONDRA_TEST_MODEL_ORIGIN': origin,
          'MAGPIE_API_KEY': 'fixture-only',
        },
        inheritLoginShellEnvironment: false,
        turnTimeout: const Duration(seconds: 20),
      );
      client = ChatClient(
        transport: transport,
        history: JsonlChatHistoryStore(path: '${home.path}/history.jsonl'),
      );
      await client.connect();
      expect(client.offlineReason, isNull);
      final initial = await client.dailyLife({'action': 'week'});
      expect(initial['days'], hasLength(7));
      final off = await client.dailyLife({
        'action': 'auto-supplement',
        'revision': initial['revision'],
        'weekStart': initial['weekStart'],
        'enabled': false,
      });
      final view = await client.dailyLife({
        'action': 'auto-supplement-sharing',
        'revision': off['revision'],
        'weekStart': off['weekStart'],
        'enabled': true,
      });
      expect(view['autoSupplement'], isFalse);
      expect(view['supplementShared'], isTrue);

      final draft = await client.dailyLife({
        'action': 'draft',
        'revision': view['revision'],
        'weekStart': view['weekStart'],
        'instruction': '今天下午去图书馆还书',
      });
      expect(drafts, hasLength(1));
      expect(jsonEncode(drafts.single), contains('只返回约定的 JSON'));
      final saved = await client.dailyLife({
        'action': 'save',
        'revision': view['revision'],
        'rules': draft['rules'],
        'weekStart': view['weekStart'],
        'enable': true,
      });
      expect(
        ((saved['days'] as List)[1]['items'] as List).single['title'],
        '还书',
      );
      final changed = await client.dailyLife({
        'action': 'change',
        'revision': saved['revision'],
        'text': '发烧请假',
        'blocks': true,
      });
      expect((changed['items'] as List).single['status'], 'postponed');
      expect(await client.send('书还了吗'), SendOutcome.sent);
      expect(client.messages.last.text, '还没，本来想今天去的。');
      expect(jsonEncode(chats), allOf(contains('发烧请假'), contains('postponed')));

      await transport.close();
      final reopened = await client.dailyLife({'action': 'week'});
      expect(reopened['autoSupplement'], isFalse);
      expect(reopened['supplementShared'], isTrue);
      expect(
        ((reopened['days'] as List)[1]['items'] as List).single['status'],
        'postponed',
      );
    } finally {
      await transport?.close();
      client?.dispose();
      await model.close(force: true);
      await home.delete(recursive: true);
    }
  }, skip: runtime == null ? '请设置 ONDRA_TEST_RUNTIME 为当前平台的随包内核目录' : false);
}
