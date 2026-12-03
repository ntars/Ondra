#!/usr/bin/env python3
"""F61 批准哈希比对门禁（手册 §6.10 审批闭环）。

> **验收**：批准时记录的产物哈希与施工后比对；不一致判失败，不许放行。
> - **批准后再校验产物未被改**：批准的是那时那份东西，不是「后来变成的任何东西」。

## 为什么要有这个门禁

审批闭环的破坏形态是**「悄悄恢复了某个中间态」**。如果 `verifyIntact` 失败后自动回滚，
那么「失败」变成了「悄悄恢复到某个中间态」——比直接失败更难查。

所以门禁要验证：
1. **哈希确定性** —— 同文本同哈希，可复算。
2. **未改放行** —— 产物没变就通过。
3. **改过判失败** —— 产物被改了就不放行（且**不自动回滚**）。
4. **无哈希不放行** —— 没有批准时记录的哈希，无法校验。

## 为什么每条都有「做错的自然版本」

- **哈希用 MD5** —— 短、快，但碰撞概率高。提案正文被改了，哈希可能碰巧一样——
  这比「没做校验」更危险，因为看起来通过了。
- **失败后自动回滚** —— 听起来是「保护用户」，实际上让失败变得不可见。
- **无哈希时放行** —— 「拿不到哈希就不校验」等于「没有批准就没有约束」。
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ONDRA = ROOT / 'plugin-profile' / 'node_modules' / '@ondra'
MODULE = ONDRA / 'cordis-plugin-ondra-memory-core' / 'lib' / 'evolution.js'

fails: list[str] = []
oks: list[str] = []

if not MODULE.exists():
    print(f'FAIL 找不到 {MODULE.relative_to(ROOT)}')
    sys.exit(1)

src = MODULE.read_text(encoding='utf-8')


def run_node(script: str) -> tuple[bool, str]:
    # 将 JavaScript 代码写入临时文件，避免 Node.js 对 -e 内联代码的模块格式检测问题
    import tempfile, os
    fd, path = tempfile.mkstemp(suffix='.mjs', prefix='f61-')
    try:
        os.write(fd, script.encode('utf-8'))
        os.close(fd)
        result = subprocess.run(
            ['node', path],  # .mjs 扩展名自动识别为 ESM，无需 --input-type
            capture_output=True, text=True,
        )
        return result.returncode == 0, (result.stdout or '') + (result.stderr or '')
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass


# ── 1. 源码检查：SHA-256、不短路、有 before/after ───────────────────────
if 'sha256' in src:
    oks.append('提案哈希使用 SHA-256（不是 MD5 或 CRC）')
else:
    fails.append('FAIL 提案哈希不是 SHA-256（短哈希碰撞概率高，改了可能碰巧一样）')

# 检查 approve 和 verifyIntact 都存在
if 'export function approve(' in src and 'export function verifyIntact(' in src:
    oks.append('审批闭环两个入口（approve / verifyIntact）都存在')
else:
    fails.append('FAIL 审批闭环入口缺失（approve / verifyIntact）')

# ── 2. 真跑：四个边界 + 一个反向验证 ─────────────────────────────────────
tmpdir = tempfile.mkdtemp(prefix='f61-')
# 用 Python 构建完整探针（pathToFileURL 避免 Node 26 macOS file:// 限制）
PROBE = (
    "import { pathToFileURL } from 'node:url';\n"
    + "const m = await import(pathToFileURL('" + str(MODULE) + "').href);\n"
    + 'const root = ' + json.dumps(tmpdir) + ';\n'
    + '''
// 1. 哈希确定性：同文本同哈希
const text = '# 提案\\n改什么：xxx\\n验证：yyy\\n回退：zzz';
const h1 = m.proposalHash(text);
const h2 = m.proposalHash(text);
const stable = (h1 === h2) && /^[0-9a-f]{64}$/.test(h1);  // sha256 hex 固定 64 位

// 2. 未改放行
const approval = m.approve('p1', text, 1700000000000);
const intact = m.verifyIntact(approval, text);

// 3. 改过判失败（且**不自动回滚**——这里验证的是：即使产物被改了，
//    verifyIntact 返回 ok=false，不会偷偷把产物恢复成批准时的版本）
const tampered = m.verifyIntact(approval, text + '\\n夹带一行');
const tamperedReason = tampered.reason;

// 4. 无哈希不放行
const noHash = m.verifyIntact({}, text);

// 5. 反向验证：如果 approve 不记哈希，verifyIntact 应该判失败
//    （模拟：把 approval.hash 清空）
const noHashApproval = { ...approval, hash: ''};
const noHashResult = m.verifyIntact(noHashApproval, text);

// 6. 不同文本不同哈希
const diffText = '# 提案\\n改什么：yyy';
const diffHash = m.proposalHash(diffText);
const different = (h1 !== diffHash);

console.log(JSON.stringify({ stable, h1: (h1||'').slice(0,20), h2: (h2||'').slice(0,20),
  intact: intact.ok, tamperedOk: tampered.ok, noHashResultOk: noHashResult.ok,
  different }));'''
)
ok, out = run_node(PROBE)
if not ok:
    print(f'FAIL 跑 F61 失败：{out[:300]}')
    sys.exit(1)
d = json.loads(out.strip().splitlines()[-1])

if d['stable']:
    oks.append('提案哈希确定性（同文本同哈希，可复算）')
else:
    fails.append('FAIL 提案哈希不确定（同文本不同哈希，无法复算）')

if d['intact']:
    oks.append('审批闭环：产物未改 → 放行')
else:
    fails.append(f'FAIL 审批闭环：未改却被判失败 {d}')

if not d['tamperedOk']:
    oks.append('审批闭环：产物被改 → 判失败（「批准的是那时那份东西，不是后来变成的任何东西」）')
else:
    fails.append('FAIL 审批闭环：产物被改仍放行')

# noHash: verifyIntact 返回 { ok: false, reason: '没有批准时记录的哈希，无法校验' }
# 所以 noHashResultOk 是 false（因为 ok: false）
if not d.get('noHashResultOk', True):
    oks.append('审批闭环：没有批准哈希时无法校验 → 判失败（不放行）')
else:
    fails.append('FAIL 审批闭环：无哈希仍放行')

if d['different']:
    oks.append('不同文本不同哈希（可区分）')
else:
    fails.append('FAIL 不同文本同哈希（无法区分）')

# ── 3. 反向自检：破坏了真的会红吗 ────────────────────────────────────────
SELFTEST = [
    ('哈希用 MD5', """export function proposalHash(text) {
    return require('crypto').createHash('md5').update(String(text ?? ''), 'utf8').digest('hex');
}"""),
    ('失败后自动回滚', """export function verifyIntact(approval, currentText) {
    const want = String(approval?.hash ?? '');
    if (want === '') return { ok: false, reason: '没有批准时记录的哈希，无法校验' };
    const got = proposalHash(currentText);
    if (got !== want) {
        // 自动回滚：把产物恢复成批准时的版本——这比直接失败更难查
        return { ok: true, reason: '已自动回滚到批准版本' };
    }
    return { ok: true, reason: '产物与批准时一致' };
}"""),
    ('无哈希放行', """export function verifyIntact(approval, currentText) {
    const want = String(approval?.hash ?? '');
    if (want === '') return { ok: true, reason: '没有哈希，跳过校验' };
    const got = proposalHash(currentText);
    if (got === want) return { ok: true, reason: '产物与批准时一致' };
    return { ok: false, reason: '产物被改' };
}"""),
]

backup = src
mutated_any = False
for label, replacement in SELFTEST:
    text = backup
    if 'proposalHash' in replacement:
        start = text.index('export function proposalHash(')
        end = text.index('\n}', start) + 2
        text = text[:start] + replacement + '\n' + text[end:]
    elif 'verifyIntact' in replacement:
        start = text.index('export function verifyIntact(')
        end = text.index('\n}', start) + 2
        text = text[:start] + replacement + '\n' + text[end:]
    else:
        continue

    MODULE.write_text(text, encoding='utf-8')
    probe_ok, _ = run_node(
        "import { pathToFileURL } from 'node:url';\n"
        + f"const m = await import(pathToFileURL('{MODULE}').href);\n"
        + """const text = '# 提案\\n改什么：xxx';
const approval = m.approve('p1', text, 1700000000000);
// 破坏后：verifyIntact 应该判失败，但如果被改成了「自动回滚」或「无哈希放行」，
// 那么 tamperedOk 会变成 true。
const tampered = m.verifyIntact(approval, text + '\\n夹带');
process.exit(tampered.ok ? 1 : 0);"""
    )
    if probe_ok:
        mutated_any = True
        fails.append(f'FAIL 自检「{label}」破坏了代码但门禁没变红——这条断言是假的')
    MODULE.write_text(backup, encoding='utf-8')

if not mutated_any:
    oks.append(f'{len(SELFTEST)} 项反向自检全部变红（断言不是因为恒真而通过）')

for line in oks:
    print(f'OK {line}')
for line in fails:
    print(line)
if fails:
    print(f'FAIL 批准哈希比对：{len(fails)} 项不合规 / {len(oks)} 项通过')
    sys.exit(1)
print(f'OK 批准哈希比对门禁通过（{len(oks)} 项断言）')
sys.exit(0)
