import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/app/magpie_endpoint.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/chat_client.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/chat_history_stub.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/transport/stdio_transport_io.dart';

void main() {
  late String node;
  late _Fixture fixture;

  setUpAll(() async {
    final result = await Process.run('node', ['-p', 'process.execPath'], stdoutEncoding: utf8);
    expect(result.exitCode, 0, reason: '协议 fixture 需要本机 Node.js');
    node = (result.stdout as String).trim();
  });

  setUp(() async {
    fixture = _Fixture(
      await Directory.systemTemp.createTemp('ondra-stdio-'),
      node,
    );
  });

  tearDown(() => fixture.dispose());

  Matcher stateError(String message) => isA<StateError>().having(
    (error) => error.message,
    'message',
    contains(message),
  );

  String realPath(String path) =>
      Directory(path).resolveSymbolicLinksSync().replaceFirst(
        RegExp(r'^/private(?=/var/)'),
        '',
      );

  test('桌面内核的多步回复按正文块逐条显示，重开保持同样的气泡', () async {
    final history = MemoryChatHistoryStore();
    final client = ChatClient(transport: fixture.transport(), history: history);
    final counts = <int>{};
    List<String> replies(ChatClient c) => [
      for (final m in c.messages)
        if (m.role == ChatRole.assistant && m.text.isNotEmpty) m.text,
    ];
    client.addListener(() => counts.add(replies(client).length));
    expect(await client.send('chat-bubbles'), SendOutcome.sent,
        reason: [client.offlineReason, ...client.messages.map((m) => m.text)].join(' '));
    const expected = ['先看看。', '找到了。', '就在窗台上。'];
    expect(replies(client), expected);
    expect(counts, containsAllInOrder([1, 2, 3]));
    await client.lastPersist;
    final reopened = ChatClient(history: history);
    await reopened.restoreHistory();
    expect(replies(reopened), expected);
    reopened.dispose();
    await client.closeTransport();
    client.dispose();
  });

  test('initialize 拒绝后清理进程，重连重新握手且清除旧错误', () async {
    final transport = fixture.transport(scenario: 'reject-initialize-once');
    await expectLater(
      transport.connect(),
      throwsA(stateError('initialize rejected')),
    );
    expect(transport.lastError, contains('initialize rejected'));
    await transport.connect();
    expect(transport.lastError, isNull);
    expect(await transport.send('ok').toList(), ['reply:ok']);
    expect(fixture.requests('initialize'), hasLength(2));
    fixture.expectRetiredBeforeRestart();
  });

  test('并发 connect 共享握手，send 不会在 initialize 完成前发请求', () async {
    final transport = fixture.transport(scenario: 'delay-initialize');
    final first = transport.connect();
    final second = transport.connect();
    expect(identical(first, second), isTrue);
    var connected = false;
    final observed = first.then((_) => connected = true);
    final reply = transport.send('concurrent').toList();
    await fixture.waitForRequest('initialize');
    expect(connected, isFalse);
    expect(fixture.requests('session/prompt'), isEmpty);
    await Future.wait([observed, second]);
    expect(await reply, ['reply:concurrent']);
    expect(fixture.requests('initialize'), hasLength(1));
    expect(
      fixture.records.where((record) => record['event'] == 'start'),
      hasLength(1),
    );
  });

  test('并发 connect 在初始化失败时全部失败，不误报连接成功', () async {
    final transport = fixture.transport(scenario: 'reject-initialize-once');
    final first = transport.connect();
    final second = transport.connect();
    await Future.wait([
      expectLater(first, throwsA(stateError('initialize rejected'))),
      expectLater(second, throwsA(stateError('initialize rejected'))),
    ]);
    await transport.connect();
    expect(fixture.requests('initialize'), hasLength(2));
  });

  test('预热使用独立会话，不改用户 sessionId、历史或用量', () async {
    final transport = fixture.transport();
    final usage = <StepUsage>[];
    final usageSub = transport.usage.listen(usage.add);
    addTearDown(usageSub.cancel);

    expect(await transport.send('usage').toList(), ['reply:usage']);
    final userSession = transport.sessionId;
    expect(userSession, isNotNull);

    await transport.warmupModel();

    final prompts = fixture.requests('session/prompt');
    expect(prompts, hasLength(2));
    final warmupSession = (prompts.last['params'] as Map)['sessionId'] as String;
    expect(warmupSession, startsWith('ondra-warmup-'));
    expect(warmupSession, isNot(userSession));
    expect(transport.sessionId, userSession);
    expect(await transport.send('history').toList(), ['usage']);
    await Future<void>.delayed(const Duration(milliseconds: 20));
    // 第二轮历史回复没有 usage 字段，所以总量必须仍是第一轮，预热
    // 会话即使携带 token 也不能混进当前会话的账。
    expect(usage, hasLength(1));
  });

  test('并发预热共享同一个任务，完成后可再次预热', () async {
    final transport = fixture.transport();
    await Future.wait([
      transport.warmupModel(),
      transport.warmupModel(),
      transport.warmupModel(),
    ]);
    expect(fixture.requests('session/prompt'), hasLength(1));

    await transport.warmupModel();
    expect(fixture.requests('session/prompt'), hasLength(2));
  });

  test('预热无正文或内核报错时明确失败，后续真实对话仍可用', () async {
    final empty = fixture.transport(scenario: 'warmup-empty');
    await expectLater(
      empty.warmupModel(),
      throwsA(stateError('模型预热没有返回正文')),
    );
    expect(await empty.send('仍能聊').toList(), ['reply:仍能聊']);
    await empty.close();

    final nextFixture = _Fixture(
      await Directory.systemTemp.createTemp('ondra-stdio-error-'),
      node,
    );
    addTearDown(nextFixture.dispose);
    final failed = nextFixture.transport(scenario: 'warmup-error');
    await expectLater(
      failed.warmupModel(),
      throwsA(stateError('warmup failed')),
    );
    expect(await failed.send('仍能聊').toList(), ['reply:仍能聊']);
  });

  test('stop 立即结束活动流；下次发送等待旧进程退出并 resume 上下文', () async {
    final transport = fixture.transport(exitDelayMs: 450);
    expect(await transport.send('first').toList(), ['reply:first']);
    final received = Completer<void>();
    final finished = Completer<void>();
    final errors = <Object>[];
    final chunks = <String>[];
    transport
        .send('partial-hang')
        .listen(
          (chunk) {
            chunks.add(chunk);
            received.complete();
          },
          onError: errors.add,
          onDone: finished.complete,
        );
    await received.future.timeout(const Duration(seconds: 3));
    transport.stop();
    final next = transport.send('history').toList();
    await finished.future.timeout(const Duration(milliseconds: 250));
    expect(chunks, ['partial']);
    expect(errors.single, stateError('已停止'));
    expect(await next, ['first|partial-hang']);
    final prompts = fixture.requests('session/prompt');
    expect(
      prompts.map((request) => (request['params'] as Map)['sessionId']).toSet(),
      hasLength(1),
    );
    expect(fixture.requests('session/resume'), hasLength(1));
    fixture.expectRetiredBeforeRestart();
    // 新语义：stop 走 session/query 的 /cancel-turn（杀进程是兜底）。
    expect(fixture.requests('session/cancel'), isEmpty);
  });

  test('stop 结清未返回的 prompt 请求，不必等 requestTimeout', () async {
    final transport = fixture.transport(exitDelayMs: 100);
    final pending = expectLater(
      transport.send('hang-prompt').toList(),
      throwsA(stateError('已停止')),
    );
    await fixture.waitForRequest('session/prompt');
    transport.stop();
    final next = transport.send('history').toList();
    await pending.timeout(const Duration(milliseconds: 250));
    expect(await next, ['hang-prompt']);
    expect(fixture.requests('session/resume'), hasLength(1));
    fixture.expectRetiredBeforeRestart();
  });

  test('慢速取消的旧回执不会冒充 resume 后新问题的回答', () async {
    final script = File('${fixture.home.path}/stale_cancel_fixture.mjs');
    await script.writeAsString(r'''import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
const root = process.env.FIXTURE_HOME;
const tracePath = path.join(root, 'protocol.jsonl');
const sessionsPath = path.join(root, 'sessions.json');
let pending = null;
const trace = (event, fields = {}) => fs.appendFileSync(tracePath, JSON.stringify({ event, pid: process.pid, ...fields }) + '\n');
const write = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
const result = (id, value = {}) => write({ id, result: value });
const event = (sessionId, type, data = {}) => write({ method: 'session.event', params: { sessionId, event: { type, time: '2026-01-01T00:00:00Z', data } } });
const message = (sessionId, text) => event(sessionId, 'assistant/message', { message: { content: [{ type: 'text', text }] } });
const sessions = () => fs.existsSync(sessionsPath) ? JSON.parse(fs.readFileSync(sessionsPath)) : {};
trace('start', { home: root });
process.on('exit', (code) => trace('exit', { code }));
process.on('SIGTERM', () => setTimeout(() => process.exit(0), 0));
const lines = readline.createInterface({ input: process.stdin });
lines.on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  trace('request', { id, method, params });
  if (method === 'session/query') {
    pending = () => {
      event(params.sessionId, 'user/message', { message: { content: [{ type: 'text', text: '/cancel-turn' }] } });
      message(params.sessionId, 'cancel-turn receipt must not answer the new question');
      event(params.sessionId, 'turn/end', { reason: { kind: 'completed' } });
      result(id, { kind: 'command', execution: { text: 'interrupted' } });
    };
    return;
  }
  if (method === 'session/wait') return;
  if (method === 'initialize') { result(id, { protocolVersion: 1 }); return; }
  if (method === 'session/resume') { result(id, { sessionId: params.sessionId }); return; }
  if (method !== 'session/prompt') { result(id, {}); return; }
  const sid = params.sessionId;
  const text = params.contentBlocks.find((b) => b.type === 'text').text;
  const saved = sessions();
  const history = [...(saved[sid] ?? []), text];
  saved[sid] = history;
  fs.writeFileSync(sessionsPath, JSON.stringify(saved));
  result(id, { accepted: true });
  if (text === 'slow-cancel') { message(sid, 'partial'); return; }
  if (text === 'fresh-question') {
    message(sid, 'reply:fresh-question');
    event(sid, 'turn/end', { reason: { kind: 'completed' } });
    if (pending) { const replay = pending; pending = null; setTimeout(replay, 20); }
    return;
  }
  message(sid, text === 'history' ? history.slice(0, -1).join('|') : 'reply:' + text);
  event(sid, 'turn/end', { reason: { kind: 'completed' } });
});
''');
    final transport = fixture.transport(binaryArgs: [script.path]);
    await transport.send('first').drain<void>();
    await fixture.waitForPrompt('first');
    final finished = Completer<void>();
    final received = Completer<void>();
    final errors = <Object>[];
    transport.send('slow-cancel').listen(
      (chunk) {
        if (chunk == 'partial') received.complete();
      },
      onError: errors.add,
      onDone: finished.complete,
    );
    await received.future.timeout(const Duration(seconds: 3));
    await fixture.waitForPrompt('slow-cancel');
    transport.stop();
    await fixture.waitForRequest('session/query');
    await finished.future.timeout(const Duration(milliseconds: 250));
    expect(errors.single, stateError('已停止'));
    final next = transport.send('fresh-question').toList();
    await fixture.waitForPrompt('fresh-question');
    expect(await next, ['reply:fresh-question']);
    expect(fixture.requests('session/query'), hasLength(1));
    expect(fixture.requests('session/resume'), hasLength(1));
  });

  test('初始化中 stop 结清 connect 和 send，下次发送可自动握手', () async {
    final transport = fixture.transport(scenario: 'hang-initialize-once');
    final connecting = expectLater(
      transport.connect(),
      throwsA(stateError('已停止')),
    );
    final sending = expectLater(
      transport.send('cancelled').toList(),
      throwsA(stateError('已停止')),
    );
    await fixture.waitForRequest('initialize');
    transport.stop();
    final next = transport.send('next').toList();
    await Future.wait([connecting, sending])
        .timeout(const Duration(milliseconds: 250));
    expect(await next, ['reply:next']);
    expect(fixture.requests('session/resume'), isEmpty);
    expect(fixture.requests('session/prompt'), hasLength(1));
    fixture.expectRetiredBeforeRestart();
  });

  test('stop 可在 Process.start 前打断且不会残留子进程', () async {
    final transport = fixture.transport();
    final connecting = expectLater(
      transport.connect(),
      throwsA(stateError('已停止')),
    );
    transport.stop();
    final next = transport.send('next').toList();
    await connecting;
    expect(await next, ['reply:next']);
    expect(fixture.requests('initialize'), hasLength(1));
  });

  test('多次 stop/connect 交错不会让旧 exit 回调破坏新连接', () async {
    final transport = fixture.transport(exitDelayMs: 100);
    await transport.connect();
    transport.stop();
    final abandoned = expectLater(
      transport.connect(),
      throwsA(stateError('已停止')),
    );
    transport.stop();
    await abandoned;
    expect(await transport.send('next').toList(), ['reply:next']);
    expect(await transport.send('still-connected').toList(), [
      'reply:still-connected',
    ]);
    expect(transport.lastError, isNull);
    expect(fixture.requests('initialize'), hasLength(2));
    fixture.expectRetiredBeforeRestart();
  });

  test('resetSession 在同一进程明确创建新上下文', () async {
    final transport = fixture.transport();
    await transport.send('old').drain<void>();
    transport.resetSession();
    await transport.send('new').drain<void>();
    expect(await transport.send('history').toList(), ['new']);
    final prompts = fixture.requests('session/prompt');
    expect(
      (prompts[0]['params'] as Map)['sessionId'],
      isNot((prompts[1]['params'] as Map)['sessionId']),
    );
    expect(fixture.requests('initialize'), hasLength(1));
    expect(fixture.requests('session/resume'), isEmpty);
  });

  test('工作区优先使用环境变量，并统一用于进程、initialize 和沙箱', () async {
    final envWorkspace = '${fixture.home.path}/env-workspace';
    final explicitWorkspace = '${fixture.home.path}/explicit-workspace';
    final transport = fixture.transport(
      environment: {'ONDRA_WORKSPACE_ROOT': envWorkspace},
      workingDirectory: explicitWorkspace,
    );

    await transport.connect();

    final start = fixture.records.singleWhere((r) => r['event'] == 'start');
    final childWorkspace = start['cwd'] as String;
    expect(realPath(childWorkspace), realPath(envWorkspace));
    expect(realPath(start['workspaceRoot'] as String), realPath(envWorkspace));
    expect(
      fixture.requests('initialize').single['params']['cwd'],
      envWorkspace,
    );
    expect(Directory(envWorkspace).existsSync(), isTrue);
  });

  test('未配置环境变量时使用显式 workingDirectory 并保持三处一致', () async {
    final explicitWorkspace = '${fixture.home.path}/explicit-workspace';
    final transport = fixture.transport(workingDirectory: explicitWorkspace);

    await transport.connect();

    final start = fixture.records.singleWhere((r) => r['event'] == 'start');
    final childWorkspace = start['cwd'] as String;
    expect(realPath(childWorkspace), realPath(explicitWorkspace));
    expect(
      realPath(start['workspaceRoot'] as String),
      realPath(explicitWorkspace),
    );
    expect(
      fixture.requests('initialize').single['params']['cwd'],
      explicitWorkspace,
    );
  });

  test('未配置工作区时默认落在家目录下的应用私有目录', () async {
    final transport = fixture.transport();

    await transport.connect();

    final expected = '${fixture.home.path}/.ondra/workspace';
    final start = fixture.records.singleWhere((r) => r['event'] == 'start');
    final childWorkspace = start['cwd'] as String;
    expect(realPath(childWorkspace), realPath(expected));
    expect(realPath(start['workspaceRoot'] as String), realPath(expected));
    expect(fixture.requests('initialize').single['params']['cwd'], expected);
  });

  test('resetSession 会结束活动流，下一次发送建立全新上下文', () async {
    final transport = fixture.transport();
    final pending = expectLater(
      transport.send('hang-turn').toList(),
      throwsA(stateError('已停止')),
    );
    await fixture.waitForRequest('session/prompt');
    transport.resetSession();
    final next = transport.send('new').toList();
    await pending;
    expect(await next, ['reply:new']);
    expect(await transport.send('history').toList(), ['new']);
    expect(fixture.requests('session/resume'), isEmpty);
  });

  test('取消 send 订阅也释放活动轮次，随后可重连并恢复上下文', () async {
    final transport = fixture.transport();
    final subscription = transport.send('hang-turn').listen((_) {});
    await fixture.waitForRequest('session/prompt');
    await subscription.cancel();
    expect(await transport.send('history').toList(), ['hang-turn']);
    expect(fixture.requests('session/resume'), hasLength(1));
  });

  test('空闲进程异常退出也清除连接，下次发送自动 resume', () async {
    final transport = fixture.transport();
    expect(await transport.send('exit-idle').toList(), ['reply:exit-idle']);
    await fixture.waitFor(() => transport.lastError != null);
    expect(transport.lastError, contains('exit 21'));
    expect(await transport.send('history').toList(), ['exit-idle']);
    expect(fixture.requests('session/resume'), hasLength(1));
    expect(transport.lastError, isNull);
  });

  test('stop 后 resetSession 不恢复旧会话', () async {
    final transport = fixture.transport();
    await transport.send('old').drain<void>();
    transport.stop();
    transport.resetSession();
    await transport.send('new').drain<void>();
    expect(await transport.send('history').toList(), ['new']);
    expect(fixture.requests('session/resume'), isEmpty);
  });

  test('resume 失败明确报错，下一次连接仍恢复原 sessionId', () async {
    final transport = fixture.transport(scenario: 'reject-resume-once');
    await transport.send('old').drain<void>();
    transport.stop();
    await expectLater(
      transport.send('not-sent').toList(),
      throwsA(stateError('resume rejected')),
    );
    expect(await transport.send('history').toList(), ['old']);
    expect(fixture.requests('session/prompt'), hasLength(2));
    final resumes = fixture.requests('session/resume');
    expect(resumes, hasLength(2));
    expect(resumes[0]['params'], resumes[1]['params']);
    fixture.expectRetiredBeforeRestart();
  });

  test('初始化异常退出立即结清 pending，重连成功', () async {
    final transport = fixture.transport(scenario: 'exit-initialize-once');
    await expectLater(transport.connect(), throwsA(stateError('exit 23')));
    expect(
      transport.lastError,
      contains('内核进程已退出（exit 23）：fixture initialization crash'),
      reason: 'Node 版本横幅不能把真正的 stderr 错误挤出提示',
    );
    expect(await transport.send('ok').toList(), ['reply:ok']);
    expect(fixture.requests('initialize'), hasLength(2));
  });

  for (final command in ['exit-prompt', 'exit-turn']) {
    test('$command 异常退出报错并可自动恢复会话', () async {
      final transport = fixture.transport();
      await expectLater(
        transport.send(command).toList(),
        throwsA(stateError('内核进程已退出')),
      );
      expect(await transport.send('history').toList(), [command]);
      expect(fixture.requests('session/resume'), hasLength(1));
      fixture.expectRetiredBeforeRestart();
    });
  }

  test('turn/end 的真实 API 错误从错误通道返回，不泄露 reasoning', () async {
    final transport = fixture.transport();
    await expectLater(
      transport.send('api-error'),
      emitsInOrder([
        emitsError(stateError('API quota exceeded（quota_exceeded）')),
        emitsDone,
      ]),
    );
    expect(transport.lastError, contains('quota_exceeded'));
    expect(await transport.send('ok').toList(), ['reply:ok']);
    expect(fixture.requests('initialize'), hasLength(1));
  });

  test('部分正文后的 API 错误仍明确失败', () async {
    final transport = fixture.transport();
    await expectLater(
      transport.send('partial-error'),
      emitsInOrder([
        'partial',
        emitsError(stateError('API quota exceeded')),
        emitsDone,
      ]),
    );
  });

  test('prompt JSON-RPC 拒绝不是模型回答', () async {
    final transport = fixture.transport();
    await expectLater(
      transport.send('rpc-error'),
      emitsInOrder([emitsError(stateError('prompt rejected（403）')), emitsDone]),
    );
    expect(await transport.send('ok').toList(), ['reply:ok']);
  });

  test('initialize 请求超时会清理并允许重连', () async {
    final transport = fixture.transport(
      scenario: 'hang-initialize-once',
      requestTimeout: const Duration(milliseconds: 180),
      startupTimeout: const Duration(seconds: 2),
    );
    await expectLater(transport.connect(), throwsA(isA<TimeoutException>()));
    expect(transport.lastError, contains('initialize'));
    expect(await transport.send('ok').toList(), ['reply:ok']);
    fixture.expectRetiredBeforeRestart();
  });

  test('prompt 请求超时明确失败，不静默成功，重启后 resume', () async {
    final transport = fixture.transport(
      requestTimeout: const Duration(milliseconds: 180),
      startupTimeout: const Duration(seconds: 3),
    );
    await expectLater(
      transport.send('hang-prompt'),
      emitsInOrder([emitsError(isA<TimeoutException>()), emitsDone]),
    );
    expect(transport.lastError, contains('session/prompt'));
    expect(await transport.send('history').toList(), ['hang-prompt']);
    expect(fixture.requests('session/resume'), hasLength(1));
  });

  test('轮次超时明确失败并结束已有部分输出，下一轮自动恢复', () async {
    final transport = fixture.transport(
      turnTimeout: const Duration(milliseconds: 180),
    );
    await expectLater(
      transport.send('partial-hang'),
      emitsInOrder(['partial', emitsError(isA<TimeoutException>()), emitsDone]),
    );
    expect(transport.lastError, contains('turn/end'));
    expect(await transport.send('history').toList(), ['partial-hang']);
  });

  test('只统计当前 session usage，其他 session 不影响文本、结束或耗时', () async {
    final transport = fixture.transport();
    final usage = <StepUsage>[];
    final sub = transport.usage.listen(usage.add);
    addTearDown(sub.cancel);
    expect(await transport.send('usage').toList(), ['reply:usage']);
    expect(usage, hasLength(1));
    expect(usage.single.tokens.inputTokens, 10);
    expect(usage.single.tokens.outputTokens, 20);
    expect(usage.single.tokens.cacheReadTokens, 5);
    expect(usage.single.elapsed, const Duration(seconds: 2));
    transport.stop();
    expect(await transport.send('ok').toList(), ['reply:ok']);
    expect(usage, hasLength(1), reason: 'resume 回放不能重复记账');
  });

  test('所有附件缺失或不支持时只报明确错误，不产出伪回复或残缺请求', () async {
    final transport = fixture.transport();
    await expectLater(
      transport.send(
        'describe',
        attachments: [
          ChatAttachment(
            path: '${fixture.home.path}/missing.png',
            name: 'missing.png',
          ),
          ChatAttachment(
            path: '${fixture.home.path}/notes.txt',
            name: 'notes.txt',
          ),
        ],
      ),
      emitsInOrder([
        emitsError(stateError('附件发送失败：missing.png（无法读取）、notes.txt（不支持的附件类型）')),
        emitsDone,
      ]),
    );
    expect(fixture.requests('session/prompt'), isEmpty);
    expect(fixture.records, isEmpty);
    expect(await transport.send('ok').toList(), ['reply:ok']);
  });

  test('有效图片按 base64 发送；混合无效附件时整次发送失败而非偷偷丢附件', () async {
    final transport = fixture.transport();
    final file = File('${fixture.home.path}/pixel.png');
    final bytes = base64Decode(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS1sAAAAASUVORK5CYII=',
    );
    await file.writeAsBytes(bytes);
    final attachment = ChatAttachment(path: file.path, name: 'pixel.png');
    expect(await transport.send('image', attachments: [attachment]).toList(), [
      'reply:image',
    ]);
    final params = fixture.requests('session/prompt').single['params'] as Map;
    expect((params['contentBlocks'] as List)[1], {
      'type': 'image',
      'data': base64Encode(bytes),
      'mimeType': 'image/png',
      'name': 'pixel.png',
    });
    await expectLater(
      transport.send(
        'mixed',
        attachments: [
          attachment,
          ChatAttachment(
            path: '${fixture.home.path}/missing.jpg',
            name: 'missing.jpg',
          ),
        ],
      ),
      emitsInOrder([emitsError(stateError('missing.jpg')), emitsDone]),
    );
    expect(fixture.requests('session/prompt'), hasLength(1));
  });

  test('环境同时隔离 HOME 日志、DSH_HOME、PATH 和启动参数', () async {
    final transport = fixture.transport(
      dshHome: '${fixture.home.path}/custom-kernel',
    );
    await transport.connect();
    final start = fixture.records.singleWhere(
      (record) => record['event'] == 'start',
    );
    expect(start['home'], fixture.home.path);
    expect(start['dshHome'], '${fixture.home.path}/custom-kernel');
    expect(start['marker'], 'isolated');
    expect(start['args'], ['--fixture-argument', '--profile', 'ondra']);
    final separator = Platform.isWindows ? ';' : ':';
    expect(
      (start['path'] as String).split(separator).first,
      File(node).parent.path,
    );
    expect(
      await File('${fixture.home.path}/.ondra/logs/transport.log')
          .readAsString(),
      contains('initialize ok'),
    );
    expect(transport.lastError, isNull, reason: 'Node 警告不能冒充失败');
  });

  test('close 先发 shutdown 并等进程落盘退出，再释放连接', () async {
    final transport = fixture.transport(shutdownDelayMs: 450);
    await transport.send('final').drain<void>();

    final closeAt = DateTime.now();
    await transport.close();
    final elapsed = DateTime.now().difference(closeAt);

    expect(fixture.requests('shutdown'), hasLength(1));
    // Windows 强杀不写 exit 事件，liveProcesses 恒非空，此断言只在能观测退出轨迹的平台成立。
    if (!Platform.isWindows) expect(fixture.liveProcesses, isEmpty);
    expect(
      elapsed,
      greaterThanOrEqualTo(const Duration(milliseconds: 300)),
      reason: 'shutdown 应答后仍需等待内核自己写完会话再退出',
    );
  });

  test('stop 只中断本轮，不触发内核 shutdown', () async {
    final transport = fixture.transport();
    await transport.send('first').drain<void>();
    transport.stop();
    expect(await transport.send('history').toList(), ['first']);
    expect(fixture.requests('shutdown'), isEmpty);
  });

  test('内核拒绝 shutdown 时仍强制退出连接', () async {
    final transport = fixture.transport(scenario: 'fail-shutdown');
    await transport.connect();
    await transport.close();
    expect(fixture.requests('shutdown'), hasLength(1));
    // Windows 强杀不写 exit 事件，liveProcesses 恒非空，此断言只在能观测退出轨迹的平台成立。
    if (!Platform.isWindows) expect(fixture.liveProcesses, isEmpty);
  });

  test('shutdown 无应答时按 closeTimeout 兜底终止', () async {
    final transport = fixture.transport(
      scenario: 'hang-shutdown',
      closeTimeout: const Duration(milliseconds: 180),
    );
    await transport.connect();
    final close = transport.close();
    await expectLater(close, completes);
    expect(fixture.requests('shutdown'), hasLength(1));
    // Windows 强杀不写 exit 事件，liveProcesses 恒非空，此断言只在能观测退出轨迹的平台成立。
    if (!Platform.isWindows) expect(fixture.liveProcesses, isEmpty);
  });
}

