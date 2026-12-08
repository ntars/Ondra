#!/usr/bin/env python3
"""判敏打标门禁（手册 §6.3.11 / F45）。

> 写入前判敏（不删只打标）：身份证/银行卡 → `trust_score=0.2`；手机号/详细住址 → 0.4；
> 密码 → 0.1；URL/医疗断言 → `conflict_flag=true`；第三方转述 → 0.6。
> 人工解除后回 1.0 并留痕；正则只在写入校验阶段跑一次，限定同桶活跃集。

## 手册给的分数是**具体数字**，不是"分档"

所以门禁逐条比对数字，不比对"是否敏感"。0.2 写成 0.3 是错的——下游按这个分数
决定要不要在注入里打码，分档不等于数值对。

## 三件容易做歪的事

1. **多命中取最严，不是取平均**。身份证+密码同时出现，按 0.1 算。取平均会得到 0.15，
   比密码的 0.1 还宽——整段文本最敏感的部分被摊薄了。
2. **`conflict_flag` 与 `trust_score` 是两条独立通道**。URL 命中不降低分数（信任度没变），
   只标记"这条有外部断言，可能和其他记忆冲突"。把两者合并会让 URL 记忆被当成不可信。
3. **解除要同时回两列**。只回 `trust_score` 会留下 `conflict_flag=1` 的"已解除"记录，
   下游按 flag 判断时仍然拦它——看起来解除了，实际没解除。

## 「正则只跑一次」怎么验

只能验它在**写入路径**上被调，且不在读路径上被调——读路径每轮全表跑正则会让读变慢十倍。
门禁查 `judgeSensitive` 的调用点数量与位置。
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ONDRA = ROOT / 'plugin-profile' / 'node_modules' / '@ondra'
CORE = ONDRA / 'cordis-plugin-ondra-memory-core' / 'lib'

fails: list[str] = []
oks: list[str] = []

sensitive_src = (CORE / 'sensitive.js').read_text(encoding='utf-8')
repo_src = (CORE / 'repository.js').read_text(encoding='utf-8')
schema_src = (CORE / 'schema.js').read_text(encoding='utf-8')

# ── 1. 规则表：名字与分数逐条对 ─────────────────────────────────────────
EXPECTED = {
    'id-card': 0.2,
    'bank-card': 0.2,
    'phone': 0.4,
    'address': 0.4,
    'credential': 0.1,
}
# URL / 医疗：分数不动，只打 conflict_flag
EXPECTED_FLAG_ONLY = ['url', 'medical']
EXPECTED_HEARSAY = 0.6

#
# `/[a-z]*,` 要允许正则的**标志位**：`credential` 那条写成 `/.../i,`，
# 只写 `/.*?/,`（斜杠后直接逗号）会把它整条跳过，于是报「缺规则 credential」（实测 exit=1）。
rule_entries = re.findall(
    r"\{ name: '([a-z-]+)', re: /.*?/[a-z]*, trustScore: ([\d.]+)(,\s*conflictFlag: true)?",
    sensitive_src,
)
seen = {name: float(score) for name, score, _flag in rule_entries}
flag_only = {name for name, score, flag in rule_entries if flag and float(score) >= 1.0}

for name, score in EXPECTED.items():
    if name not in seen:
        fails.append(f'FAIL 缺规则 {name}')
    elif abs(seen[name] - score) > 1e-9:
        fails.append(f'FAIL {name} 分数是 {seen[name]}，手册要求 {score}')
if all(name in seen for name in EXPECTED) and all(abs(seen[n] - s) <= 1e-9 for n, s in EXPECTED.items()):
    oks.append(f'五类判敏分数与手册逐条一致：{EXPECTED}')

for name in EXPECTED_FLAG_ONLY:
    if name in flag_only:
        oks.append(f'{name} 只打 conflict_flag、不动分数（信任度没变）')
    else:
        fails.append(f'FAIL {name} 没按「只打 conflict_flag」实现')

if 'hearsay' in seen and abs(seen['hearsay'] - EXPECTED_HEARSAY) <= 1e-9:
    oks.append(f'第三方转述 → {EXPECTED_HEARSAY}')
else:
    fails.append(f"FAIL hearsay 分数不符：{seen.get('hearsay')}")

# ── 2. 多命中取最严 ─────────────────────────────────────────────────────
if 'Math.min(trustScore, rule.trustScore)' in sensitive_src:
    oks.append('多命中取最严（Math.min），不是平均')
else:
    fails.append('FAIL 多命中没取最小值')

# ── 3. 真跑判定：分数 + flag 分开验 ─────────────────────────────────────
CASES = [
    ('身份证 110101199003071234 在这里', 0.2, False),
    ('卡号 6222021234567890123', 0.2, False),
    ('手机 13800000000 联系我', 0.4, False),
    ('我家在北京市朝阳区建国路88号', 0.4, False),
    ('密码是 abc123', 0.1, False),
    ('参考 https://example.com/page', 1.0, True),
    ('医生诊断说是胃炎', 1.0, True),
    ('听说他离婚了', 0.6, False),
    ('今天天气不错', 1.0, False),
]
# 最严优先：身份证(0.2) + 密码(0.1) 同时出现 → 0.1
CASES.append(('身份证 110101199003071234，密码是 abc123', 0.1, False))

script = f"""
const m = await import({json.dumps((CORE / 'sensitive.js').as_uri())});
const cases = {json.dumps([c[0] for c in CASES], ensure_ascii=False)};
console.log(JSON.stringify(cases.map(t => {{ const r = m.judgeSensitive(t); return {{ trustScore: r.trustScore, conflictFlag: r.conflictFlag, hits: r.hits }}; }})));
"""
result = subprocess.run(['node', '--input-type=module', '-e', script], capture_output=True, encoding='utf-8')
if result.returncode != 0:
    fails.append(f'FAIL 跑 judgeSensitive 失败：{(result.stderr or "").strip()[:200]}')
else:
    got = json.loads(result.stdout.strip().splitlines()[-1])
    for (text, want_score, want_flag), actual in zip(CASES, got):
        label = text[:24]
        if abs(actual['trustScore'] - want_score) > 1e-9:
            fails.append(f"FAIL 「{label}」分数 {actual['trustScore']}，应为 {want_score}")
        elif bool(actual['conflictFlag']) != want_flag:
            fails.append(f"FAIL 「{label}」conflict_flag={actual['conflictFlag']}，应为 {want_flag}")
    if not any('分数' in f or 'conflict_flag' in f for f in fails):
        oks.append(f'{len(CASES)} 条真实文本判定全部符合（含多命中取最严）')

# ── 4. 落库路径：trust_score / conflict_flag 都写进去 ───────────────────
if re.search(r'trust_score:\s*judged\.trustScore', repo_src) and re.search(
    r'conflict_flag:\s*judged\.conflictFlag\s*\?\s*1\s*:\s*0', repo_src,
):
    oks.append('写入时 trust_score 与 conflict_flag 都落库')
else:
    fails.append('FAIL 写入时没同时落 trust_score 与 conflict_flag')

if 'trust_score' in schema_src and 'conflict_flag' in schema_src:
    oks.append('schema 里两列都存在')
else:
    fails.append('FAIL schema 缺 trust_score 或 conflict_flag 列')

# ── 5. 正则只在写入路径跑一次 ───────────────────────────────────────────
calls = []
for path in ONDRA.rglob('lib/*.js'):
    text = path.read_text(encoding='utf-8')
    if path.name == 'sensitive.js':
        continue
    for lineno, line in enumerate(text.splitlines(), start=1):
        if 'judgeSensitive(' in line and 'export function' not in line and 'import' not in line:
            calls.append((str(path.relative_to(ROOT)), lineno))
if len(calls) == 1:
    oks.append(f'judgeSensitive 只有一处调用点：{calls[0][0]}:{calls[0][1]}（只在写入校验阶段跑一次）')
elif len(calls) == 0:
    fails.append('FAIL judgeSensitive 没有任何调用点——判敏没接上')
else:
    fails.append(f'FAIL judgeSensitive 有 {len(calls)} 处调用点（读路径也跑正则会让读变慢十倍）：{calls}')

# ── 6. 人工解除：回 1.0 并留痕 ──────────────────────────────────────────
#
# 「留痕」不能只查代码里出现 writeAudit，要真跑一遍看审计里写了什么。
if 'releaseTrust(id, reason)' not in repo_src and not re.search(r'^\s+releaseTrust\(', repo_src, re.M):
    fails.append('FAIL 没有人工解除入口（手册「人工解除后回 1.0 并留痕」无实现）')
else:
    tmpdir = tempfile.mkdtemp(prefix='sensitive-')
    audit_path = os.path.join(tmpdir, 'logs', 'audit_log.jsonl')
    probe = f"""
