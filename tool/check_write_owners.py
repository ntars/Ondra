#!/usr/bin/env python3
"""写入口归属门禁（手册 §2.2 / R-ON-03 / T-P3-06）。

> `tool/check_write_owners.py`：表硬编码在脚本顶部；扫 `**/*.dart` 的
> insert/update/delete/`writeAsString`，扫 `**/src/*.ts` 的 `writeFile/rename/exec`；
> 按最近一层含 `plugin.json` 的目录判定归属；不在允许清单即
> `FAIL <文件>:<行> 越权写 <目标>`。

## 判据是「谁拥有那份状态」，不是「谁写了文件」

这是最容易做歪的地方。照字面把所有 `writeAsString` 都判越权，会得到 29 条 FAIL，
其中大半是"用户点了导出，写到用户选的路径"——那是正当的，判它越权等于让门禁变噪音，
最后没人看。

真正的判据是：**这份状态归谁**。

- `memory_fact` / `memory_raw` / `memory_link` / `memory_timeline` / …… 归 B 域 `memory`。
  任何**别处**写它们都是越权，尤其是 Dart 侧——R-ON-06 明写「Dart 只许 select 视图，
  不许读基表、不许写」。
- `imported` 是 SQLite 临时表，只活在 transfer 那一次导入的事务里，归 transfer 自己。

所以：
- **SQL 写**（`insert into` / `update ... set` / `delete from`）：严格按表判归属。
- **`writeAsString`**：只在写到**状态库文件**（`.db`）时判，写用户导出文件不算。
- **`writeFile` / `renameSync`（TS）**：同 `writeAsString` 的尺度。

退出码：0 通过，1 有越权。
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LIB = ROOT / 'lib'

# ── 允许清单：表/状态 → 唯一拥有者（plugin id，或 'app' 表示应用壳） ────────────
#
# 键是**目标名**，值是允许写它的 owner。空元组表示任何插件都不许写。
# 哨兵：这份状态归**内核侧**（Node）。Dart/TS 侧的 plugin id 永远匹配不上它，
# 所以任何 Dart 写都判越权——这正是 R-ON-06「Dart 不许写」的可执行版本。
#
# 用哨兵而不是空元组：空元组读起来像"还没填"，而哨兵明确写着"这表不该被这里写"。
NODE_ONLY = '__node_kernel__'

TABLE_OWNERS: dict[str, tuple[str, ...]] = {
    # B 域 memory 的基表：归内核侧 memory-core。
    'memory_fact': (NODE_ONLY,),
    'memory_raw': (NODE_ONLY,),
    'memory_link': (NODE_ONLY,),
    'memory_timeline': (NODE_ONLY,),
    'memory_tombstone': (NODE_ONLY,),
    'memory_revision': (NODE_ONLY,),
    'memory_clue': (NODE_ONLY,),
    'memory_progress': (NODE_ONLY,),
    'memory_fts': (NODE_ONLY,),
    # transfer 的临时表：只在一次导入的事务里存在。owner 用真实 plugin id，
    # 写简称（'transfer'）会和目录名 `ondra-transfer` 对不上，把正当写判成越权。
    'imported': ('ondra-transfer',),
}

# ── 已知豁免：已经确认的越权写，等架构条件具备才能修 ────────────────────────
#
# 豁免必须**逐条列出**并写清"为什么现在修不了"。一条正则配一个通配符就能把整类
# 写都放过，那不是豁免是取消门禁。
#
# 同时锁死条数（EXPECTED_EXEMPTIONS）：清单只许缩短不许变长。有人再添一条会被
# 下面那条断言抓住——否则豁免清单会变成第二个后门。
IMPORT_FILE = 'lib/plugins/ondra-core/ondra-ui/ondra-transfer/ui/transfer_engine_io.dart'
KNOWN_EXEMPTIONS = {
    "..write('insert into memory_fact (')": 'transfer 导入时写入新事实',
    "..write('update memory_fact set ')": 'transfer 导入时补已有记忆',
    "'insert or ignore into memory_raw '": 'transfer 导入时带回原文',
    "'insert into memory_link '": 'transfer 导入时带回关联',
}

# 豁免条数上限。只许缩短。
EXPECTED_EXEMPTIONS = 4

# 状态库文件名：Dart 侧写到这些文件即越权（库只由内核侧经 store 端口写）。
DB_FILE_PATTERN = re.compile(r"\.db['\"]")

# SQL 写语句：抓出写的是哪张表。
SQL_WRITE_PATTERNS = [
    re.compile(r'\binsert\s+(?:or\s+\w+\s+)?into\s+["\']?([A-Za-z_][A-Za-z0-9_]*)', re.I),
    re.compile(r'\bupdate\s+["\']?([A-Za-z_][A-Za-z0-9_]*)\s+set\b', re.I),
    re.compile(r'\bdelete\s+from\s+["\']?([A-Za-z_][A-Za-z0-9_]*)', re.I),
]

# 文件写入口。
FILE_WRITE_PATTERNS = [
    re.compile(r'\bwriteAsString\w*\s*\('),
    re.compile(r'\bwriteFile(?:Sync)?\s*\('),
    re.compile(r'\brenameSync\s*\('),
]

fails: list[str] = []
oks: list[str] = []
exempted: list[str] = []


def owner_of(path: Path) -> str:
    """最近一层含 `plugin.json` 的目录名；找不到则归 'app'。"""
    for parent in path.parents:
        if parent == LIB.parent:
            break
        if (parent / 'plugin.json').exists():
            return parent.name
    return 'app'


def plugin_id(path: Path) -> str:
    """归属插件的 id（读 plugin.json 的 id；读不到就用目录名）。"""
    for parent in path.parents:
        manifest = parent / 'plugin.json'
        if manifest.exists():
            try:
                return json.loads(manifest.read_text(encoding='utf-8')).get('id') or parent.name
            except json.JSONDecodeError:
                return parent.name
        if parent == LIB.parent:
            break
    return 'app'


def scan_sql(path: Path) -> None:
    """扫 SQL 写，按表判归属。"""
    try:
        text = path.read_text(encoding='utf-8')
    except UnicodeDecodeError:
        return
    rel = path.relative_to(ROOT)
    in_import_sql = False
    used = set()
    for lineno, line in enumerate(text.splitlines(), start=1):
        if rel.as_posix() == IMPORT_FILE and line == '  String _insertSql(':
            in_import_sql = True
        elif line == '  }':
            in_import_sql = False
        # 注释行不算：`// insert into ...` 是文档，不是写操作
        stripped = line.strip()
        if stripped.startswith('///') or stripped.startswith('//') or stripped.startswith('*'):
            continue
        for pattern in SQL_WRITE_PATTERNS:
            match = pattern.search(line)
            if match is None:
                continue
            table = match.group(1)
            allowed = TABLE_OWNERS.get(table)
            if allowed is None:
                # 没登记的表：不判越权，但要报出来——新表加进来时得有人决定它归谁
                oks.append(f'未登记的表（请决定归属）：{rel}:{lineno} 写 {table}')
                continue
            who = plugin_id(path)
            if who in allowed:
                continue
            if in_import_sql and stripped in KNOWN_EXEMPTIONS and stripped not in used:
                used.add(stripped)
                exempted.append(f'{rel}:{lineno} 越权写 {table}（{KNOWN_EXEMPTIONS[stripped]}）')
                continue
            fails.append(f'FAIL {rel}:{lineno} 越权写 {table}（owner 是 {"/".join(allowed)}，实际 {who}）')


def scan_file_writes(path: Path) -> int:
    """扫文件写；只对写状态库（`.db`）判越权。返回命中数。"""
    try:
        text = path.read_text(encoding='utf-8')
    except UnicodeDecodeError:
        return 0
    rel = path.relative_to(ROOT)
    hits = 0
    for lineno, line in enumerate(text.splitlines(), start=1):
        if not any(pattern.search(line) for pattern in FILE_WRITE_PATTERNS):
            continue
        hits += 1
        # 只有目标是 `.db` 才算写状态库。写用户选的导出文件是正当的。
        if DB_FILE_PATTERN.search(line):
            fails.append(f'FAIL {rel}:{lineno} 越权写状态库文件（库只由内核侧经 store 端口写）')
    return hits


def main() -> int:
    if not LIB.is_dir():
        print('FAIL 找不到 lib/ 目录')
        return 1

    dart_files = sorted(LIB.rglob('*.dart'))
    ts_files = sorted(LIB.rglob('src/*.ts'))
    if not dart_files and not ts_files:
        print('FAIL 一个源文件都没扫到——扫不到文件时通过等于没门禁')
        return 1

    if EXPECTED_EXEMPTIONS != len(KNOWN_EXEMPTIONS):
        print(f'FAIL 豁免清单有 {len(KNOWN_EXEMPTIONS)} 条，超过上限 {EXPECTED_EXEMPTIONS}——豁免只许缩短')
        return 1

    for path in dart_files:
        scan_sql(path)
    for path in ts_files:
        scan_sql(path)

    file_hits = 0
    for path in dart_files + ts_files:
        file_hits += scan_file_writes(path)

    unregistered = [line for line in oks if line.startswith('未登记的表')]
    real_oks = [line for line in oks if not line.startswith('未登记的表')]

    print(f'OK 扫了 {len(dart_files)} 个 .dart、{len(ts_files)} 个 src/*.ts')
    print(f'OK 文件写入口共 {file_hits} 处（只对写 .db 判越权；写用户导出文件是正当的）')
    for line in real_oks:
        print(f'OK {line}')
    for line in unregistered:
        print(f'WARN {line}')
    for line in exempted:
        print(f'WARN 已知豁免（待架构条件具备后修）：{line}')
    for line in fails:
        print(line)
    if fails:
        print(f'FAIL {len(fails)} 项越权写')
        return 1
    print(f'OK {len(dart_files) + len(ts_files)} files，无越权写')
    return 0


if __name__ == '__main__':
    sys.exit(main())
