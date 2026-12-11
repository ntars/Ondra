#!/usr/bin/env python3
"""秘密与手机号扫描（检查单 4 / 附录「秘密扫描」）。

只在**代码与配置**里找疑似真值：`lib/`、`plugin-profile/`、`tool/`、`.github/`。
不扫 `docs/`（手册里有大量说明用的示例串，扫进去全是噪声）。
占位符一律不算命中：`{{TOKEN_x}}`、`[TOKEN]`、`<key>`、`YOUR_*`、`example*`、
`test*`、连续相同字符（`sk-aaaaaaaa...`）。

命中即 exit 1 并逐行打印 `文件:行号: 类别`；不打印命中的真实值本身。
"""
from __future__ import annotations

import hashlib
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SCAN = ['lib', 'plugin-profile', 'tool', '.github']
EXTS = {'.dart', '.js', '.ts', '.mjs', '.cjs', '.py', '.sh', '.json', '.yml', '.yaml', '.md'}

PATTERNS = [
    ('openai-key', re.compile(r'\bsk-[A-Za-z0-9_-]{20,}\b')),
    ('aws-key', re.compile(r'\bAKIA[0-9A-Z]{16}\b')),
    ('github-token', re.compile(r'\bgh[pousr]_[A-Za-z0-9]{30,}\b')),
    ('cn-mobile', re.compile(r'(?<!\d)1[3-9]\d{9}(?!\d)')),
]
PLACEHOLDER = re.compile(
    r'\{\{|\[[A-Z_]+\]|<[a-zA-Z_]+>|YOUR_|your_|example|Example|EXAMPLE|'
    r'test|Test|TEST|dummy|placeholder|xxxx|000000|111111|1234567890|'
    r'SECRET_h|TOKEN_|PASSWORD_|API_KEY_',
)


# The upstream lunar almanac encodes dates as packed hexadecimal tables.
# Only its exact normalized release source may bypass the phone-number check.
LUNAR_SOURCE = ROOT / "plugin-profile/node_modules/@ondra/cordis-plugin-ondra-live/lib/vendor/lunar-javascript-1.7.7/lunar.cjs"
LUNAR_SHA256 = "9750324bfe1aa63c146f8c72b1143df924466c11c8a5277d7d9225c541a18aaa"


def main() -> int:
    hits: list[str] = []
    files = 0
    for top in SCAN:
        base = ROOT / top
        if not base.exists():
            continue
        for p in base.rglob('*'):
            if not p.is_file() or p.suffix not in EXTS:
                continue
            if 'node_modules' in p.parts and top != 'plugin-profile':
                continue
            files += 1
            try:
                text = p.read_text(encoding='utf-8')
            except (UnicodeDecodeError, OSError):
                continue
            known_calendar = p == LUNAR_SOURCE and hashlib.sha256(text.encode()).hexdigest() == LUNAR_SHA256
            for n, line in enumerate(text.split('\n'), 1):
                if PLACEHOLDER.search(line):
                    continue
                for label, pattern in PATTERNS:
                    if label == 'cn-mobile' and known_calendar:
                        continue
                    if pattern.search(line):
                        hits.append(f'{p.relative_to(ROOT)}:{n}: {label}')
    if hits:
        for line in sorted(set(hits)):
            print(line)
        print(f'秘密扫描：{len(set(hits))} 处疑似真值')
        return 1
    print(f'OK 秘密与手机号扫描：{files} 个文件，0 命中')
    return 0


if __name__ == '__main__':
    sys.exit(main())
