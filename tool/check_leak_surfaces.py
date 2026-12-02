#!/usr/bin/env python3
"""十二个泄漏面里的四个「完全绕过投影」出口：机器门（手册 §6.7.3，判据 13）。

手册给这四项的处置是「要么有门、要么书面接受」。本仓的实现里**根本没有这些出口**
（下面每条都是 grep 实测 0），所以这里装的是**禁止引入**的门，而不是替人签字。

判定标准照抄手册：它会不会把「别的窗口的内容」送进当前窗口；绕不绕过投影看它有没有走 recall()。

| # | 出口 | 本仓实测 | 门 |
|---|---|---|---|
| C1 | 人物小档案常驻 `contextFor → profileOf` | 无跨窗聚合（仓库里的 `profileOf` 是风格画像/权重画像，不是按账号聚合记忆） | 禁止 `contextFor` 与 `profileOf` 在同一表达式里出现 |
| C4 | 群原始对话回灌 `groupBackdrop` | 0 命中 | 标识符禁止出现 |
| C5 | 记忆减肥常驻块 `memory-diet` | 0 命中 | 插件名禁止出现 |
| C11 | 称呼表 `aliasesFor → recallBlock` | 0 命中 | 标识符禁止出现 |

外加手册标为「P0 必须门掉」的 `about` 硬加分：现网 `about=主人` 26 条会把相关记忆变成常驻。
`aboutHit`/`+0.8` 加分在本仓 0 命中，同样禁止引入。

**本脚本退出码是真实的**：命中就 exit 1。不像 `check_write_owners.py` 那样只打印 FAIL 却 exit 0。
"""
from __future__ import annotations

import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SCAN = [ROOT / 'lib' / 'plugins', ROOT / 'plugin-profile' / 'node_modules' / '@ondra']

# (编号, 名称, 正则, 说明)
RULES = [
    ('C1', '人物小档案常驻',
     re.compile(r'contextFor\s*\(?[^;\n]{0,80}?profileOf|profileOf\s*\(?[^;\n]{0,80}?contextFor'),
     '禁止把 contextFor 的结果交给 profileOf 做跨窗聚合'),
    ('C4', '群原始对话回灌', re.compile(r'\bgroupBackdrop\b'), '禁止群原文回灌私聊'),
    ('C5', '记忆减肥常驻块', re.compile(r'\bmemory-diet\b'), '禁止缓存事实快照每轮常驻'),
    ('C11', '称呼表跨窗注入', re.compile(r'\baliasesFor\b'), '禁止只按 userId 存称呼并跨窗注入'),
    ('P0', 'about 硬加分', re.compile(r'\baboutHit\b'), '禁止 about=主人 的 +0.8 硬加分'),
]


def main() -> int:
    files = []
    for base in SCAN:
        if base.is_dir():
            files.extend(p for p in base.rglob('*') if p.suffix in {'.js', '.ts', '.mjs'})
    blobs = []
    for p in files:
        try:
            blobs.append((p, p.read_text(encoding='utf-8')))
        except (UnicodeDecodeError, OSError):
            continue
    bad = []
    for code, name, pattern, why in RULES:
        hits = []
        for p, text in blobs:
            for i, line in enumerate(text.split('\n'), 1):
                if pattern.search(line):
                    hits.append(f'{p.relative_to(ROOT)}:{i}: {line.strip()}')
        if hits:
            bad.append((code, name, why, hits))
    if bad:
        for code, name, why, hits in bad:
            print(f'FAIL {code} {name}：{why}')
            for h in hits[:5]:
                print('    ' + h)
        print(f'泄漏面门禁：{len(bad)} 项命中')
        return 1
    print(f'OK {len(RULES)} leak surfaces closed（C1/C4/C5/C11 + about 硬加分）')
    print(f'扫描 {len(blobs)} 个 JS/TS 文件')
    return 0


if __name__ == '__main__':
    sys.exit(main())
