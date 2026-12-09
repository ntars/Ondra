import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:ondra/design/theme.dart';
import 'package:ondra/app/sqlite_cli.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/ambient_rail.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/relationship_reading.dart';

/// 右栏「关系到第几阶」读数的真库测试。
///
/// 断言的是「屏幕上的数字就是库里的那一行」——这一条的整个价值在于它说真话，
/// 所以测试也只对着真文件说：临时目录里建一个 `ondra.db`，插一行关系，
/// 再读回来。
void main() {
  late Directory tmp;
  late String dbPath;

  setUp(() async {
    tmp = await Directory.systemTemp.createTemp('ondra-relationship-test-');
    dbPath = '${tmp.path}/ondra.db';
  });

  tearDown(() async {
    if (await tmp.exists()) await tmp.delete(recursive: true);
  });

  Future<void> seed({double trust = 0.32, int stage = 3, int days = 5}) async {
    final at = DateTime(2026, 12, 2, 13, 40).millisecondsSinceEpoch;
    await _runSql(dbPath, '''
create table relationship (
  peer_id text primary key not null,
  trust real not null default 0.05,
  stage integer not null default 1,
  known_days integer not null default 0,
  first_seen_at integer not null default 0,
  updated_at integer not null default 0,
  stage_since integer not null default 0
) strict;
create view v_relationship as
select peer_id, trust, stage, known_days, stage_since, first_seen_at, updated_at
  from relationship;
insert into relationship (peer_id, trust, stage, known_days, first_seen_at, updated_at)
  values ('owner', $trust, $stage, $days, $at, $at);
''');
  }

  test('读到库里的阶段、信任与认识天数', () async {
    await seed();
    final reading = await loadRelationship(dbPath: dbPath);
    expect(reading, isNotNull);
    expect(reading!.stage, 3);
    expect(reading.stageLabel, '心动');
    expect(reading.trust, closeTo(0.32, 1e-9));
    expect(reading.knownDays, 5);
    expect(reading.ratio, closeTo(0.32, 1e-9));
    expect(reading.at, isNotNull);
  });

  test('没有库、没有表、没有行，都是 null（不是「敌意 0%」）', () async {
    // 库不存在。
    expect(await loadRelationship(dbPath: '${tmp.path}/nope.db'), isNull);

    // 库在、表不在。
    await _runSql(dbPath, 'create table memory_fact (id text primary key) strict;');
    expect(await loadRelationship(dbPath: dbPath), isNull);

    // 表在、行不在。
    await _runSql(dbPath, '''
create table relationship (
  peer_id text primary key not null, trust real not null default 0.05,
  stage integer not null default 1, known_days integer not null default 0,
  first_seen_at integer not null default 0, updated_at integer not null default 0,
  stage_since integer not null default 0
) strict;
create view v_relationship as
select peer_id, trust, stage, known_days, stage_since, first_seen_at, updated_at
  from relationship;
''');
    expect(await loadRelationship(dbPath: dbPath), isNull);
  });

  test('多行时取最近更新的一条', () async {
    await seed();
    await _runSql(dbPath, '''
insert into relationship (peer_id, trust, stage, known_days, first_seen_at, updated_at)
  values ('guest', 0.9, 5, 40, 0, ${DateTime(2026, 12, 2, 14).millisecondsSinceEpoch});
''');
    final reading = await loadRelationship(dbPath: dbPath);
    expect(reading!.stage, 5);
    expect(reading.stageLabel, '病态');
  });

  testWidgets('右栏显示阶段与信任百分比', (tester) async {
    final original = relationshipLoader;
    addTearDown(() => relationshipLoader = original);
    relationshipLoader = () async => RelationshipReading(
      stage: 3,
      stageLabel: '心动',
      trust: 0.32,
      knownDays: 5,
      at: DateTime(2026, 12, 2, 13, 40),
    );

    await tester.pumpWidget(
      MaterialApp(
        theme: ondraTheme(Brightness.light),
        // 右栏里有 TextField（输入盒），它要求祖先里有 Material——
        // 单独 pump 这一块时必须是 Scaffold，不能裸 SizedBox。
        home: const Scaffold(
          body: SizedBox(
            width: 280,
            height: 720,
            child: OndraAmbientRail(),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.textContaining('心动'), findsOneWidget);
    expect(find.textContaining('认识 5 天'), findsOneWidget);
    // 信任按百分比显示：0.32 是 32%，不是「0.32」。
    expect(find.textContaining('32%'), findsOneWidget);
  });

  testWidgets('读不到关系时说「还没记下」，不画成敌意 0%', (tester) async {
    final original = relationshipLoader;
    addTearDown(() => relationshipLoader = original);
    relationshipLoader = () async => null;

    await tester.pumpWidget(
      MaterialApp(
        theme: ondraTheme(Brightness.light),
        // 右栏里有 TextField（输入盒），它要求祖先里有 Material——
        // 单独 pump 这一块时必须是 Scaffold，不能裸 SizedBox。
        home: const Scaffold(
          body: SizedBox(
            width: 280,
            height: 720,
            child: OndraAmbientRail(),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.textContaining('还没记下关系'), findsOneWidget);
    expect(find.textContaining('敌意'), findsNothing);
  });
}

String get _sqliteCli =>
    ondraSqliteCli ??
    (throw StateError('缺少 sqlite3 命令行工具：关系读数真库测试需要它'));

Future<void> _runSql(String dbPath, String sql) async {
  final p = await Process.start(_sqliteCli, [dbPath]);
  p.stdin.write(sql);
  await p.stdin.close();
  final code = await p.exitCode;
  if (code != 0) {
    final err = await p.stderr.transform(utf8.decoder).join();
    throw StateError('SQL 失败：$err');
  }
}