class _Fixture {
  _Fixture(this.home, this.node);

  final Directory home;
  final String node;
  StdioDshTransport? _transport;

  StdioDshTransport transport({
    String scenario = '',
    int exitDelayMs = 0,
    String? dshHome,
    List<String>? binaryArgs,
    Duration requestTimeout = const Duration(seconds: 3),
    Duration? startupTimeout,
    Duration turnTimeout = const Duration(seconds: 3),
    Duration closeTimeout = const Duration(seconds: 3),
    int shutdownDelayMs = 0,
    Map<String, String> environment = const {},
    String? workingDirectory,
  }) {
    final kernelHome = dshHome ?? '${home.path}/.ondra/dsh';
    // 预建隔离 profile，fixture 不加载真实内核或触发种子复制的权限操作。
    Directory('$kernelHome/profiles/ondra').createSync(recursive: true);
    return _transport = StdioDshTransport(
      inheritLoginShellEnvironment: false,
      // 端口探测会真实 bind 3425：开发机同时开着另一个 Ondra 时这里会换端口，
      // 测试不该因此变红。固定成默认端口 + 不出 patch，把变量关掉。
      magpiePlan: () async => const MagpieLaunchPlan(
        endpoint: MagpieEndpoint(
          port: MagpieEndpoint.defaultPort,
          baseUrl: MagpieEndpoint.defaultBaseUrl,
        ),
        patchPath: null,
      ),
      binary: node,
      binaryArgs: [
        ...?binaryArgs,
        if (binaryArgs == null) ...[
          File('test/support/stdio_protocol_fixture.mjs').absolute.path,
          '--fixture-argument',
        ],
      ],
      environment: {
        'HOME': home.path,
        'USERPROFILE': home.path,
        'PATH': Platform.environment['PATH'] ?? '',
        if (Platform.environment['SystemRoot'] case final String root)
          'SystemRoot': root,
        'ONDRA_DSH_HOME': ?dshHome,
        'FIXTURE_HOME': home.path,
        'FIXTURE_SCENARIO': scenario,
        'FIXTURE_MARKER': 'isolated',
        'FIXTURE_EXIT_DELAY_MS': '$exitDelayMs',
        'FIXTURE_SHUTDOWN_DELAY_MS': '$shutdownDelayMs',
        ...environment,
      },
      requestTimeout: requestTimeout,
      startupTimeout: startupTimeout,
      turnTimeout: turnTimeout,
      closeTimeout: closeTimeout,
      workingDirectory: workingDirectory,
    );
  }

