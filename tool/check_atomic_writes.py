#!/usr/bin/env python3
"""门禁：JSON 状态写入必须「临时文件 + rename」原子替换（手册 §6.3.8 硬规则 6）。

非原子写入的后果是**半截文件**：进程在 `writeFileSync` 中途被杀（断电、OOM、用户强退），
落盘的是一个被截断的 JSON。下次启动 `JSON.parse` 直接抛错——而这条状态文件里存的是
记忆、约定、关系、账本，抛错就等于「她的过去读不出来了」。

检查办法：同一个文件里，每处 `writeFileSync(a, ...)` 的第一个实参必须是局部临时变量，
并且该文件里必须存在 `renameSync(<同一变量>, ...)`。直接写目标路径一律 FAIL。

例外：`appendFileSync`（追加写，半截只丢最后一行，不会毁掉整个文件）不在本门禁范围。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

PLUGINS = Path(__file__).resolve().parent.parent / 'plugin-profile' / 'node_modules' / '@ondra'

# The path-layout placeholder has no partial state. Match only its exclusive
# empty creation, not every write in the module.
EMPTY_PLACEHOLDER_FILE = 'cordis-plugin-ondra-path-layout/lib/index.js'
EMPTY_PLACEHOLDER = re.compile(
    r"writeFileSync\(\s*target,\s*'',\s*\{\s*"
    r"mode:\s*config\.tightenPermissions\s*\?\s*FILE_MODE\s*:\s*undefined,\s*"
    r"flag:\s*'wx',?\s*\}\s*\)"
)

WRITE_RE = re.compile(r'\bwriteFileSync\(\s*([A-Za-z_$][\w$]*)\s*,')
RENAME_RE = re.compile(r'\brenameSync\(\s*([A-Za-z_$][\w$]*)\s*,')
TMP_NAME_RE = re.compile(r'tmp|temp|staging|buf|\.part|partial', re.IGNORECASE)


def scan() -> tuple[int, int, list[str]]:
    files = 0
    writes = 0
    problems: list[str] = []
    for path in sorted(PLUGINS.rglob('*.js')):
        parts = path.relative_to(PLUGINS).parts
        if 'node_modules' in parts:
            continue
        text = path.read_text(encoding='utf-8', errors='replace')
        if 'writeFileSync' not in text:
            continue
        files += 1
        rel = path.relative_to(PLUGINS).as_posix()
        renamed = set(RENAME_RE.findall(text))
        for match in WRITE_RE.finditer(text):
            writes += 1
            var = match.group(1)
            line = text.count('\n', 0, match.start()) + 1
            if rel == EMPTY_PLACEHOLDER_FILE and EMPTY_PLACEHOLDER.match(text, match.start()):
                continue
            if var not in renamed:
                problems.append(
                    f'FAIL {rel}:{line} writeFileSync({var}) 之后没有 renameSync({var}, ...)'
                    f'——不是原子替换，中断会留下半截 JSON'
                )
            elif not TMP_NAME_RE.search(var):
                problems.append(
                    f'WARN {rel}:{line} 临时变量名「{var}」看不出是临时文件'
                    f'（建议 tmp/temp/staging），有 rename 但可读性差'
                )
    return files, writes, problems


def main() -> int:
    files, writes, problems = scan()
    fails = [p for p in problems if p.startswith('FAIL')]
    warns = [p for p in problems if p.startswith('WARN')]
    for line in problems:
        print(line)
    if fails:
        print(f'FAIL 原子写入门禁：{len(fails)} 处直接写目标路径（共扫 {files} 个文件 / {writes} 处写入）')
        return 1
    extra = f'，{len(warns)} 处变量名可疑' if warns else ''
    print(f'OK 原子写入：扫 {files} 个文件 / {writes} 处写入，全部走「临时文件 + rename」{extra}')
    return 0


if __name__ == '__main__':
    sys.exit(main())