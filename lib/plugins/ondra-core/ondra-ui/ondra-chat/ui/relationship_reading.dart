import 'dart:convert';
import 'dart:io';

import '../../../../../app/sqlite_cli.dart';

/// 右栏那一条「关系到第几阶」的读数。
///
/// ## 为什么这一页要读库而不是读服务
///
/// 关系的真源是内核的 `relationship` 表（`ondra-relationship` 插件落的）。
/// 应用侧没有那条服务的句柄——Flutter 进程与内核是两个进程，中间只有 dsh
/// 的会话协议，而关系不在协议里。所以这里直接读库，和状态面板读
/// `emotion_state` 是同一套做法：**同一份文件，两处读，读出同一个数**。
///
/// ## 读不到时给什么
///
/// 给 `null`，让界面显示「还没记下关系」而不是显示「敌意 0%」——后者是
/// 一个真实的读数，会让人以为她真的在生气。
class RelationshipReading {
  const RelationshipReading({
    required this.stage,
    required this.stageLabel,
    required this.trust,
    required this.knownDays,
    required this.at,
  });

  /// 阶段 1–5（1 敌意 … 5 病态）。只升不降。
  final int stage;

  /// 阶段名。内核给的，界面不自己映射一份——两份映射迟早不一致。
  final String stageLabel;

  /// 信任 0…1。
  final double trust;

  /// 认识多少天。
  final int knownDays;

  /// 最后一次更新时间。
  final DateTime? at;

  /// 信任条画到哪（0…1）。
  double get ratio => trust.clamp(0.0, 1.0);
}

/// 阶段名的兜底表。
///
/// 只在**内核没给**名字时用（老库、或行是手写的）。写在界面侧是因为
/// 「1–5 叫什么」是展示决定；内核那边 `STAGE_ZH` 进日志，这里进屏幕。
const _stageNames = <int, String>{
  1: '敌意',
  2: '试探',
  3: '心动',
  4: '占有',
  5: '病态',
};

/// 读数函数。测试与演示可以换掉它；正式路径就是 `loadRelationship`。
typedef RelationshipLoader = Future<RelationshipReading?> Function();

/// 右栏的默认读数入口。
///
/// ## 为什么在 `flutter test` 里直接给 null
///
/// `testWidgets` 跑在 fake_async 里：`Process.run` 会留下一个永不结算的
/// timer，`pumpAndSettle` 立刻报 `Pending timers`。右栏是**每个**壳测试都会
/// 挂上的东西（chat_ui / mobile_layout / rail_motion …），不挡住这一条，
/// 整个 app 的测试就会因为一条装饰性读数集体假红。
///
/// 挡的是「widget 默认路径」，不是读库能力本身：`loadRelationship(dbPath:)`
/// 直调照常读真文件，`test/relationship_reading_test.dart` 的前三条就是那么测的；
/// widget 测试自己覆盖 [relationshipLoader] 拿假读数。
Future<RelationshipReading?> _loadForRail() async {
  if (Platform.environment['FLUTTER_TEST'] == 'true') return null;
  return loadRelationship();
}

/// 右栏用的读数入口。改这个变量等于换数据源（测试、预览、离线）。
RelationshipLoader relationshipLoader = _loadForRail;

/// 当前关系。没有库、没有表、没有行，一律 `null`。
Future<RelationshipReading?> loadRelationship({String? dbPath}) async {
  final path = dbPath ?? _defaultDbPath();
  if (!File(path).existsSync()) return null;
  final cli = ondraSqliteCli;
  if (cli == null) return null;

  try {
    final rows = await _query(
      cli,
      path,
      // 只读视图（§6.1.4 契约 1）。视图由 relationship 插件与表一起建，
      // 加列时改视图一处，界面不动。
      'select peer_id, trust, stage, known_days, stage_since, updated_at '
      'from v_relationship '
      'order by updated_at desc limit 1',
    );
    if (rows.isEmpty) return null;
    final row = rows.first;
    final stage = _int(row['stage'], 1).clamp(1, 5);
    return RelationshipReading(
      stage: stage,
      stageLabel: _stageNames[stage] ?? '未知',
      trust: _double(row['trust']),
      knownDays: _int(row['known_days'], 0),
      at: _time(row['updated_at']),
    );
  } catch (_) {
    // 表不存在（插件没装）、库被锁、sqlite3 报错——都当「还没有读数」。
    // 右栏是聊天的地方，不该因为一条装饰性读数弹错误。
    return null;
  }
}

String _defaultDbPath() {
  final home =
      Platform.environment['HOME'] ?? Platform.environment['USERPROFILE'] ?? '';
  return '$home/.ondra/user/ondra.db';
}

Future<List<Map<String, dynamic>>> _query(
  String cli,
  String dbPath,
  String sql,
) async {
  var r = await Process.run(
    cli,
    ['-readonly', '-json', dbPath, sql],
    stdoutEncoding: utf8,
    stderrEncoding: utf8,
  );
  if (r.exitCode != 0) {
    // WAL 库缺 `-wal` / `-shm` 时 `-readonly` 会 CANTOPEN，退回 URI 只读。
    r = await Process.run(
      cli,
      ['-json', 'file:$dbPath?mode=ro', sql],
      stdoutEncoding: utf8,
      stderrEncoding: utf8,
    );
  }
  if (r.exitCode != 0) throw ProcessException(cli, const [], 'exit', r.exitCode);
  final text = '${r.stdout}'.trim();
  if (text.isEmpty) return const [];
  final decoded = jsonDecode(text);
  if (decoded is! List) return const [];
  return decoded.whereType<Map<String, dynamic>>().toList(growable: false);
}

int _int(Object? v, int fallback) {
  if (v is int) return v;
  if (v is num) return v.toInt();
  return int.tryParse('$v') ?? fallback;
}

double _double(Object? v) {
  if (v is num) return v.toDouble();
  return double.tryParse('$v') ?? 0;
}

DateTime? _time(Object? v) {
  final ms = _int(v, 0);
  if (ms <= 0) return null;
  return DateTime.fromMillisecondsSinceEpoch(ms);
}