  List<Map<String, dynamic>> get records {
    final file = File('${home.path}/protocol.jsonl');
    if (!file.existsSync()) return [];
    return file
        .readAsLinesSync()
        .where((line) => line.isNotEmpty)
        .map((line) => jsonDecode(line) as Map<String, dynamic>)
        .toList();
  }

  List<Map<String, dynamic>> requests(String method) => records
      .where(
        (record) => record['event'] == 'request' && record['method'] == method,
      )
      .toList();

  Future<void> waitForPrompt(String text) => waitFor(() => requests(
    'session/prompt',
  ).any((request) => (request['params'] as Map)['contentBlocks'].any(
    (block) => block['text'] == text,
  )));

  Future<void> waitForRequest(String method) =>
      waitFor(() => requests(method).isNotEmpty);

  Future<void> waitFor(bool Function() predicate) async {
    final deadline = DateTime.now().add(const Duration(seconds: 5));
    while (!predicate()) {
      if (DateTime.now().isAfter(deadline)) {
        throw TimeoutException('fixture protocol event not received');
      }
      await Future<void>.delayed(const Duration(milliseconds: 5));
    }
  }

  void expectRetiredBeforeRestart() {
    final trace = records;
    int? previous;
    for (var i = 0; i < trace.length; i++) {
      if (trace[i]['event'] != 'start') continue;
      if (previous != null) {
        // Windows 结束子进程走 TerminateProcess，node 的 exit/SIGTERM 处理器
        // 不会执行，trace 里写不出 exit 事件；只保证确实换了新进程（pid 不同）。
        if (Platform.isWindows) {
          expect(trace[i]['pid'], isNot(previous));
        } else {
          expect(
            trace
                .take(i)
                .any(
                  (record) =>
                      record['event'] == 'exit' && record['pid'] == previous,
                ),
            isTrue,
          );
        }
      }
      previous = trace[i]['pid'] as int;
    }
  }

