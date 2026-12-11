@Timeout(Duration(minutes: 4))
library;

import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/app/bundled_runtime.dart';
import 'package:ondra/app/independent_chat_io.dart';
import 'package:ondra/app/keychain.dart';
import 'package:ondra/app/model_api_connection_io.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/chat_client.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/chat_history_stub.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/transport/stdio_transport_io.dart';

void main() {
  final installed = ondraBundledRuntime;
  group('随包内核', () {
    late Directory home;
    late String dshHome;
    late StdioDshTransport transport;

    setUp(() async {
      home = await Directory.systemTemp.createTemp('ondra-packaged-chat-');
      dshHome = '${home.path}/.ondra/dsh';
      Keychain.debugDshHomeOverride = dshHome;
      transport = StdioDshTransport(
        inheritLoginShellEnvironment: false,
        environment: {
          'HOME': home.path,
          'USERPROFILE': home.path,
          'ONDRA_DSH_HOME': dshHome,
          'PATH': Platform.environment['PATH'] ?? '',
          if (Platform.environment['SystemRoot'] case final String root)
            'SystemRoot': root,
        },
      );
    });

    tearDown(() async {
      try {
        await transport.close();
      } finally {
        Keychain.debugDshHomeOverride = null;
        await home.delete(recursive: true);
      }
    });

    test('全新资料可以完成 initialize 握手', () async {
      await transport.connect();
      expect(transport.lastError, isNull);
    });

    test('正式聊天窗口向配置的模型发出第一句，并显示它返回的正文', () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      const prompt = '隔离测试，请核对青石票。';
      const reply = '青石票已核对。';
      final received = <Map<String, dynamic>>[];
      server.listen((request) async {
        if (request.method != 'POST' ||
            request.uri.path != '/v1/chat/completions') {
          request.response.statusCode = HttpStatus.notFound;
          await request.response.close();
          return;
        }
        final body = jsonDecode(
          await utf8.decoder.bind(request).join(),
        ) as Map<String, dynamic>;
        received.add(body);
        final response = request.response;
        response.headers.contentType = ContentType(
          'text',
          'event-stream',
          charset: 'utf-8',
        );
        for (final choice in [
          {
            'delta': {'role': 'assistant', 'content': reply},
            'finish_reason': null,
          },
          {'delta': <String, dynamic>{}, 'finish_reason': 'stop'},
        ]) {
          final event = {
            'id': 'packaged-chat',
            'object': 'chat.completion.chunk',
            'model': 'local-fixture',
            'choices': [
              {'index': 0, ...choice},
            ],
          };
          response.write('data: ${jsonEncode(event)}\n\n');
        }
        response.write('data: [DONE]\n\n');
        await response.close();
      });
      await ModelApiConnection(
        'http://127.0.0.1:${server.port}/v1',
        'local-fixture',
      ).save('test-only-key', dshHome: dshHome);
      final client = ChatClient(
        transport: transport,
        history: MemoryChatHistoryStore(),
      );
      try {
        await client.connect();
        expect(client.offlineReason, isNull);
        await client.send(prompt);
        final answer = client.messages.last;
        expect(answer.role, ChatRole.assistant, reason: answer.text);
        expect(answer.text, contains(reply));
        expect(
          received.where(
            (body) => (body['messages'] as List).any(
              (message) =>
                  message['role'] == 'user' &&
                  jsonEncode(message['content']).contains(prompt),
            ),
          ),
          hasLength(1),
        );

        final legacy = await Process.run(installed!.nodePath, [
          '-e',
          "const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);"
              'db.exec("insert into memory_tombstone(id,fact_id,digest,deleted_at) '
              "values('legacy', 'missing-fact', 'old-digest', 0)\");",
          '${home.path}/.ondra/user/ondra.db',
        ]);
        expect(legacy.exitCode, 0, reason: '${legacy.stderr}');
        await client.lastPersist;
        await client.newConversation();
        final previousRequests = received.length;
        expect(await client.send('旧资料中新建对话'), SendOutcome.failed);
        expect(client.withdrawalSourceUnavailable, isTrue);
        expect(received, hasLength(previousRequests));

        final independent = await Directory('${home.path}/独立资料').create();
        final environment = IndependentChat.environmentFor(independent.path, {
          ...Platform.environment,
          'HOME': home.path,
          'USERPROFILE': home.path,
          'ONDRA_HOME': '${home.path}/.ondra',
          'ONDRA_DSH_HOME': dshHome,
          'ONDRA_DSH_BIN': 'old-kernel',
          'ONDRA_WORKSPACE_ROOT': '${home.path}/old-workspace',
          'MAGPIE_API_KEY': 'old-key',
        });
        final independentDsh = environment['ONDRA_DSH_HOME']!;
        expect(File('$independentDsh/.credentials.yaml').existsSync(), isFalse);
        Keychain.debugDshHomeOverride = independentDsh;
        await ModelApiConnection(
          'http://127.0.0.1:${server.port}/v1',
          'local-fixture',
        ).save('independent-test-key', dshHome: independentDsh);
        final cleanTransport = StdioDshTransport(
          inheritLoginShellEnvironment: false,
          environment: environment,
        );
        try {
          const newPrompt = '独立资料中的第一句';
          expect(await cleanTransport.send(newPrompt).join(), reply);
          expect(received, hasLength(previousRequests + 1));
          final body = jsonEncode(received.last);
          expect(body, contains(newPrompt));
          expect(body, isNot(contains(prompt)));
          expect(body, isNot(contains('旧资料中新建对话')));
        } finally {
          await cleanTransport.close();
        }
      } finally {
        await client.closeTransport();
        client.dispose();
      }
    });
  }, skip: installed == null ? '需要本平台已经组装的 runtime' : false);
}
