#!/usr/bin/env python3
"""MiSans 随包字体门禁（手册 §23）。

把 §23.9 里能机器判的条目固化成门禁，防止「装上了没用上」和「偷偷又子集化」两类回退：

1. 四件齐全、无第二份副本（§23.9-1）
2. 字节数 / sha256 与 FONT-SOURCE.txt 一字不差（§23.9-2）
3. 没被子集化、可变轴还在、name 表 ID 0 版权行在（§23.9-3）
4. 没有运行时加载 / 外部字体服务（§23.9-4）
5. 19 处改动点（pubspec / tokens / 无 font_face / 无 subset_font / 文档口径）不回退

第 5、6 条（`flutter build` 产物唯一、断网肉眼验字重）是人工项，不在本门禁。
"""
from __future__ import annotations

import hashlib
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FONTS = ROOT / 'assets' / 'fonts'
TTF = FONTS / 'MiSansVF.ttf'
FONT_SOURCE = FONTS / 'FONT-SOURCE.txt'
LICENSE = FONTS / 'LICENSE-MiSans.txt'

fails: list[str] = []
oks: list[str] = []


def ok(msg: str) -> None:
    oks.append(msg)


def bad(msg: str) -> None:
    fails.append(msg)


def read(p: Path) -> str:
    return p.read_text(encoding='utf-8')


def parse_font_source() -> dict[str, str]:
    d: dict[str, str] = {}
    for line in read(FONT_SOURCE).splitlines():
        if '：' in line:
            k, _, v = line.partition('：')
            d[k.strip()] = v.strip()
        elif ':' in line:
            k, _, v = line.partition(':')
            d[k.strip()] = v.strip()
    return d


# ---------- 1) 四件齐全、无第二份副本 ----------
want = {'MiSansVF.ttf', 'LICENSE-MiSans.txt', 'FONT-SOURCE.txt', 'README.md'}
if not FONTS.is_dir():
    bad('assets/fonts 目录不存在')
else:
    have = {p.name for p in FONTS.iterdir()}
    if have != want:
        bad(f'assets/fonts 内容应恰为 {sorted(want)}，实为 {sorted(have)}')
    else:
        ok('assets/fonts 恰好四件、无 .gitkeep')

# 无第二份 ttf（排除 build/runtime/.git）
second = []
for p in ROOT.rglob('*.ttf'):
    rel = p.relative_to(ROOT).as_posix()
    if rel.startswith('assets/fonts/'):
        continue
    if rel.startswith(('build/', 'runtime/')) or '/.git/' in rel or rel.startswith('.git/'):
        continue
    second.append(rel)
if second:
    bad(f'assets/fonts 之外还有 ttf（第二份副本）：{second[:5]}')
else:
    ok('assets/fonts 之外无 ttf 副本')

# ---------- 2) 字节数 / sha256 ----------
if not TTF.exists():
    bad('MiSansVF.ttf 不存在')
    data = b''
else:
    data = TTF.read_bytes()
    actual_bytes = len(data)
    actual_sha = hashlib.sha256(data).hexdigest()
    fs = parse_font_source() if FONT_SOURCE.exists() else {}
    if str(actual_bytes) != fs.get('字节数'):
        bad(f"字节数不符：实际 {actual_bytes}，FONT-SOURCE {fs.get('字节数')}")
    else:
        ok(f'字节数一致 {actual_bytes}')
    if actual_sha != fs.get('sha256'):
        bad(f"sha256 不符：实际 {actual_sha}，FONT-SOURCE {fs.get('sha256')}")
    else:
        ok('sha256 一致')

# FONT-SOURCE 六字段齐全、无占位符
if not FONT_SOURCE.exists():
    bad('FONT-SOURCE.txt 不存在')
else:
    fs = parse_font_source()
    required = ['来源', '下载日期', '版本', '字节数', 'sha256', '改动', '字形数', '版权']
    missing = [k for k in required if not fs.get(k)]
    if missing:
        bad(f'FONT-SOURCE 缺字段：{missing}')
    else:
        ok('FONT-SOURCE 八字段齐全')
    src = read(FONT_SOURCE)
    if '待补' in src or '<' in src and '>' in src:
        bad('FONT-SOURCE 仍含占位符（待补 / <...>）')
    else:
        ok('FONT-SOURCE 无占位符')

# ---------- 3) 未子集化 / 可变轴 / name ID0 ----------
if data:
    try:
        from fontTools.ttLib import TTFont

        f = TTFont(str(TTF))
        glyphs = len(f.getGlyphOrder())
        fs = parse_font_source()
        want_g = int(re.sub(r'[^0-9]', '', fs.get('字形数', '0')) or 0)
        if want_g and glyphs != want_g:
            bad(f'字形数与 FONT-SOURCE 不符：字体 {glyphs}，记录 {want_g}')
        if glyphs < 20000:
            bad(f'字形数 {glyphs} < 20000，疑似被（重新）子集化')
        else:
            ok(f'字形数 {glyphs}（未子集化）')
        axes = []
        if 'fvar' in f:
            axes = [(a.axisTag, a.minValue, a.maxValue) for a in f['fvar'].axes]
        wght = [a for a in axes if a[0] == 'wght']
        if not wght:
            bad('缺 fvar wght 轴')
        else:
            _, lo, hi = wght[0]
            if lo <= 330 and hi >= 380:
                ok(f'wght 轴 {lo}–{hi} 覆盖 330/380')
            else:
                bad(f'wght 轴 {lo}–{hi} 未覆盖 330 与 380')
        copyright0 = f['name'].getDebugName(0) or ''
        if not copyright0 or 'Xiaomi' not in copyright0:
            bad(f'name 表 ID0 版权行异常：{copyright0!r}')
        elif copyright0.strip() != read(FONT_SOURCE) and copyright0.strip() not in read(FONT_SOURCE):
            bad(f'name ID0「{copyright0}」未原样写入 FONT-SOURCE')
        else:
            ok('name 表 ID0 版权行在，且与 FONT-SOURCE 一致')
    except Exception as e:  # noqa: BLE001
        bad(f'fontTools 校验失败：{e}')

