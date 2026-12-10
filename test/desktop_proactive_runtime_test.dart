@Timeout(Duration(minutes: 3))
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/chat_client.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/chat_history_io.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/transport/stdio_transport_io.dart';

const first = '翻那本旧书的时候掉出来一张蓝色车票，我正要把它夹回原来的地方，翻到背面才发现上头画了一只没画完的鸭子。';
const second = '旁边还写着「你猜这是什么？」';
const third = '我差点看成了鹅';
const continuation = '后来我把那张蓝色车票夹回扉页了。';
const openingCue = '点开对方的私聊框';
const replyCue = '如果对方接着问你刚才主动说的事';

String systemText(List<dynamic> messages) => messages
    .lastWhere((m) => m['role'] == 'system')['content']
    .toString();

void main() {
  final runtime = Platform.environment['ONDRA_TEST_RUNTIME'];
  for (final mode in [
    'delivery',
    'change-topic',
    'interrupt',
    'empty',
    'stranger',
    'quiet',
    'cooling',
    'failure',
    'skip',
    'delivery-retry',
    'daily-life',
    'daily-flow',
    'daily-share',
    'daily-extension-off',
    'paused-reminder',
  ]) {
    test(
      'desktop proactive / $mode',
      () async {
        final home = await Directory.systemTemp.createTemp(
          'ondra-proactive-$mode-',
        );
        final model = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
        final url = 'http://127.0.0.1:${model.port}';
        final requests = <List<dynamic>>[];
        final offeredTools = <List<dynamic>>[];
        final drafting = Completer<void>();
        final release = Completer<void>();
        var evidence = false;
        StdioDshTransport? transport;
        ChatClient? client;
        try {
          model.listen((request) async {
            if (!request.uri.path.endsWith('/chat/completions')) {
              request.response.write('{"data":[]}');
              await request.response.close();
              return;
            }
            final data = jsonDecode(await utf8.decoder.bind(request).join());
            final messages = data['messages'] as List;
            offeredTools.add((data['tools'] as List?) ?? const []);
            requests.add(messages);
            final last = messages
                .skip(messages.lastIndexWhere((m) => m['role'] == 'assistant') + 1)
                .where((m) => m['role'] == 'user')
                .map((m) => m['content'].toString())
                .join('\n');
            final isHuman = last.contains('后来呢') || last.contains('我到家了') || last.contains('书还了吗');
            if (!drafting.isCompleted && !isHuman) drafting.complete();
            if (!isHuman && mode == 'interrupt') await release.future;
            if (mode == 'failure') {
              request.response.statusCode = 503;
              request.response.write(
                '{"error":{"message":"fixture unavailable"}}',
              );
              await request.response.close();
              return;
            }
            final response = mode == 'daily-share'
                ? jsonEncode({
                    'action': 'send',
                    'id': RegExp('"id":"([^"]+)"').firstMatch(last)![1],
                    'segments': ['我下午走到图书馆门口，一摸包，书没带。'],
                  })
                : last.contains('按角色和用户要求拟生活表')
                ? jsonEncode({
                    'upsert': [{
                      'title': '还书', 'place': '图书馆', 'start': '15:00', 'end': '16:00',
                      'scope': 'date', 'date': '2026-12-08', 'needsResult': true,
                    }],
                    'remove': [],
                  })
                : last.contains('书还了吗')
                ? '还没，本来想今天去的。'
                : last.contains('记得带面试材料')
                ? '面试材料记得带。'
                : isHuman
                ? (last.contains('后来呢') ? continuation : '到家就好。')
                : jsonEncode(mode == 'skip'
                    ? {'action': 'skip'}
                    : {'action': 'send', 'id': 'local-ticket', 'segments': ['$first$second', third]});
            try {
              final out = request.response;
              out.headers.contentType = ContentType(
                'text',
                'event-stream',
                charset: 'utf-8',
              );
              for (final choice in [
                {
                  'delta': {'role': 'assistant', 'content': response},
                  'finish_reason': null,
                },
                {'delta': <String, dynamic>{}, 'finish_reason': 'stop'},
              ]) {
                out.write(
                  'data: ${jsonEncode({
                    'id': 'local',
                    'object': 'chat.completion.chunk',
                    'created': 1,
                    'model': 'group/ntars',
                    'choices': [
                      {'index': 0, ...choice},
                    ],
                  })}\n\n',
                );
              }
              out.write('data: [DONE]\n\n');
              await out.close();
            } on SocketException {
              /* user interrupted an in-flight model request */
            }
          });
          final exe = '$runtime/${Platform.isWindows ? 'node.exe' : 'node'}';
          final setup = await Process.run(exe, [
            File('test/support/desktop_proactive_profile.mjs').absolute.path,
            home.path,
            '$url/v1',
            mode,
          ]);
          expect(setup.exitCode, 0, reason: setup.stderr.toString());
          final history = JsonlChatHistoryStore(
            path: '${home.path}/.ondra/chat/history.jsonl',
          );
          Future<void> open() async {
            transport = StdioDshTransport(
              desktopProactive: true,
              binary: exe,
              binaryArgs: [
                '--require',
                File('test/support/desktop_proactive_clock.cjs').absolute.path,
                '$runtime/dsh/lib/bin.js',
                '--patch',
                '$runtime/security.patch.yml',
              ],
              environment: {
                for (final k in [
                  'SystemRoot',
                  'WINDIR',
                  'ComSpec',
                  'PATH',
                  'TEMP',
                  'TMP',
                  'PATHEXT',
                ])
                  if (Platform.environment[k] case final String v) k: v,
                'HOME': home.path,
                'USERPROFILE': home.path,
                'APPDATA': home.path,
                'LOCALAPPDATA': home.path,
                'ONDRA_HOME': '${home.path}/.ondra',
                'ONDRA_FIXTURE_MODE': mode,
                'ONDRA_FIXTURE_ENDPOINT': url,
                'MAGPIE_API_KEY': 'fixture-only',
              },
              inheritLoginShellEnvironment: false,
              turnTimeout: const Duration(seconds: 15),
            );
            client = ChatClient(transport: transport, history: history);
            await client!.restoreHistory();
            await client!.connect();
            expect(client!.offlineReason, isNull);
          }

          final ledger = File('${home.path}/.ondra/user/proactive-state.json');
          final failedWrite = Directory('${ledger.path}.tmp');
          if (mode == 'delivery-retry') await failedWrite.create();
          await open();
          if (mode == 'daily-extension-off') {
            await expectLater(
              client!.dailyLife({'action': 'view'}),
              throwsA(isA<StateError>().having((error) => error.message, 'message', contains('每日生活'))),
            );
            expect(await client!.send('我到家了'), SendOutcome.sent);
            expect(client!.messages.last.text, '到家就好。');
            expect(requests, hasLength(1));
          } else if (mode == 'daily-share') {
            final view = await client!.dailyLife({'action': 'view'});
            final saved = await client!.dailyLife({
              'action': 'save', 'revision': view['revision'], 'rules': [], 'enable': true,
            });
            final first = await client!.dailyLife({
              'action': 'change', 'revision': saved['revision'], 'text': '翻过旧硬件资料',
            });
            final second = await client!.dailyLife({
              'action': 'change', 'revision': first['revision'], 'text': '走到图书馆门口才发现忘带要还的书',
            });
            expect(second['experiences'], hasLength(2));
            await until(() => client!.messages.isNotEmpty);
            expect(requests, hasLength(1));
            expect(client!.messages.single.text, '我下午走到图书馆门口，一摸包，书没带。');
            final diary = await client!.dailyLife({'action': 'view'});
            final events = diary['experiences'] as List;
            expect(events[0]['disclosures'], isNull);
            expect(events[1]['disclosures'], hasLength(1));
          } else if (mode == 'daily-flow') {
            final initial = await client!.dailyLife({'action': 'week'});
            expect(initial['days'], hasLength(7));
            expect(initial['autoSupplement'], isTrue);
            final individual = await client!.dailyLife({
              'action': 'auto-supplement', 'revision': initial['revision'],
              'weekStart': initial['weekStart'], 'enabled': false,
            });
            final view = await client!.dailyLife({
              'action': 'auto-supplement-sharing', 'revision': individual['revision'],
              'weekStart': individual['weekStart'], 'enabled': true,
            });
            expect(view['autoSupplement'], isFalse);
            expect(view['supplementShared'], isTrue);
            final draft = await client!.dailyLife({
              'action': 'draft', 'revision': view['revision'],
              'weekStart': view['weekStart'], 'instruction': '今天下午要还书',
            });
            expect(requests, hasLength(1));
            expect((draft['rules'] as List).single['title'], '还书');
            expect((draft['week']['days'] as List)[1]['items'], hasLength(1));
            final saved = await client!.dailyLife({
              'action': 'save', 'revision': view['revision'], 'rules': draft['rules'],
              'weekStart': view['weekStart'], 'enable': true,
            });
            expect(((saved['days'] as List)[1]['items'] as List).single['status'], 'planned');
            expect(saved['autoSupplement'], isFalse);
            final changed = await client!.dailyLife({
              'action': 'change', 'revision': saved['revision'], 'text': '发烧请假', 'blocks': true,
            });
            expect((changed['items'] as List).single['status'], 'postponed');
            expect((changed['experiences'] as List).single['result'], '还书推迟');
            expect(await client!.send('书还了吗'), SendOutcome.sent);
            expect(jsonEncode(requests.last), contains('发烧请假'));
            expect(jsonEncode(requests.last), contains('postponed'));
            expect(client!.messages.last.text, '还没，本来想今天去的。');
            expect(requests, hasLength(2));
          } else if (mode == 'daily-life' || mode == 'paused-reminder') {
            final config = await client!.dailyLife({'action': 'view'});
            expect(config['mode'], 'legacy');
            final paused = await client!.dailyLife({
              'action': 'enable', 'revision': config['revision'], 'enabled': false,
            });
            expect(paused['mode'], 'paused');
            if (mode == 'paused-reminder') {
              final seeded = await Process.run(exe, [
                '--input-type=module',
                '-e',
                "import {DatabaseSync} from 'node:sqlite'; const db=new DatabaseSync(process.argv[1]); const at=Date.parse('2026-12-08T05:00:00Z'); db.prepare('insert into memory_promise values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run('test-promise','fact','记得带面试材料',at+60000,at-60000,at+120000,'open',at-120000,0,0,'今天');",
                '${home.path}/.ondra/user/ondra.db',
              ]);
              expect(seeded.exitCode, 0, reason: seeded.stderr.toString());
              await until(() => client!.messages.isNotEmpty);
              expect(client!.messages.single.text, '面试材料记得带。');
              expect(requests, hasLength(1));
              final current = await client!.dailyLife({'action': 'view'});
              expect(current['experiences'], isEmpty);
              evidence = true;
              return;
            }
            expect(await client!.send('我到家了'), SendOutcome.sent);
            final diary = await client!.dailyLife({'action': 'view'});
            expect((diary['chats'] as List).map((entry) => entry['text']), ['我到家了', '到家就好。']);
            expect(requests, hasLength(1));
          } else if (['empty', 'stranger', 'quiet', 'cooling'].contains(mode)) {
            await Future<void>.delayed(const Duration(seconds: 3));
            expect(
              File('${home.path}/.ondra/dsh/desktop-session.inbox')
                  .existsSync(),
              isTrue,
            );
            expect(requests, isEmpty);
            expect(client!.messages, isEmpty);
          } else if (mode == 'failure' || mode == 'skip') {
            await drafting.future.timeout(const Duration(seconds: 15));
            await Future<void>.delayed(const Duration(seconds: 4));
            expect(requests, hasLength(1));
            expect(client!.messages, isEmpty);
            expect((await history.load()).records, isEmpty);
            if (mode == 'skip') {
              await transport!.close();
              client!.dispose();
              await open();
              await Future<void>.delayed(const Duration(seconds: 2));
              expect(requests, hasLength(1));
              await client!.newConversation();
              await Future<void>.delayed(const Duration(seconds: 2));
              expect(requests, hasLength(1));
            }
          } else if (mode == 'delivery-retry') {
            await drafting.future.timeout(const Duration(seconds: 15));
            await Future<void>.delayed(const Duration(seconds: 3));
            expect(client!.messages, isEmpty);
            expect((await history.load()).records, isEmpty);
            await failedWrite.delete();
            await until(() => client!.messages.length == 3);
            expect(requests, hasLength(1));
            expect((await history.load()).records, hasLength(1));
            final diary = await client!.dailyLife({'action': 'view'});
            expect(diary['chats'], hasLength(1));
          } else if (mode == 'interrupt') {
            await drafting.future.timeout(const Duration(seconds: 15));
            final human = client!.send('我到家了');
            await Future<void>.delayed(const Duration(milliseconds: 300));
            release.complete();
            expect(await human, SendOutcome.sent);
            expect(client!.messages.map((m) => m.text), ['我到家了', '到家就好。']);
            expect(requests, hasLength(2));
            expect(systemText(requests.last), isNot(contains(openingCue)));
            expect(systemText(requests.last), isNot(contains(replyCue)));
            expect(offeredTools.first, isEmpty);
            expect(offeredTools.last, isNotEmpty);
            expect(
              (await history.load()).records.where((r) => r.deliveryId != null),
              isEmpty,
            );
          } else {
            await until(() => client!.messages.length >= 3);
            expect(requests, hasLength(1));
            expect(
              client!.messages.map((m) => m.role),
              everyElement(ChatRole.assistant),
            );
            expect(client!.messages.map((m) => m.text), [first, second, third]);
            expect(systemText(requests.first), contains(openingCue));
            final input = jsonEncode(requests.first);
            expect(input, contains('local-ticket'));
            expect(input, contains('local-hardware'));
            expect(input, isNot(contains('local-tomorrow')));
            expect(systemText(requests.first), isNot(contains(replyCue)));
            expect(offeredTools.first, isEmpty);
            if (mode == 'change-topic') {
              expect(await client!.send('我到家了'), SendOutcome.sent);
              expect(client!.messages.last.text, '到家就好。');
              expect(requests, hasLength(2));
              expect(systemText(requests.last), contains(replyCue));
              expect(systemText(requests.last), contains('对方换了话题'));
              expect(systemText(requests.last), isNot(contains(openingCue)));
              evidence = true;
              return;
            }
            final firstId = transport!.sessionId;
            await until(() => File(history.path).existsSync());
            final receipt = (await history.load()).records.single.deliveryId;
            expect(receipt, isNotNull);
            final cooldown = File('${home.path}/.ondra/user/proactive-reason.json').readAsStringSync();
            expect(cooldown, contains(':local-ticket'));
            expect(cooldown, isNot(contains(':local-hardware')));
            expect(jsonEncode(requests.first), contains('试探'));
            final daily = await Process.run(exe, [
              '--input-type=module',
              '-e',
              "import {DatabaseSync} from 'node:sqlite'; console.log(JSON.stringify(new DatabaseSync(process.argv[1]).prepare('select proactive_used, trust_gain from relationship_daily').get()));",
              '${home.path}/.ondra/user/ondra.db',
            ]);
            expect(jsonDecode(daily.stdout as String), {
              'proactive_used': 1,
              'trust_gain': 0,
            });
            await transport!.close();
            client!.dispose();
            await open();
            expect(transport!.sessionId, firstId);
            await Future<void>.delayed(const Duration(seconds: 2));
            expect(requests, hasLength(1));
            expect(client!.messages.map((m) => m.text), [first, second, third]);
            expect(await client!.send('后来呢'), SendOutcome.sent);
            expect(client!.messages.map((m) => m.text).last, continuation);
            expect(requests, hasLength(2));
            expect(systemText(requests.last), contains(replyCue));
            expect(jsonEncode(requests.last), isNot(contains('local-hardware')));
            expect(systemText(requests.last), isNot(contains(openingCue)));
            expect(offeredTools.last, isNotEmpty);
            expect(
              requests.last
                  .where((m) => m['role'] == 'assistant')
                  .map((m) => m['content'].toString())
                  .join(),
              contains('$first$second\n$third'),
            );
            expect(
              (await history.load()).records.where((r) => r.deliveryId != null),
              hasLength(1),
            );
            expect(await client!.send('我到家了'), SendOutcome.sent);
            expect(client!.messages.last.text, '到家就好。');
            expect(requests, hasLength(3));
            expect(systemText(requests.last), isNot(contains(replyCue)));
            expect(systemText(requests.last), isNot(contains(openingCue)));
            // Simulate the UI closing before its append; the durable kernel receipt fills the gap.
            await transport!.close();
            client!.dispose();
            await history.clear();
            await open();
            await until(() => client!.messages.length == 3);
            expect(client!.messages.map((m) => m.text), [first, second, third]);
            expect((await history.load()).records.single.deliveryId, receipt);
            await client!.newConversation();
            final nextId = transport!.sessionId;
            expect(nextId, isNot(firstId));
            await transport!.close();
            client!.dispose();
            await open();
            expect(transport!.sessionId, nextId);
            expect(client!.messages, isEmpty);
            expect(await client!.send('我到家了'), SendOutcome.sent);
            expect(requests, hasLength(4));
            expect(jsonEncode(requests.last), isNot(contains(replyCue)));
            expect(jsonEncode(requests.last), isNot(contains(openingCue)));
          }
          evidence = true;
        } finally {
          if (!release.isCompleted) release.complete();
          await transport?.close();
          client?.dispose();
          await model.close(force: true);
          if (evidence) {
            await home.delete(recursive: true);
          } else {
            stderr.writeln('Isolated diagnostic directory: ${home.path}');
          }
        }
      },
      skip: runtime == null
          ? 'Set ONDRA_TEST_RUNTIME to the bundled desktop runtime directory'
          : false,
    );
  }
}

Future<void> until(bool Function() check) async {
  final limit = DateTime.now().add(const Duration(seconds: 18));
  while (!check()) {
    if (DateTime.now().isAfter(limit)) {
      throw TimeoutException('desktop delivery');
    }
    await Future<void>.delayed(const Duration(milliseconds: 60));
  }
}
