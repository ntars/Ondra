/// 测试夹具：与生产一致的记忆视图 DDL。
///
/// **为什么要有这个文件**：判据 4 要求 Dart 只读视图、不读基表
/// （`grep -rn "from memory_fact\|from memory_raw" lib --include=*.dart` 返回空）。
/// 界面改成读视图之后，如果测试库只建基表、不建视图，
/// 那些测试读到的就是「no such table: v_fact_all」——
/// 看起来像界面坏了，其实是**夹具与生产 schema 不一致**。
///
/// 这里把视图 DDL 抽成唯一一份，两边测试共用：
/// 生产改视图（`plugin-profile/node_modules/@ondra/cordis-plugin-ondra-memory-core/lib/schema.js`
/// 的 `EXTRA_DDL`）时，这里必须同步改，否则测试与生产又开始各说各话。
///
/// 注意 `v_emotion_current` 不在这里：它归 `ondra-emotion-core`（拥有 `emotion_state`），
/// 由各测试自己按需补。
library;

/// 六张记忆视图（`memory_fact` / `memory_raw` / `memory_clue` / `memory_link` 上的只读面）。
///
/// `v_clue` 引用 `memory_clue` 表；SQLite 允许创建引用尚不存在表的视图
/// （查询时才报错），所以夹具里没建 `memory_clue` 也不会让这段脚本失败。
const String memoryViewDdl = '''
create view if not exists v_memory_active as
select id, category, text, salience, created_at, last_hit_at from memory_fact
 where status='active' and archived=0 and sealed=0 and text is not null and text<>'';

create view if not exists v_stats as
select (select count(*) from memory_fact) facts,
       (select count(*) from memory_fact where status='active') active,
       (select count(*) from memory_fact where category='anchor' and status='active') core,
       (select count(*) from memory_link) links;

create view if not exists v_clue as
select c.fact_id, c.keywords, c.one_line, c.scene, f.status
  from memory_clue c left join memory_fact f on f.id=c.fact_id;

create view if not exists v_raw_all as
select id, turn_id, role, text, created_at, meta from memory_raw;

create view if not exists v_fact_all as
select id, kind, category, channel, text, summary, subject, salience, arousal,
       stability_hours, stability_mult, times_said, hits, revisions,
       created_at, last_seen_at, last_hit_at, old_text, evidence,
       status, by, happened_at, source_raw_id,
       archived, sealed
  from memory_fact;

create view if not exists v_link_all as
select id, from_id, to_id, relation, weight, hits, last_fired_at,
       decayed_at, created_at, approved, surreal
  from memory_link;
''';

/// `memory_fact` 补出来的三列（手册 §6.1.2）。
///
/// 判据 5 之后 `status` 是唯一状态真源，`archived`/`sealed` 是它的单向派生。
/// 测试夹具里显式建这三列，才能让 `v_fact_all` 建得出来、让读数走 `status`。
const String memoryFactNewColumns = '''
  status text not null default 'active',
  by text not null default 'model',
  happened_at integer,
''';