const m = await import({json.dumps((CORE / 'repository.js').as_uri())});
const rows = new Map();
const store = {{
  state: 'open',
  get: (t, {{ id }}) => rows.get(id),
  insert: (t, row) => rows.set(row.id, row),
  upsert: (t, row) => rows.set(row.id, row),
  update: (t, k, patch) => {{ rows.set(k.id, {{ ...rows.get(k.id), ...patch }}); }},
  count: () => rows.size, select: () => [...rows.values()],
  transaction: fn => fn(), exec() {{}}, runSql() {{}}, allSql() {{ return []; }}, getSql() {{}},
}};
const log = {{ warn() {{}}, info() {{}}, debug() {{}}, error() {{}} }};
const repo = new m.MemoryRepository(store, {{ maxTextChars: 500, maxSummaryChars: 100, defaultChannel: 'fact' }}, log, () => 1700000000000, {{ auditPath: {json.dumps(audit_path)} }});
repo.ready = true;
rows.set('m-s1', {{ id: 'm-s1', text: '密码是 abc123', trust_score: 0.1, conflict_flag: 1 }});
rows.set('m-s2', {{ id: 'm-s2', text: '普通', trust_score: 1.0, conflict_flag: 0 }});
const r1 = repo.releaseTrust('m-s1', '用户确认是示例');
const after = rows.get('m-s1');
const r2 = repo.releaseTrust('m-s1', '再解一次');
const r3 = repo.releaseTrust('m-s2', '本来就不敏感');
let threw = false;
try {{ repo.releaseTrust('m-s1', ''); }} catch (e) {{ threw = true; }}
const a = await import({json.dumps((CORE / 'audit.js').as_uri())});
const lines = a.readAudit({json.dumps(audit_path)});
console.log(JSON.stringify({{
  released: r1.released, trust: after.trust_score, conflict: after.conflict_flag,
  idempotent: r2.released === false, untouched: r3.released === false, threw,
  audits: lines.length, detail: lines[0]?.detail ?? '', action: lines[0]?.action ?? '',
  hasHashes: (lines[0]?.before_hash ?? '').length === 16 && (lines[0]?.after_hash ?? '').length === 16,
}}));
"""
    probe_result = subprocess.run(['node', '--input-type=module', '-e', probe], capture_output=True, encoding='utf-8')
    if probe_result.returncode != 0:
        fails.append(f'FAIL 跑 releaseTrust 失败：{(probe_result.stderr or "").strip()[:300]}')
    else:
        info = json.loads(probe_result.stdout.strip().splitlines()[-1])
        if info['released'] and abs(info['trust'] - 1.0) < 1e-9 and info['conflict'] == 0:
            oks.append('人工解除回 1.0，且 conflict_flag 同时回 0（两列一起，不留半解除）')
        else:
            fails.append(f"FAIL 解除后状态不对：trust={info['trust']} conflict={info['conflict']}")
        if info['audits'] == 1 and info['action'] == 'node-update' and '理由' in info['detail']:
            oks.append('解除写了恰好一条审计（node-update），detail 里带理由')
        else:
            fails.append(f"FAIL 解除留痕不对：{info['audits']} 条，detail={info['detail'][:60]}")
        if info['hasHashes']:
            oks.append('解除审计带 before_hash / after_hash')
        else:
            fails.append('FAIL 解除审计缺 before_hash 或 after_hash')
        if info['idempotent']:
            oks.append('已解封的再解一次不写第二条审计（幂等）')
        else:
            fails.append('FAIL 重复解除没做幂等')
        if info['threw']:
            oks.append('不给理由就拒（否则审计里是「解除了，因为（空）」）')
        else:
            fails.append('FAIL 无理由解除没被拒')
        if info['untouched']:
            oks.append('本来不敏感的条目不产生解除记录')
        else:
            fails.append('FAIL 对不敏感的条目也执行了解除')

for line in oks:
    print(f'OK {line}')
for line in fails:
    print(line)
if fails:
    print(f'FAIL 判敏打标：{len(fails)} 项不合规 / {len(oks)} 项通过')
    sys.exit(1)
print(f'OK 判敏打标门禁通过（{len(oks)} 项断言）')
sys.exit(0)
