import 'dart:async';
import 'dart:convert';
import 'dart:io';

import '../../../../../../app/bundled_runtime.dart';
import '../../../../../../app/home_dir.dart';
import '../../../../../../app/independent_chat.dart';
import '../../../../../../app/model_api_connection_io.dart';
import '../../../../../../app/profile_patch_merge.dart';
import '../../../../../../app/runtime_seed.dart';
import '../../../../../../app/scheduled_notifications_io.dart';
import '../../../../../../app/login_shell_environment.dart';
import '../chat_client.dart';
import '../../../ondra-settings/ui/profile_config.dart';
import '../chat_history.dart';
import '../withdrawal_source_error.dart';
import 'desktop_session_io.dart';
import 'rpc_frames.dart';

class _KernelLaunch {
  const _KernelLaunch({
    required this.exe,
    required this.leadingArgs,
    this.bundledRoot,
    this.securityPatch,
  });

  final String exe;
  final List<String> leadingArgs;
  final String? bundledRoot;
  final String? securityPatch;

  @override
  String toString() =>
      '${[exe, ...leadingArgs].join(' ')}'
      '${bundledRoot == null ? '' : '  [bundled $bundledRoot]'}';
}

class _Connection {
  _Connection(this.dailyLifeEndpoint);

  final File? dailyLifeEndpoint;
  final ready = Completer<void>();
  final closed = Completer<void>();
  final pending = <int, Completer<RpcFrame>>{};
  final frames = StreamController<RpcFrame>.broadcast();
  Process? process;
  StreamSubscription<String>? lines;
  StreamSubscription<String>? stderr;
  String? stderrLast;
  final stderrTail = <String>[];
  Object? failure;
  bool opening = true;
  bool proactiveQueued = false;
  int? proactiveTurn;
  bool identifiedTurns = false;
  Timer? reminders;
  bool readingReminders = false;
  bool closing = false;
}

class _Turn {
  Future<RpcFrame>? receipt;
  bool waitingForPreviousTurn = false;
  String? sessionId;
  final output = StreamController<List<String>>();
  final events = StreamController<Map<String, dynamic>>();
  bool done = false;

  void finish([Object? error, StackTrace? stack]) {
    if (done) return;
    done = true;
    if (error != null) output.addError(error, stack);
    unawaited(output.close());
    unawaited(events.close());
  }
}

