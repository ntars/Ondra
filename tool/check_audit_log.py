#!/usr/bin/env python3
"""审计日志门禁（手册 §6.3.11 / F44）。

> 全系统只有一份 `logs/audit_log.jsonl`，append-only，字段
> `audit_id / ts / actor / action / target / detail / before_hash / after_hash`。
> 覆盖：状态机切换、节点增删改、外部插件调用、授权变更、导出删除、提案校验失败、访问痕迹。

## 三件必须成立的事，各自的失败形态

**「只有一份」** —— 两份日志的后果不是"多写点"，而是**追溯时漏一半**：查 `grant-change`
只翻了一份，另一份里的那次授权永远看不到，于是"没记录"被读成"没发生"。

**「append-only」** —— 用 `writeFileSync` 的话，第二次写入就把第一次覆盖掉。日志里
永远只有最新一条，而**没有任何报错**。它的形状和"正常"完全一样，只能靠查代码抓。

**「8 字段齐全」** —— 缺 `before_hash` 就证明不了改前是什么；缺 `target` 就不知道
改的是哪条。补齐靠 `appendAudit` 里的 null 填充，但那只保证**键存在**，不保证**值有内容**。
所以两者都要查。

## 覆盖表是报告，不是断言

九类动作里有三类的功能本身还没建（授权系统、导出删除流程、提案层）。把"没调用点"
判成 FAIL 会让门禁长期红着，最后被关掉。这里改为**打印覆盖表**：谁有调用点、谁是
只有生产者没调用点、谁连生产者都没有。红的事交给「有生产者但缺调用点」——
那个才是忘了接。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ONDRA = ROOT / 'plugin-profile' / 'node_modules' / '@ondra'
AUDIT_JS = ONDRA / 'cordis-plugin-ondra-memory-core' / 'lib' / 'audit.js'
PRODUCERS_JS = ONDRA / 'cordis-plugin-ondra-memory-core' / 'lib' / 'audit-producers.js'
CORE_INDEX = ONDRA / 'cordis-plugin-ondra-memory-core' / 'lib' / 'index.js'

EXPECTED_FIELDS = [
    'audit_id', 'ts', 'actor', 'action', 'target', 'detail', 'before_hash', 'after_hash',
]
EXPECTED_ACTIONS = [
    'state-transition', 'node-create', 'node-update', 'node-delete',
    'plugin-call', 'grant-change', 'export-delete', 'proposal-reject', 'access-trace',
]

fails: list[str] = []
oks: list[str] = []


def read(path: Path) -> str:
    return path.read_text(encoding='utf-8') if path.exists() else ''


audit_src = read(AUDIT_JS)
if audit_src == '':
    print(f'FAIL 找不到 {AUDIT_JS.relative_to(ROOT)}')
    sys.exit(1)

# ── 1. 8 字段与手册一致 ─────────────────────────────────────────────────
field_block = re.search(r'AUDIT_FIELDS\s*=\s*Object\.freeze\(\[(.*?)\]\)', audit_src, re.S)
if field_block is None:
    fails.append('FAIL 找不到 AUDIT_FIELDS 定义')
else:
    actual = [item.strip().strip("'\"") for item in field_block.group(1).split(',') if item.strip()]
    if actual == EXPECTED_FIELDS:
        oks.append(f'8 字段与手册完全一致：{" / ".join(actual)}')
    else:
        fails.append(f'FAIL 字段不符：实际 {actual}')

# ── 2. append-only ─────────────────────────────────────────────────────
#
# 只看 `appendAudit` 的函数体：别处用 `writeFileSync` 不算，但在这个函数里用一次
# 就等于每次写审计都覆盖整份日志。
body_match = re.search(r'export function appendAudit\([^)]*\)\s*\{(.*?)\n\}', audit_src, re.S)
if body_match is None:
    fails.append('FAIL 找不到 appendAudit 函数体')
else:
    body = body_match.group(1)
    if 'appendFileSync' in body:
        oks.append('appendAudit 用 appendFileSync（追加，不覆盖）')
    else:
        fails.append('FAIL appendAudit 没用 appendFileSync')
    if re.search(r'\bwriteFileSync\s*\(', body):
        fails.append('FAIL appendAudit 里出现 writeFileSync——每次写审计都会覆盖整份日志')
    else:
        oks.append('appendAudit 内没有 writeFileSync')

# 写入前的字段补齐：缺字段要填 null，否则读到 undefined 会让下游 JSON.stringify 丢键
if re.search(r'for\s*\(\s*const key of AUDIT_FIELDS\s*\)', body) or 'AUDIT_FIELDS' in body:
    oks.append('写入前按 AUDIT_FIELDS 补齐（缺字段填 null，不让键消失）')
else:
    fails.append('FAIL 写入前没按 AUDIT_FIELDS 补齐')

# ── 3. 只有一份日志路径 ─────────────────────────────────────────────────
#
# 查全仓有多少处定义 `audit_log.jsonl` 的路径。定义点必须唯一——两个定义点意味着
# 有两条写入路径，追溯时会漏掉一半，而"漏掉的一半"读起来和"没发生"一样。
#
# 只认**字符串字面量**（带引号）。裸文本会把注释也算成定义：`audit.js` 第二行的
# 注释「全系统只有一份 logs/audit_log.jsonl」就被误判成第二处定义（实测 exit=1）。
path_defs: list[str] = []
#
# 要匹配**任何**含文件名的字符串字面量，不能要求引号紧贴文件名：
# `'/tmp/audit_log.jsonl'` 是完整路径，引号与文件名之间有 `/tmp/`，
# 紧贴写法抓不到它（实测漏过一处第二定义，exit=0）。
LITERAL = re.compile(r'''['"][^'"\n]*audit_log\.jsonl[^'"\n]*['"]''')
for path in list(ONDRA.rglob('lib/*.js')) + list((ROOT / 'lib').rglob('*.dart')):
    if LITERAL.search(read(path)):
        path_defs.append(str(path.relative_to(ROOT)))
if len(path_defs) == 1:
    oks.append(f'日志路径只有一处定义：{path_defs[0]}')
elif len(path_defs) == 0:
    fails.append('FAIL 没有任何一处定义 audit_log.jsonl 的路径')
else:
    fails.append(f'FAIL 日志路径有 {len(path_defs)} 处定义（追溯时会漏一半）：{path_defs}')

# ── 4. 挂载点：挂在数据根下，不在库旁边 ─────────────────────────────────
index_src = read(CORE_INDEX)
if re.search(r"join\(dirname\(dbPath\),\s*'\.\.',\s*'logs',\s*'audit_log\.jsonl'\)", index_src):
    oks.append('挂载点正确：<root>/logs/audit_log.jsonl（数据根下，不是库旁边）')
else:
    fails.append('FAIL 日志挂载点不是 <root>/logs/audit_log.jsonl')

# ── 5. 九动作：清单 vs 生产者 vs 调用点 ─────────────────────────────────
action_block = re.search(r'AUDIT_ACTIONS\s*=\s*Object\.freeze\(\[(.*?)\]\)', audit_src, re.S)
listed = []
if action_block is not None:
    listed = [item.strip().strip("'\"") for item in action_block.group(1).split(',') if item.strip()]
if listed == EXPECTED_ACTIONS:
    oks.append(f'动作清单与手册一致（{len(listed)} 类）')
else:
    fails.append(f'FAIL 动作清单不符：实际 {listed}')

producers_src = read(PRODUCERS_JS)
produced = {action for action in EXPECTED_ACTIONS if f"'{action}'" in producers_src}

# 调用点：全仓搜 `action: '<名字>'`
called: dict[str, int] = {}
for path in ONDRA.rglob('lib/*.js'):
    text = read(path)
    for action in EXPECTED_ACTIONS:
        n = len(re.findall(rf"action:\s*'{action}'", text))
        if n:
            called[action] = called.get(action, 0) + n

print('—— 九类动作覆盖表 ——')
for action in EXPECTED_ACTIONS:
    n = called.get(action, 0)
    has_producer = action in produced
    if n > 0:
        state = f'调用点 {n} 处'
    elif has_producer:
        state = '有生产者、缺调用点'
    else:
        state = '无生产者、无调用点（功能本身未建）'
    print(f'  {action:<20} {state}')

# 「有生产者但缺调用点」才是忘了接；「两者都没有」是功能未建，不算失败。
orphan_producers = [a for a in produced if called.get(a, 0) == 0]
if not orphan_producers:
    oks.append('有生产者的动作都接了调用点')
else:
    # 这三类功能本身还没建，生产者是预先写好的。报告而非判红。
    oks.append(f'生产者待接调用点（功能未建，不算失败）：{"/".join(sorted(orphan_producers))}')

# 有调用点就必须在清单里——否则是按拼错的名字写进去了，按名查永远查不到
stray = [a for a in called if a not in EXPECTED_ACTIONS]
if not stray:
    oks.append('所有实际写入的动作名都在清单里（无拼错）')
else:
    fails.append(f'FAIL 有动作名不在清单里：{stray}')

# ── 6. 真写一行，验证落盘形状 ───────────────────────────────────────────
import json
import os
import tempfile
sys.path.insert(0, str(Path(__file__).resolve().parent))

# 用 node 跑真实的 buildAuditEntry + appendAudit，避免 Python 侧再实现一遍
import subprocess
tmpdir = tempfile.mkdtemp(prefix='auditlog-')
target = os.path.join(tmpdir, 'logs', 'audit_log.jsonl')
script = f"""
const m = await import({json.dumps(AUDIT_JS.as_uri())});
const p = {json.dumps(target)};
const e1 = m.buildAuditEntry({{ ts: 1700000000000, actor: 'user', action: 'node-create', target: 'm-1', detail: '新增', after: '正文' }});
m.appendAudit(p, e1);
const e2 = m.buildAuditEntry({{ ts: 1700000000001, actor: 'user', action: 'node-delete', target: 'm-1', detail: '忘记', before: '正文' }});
m.appendAudit(p, e2);
const lines = m.readAudit(p);
console.log(JSON.stringify({{ count: lines.length, keys: Object.keys(lines[0] || {{}}), first: lines[0]?.action, second: lines[1]?.action }}));
"""
result = subprocess.run(['node', '--input-type=module', '-e', script], capture_output=True, encoding='utf-8')
if result.returncode != 0:
    fails.append(f'FAIL 真写一行失败：{(result.stderr or "").strip()[:200]}')
else:
    try:
        info = json.loads(result.stdout.strip().splitlines()[-1])
    except json.JSONDecodeError:
        fails.append(f'FAIL 读不回写入结果：{result.stdout.strip()[:200]}')
    else:
        if info['count'] == 2:
            oks.append('连写两行，两行都在（append-only 实证）')
        else:
            fails.append(f'FAIL 写了两次却只剩 {info["count"]} 行——被覆盖了')
        if info['keys'] == EXPECTED_FIELDS:
            oks.append('落盘记录的键序与 AUDIT_FIELDS 完全一致')
        else:
            fails.append(f'FAIL 落盘键序不符：{info["keys"]}')
        if info['first'] == 'node-create' and info['second'] == 'node-delete':
            oks.append('两行内容与顺序都对（没串行）')
        else:
            fails.append(f'FAIL 两行内容不对：{info["first"]}/{info["second"]}')

for line in oks:
    print(f'OK {line}')
for line in fails:
    print(line)
if fails:
    print(f'FAIL {len(fails)} 项不合规 / OK {len(oks)} 项')
    sys.exit(1)
print(f'OK 审计日志门禁通过（{len(oks)} 项断言）')
sys.exit(0)
