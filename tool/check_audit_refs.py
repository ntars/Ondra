#!/usr/bin/env python3
"""门禁：审计文档里的 `文件:行号` 引用必须还在那个位置（手册 §0.5「证据可复算」）。

为什么需要它：`docs/audits/2026-12-02-p3-06.md` 里记的是
`transfer_engine_io.dart:1203 / 1243 / 1285`，2026-12-02 复核实测是
`1203 / 1248 / 1290`——后两处偏了 5 行。文件被改过，文档没跟着走。
**证据一旦漂移，整张卡的结论就变成「我说过」而不是「它在那儿」。**

判据（只查能唯一定位的引用）：
- 引用里必须含至少一级真实目录（`tool/`、`lib/`、`plugin-profile/`…），
  `.../lib/service.js:305` 这种省略写法**跳过**（无法唯一确定是哪个插件）；
- 文件必须存在；
- 行号必须 ≤ 该文件行数；
- 该行必须**非空**（空行当证据，几乎一定是行号漂了）。

行内容是否匹配引用时的语境，机器判断不了，不假装能判断。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
AUDITS = ROOT / 'docs' / 'audits'

# `路径:行号`，路径里允许字母数字 _ . / -
REF_RE = re.compile(r'(?<![\w./-])((?:[\w.-]+/)+[\w.-]+\.(?:js|dart|py|mjs|sql|ts|yml|yaml|json)):(\d+)')

# 引用里必须出现的顶层目录，用来筛掉 `.../lib/service.js` 这类省略写法。
ROOT_HINTS = ('tool/', 'lib/', 'plugin-profile/', '.github/', 'docs/', 'test/', 'runtime/')

# 指向**仓库外**的引用（DSH / cordis 源码），本仓无法验证行号。
# 登记要带原因，否则门禁要么误报、要么被放宽到没有意义。
KNOWN_EXTERNAL: dict[str, str] = {
    'lib/agent-stream.js': 'DSH cordis 的 lib/agent-stream.js（不在本仓；本仓 lib/ 下无此文件）',
    'deepseek-ai/cordis/': 'DSH 依赖的 cordis 包路径（不在本仓 node_modules 的 @ondra 下）',
}

# 省略写法过多导致无法唯一定位的引用，记 WARN 不记 FAIL：
# `.../lib/service.js:305` 这种，`lib/service.js` 在十几个插件里都有，机器分不出是哪个。
# 但它们**同样可能漂**，所以不静默——打出来让人看见。
AMBIGUOUS_IS_WARN = True


def resolve(ref: str) -> Path | None:
    """把引用路径解析成真实文件；找不到就返回 None。

    只认**以仓库顶层目录开头**的完整引用。`.../memory-core/lib/repository.js`
    这种省略写法一律跳过——第一版按 `ref.find("lib/")` 定位，把
    `.../memory-core/lib/repository.js` 解析成 `<repo>/lib/repository.js`，
    于是 21 处引用全报「文件找不到」。**这是判据错，不是文档错。**
    """
    if ref.startswith(ROOT_HINTS):
        path = ROOT / ref
        return path if path.is_file() else None
    # 省略写法：`.../memory-core/lib/repository.js`、`cordis-plugin-ondra-x/lib/y.js`。
    # 取引用里**最长的一段可命中后缀**去全局匹配，要求唯一命中才用——
    # 命中多个说明这个写法有歧义，宁可跳过也不猜。
    parts = ref.split('/')
    for start in range(len(parts)):
        suffix = '/'.join(parts[start:])
        if '/' not in suffix:
            break
        # 首段允许是某个长名字的尾巴：`memory-core/lib/repository.js` 要能命中
        # `cordis-plugin-ondra-memory-core/lib/repository.js`。
        hits = [p for p in ROOT.glob(f'**/*{suffix}') if p.is_file()]
        if len(hits) == 1:
            return hits[0]
        if len(hits) > 1:
            # 同一个文件常有**两份运行时副本**（仓库内 `plugin-profile/...` 与用户目录
            # `~/.ondra/dsh/profiles/...`）。引用指的是规范源，优先取仓库内那份；
            # 仍不唯一才放弃——宁可跳过，也不猜一个可能错的位置去验行号。
            in_repo = [h for h in hits if 'plugin-profile/node_modules' in h.as_posix()]
            if len(in_repo) == 1:
                return in_repo[0]
            return None
    return None


def scan() -> tuple[int, int, list[str]]:
    refs = 0
    checked = 0
    problems: list[str] = []
    for doc in sorted(AUDITS.glob('*.md')):
        text = doc.read_text(encoding='utf-8', errors='replace')
        for match in REF_RE.finditer(text):
            ref, line_str = match.group(1), match.group(2)
            refs += 1
            if any(ref.startswith(ext) for ext in KNOWN_EXTERNAL):
                continue  # 仓库外引用，跳
            path = resolve(ref)
            if path is None:
                tag = 'WARN' if (AMBIGUOUS_IS_WARN and ref.startswith('.../')) else 'FAIL'
                problems.append(f'{tag} {doc.name} 引用 {ref}:{line_str} —— 定位不到（省略写法有歧义）' if tag == 'WARN' else f'FAIL {doc.name} 引用 {ref}:{line_str} —— 文件找不到')
                continue
            checked += 1
            line_no = int(line_str)
            body = path.read_text(encoding='utf-8', errors='replace').splitlines()
            if line_no < 1 or line_no > len(body):
                problems.append(
                    f'FAIL {doc.name} 引用 {ref}:{line_no} —— 文件只有 {len(body)} 行'
                )
                continue
            if body[line_no - 1].strip() == '':
                problems.append(
                    f'FAIL {doc.name} 引用 {ref}:{line_no} —— 该行是空行，行号已漂'
                )
    return refs, checked, problems


def main() -> int:
    refs, checked, problems = scan()
    problems = list(dict.fromkeys(problems))
    for line in problems:
        print(line)
    # 顺序要紧：先报具体失效，再查判据是否整体失效。
    # 反过来写时（先查 `checked == 0`），一处都没定位成功会把逐条 FAIL 全吞掉，
    # 输出只剩一句「判据失效」——**把抓到的问题藏在元问题后面**。
    fails = [p for p in problems if p.startswith('FAIL')]
    warns = [p for p in problems if p.startswith('WARN')]
    if fails:
        print(f'FAIL 引用门禁：{len(fails)} 处失效（共 {refs} 处引用，{checked} 处可定位）')
        return 1
    if refs > 0 and checked == 0:
        print(f'FAIL 引用门禁：解析出 {refs} 处引用但一处都没能定位——判据失效，不是通过')
        return 1
    extra = f'，{len(warns)} 处省略写法有歧义（WARN）' if warns else ''
    print(f'OK 文档引用：{refs} 处引用，{checked} 处可唯一定位且行号有效{extra}')
    return 0


if __name__ == '__main__':
    sys.exit(main())