class StdioDshTransport
    implements
        DshTransport,
        SegmentedTransport,
        ResumableDshTransport,
        WarmableDshTransport,
        ChatBubbleTiming,
        ProactiveTransport,
        DailyLifeTransport {
  double _bubbleSpeed = 6;
  double _nightFactor = 1.6;
  String? _nightStart;
  String? _nightEnd;

  @override
  Duration get gapBeforeBubble {
    final now = DateTime.now();
    final clock =
        '${now.hour.toString().padLeft(2, '0')}:${now.minute.toString().padLeft(2, '0')}';
    final start = _nightStart;
    final end = _nightEnd;
    final night =
        start != null &&
        end != null &&
        start != end &&
        (start.compareTo(end) < 0
            ? clock.compareTo(start) >= 0 && clock.compareTo(end) < 0
            : clock.compareTo(start) >= 0 || clock.compareTo(end) < 0);
    return Duration(
      milliseconds: (300 * 6 / _bubbleSpeed * (night ? _nightFactor : 1))
          .round(),
    );
  }

  void _loadBubbleTiming() {
    String? read(String key, String camel) =>
        readPluginConfigField('ondra-rhythm', key, dshHome: _dshHome) ??
        readPluginConfigField('ondra-rhythm', camel, dshHome: _dshHome);
    double value(String key, String camel, double initial, int min, int max) {
      final n = double.tryParse(read(key, camel) ?? '');
      return n != null && n.isFinite ? n.clamp(min, max).toDouble() : initial;
    }

    _bubbleSpeed = value('chars-per-second', 'charsPerSecond', 6, 2, 20);
    _nightFactor = value('night-factor', 'nightFactor', 1.6, 1, 3);
    final night = read('night-enabled', 'nightEnabled') != 'false';
    _nightStart = night ? read('night-start', 'nightStart') ?? '23:00' : null;
    _nightEnd = night ? read('night-end', 'nightEnd') ?? '06:00' : null;
  }

  /// 接口保留字段：模型错误由 profile 里的插件上报，Dart 侧不再持有，恒为空。
  @override
  String? get modelConfigError => null;

  StdioDshTransport({
    this.binary,
    this.onReady,
    this.modelId = 'group/ntars',
    this.provider = 'magpie',
    Map<String, String>? environment,

    /// 是否继承登录 shell 环境（fixture 传 false：隔离环境不该被真实
    /// rc 文件污染，10s 探测也会拖死测试）。
    this.inheritLoginShellEnvironment = true,
    List<String> binaryArgs = const [],
    this.requestTimeout = const Duration(seconds: 30),
    this.startupTimeout,
    this.turnTimeout = const Duration(minutes: 10),
    this.closeTimeout = const Duration(seconds: 5),
    this.workingDirectory,
    this.previousClosed,
    String? resumeSessionId,
    bool desktopProactive = false,
  }) : desktopProactive =
           desktopProactive &&
           (Platform.isWindows || Platform.isMacOS || Platform.isLinux),
       environment = Map.unmodifiable(environment ?? Platform.environment),
       binaryArgs = List.unmodifiable(binaryArgs),
       _sessionId = resumeSessionId;

  final String? binary;
  final void Function(StdioDshTransport, int)? onReady;
  static int _connectionSerial = 0;
  final String modelId;
  final String provider;

  /// 提供时替代父进程环境，供子进程、profile 种子和日志共用。
  final Map<String, String> environment;

  /// 是否继承登录 shell 环境。
  final bool inheritLoginShellEnvironment;
  final List<String> binaryArgs;
  final Duration requestTimeout;

  /// 进程启动与 `initialize` 握手的独立超时。
  ///
  /// 普通请求的 [requestTimeout] 往往很短（测试用 180ms 验证“明确失败”），
  /// 但同一时限套在冷启动上会把 Node 启动慢一点误报成初始化超时。
  /// 不传时沿用 [requestTimeout]，保持既有行为。
  final Duration? startupTimeout;

  /// 整轮硬上限，不是首 token 上限；本地长推理可由调用方进一步调高。
  final Duration turnTimeout;

  /// 正常关闭时等待内核 `shutdown` 应答及其落盘退出的时间上限。
  ///
  /// 超时后仍走强制终止，关闭流程不能无限挂着；该值独立于普通请求和
  /// 冷启动超时，测试可缩短以便验证超时兜底。
  final Duration closeTimeout;

  /// 内核的模型覆盖来自 profile 中的 magpie 插件；传输层只把 profile 路径
  /// 和环境交给子进程，不再解析 provider、密钥或写受管段。
  final String? workingDirectory;
  final Future<void>? previousClosed;

  /// 不扩充 DshTransport 接口，现有 mocks 无需实现；装配层换实例前必须 await。
  @override
  Future<void> close() async {
    final connection = _connection;
    if (connection == null) {
      await _retired;
      return;
    }
    if (connection.opening || connection.failure != null) {
      _disconnect(connection, StateError('连接已关闭'));
      await connection.closed.future;
      return;
    }
    _active?.finish(StateError('连接已关闭'));
    _active = null;
    // Keep the connection visible to `_call(connection, 'shutdown')`; the
    // response handler checks that it still belongs to the live transport.
    await _close(connection, graceful: true);
    if (identical(_connection, connection)) {
      _connection = null;
      _retired = connection.closed.future;
    }
    await _retired;
  }

  _Connection? _connection;
  Future<void> _retired = Future.value();
  _Turn? _active;
  Future<void>? _warmupTask;
  final _usage = StreamController<StepUsage>.broadcast();
  DateTime? _stepStart;
  int _nextId = 1;
  static int _nextSession = 1;
  String? _sessionId;
  final bool desktopProactive;
  late final _desktop = DesktopSession(_dshHome);
  final _proactive = StreamController<ChatHistoryRecord>.broadcast();
  Future<void> _rebinding = Future.value();
  bool _newDesktopSession = false;
  @override
  Stream<ChatHistoryRecord> get proactiveMessages => _proactive.stream;
  String _newId() =>
      'ondra-${DateTime.now().microsecondsSinceEpoch}-${_nextSession++}';
  String? _lastError;
  @override
  Stream<StepUsage> get usage => _usage.stream;
  String? get lastError => _lastError;

  @override
  String? get sessionId => _sessionId;

  @override
  Future<Map<String, dynamic>> dailyLife(Map<String, Object?> request) async {
    await connect();
    final connection = _connection;
    final file = connection?.dailyLifeEndpoint;
    if (connection == null || file == null) {
      throw StateError('当前连接不支持每日生活');
    }
    final info = await file.exists()
        ? jsonDecode(await file.readAsString())
        : null;
    if (info is! Map ||
        info['pid'] != connection.process?.pid ||
        info['port'] is! int ||
        info['token'] is! String) {
      throw StateError('当前内核没有加载每日生活');
    }

    final client = HttpClient()
      ..connectionTimeout = const Duration(seconds: 5)
      ..findProxy = (_) => 'DIRECT';
    try {
      final call = await client.post('127.0.0.1', info['port'] as int, '/');
      call.headers.set(
        HttpHeaders.authorizationHeader,
        'Bearer ${info['token']}',
      );
      call.headers.contentType = ContentType.json;
      call.write(jsonEncode(request));
      final response = await call.close().timeout(const Duration(seconds: 90));
      final data = jsonDecode(await utf8.decoder.bind(response).join()) as Map;
      _checkConnection(connection);
      if (response.statusCode != HttpStatus.ok) {
        throw StateError(data['error']?.toString() ?? '每日生活请求失败');
      }
      return Map<String, dynamic>.from(data['value'] as Map);
    } finally {
      client.close(force: true);
    }
  }

  String get _home {
    for (final key in ['HOME', 'USERPROFILE']) {
      final value = environment[key];
      if (value != null && value.isNotEmpty) return value;
    }
    // 安卓进程没有 HOME/USERPROFILE，但 seed 写进的是 ondraUserHome；
    // 传输层必须认同一个目录，否则内核去 cwd（`/`）找 profile，必然报
    // 「profile does not exist」。桌面仍然优先 HOME，这里只补安卓。
    if (Platform.isAndroid) return ondraUserHome;
    return Directory.current.path;
  }

  String get _dshHome => environment['ONDRA_DSH_HOME'] ?? '$_home/.ondra/dsh';

  static bool _isWarningNoise(String line) {
    if (line.startsWith('(node:') && line.contains('Warning:')) return true;
    if (line.startsWith('(Use `node --trace-')) return true;
    if (line.startsWith('ExperimentalWarning:')) return true;
    if (line.startsWith('DeprecationWarning:')) return true;
    return false;
  }

  /// Dart 侧不再持有密钥，保留这个接缝让日志/错误路径不因删除写入器而断。
  /// 插件侧若要上报敏感字段，在这里统一脱敏即可。
  String _redact(String value) => value;

  void _log(String message) {
    try {
      final dir = Directory('$_home/.ondra/logs');
      if (!dir.existsSync()) dir.createSync(recursive: true);
      File('${dir.path}/transport.log').writeAsStringSync(
        '${DateTime.now().toIso8601String()}  $message\n',
        mode: FileMode.append,
        flush: true,
      );
    } catch (_) {
      // 日志失败不能影响连接。
    }
  }

  @override
  Future<void> connect() {
    final current = _connection;
    if (current != null) return current.ready.future;
    final connection = _Connection(
      Platform.isAndroid
          ? null
          : File(
              '$_dshHome/daily-life.$pid.${DateTime.now().microsecondsSinceEpoch}.endpoint',
            ),
    );
    _connection = connection;
    unawaited(_open(connection, _retired));
    return connection.ready.future;
  }

  @override
  Future<void> warmupModel() {
    final running = _warmupTask;
    if (running != null) return running;
    final task = _runWarmup();
    _warmupTask = task;
    return task.whenComplete(() {
      if (identical(_warmupTask, task)) _warmupTask = null;
    });
  }

  Future<void> _runWarmup() async {
    await connect();
    final connection = _connection;
    if (connection == null) throw StateError('内核未连接');
    await _call(
      connection,
      'ondra/model/warmup',
      const {},
      timeout: turnTimeout,
      disconnectOnTimeout: false,
    );
  }

  /// 所有内核进程共用同一个应用专用工作区。GUI 启动时 cwd 可能是 `/` 或
  /// 用户主目录；沙箱不能把边界建立在这种不可控值上。
  String get _workspace {
    final configured = environment['ONDRA_WORKSPACE_ROOT'];
    if (configured != null && configured.trim().isNotEmpty) {
      return configured;
    }
    final explicit = workingDirectory;
    if (explicit != null && explicit.trim().isNotEmpty) {
      return explicit;
    }
    return '$_home/.ondra/workspace';
  }

  void _checkConnection(_Connection connection) {
    if (connection.failure != null) throw connection.failure!;
    if (!identical(_connection, connection)) throw StateError('内核连接已失效');
  }

  Future<void> _open(_Connection connection, Future<void> retired) async {
    try {
      // 上一个进程彻底退出后才可打开同一份会话库。
      await retired;
      await previousClosed;
      _checkConnection(connection);
      final seed = seedRuntimeProfile(dshHome: _dshHome);
      _loadBubbleTiming();
      if (seed.outcome != RuntimeSeedOutcome.alreadyPresent) {
        _log('profile seed: $seed');
      }
      // 登录 shell 环境继承（照抄官方 login-shell-environment 协议）：
      // Dock/Finder 启动只继承会话管理器环境，用户在 rc 文件里的
      // PATH/代理/模型变量内核子进程看不到。探测失败（超时/无 shell）
      // 不拦启动，退回继承环境。
      var childEnvironment = environment;
      if (!Platform.isWindows &&
          inheritLoginShellEnvironment &&
          !IndependentChat.active) {
        try {
          final shellEnv = await LoginShellEnvironment.read().timeout(
            const Duration(seconds: 12),
          );
          if (shellEnv != null && shellEnv.isNotEmpty) {
            childEnvironment = LoginShellEnvironment.merge(
              environment,
              shellEnv,
            );
            _log('login shell environment: +${shellEnv.length} vars');
          }
        } catch (_) {
          // 探测挂了不该拦内核。
        }
      }
      // P1 起模型覆盖由 profile 内的 magpie 插件提供；内核用 --profile 与 DSH_HOME
      // 读取同一份 profile。传输层不再解析 provider/密钥，也不写受管段。
      final launch = await _resolveLaunch();
      final userSource = ModelApiConnection.patchFile(_dshHome);
      final profile = '$_dshHome/profiles/$ondraRuntimeProfileName';
      final automatic = File('$profile/desktop-model.patch.yml');
      String? route;
      if (userSource.existsSync()) {
        route = userSource.path;
      } else if (automatic.existsSync()) {
        final seed = File('$profile/cordis.patch.yml');
        if (!seed.existsSync() ||
            !hasCustomDesktopModelRoute(seed.readAsStringSync())) {
          route = automatic.path;
        }
      } else if (launch.bundledRoot != null) {
        throw StateError('缺少桌面模型路由，请重新安装空谷后重试。');
      }
      _checkConnection(connection);
      _log('launch: $launch');
      final workspace = _workspace;
      try {
        Directory(workspace).createSync(recursive: true);
      } on FileSystemException catch (error) {
        throw StateError('无法创建工作区 $workspace：${error.message}');
      }
      final path = [
        File(launch.exe).parent.path,
        childEnvironment['PATH'] ??
            (Platform.isWindows ? '' : '/usr/bin:/bin:/usr/sbin:/sbin'),
      ].join(Platform.isWindows ? ';' : ':');
      final process = await Process.start(
        launch.exe,
        [
          ...launch.leadingArgs,
          ...binaryArgs,
          '--profile',
          ondraRuntimeProfileName,
          if (launch.securityPatch != null &&
              File(launch.securityPatch!).existsSync()) ...[
            '--patch',
            launch.securityPatch!,
          ],
          if (route != null) ...['--patch', route],
        ],
        environment: {
          ...childEnvironment,
          'DSH_HOME': _dshHome,
          if (connection.dailyLifeEndpoint case final file?)
            'ONDRA_DAILY_LIFE_ENDPOINT_FILE': file.absolute.path,
          if (desktopProactive)
            'ONDRA_DESKTOP_SESSION_FILE': _desktop.pointer.absolute.path,
          'ONDRA_ACTIVE_PROFILE': '$_dshHome/profiles/$ondraRuntimeProfileName',
          if (launch.bundledRoot != null)
            'ONDRA_RUNTIME_ROOT': Directory(launch.bundledRoot!).parent.path,
          if ((childEnvironment['MAGPIE_API_KEY'] ?? '').isEmpty)
            'MAGPIE_API_KEY': 'ondra-local',
          'ONDRA_DESKTOP_IN_PROCESS': '1',
          'ONDRA_WORKSPACE_ROOT': workspace,
          'PATH': path,
          // 安卓：node 的动态依赖（openssl/icu/…）全在 nativeLibraryDir，
          // bionic linker 只看 LD_LIBRARY_PATH 与自己的默认路径。
          if (Platform.isAndroid)
            'LD_LIBRARY_PATH': ondraBundledRuntime?.libDir ?? '',
        },
        workingDirectory: workspace,
        includeParentEnvironment: false,
      );
      connection.process = process;
      _checkConnection(connection);
      connection.lines = process.stdout
          .transform(utf8.decoder)
          .transform(const LineSplitter())
          .listen(
            (line) {
              if (connection.failure != null) return;
              final frame = RpcFrame.decode(line);
              if (frame == null) return;
              if (frame.isResponse && frame.id != null) {
                connection.pending.remove(frame.id)?.complete(frame);
              } else if (frame.isNotification) {
                if (connection.ready.isCompleted) _ingestUsage(frame);
                if (!desktopProactive ||
                    !_consumeProactive(connection, frame)) {
                  connection.frames.add(frame);
                }
              }
            },
            onError: (Object error, StackTrace stack) {
              _disconnect(connection, error, stack);
            },
          );
      connection.stderr = process.stderr
          .transform(utf8.decoder)
          .transform(const LineSplitter())
          .listen(
            (line) {
              final text = line.trim();
              if (text.isNotEmpty && !_isWarningNoise(text)) {
                connection.stderrLast = _redact(text);
                // 只保留最后一行会把真正的错误淹没：Node 崩溃前常先打印
                // 版本横幅（如 `Node.js v26.13.1`），UI 只剩下这一句，
                // 用户和排障日志都看不到根因。保留一个短尾窗。
                connection.stderrTail.add(_redact(text));
                if (connection.stderrTail.length > 8) {
                  connection.stderrTail.removeAt(0);
                }
                _log('stderr: ${_redact(text)}');
              }
            },
            onError: (Object error, StackTrace stack) {
              _disconnect(connection, error, stack);
            },
          );
      unawaited(
        process.stdin.done.then<void>(
          (_) {},
          onError: (Object error, StackTrace stack) {
            _disconnect(connection, error, stack);
          },
        ),
      );
      unawaited(
        process.exitCode.then((code) {
          // 优先展示最后一行看起来像异常/错误的信息；否则退到整个尾部。
          final detail =
              _errorDetail(connection.stderrTail) ?? connection.stderrLast;
          _disconnect(
            connection,
            StateError(
              '内核进程已退出（exit $code）'
              '${detail == null ? '' : '：$detail'}',
            ),
          );
        }),
      );
      _log('process started, pid=${process.pid}; sending initialize');
      final handshake = await _call(connection, 'initialize', {
        'cwd': workspace,
        'provider': provider,
        'model': modelId,
        // 推理能力/默认档位由受管 profile 提供。SDK 的 adapterDefaults 投影
        // 会在 resume 时重新解析，不能给非推理模型硬传 reasoningEffort: off。
      }, timeout: startupTimeout);
      final capabilities = handshake.result?['capabilities'];
      connection.identifiedTurns =
          capabilities is Map && capabilities['identifiedTurns'] == true;
      _checkConnection(connection);
      final sessionId = _sessionId;
      if (desktopProactive) {
        _rebinding = _bindDesktop(connection);
        await _rebinding;
        _checkConnection(connection);
      } else if (sessionId != null) {
        await _call(connection, 'session/resume', {'sessionId': sessionId});
        _checkConnection(connection);
      }
      _lastError = null;
      _turnSettled = null;
      connection.ready.complete();
      _log('initialize ok');
      onReady?.call(this, ++_connectionSerial);
      if ((Platform.isMacOS || Platform.isWindows) &&
          capabilities is Map &&
          capabilities['scheduledReceipts'] == true) {
        final reminders = ScheduledNotifications(
          Directory('$_dshHome/desktop-receipts'),
        );
        unawaited(_readReminders(connection, reminders));
        connection.reminders = Timer.periodic(
          const Duration(seconds: 10),
          (_) => unawaited(_readReminders(connection, reminders)),
        );
      }
    } catch (error, stack) {
      _disconnect(connection, error, stack);
    } finally {
      connection.opening = false;
      if (connection.failure != null) await _close(connection);
    }
  }

  Future<void> _bindDesktop(_Connection connection) async {
    final previous = _sessionId ?? _desktop.saved(_workspace);
    final id = _sessionId = previous ?? _newId();
    _desktop.select(id);
    if (previous != null && !_newDesktopSession) {
      try {
        await _call(connection, 'session/resume', {'sessionId': id});
      } on StateError catch (e) {
        // A crash can leave a newly selected id before DSH persisted its first event.
        if (!RegExp(
          r'not found|does not exist|no persisted session',
          caseSensitive: false,
        ).hasMatch(e.toString()))
          rethrow;
        await _call(connection, 'session/working-directory/get', {
          'sessionId': id,
        });
      }
    } else {
      await _call(connection, 'session/working-directory/get', {
        'sessionId': id,
      });
    }
    if (_sessionId != id) return;
    _newDesktopSession = false;
    try {
      for (final record in _desktop.replay(id)) {
        _proactive.add(record);
      }
    } on Object catch (error) {
      _log('主动收件记录读取失败：$error');
    }
  }

  bool _consumeProactive(_Connection connection, RpcFrame frame) {
    final payload = frame.params;
    if (frame.method != 'session.event' ||
        payload == null ||
        payload['sessionId'] != _sessionId)
      return false;
    final event = payload['event'];
    if (event is! Map || event['data'] is! Map) return false;
    final data = event['data'] as Map;
    final type = event['type'];
    if (type == 'plugin:ondra/proactive') {
      final record = DesktopSession.delivery(data, data['segments']);
      if (record != null) _proactive.add(record);
      return true;
    }
    if (type == 'agent/inbox/spliced' && data['inserted'] is List) {
      for (final message in data['inserted'] as List) {
        if (message is Map &&
            message['source'] is Map &&
            message['source']['kind'] == 'ondra-proactive') {
          connection.proactiveQueued = true;
        }
      }
    }
    if (type == 'turn/start' && connection.proactiveQueued) {
      connection.proactiveTurn = data['turn'] as int?;
      connection.proactiveQueued = false;
    }
    if (connection.proactiveTurn == null) return false;
    if (type == 'turn/end' && data['turn'] == connection.proactiveTurn)
      connection.proactiveTurn = null;
    return true;
  }

  void _ingestUsage(RpcFrame frame) {
    if (frame.method != 'session.event') return;
    final payload = frame.params;
    if (payload == null ||
        _sessionId == null ||
        payload['sessionId'] != _sessionId) {
      return;
    }
    if (sessionEventType(payload) == 'step/start') {
      _stepStart = sessionEventTime(payload);
      return;
    }
    final tokens = usageOfSessionEvent(payload);
    if (tokens == null) return;
    final at = sessionEventTime(payload);
    final elapsed = (_stepStart != null && at != null)
        ? at.difference(_stepStart!)
        : Duration.zero;
    _stepStart = null;
    _usage.add(StepUsage(tokens: tokens, elapsed: elapsed));
  }

  @override
  void resetSession() {
    if (_active != null) stop();
    _sessionId = desktopProactive ? _newId() : null;
    _stepStart = null;
    if (desktopProactive) {
      _newDesktopSession = true;
      _desktop.select(_sessionId!);
      final connection = _connection;
      if (connection != null &&
          connection.ready.isCompleted &&
          !connection.closing &&
          connection.failure == null) {
        connection.proactiveQueued = false;
        connection.proactiveTurn = null;
        _rebinding = _bindDesktop(connection);
        unawaited(
          _rebinding.catchError((Object error) => _log('新会话绑定失败：$error')),
        );
      }
    }
  }

  @override
  Stream<String> send(
    String text, {
    List<ChatAttachment> attachments = const [],
  }) => _sendReplies(text, attachments).map((blocks) => blocks.join());

  @override
  Stream<ChatChunk> sendChunked(
    String text, {
    List<ChatAttachment> attachments = const [],
  }) => chatChunksFromReplies(_sendReplies(text, attachments));

  Stream<List<String>> _sendReplies(
    String text,
    List<ChatAttachment> attachments,
  ) {
    final turn = _Turn();
    turn.output.onListen = () {
      if (_active != null) {
        turn.finish(StateError('已有一轮对话正在生成'));
        return;
      }
      _active = turn;
      final settled = _turnSettled;
      if (settled == null) {
        unawaited(_send(turn, text, attachments));
      } else {
        turn.waitingForPreviousTurn = true;
        unawaited(
          settled.then<void>(
            (_) {
              turn.waitingForPreviousTurn = false;
              if (identical(_turnSettled, settled)) _turnSettled = null;
              if (!turn.done) unawaited(_send(turn, text, attachments));
            },
            onError: (Object error, StackTrace stack) {
              if (identical(_active, turn)) _active = null;
              turn.finish(error, stack);
            },
          ),
        );
      }
    };
    turn.output.onCancel = () {
      if (!turn.done && identical(_active, turn)) stop();
    };
    return turn.output.stream;
  }

  Future<void> _send(
    _Turn turn,
    String text,
    List<ChatAttachment> attachments,
  ) async {
    StreamSubscription<RpcFrame>? sub;
    Timer? timer;
    try {
      final blocks = <Map<String, dynamic>>[
        {'type': 'text', 'text': text},
      ];
      final invalid = <String>[];
      for (final attachment in attachments) {
        final mime = attachment.mimeType;
        if (mime == null) {
          invalid.add('${attachment.name}（不支持的附件类型）');
          continue;
        }
        try {
          final bytes = await File(attachment.path).readAsBytes();
          if (turn.done) return;
          if (bytes.isEmpty) {
            invalid.add('${attachment.name}（空文件）');
            continue;
          }
          blocks.add({
            'type': 'image',
            'data': base64Encode(bytes),
            'mimeType': mime,
            'name': attachment.name,
          });
        } on FileSystemException {
          invalid.add('${attachment.name}（无法读取）');
        }
      }
      if (turn.done) return;
      // 附件错误走错误通道，不能伪装成模型正文或偷偷发送残缺内容。
      if (invalid.isNotEmpty) throw StateError('附件发送失败：${invalid.join('、')}');
      await connect();
      if (turn.done) return;
      final connection = _connection!;
      _checkConnection(connection);
      await _rebinding;
      final sessionId = _sessionId ??= _newId();
      _stepStart = null;
      turn.sessionId = sessionId;
      sub = connection.frames.stream.listen((frame) {
        if (turn.done || frame.method != 'session.event') return;
        final payload = frame.params;
        if (payload == null || payload['sessionId'] != sessionId) return;
        turn.events.add(payload);
      });
      timer = Timer(turnTimeout, () {
        if (!turn.done) {
          _disconnect(
            connection,
            TimeoutException('内核轮次超时（未收到 turn/end）', turnTimeout),
          );
        }
      });
      final receipt = await (turn.receipt = _call(
        connection,
        'session/prompt',
        {'sessionId': sessionId, 'contentBlocks': blocks},
      ));
      if (turn.done) return;
      final messageId = receipt.result?['messageId'];
      var belongsToPrompt = !connection.identifiedTurns;
      await for (final payload in turn.events.stream) {
        if (turn.done) return;
        final event = payload['event'];
        if (event is Map && event['data'] is Map) {
          final id = event['data']['messageId'];
          if (event['type'] == 'turn/start' && id != null) {
            belongsToPrompt = id == messageId;
          }
          if (isTurnEnd(payload) && id != null && id != messageId) continue;
        }
        if (!belongsToPrompt) continue;
        final error = errorOfSessionEvent(payload);
        if (error != null && WithdrawalSourceUnavailable.matches(error)) {
          throw const WithdrawalSourceUnavailable();
        }
        if (error != null) throw StateError(error);
        final blocks = replyBlocksOfSessionEvent(payload);
        if (blocks.isNotEmpty) turn.output.add(blocks);
        if (isTurnEnd(payload)) break;
      }
      if (turn.done) return;
      _lastError = null;
      if (identical(_active, turn)) _active = null;
      turn.finish();
    } catch (error, stack) {
      if (!turn.done) {
        _lastError = '$error';
        if (identical(_active, turn)) _active = null;
        turn.finish(error, stack);
      }
    } finally {
      timer?.cancel();
      await sub?.cancel();
      if (identical(_active, turn)) _active = null;
    }
  }

  Future<_KernelLaunch> _resolveLaunch() async {
    if (binary != null && binary!.isNotEmpty) {
      return _KernelLaunch(exe: binary!, leadingArgs: const []);
    }
    final fromEnv = environment['ONDRA_DSH_BIN'];
    if (fromEnv != null && fromEnv.isNotEmpty) {
      return _KernelLaunch(exe: fromEnv, leadingArgs: const []);
    }
    final bundled = ondraBundledRuntime;
    if (bundled != null) {
      return _KernelLaunch(
        exe: bundled.nodePath,
        leadingArgs: [bundled.dshEntry],
        bundledRoot: bundled.rootDir,
        securityPatch: bundled.securityPatchPath,
      );
    }
    return _KernelLaunch(exe: _systemDsh(), leadingArgs: const []);
  }

  String _systemDsh() {
    final home = _home;
    final candidates = <String>[
      '/opt/homebrew/bin/dsh',
      '/usr/local/bin/dsh',
      '/usr/bin/dsh',
      '$home/.npm-global/bin/dsh',
      '$home/.local/bin/dsh',
      '$home/.volta/bin/dsh',
      '$home/.bun/bin/dsh',
      '$home/.local/share/pnpm/dsh',
    ];
    void expandVersions(String pattern) {
      try {
        for (final dir in Directory(pattern).listSync()) {
          final candidate = '${dir.path}/bin/dsh';
          if (File(candidate).existsSync()) candidates.add(candidate);
        }
      } on FileSystemException {
        // 未安装对应版本管理器时跳过。
      }
    }

    expandVersions('$home/.nvm/versions/node');
    expandVersions('$home/.workbuddy/binaries/node/versions');
    expandVersions('$home/.asdf/installs/nodejs');
    for (final candidate in candidates) {
      if (File(candidate).existsSync()) return candidate;
    }
    return 'dsh';
  }

  @override
  void dispose() {
    final connection = _connection;
    if (connection != null) _disconnect(connection, StateError('传输层已释放'));
  }

  @override
  void stop() {
    final turn = _active;
    final connection = _connection;
    // A handshake has no live conversations or admitted prompts.
    if (connection?.opening == true) {
      _disconnect(connection!, StateError('生成已停止'));
      return;
    }
    if (turn == null) return;
    _active = null;
    turn.finish(StateError('生成已停止'));
    final receipt = turn.receipt;
    if (connection == null || receipt == null) return;
    _turnSettled = _cancelTurn(connection, turn.sessionId!, receipt);
    _turnSettled!.ignore();
  }

  Future<void>? _turnSettled;

  @override
  bool get isConnected =>
      _connection?.ready.isCompleted == true && _connection?.failure == null;

  Future<void> _cancelTurn(
    _Connection connection,
    String sessionId,
    Future<RpcFrame> receipt,
  ) async {
    try {
      final id = (await receipt).result?['messageId'];
      if (id is! String || id.isEmpty) throw StateError('内核未返回本轮消息编号');
      await _call(connection, 'session/cancel', {
        'sessionId': sessionId,
        'messageId': id,
      }, disconnectOnTimeout: false);
    } catch (error) {
      _lastError = '未确认本轮停止：$error';
      _log(_lastError!);
      // A legacy kernel can still finish its own turn. Wait before allowing
      // another subscription to consume events from that same session.
      if (identical(_connection, connection)) {
        await _call(
          connection,
          'session/wait',
          {'sessionId': sessionId},
          timeout: turnTimeout,
          disconnectOnTimeout: false,
        );
      }
    }
  }

  Future<void> _readReminders(
    _Connection connection,
    ScheduledNotifications reminders,
  ) async {
    if (connection.closing ||
        connection.failure != null ||
        connection.readingReminders)
      return;
    connection.readingReminders = true;
    try {
      final response = await _call(connection, 'ondra/reminders/receipts', {
        'seen': reminders.seen,
      }, disconnectOnTimeout: false);
      final receipts = response.result?['receipts'];
      if (receipts is List &&
          !connection.closing &&
          identical(_connection, connection)) {
        await reminders.consume(receipts);
      }
    } catch (error) {
      if (!connection.closing) _log('提醒送达状态读取失败：$error');
    } finally {
      connection.readingReminders = false;
    }
  }

  void _disconnect(_Connection connection, Object error, [StackTrace? stack]) {
    if (connection.failure != null) return;
    if (_redact('$error') != '$error') error = StateError(_redact('$error'));
    connection.failure = error;
    if (identical(_connection, connection)) {
      _connection = null;
      _retired = connection.closed.future;
      _lastError = '$error';
      _stepStart = null;
      _warmupTask = null;
      if (_active?.waitingForPreviousTurn != true) {
        _active?.finish(error, stack);
        _active = null;
      }
      _log('disconnected: $error');
    }
    for (final pending in connection.pending.values) {
      pending.completeError(error, stack);
    }
    connection.pending.clear();
    if (!connection.ready.isCompleted) {
      connection.ready.completeError(error, stack);
    }
    if (!connection.opening) unawaited(_close(connection));
  }

  Future<void> _close(_Connection connection, {bool graceful = false}) async {
    if (connection.closing) return connection.closed.future;
    connection.closing = true;
    connection.reminders?.cancel();
    try {
      final process = connection.process;
      if (process != null) {
        // The SDK answers `shutdown` before disposing the root runtime; the
        // response alone is not enough. Wait for the process to exit so
        // session writes can drain, then fall back to the hard kill below.
        // Broken or already-disconnected connections skip the graceful path.
        var shutdownAccepted = false;
        var exited = false;
        if (graceful && connection.failure == null) {
          try {
            await _call(
              connection,
              'shutdown',
              const {},
              timeout: closeTimeout,
            );
            shutdownAccepted = true;
          } catch (_) {
            // Older/custom kernels may not implement `shutdown`.
          }
        }
        if (shutdownAccepted) {
          try {
            await process.exitCode.timeout(closeTimeout);
            exited = true;
          } on TimeoutException {
            // A kernel that accepted shutdown but failed to exit still must
            // not keep the next model runtime from opening the same database.
          }
        }
        if (!exited && Platform.isWindows && !shutdownAccepted) {
          // Windows terminates a process immediately on kill(). The SDK handles EOF
          // and can still flush the last native turn when the RPC channel has failed.
          try {
            await process.stdin.close().timeout(
              const Duration(milliseconds: 500),
            );
            await process.exitCode.timeout(const Duration(milliseconds: 500));
            exited = true;
          } on Object {
            // A stalled/broken child still has the bounded kill path below.
          }
        }
        if (!exited) {
          process.kill();
          try {
            await process.exitCode.timeout(const Duration(seconds: 2));
          } on TimeoutException {
            process.kill(ProcessSignal.sigkill);
            await process.exitCode;
          }
        }
        try {
          await process.stdin.close();
        } on Object {
          // 退出后的断管错误已由连接失败通道处理。
        }
      }
      await connection.lines?.cancel();
      await connection.stderr?.cancel();
      await connection.frames.close();
    } finally {
      final endpoint = connection.dailyLifeEndpoint;
      if (endpoint != null) {
        try {
          await endpoint.delete();
        } on FileSystemException {
          // 插件停用或装配失败时不会写出端点。
        }
      }
      connection.closed.complete();
    }
  }

  Future<Map<String, dynamic>?> readPluginStatus() async {
    final connection = _connection;
    if (!isConnected || connection == null) return null;
    try {
      final response = await _call(
        connection,
        'ondra/plugins/status',
        const {},
        timeout: const Duration(seconds: 2),
        disconnectOnTimeout: false,
      );
      return response.result;
    } on Object {
      return null;
    }
  }

  Future<RpcFrame> _call(
    _Connection connection,
    String method,
    Map<String, dynamic> params, {
    Duration? timeout,
    bool disconnectOnTimeout = true,
  }) async {
    _checkConnection(connection);
    final process = connection.process;
    if (process == null) throw StateError('内核未连接');
    final id = _nextId++;
    final completer = Completer<RpcFrame>();
    connection.pending[id] = completer;
    try {
      // 先订阅 future，再写管道，避免同步写入失败遗留未处理的 completer。
      final limit = timeout ?? requestTimeout;
      final response = completer.future.timeout(
        limit,
        onTimeout: () {
          throw TimeoutException('内核请求超时（$method）', limit);
        },
      );
      try {
        process.stdin.writeln(RpcFrame.encodeRequest(id, method, params));
      } catch (error, stack) {
        _disconnect(connection, error, stack);
      }
      final frame = await response;
      if (frame.error != null) {
        final message = frame.error!['message'] ?? '$method 失败';
        final code = frame.error!['code'];
        throw StateError('$message${code == null ? '' : '（$code）'}');
      }
      return frame;
    } on TimeoutException catch (error, stack) {
      if (disconnectOnTimeout) _disconnect(connection, error, stack);
      rethrow;
    } finally {
      connection.pending.remove(id);
    }
  }
}

/// 从 stderr 尾部挑出最适合展示给用户的一行。
///
/// Node 的崩溃输出以版本横幅收尾（例如 `Node.js v26.13.1`），直接取
/// 最后一行会丢掉真正的原因。这里只做展示层筛选：不隐藏 stderr，
/// transport.log 仍保存完整尾部。
String? _errorDetail(List<String> lines) {
  for (final line in lines.reversed) {
    if (RegExp(
      r'^(Error|TypeError|ReferenceError|RangeError|SyntaxError|FATAL|Fatal|Unhandled|No usable|Bad state|内核|dsh:|node:|.*Error:)',
      caseSensitive: false,
    ).hasMatch(line)) {
      return line;
    }
  }
  return null;
}