# ---------- 4) 无运行时加载 / 外部字体服务 ----------
ng = []
for base in ('lib', 'web'):
    d = ROOT / base
    if not d.exists():
        continue
    for p in d.rglob('*'):
        if p.suffix not in ('.dart', '.js', '.ts', '.css', '.html'):
            continue
        try:
            t = p.read_text(encoding='utf-8', errors='ignore')
        except Exception:  # noqa: BLE001
            continue
        for pat in ('OndraFont.load', 'class OndraFont', 'FontLoader',
                    'fonts.googleapis', 'fonts.gstatic', '@font-face'):
            if pat in t:
                ng.append(f'{p.relative_to(ROOT).as_posix()}:{pat}')
if ng:
    bad(f'仍有运行时加载 / 外部字体服务：{ng[:5]}')
else:
    ok('无 OndraFont 加载器 / 无外部字体服务')

# ---------- 5) 19 处改动点不回退 ----------
gi = read(ROOT / '.gitignore')
if 'assets/fonts' in gi:
    bad('.gitignore 仍提 assets/fonts（字体仍被排除）')
else:
    ok('.gitignore 不再排除字体')

pubtext = read(ROOT / 'pubspec.yaml')
if re.search(r'^\s*-\s*assets/fonts/?\s*$', pubtext, re.M):
    bad('pubspec assets: 仍声明 - assets/fonts/ 目录（会重复登记 20MB）')
else:
    ok('pubspec 不再声明 assets/fonts/ 目录')
for tf in ('assets/fonts/LICENSE-MiSans.txt', 'assets/fonts/FONT-SOURCE.txt', 'assets/fonts/README.md'):
    if f'- {tf}' not in pubtext:
        bad(f'pubspec assets 缺 {tf}')
if not re.search(r'^\s*fonts:\s*$', pubtext, re.M):
    bad('pubspec 缺 fonts: 段')
elif '- family: MiSans' not in pubtext or '- asset: assets/fonts/MiSansVF.ttf' not in pubtext:
    bad('pubspec fonts 段家族名或资产路径不符')
else:
    ok('pubspec fonts: MiSans -> MiSansVF.ttf')

for gone in ('lib/design/font_face.dart', 'tool/subset_font.sh'):
    if (ROOT / gone).exists():
        bad(f'{gone} 应已删除')
    else:
        ok(f'{gone} 已删除')

tokens = read(ROOT / 'lib' / 'design' / 'tokens.dart')
if "const String ondraFontAsset = 'assets/fonts/MiSansVF.ttf';" not in tokens:
    bad('tokens.dart 缺 ondraFontAsset 常量或路径不符')
elif "_ => 'MiSans'," not in tokens:
    bad("tokens.dart ondraFontFamily 默认档不是 'MiSans'")
else:
    ok("tokens.dart ondraFontAsset + 默认 'MiSans'")

# 文档口径
notice = read(ROOT / 'THIRD-PARTY.md')
if '随仓库分发' not in notice or 'subset_font' in notice:
    bad('THIRD-PARTY.md 第四节未切到「随仓库分发」口径')
else:
    ok('THIRD-PARTY.md 第四节口径正确')
lic = read(ROOT / 'LICENSE')
if '字体随仓库分发' not in lic or 'subset_font' in lic:
    bad('LICENSE §2.1 未切到随仓库分发')
else:
    ok('LICENSE §2.1 口径正确')
for rp, badword in (('README.md', '字体不入库'), ('README_EN.md', 'Font not committed')):
    if badword in read(ROOT / rp) or 'subset_font' in read(ROOT / rp):
        bad(f'{rp} 仍有旧口径')
    else:
        ok(f'{rp} 口径正确')
dn = read(ROOT / 'docs' / 'design-notes.md')
if '字体随仓库分发' not in dn or 'subset_font' in dn:
    bad('docs/design-notes.md 仍有旧口径')
else:
    ok('docs/design-notes.md 口径正确')

# 测试文件
tt = read(ROOT / 'test' / 'font_fallback_test.dart')
if 'ondraFontAsset' not in tt or tt.count('test(') != 3:
    bad('test/font_fallback_test.dart 未按 §23.6 改为 3 例 / 未引 ondraFontAsset')
elif 'OndraFont' in tt:
    bad('test/font_fallback_test.dart 仍引 OndraFont')
else:
    ok('test/font_fallback_test.dart 3 例、引 ondraFontAsset')

# 许可文本
if not LICENSE.exists():
    bad('LICENSE-MiSans.txt 不存在')
else:
    lt = read(LICENSE)
    if 'MiSans' not in lt or 'Xiaomi' not in lt or len(lt) < 5000:
        bad('LICENSE-MiSans.txt 内容不完整（缺 MiSans/Xiaomi 或过短）')
    else:
        ok('LICENSE-MiSans.txt 完整')

# ---------- 汇总 ----------
for m in oks:
    print(f'  ok  {m}')
for m in fails:
    print(f'  !!  {m}')
if fails:
    print(f'\nFAIL {len(fails)} 项（手册 §23.9）')
    sys.exit(1)
print(f'\nPASS {len(oks)} 项（手册 §23.9）')