  Set<int> get liveProcesses {
    final trace = records;
    final started = trace
        .where((record) => record['event'] == 'start')
        .map((record) => record['pid'] as int)
        .toSet();
    final exited = trace
        .where((record) => record['event'] == 'exit')
        .map((record) => record['pid'] as int)
        .toSet();
    return started.difference(exited);
  }

  Future<void> dispose() async {
    _transport?.stop();
    if (Platform.isWindows) {
      // 强杀不写 exit 事件，无法用「liveProcesses 清空」判定退出：给一点时间
      // 让进程走掉，再删临时目录（删除带退避重试，容忍短暂占用）。
      await Future<void>.delayed(const Duration(milliseconds: 150));
    } else {
      await waitFor(() {
        final trace = records;
        final started = trace
            .where((record) => record['event'] == 'start')
            .map((record) => record['pid'])
            .toSet();
        final exited = trace
            .where((record) => record['event'] == 'exit')
            .map((record) => record['pid'])
            .toSet();
        return started.difference(exited).isEmpty;
      });
    }
    for (var attempt = 0; ; attempt++) {
      try {
        await home.delete(recursive: true);
        return;
      } on FileSystemException {
        if (attempt >= 5) rethrow;
        await Future<void>.delayed(const Duration(milliseconds: 100));
      }
    }
  }
}
