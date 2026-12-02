#!/usr/bin/env python3
"""写入归属门禁（手册 §2.2 R-ON-03「一份状态一个写入口」· §6.9.7）。

判据：**同一张表只许一个插件写。** 两个插件都能写同一张表时，「谁最后写」只能靠猜，
而猜错的表现是数据莫名其妙回退，日志里一行错误都没有。

三件事：

1. **找写入点**：
   - TS（`lib/plugins/**/src/*.ts` 与 `plugin-profile/**/lib/*.js`）：
     `writeFile` / `writeFileSync` / `rename` / `exec`（文件系统与子进程）与
     `ensureTable` / `insert` / `upsert` / `update` / `delete`（SQL 端口）；
   - Dart（`lib/**/*.dart`）：`insert` / `update` / `delete` / `rawInsert` / `rawUpdate`
     / `execute`（SQL）与 `writeAsString` / `deleteSync`（文件）。
2. **判归属**：最近的、含 `plugin.json` 的祖先目录名（Dart 侧若不在插件目录里，
   退到 `lib/` 下的一级模块名）。
3. **对表**：`TABLE_OWNERS` 表硬编码在下面。表里有的，写入者必须是允许者；
   表里没有的，`report` 模式只列出来（用来把新表登记进去），严格模式报 `FAIL`。

用法：
    python3 tool/check_write_owners.py            # 严格：exit 0 / 1
    python3 tool/check_write_owners.py --report    # 列现状（表 → 写入者），恒 exit 0
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CORE = ROOT / "lib" / "plugins" / "ondra-core"

# ── 归属表 ────────────────────────────────────────────────────────────────
# 表名 → 唯一允许写入的归属（插件目录名）。
# 生成方式：先 `--report` 扫一遍现状，人工确认「这张表确实只该由它写」，再登记。
TABLE_OWNERS: dict[str, set[str]] = {
    "dream_card": {"ondra-memory-dream"},
    "dream_log": {"ondra-memory-dream"},
    "dream_talk": {"ondra-memory-dream"},
    "drive_gap": {"ondra-drive-gap"},
    "drive_wake_state": {"ondra-drive-gap"},
    "emotion_diffuse_mark": {"ondra-emotion-diffuse"},
    "emotion_relation_state": {"ondra-emotion-stage"},
    "emotion_state": {"ondra-emotion-core"},
    "evidence_gate_log": {"ondra-evidence-gate"},
    "forget_log": {"ondra-memory-core"},
    "imported": {"ondra-transfer"},
    "memory_dedupe_log": {"ondra-memory-dedupe"},
    "memory_fact": {"ondra-memory-core", "ondra-transfer"},   # transfer 导入时按原样写库（保真），见 docs/audits/2026-12-02-p3-06.md §4
    "memory_link": {"ondra-memory-graph", "ondra-transfer"},   # 同上：导入路径
    "memory_multimodal": {"ondra-multimodal-memory"},
    "memory_pin": {"ondra-memory-audit"},
    "memory_pool": {"ondra-memory-pool"},
    "memory_pool_hint": {"ondra-memory-pool"},
    "memory_promise": {"ondra-memory-prospective"},
    "memory_raw": {"ondra-memory-core"},
    "memory_clue": {"ondra-memory-core"},
    "memory_progress": {"ondra-memory-core"},
    "memory_recall_trace": {"ondra-memory-humanlike"},
    "memory_revision": {"ondra-memory-core"},
    "memory_review": {"ondra-memory-decay"},
    "memory_tombstone": {"ondra-memory-core"},
    "persona_interaction": {"ondra-persona-evolve"},
    "persona_trait": {"ondra-persona-evolve"},
    "persona_trait_delta": {"ondra-persona-evolve"},
    "relationship": {"ondra-relationship"},
    "vector_doc": {"ondra-memory-vector"},
    "working_todo": {"ondra-memory-prospective"},
}

# SQL 写入语句里抓表名。都只认「表名是字面量」的形式；拼出来的表名抓不到，
# 那种写法本身就不该出现在这套代码里（无法静态审计）。
TS_TABLE = re.compile(
    r"""\b(?:ensureTable\s*\(\s*\{[^}]*?\bname\s*:\s*['"]([a-z0-9_]+)['"]"""
    r"""|(?:insert|upsert|update|delete)\s*\(\s*['"]([a-z0-9_]+)['"])""",
    re.IGNORECASE,
)
# 表名常常是常量（`const TABLE = 'memory_fact'`），写入点是 `insert(TABLE, …)`。
# 只认字面量会漏掉绝大部分真实写入点——第一版就是这样只扫到 3 张表。
CONST_TABLE = re.compile(r"""\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*['"]([a-z][a-z0-9_]{3,})['"]""")
CALL_TABLE = re.compile(r"""\b(?:insert|upsert|update|delete|ensureTable)\s*\(\s*(?:'([a-z][a-z0-9_]*)'|([A-Za-z_$][\w$]*))""")
DART_TABLE = re.compile(
    r"""(?:insert\s*\(\s*['"]([a-z0-9_]+)['"]"""
    r"""|(?:insert\s+into|delete\s+from)\s+['"]?([a-z0-9_]+)['"]?)""",
    re.IGNORECASE,
)
TS_FILE_WRITE = re.compile(r"\b(writeFile|writeFileSync|rename|exec)\s*\(")
DART_FILE_WRITE = re.compile(r"\b(writeAsString|writeAsStringSync|deleteSync)\s*\(")


def owner_of(path: Path) -> str | None:
    """最近的、含 plugin.json 的祖先目录名。"""
    for parent in path.parents:
        if (parent / "plugin.json").is_file():
            return parent.name
        # `plugin-profile/node_modules/@ondra/<pkg>/lib/*.js`：这一侧没有 plugin.json，
        # 归属就是包名去掉 `cordis-plugin-` 前缀。第一版漏了这条，
        # 于是 plugin-profile 里的写入点全部被静默丢弃（只扫到 3 张表）。
        if parent.parent.name == "@ondra" and parent.parent.parent.name == "node_modules":
            return parent.name.replace("cordis-plugin-", "", 1)
        if parent == ROOT:
            break
    # 不在插件目录里：退到 lib/ 下的一级模块名（app / data / design …）
    try:
        rel = path.relative_to(ROOT / "lib")
    except ValueError:
        return None
    return rel.parts[0] if len(rel.parts) > 1 else None


def iter_ts() -> list[Path]:
    files: list[Path] = []
    files.extend(CORE.rglob("src/*.ts"))
    profile = ROOT / "plugin-profile" / "node_modules" / "@ondra"
    if profile.is_dir():
        for pkg in sorted(profile.glob("cordis-plugin-ondra-*")):
            files.extend(sorted((pkg / "lib").glob("*.js")) if (pkg / "lib").is_dir() else [])
    return files


def collect() -> tuple[dict[str, set[str]], dict[str, list[str]], dict[str, list[str]]]:
    """返回 (表名 → 写入者集合, 文件写入 → 归属列表, 表名 → 命中位置)。

    两遍扫描：先按**包**聚合常量（`const TABLE = 'memory_fact'` 常写在 `types.js`，
    写入点在 `repository.js`），再解析写入点。只按文件聚合会漏掉最大的一张表。
    """
    tables: dict[str, set[str]] = {}
    file_writes: dict[str, list[str]] = {}
    hits: dict[str, list[str]] = {}

    def note(table: str, owner: str | None, where: str = "") -> None:
        if owner is None:
            return
        tables.setdefault(table, set()).add(owner)
        if where:
            hits.setdefault(table, []).append(where)

    ts_files = iter_ts()
    # 第一遍：包级常量表
    owner_consts: dict[str, dict[str, str]] = {}
    for path in ts_files:
        owner = owner_of(path)
        if owner is None:
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        bucket = owner_consts.setdefault(owner, {})
        for name, value in CONST_TABLE.findall(text):
            bucket.setdefault(name, value)

    # 第二遍：写入点
    for path in ts_files:
        text = path.read_text(encoding="utf-8", errors="replace")
        owner = owner_of(path)
        if owner is None:
            continue
        consts = owner_consts.get(owner, {})
        for match in TS_TABLE.finditer(text):
            name = match.group(1) or match.group(2)
            if name:
                note(name.lower(), owner, f"{path.relative_to(ROOT)}:{text[:match.start()].count(chr(10)) + 1}")
        for number, line in enumerate(text.splitlines(), start=1):
            stripped = line.strip()
            if stripped.startswith(("//", "*", "/*", "#")):
                continue
            if not re.search(r"\b(insert|upsert|update|delete|ensureTable)\s*\(", stripped):
                continue
            where = f"{path.relative_to(ROOT)}:{number}"
            for literal, variable in CALL_TABLE.findall(stripped):
                if literal:
                    note(literal.lower(), owner, where)
                elif variable in consts:
                    note(consts[variable].lower(), owner, where)
        for match in TS_FILE_WRITE.finditer(text):
            file_writes.setdefault(f"ts:{match.group(1)}", []).append(f"{path.relative_to(ROOT)}:{owner}")

    # Dart：同一套两遍思路（常量通常就在同文件，但按 owner 聚合不亏）
    dart_files = sorted((ROOT / "lib").rglob("*.dart"))
    dart_consts: dict[str, dict[str, str]] = {}
    for path in dart_files:
        owner = owner_of(path)
        if owner is None:
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        bucket = dart_consts.setdefault(owner, {})
        for name, value in CONST_TABLE.findall(text):
            bucket.setdefault(name, value)
    for path in dart_files:
        text = path.read_text(encoding="utf-8", errors="replace")
        owner = owner_of(path)
        if owner is None:
            continue
        consts = dart_consts.get(owner, {})
        for match in DART_TABLE.finditer(text):
            name = match.group(1) or match.group(2)
            if name and name.lower() not in {"table", "set", "values", "where"}:
                note(name.lower(), owner, f"{path.relative_to(ROOT)}:{text[:match.start()].count(chr(10)) + 1}")
        for number, line in enumerate(text.splitlines(), start=1):
            stripped = line.strip()
            if stripped.startswith("//"):
                continue
            if not re.search(r"\b(insert|update|delete|rawInsert|rawUpdate|execute)\s*\(", stripped):
                continue
            where = f"{path.relative_to(ROOT)}:{number}"
            for match in DART_TABLE.finditer(stripped):
                name = match.group(1) or match.group(2)
                if name and name.lower() not in {"table", "set", "values", "where"}:
                    note(name.lower(), owner, where)
            for variable in re.findall(r"\b(?:insert|delete)\s*\(\s*([A-Za-z_$][\w$]*)", stripped):
                if variable in consts:
                    note(consts[variable].lower(), owner, where)
        for match in DART_FILE_WRITE.finditer(text):
            file_writes.setdefault(f"dart:{match.group(1)}", []).append(f"{path.relative_to(ROOT)}:{owner}")
    return tables, file_writes, hits


def main(argv: list[str]) -> int:
    report_only = "--report" in argv
    tables, file_writes, hits = collect()

    conflicts: list[str] = []
    unknown: list[str] = []
    for table, owners in sorted(tables.items()):
        allowed = TABLE_OWNERS.get(table)
        if allowed is None:
            unknown.append(f"{table} ← {', '.join(sorted(owners))}")
            continue
        extra = owners - allowed
        if extra:
            conflicts.append(
                f"FAIL {table} 越权写：{', '.join(sorted(extra))}（只允许 {', '.join(sorted(allowed))}）"
            )

    if report_only:
        print(f"发现表 {len(tables)} 张，文件写入点 {sum(len(v) for v in file_writes.values())} 处")
        print("\n表 → 写入者：")
        for table, owners in sorted(tables.items()):
            mark = "" if table in TABLE_OWNERS else "   ← 未登记"
            first = hits.get(table, [""])[0]
            print(f"  {table:28s} {', '.join(sorted(owners)):28s} {first}{mark}")
        multi = {t: o for t, o in tables.items() if len(o) > 1}
        if multi:
            print("\n多写入者（可能违 R-ON-03）：")
            for table, owners in sorted(multi.items()):
                print(f"  {table} ← {', '.join(sorted(owners))}")
        return 0

    problems = conflicts + [f"FAIL {line} 表未登记（新表请先登记进 TABLE_OWNERS）" for line in unknown]
    if problems:
        for line in problems:
            print(line)
        return 1
    print(f"OK {len(tables)} tables")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))