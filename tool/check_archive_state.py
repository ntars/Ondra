#!/usr/bin/env python3
"""归档水位与保护锁门禁（手册 §6.3.12 / F46）。

> - 水位：绿 < 70%；黄 70–80%（**只做准备，不冻结**）；红 ≥ 80%（强制归档提案 + 开新会话）。
> - 保护锁状态机：`idle → archiving → verifying → locked → released → idle`；
>   `archiving/verifying` 滞留 > 3 分钟 → `timeout_hold`（冻结会话）；
>   > 15 分钟 → `idle` + 紧急归档提案。
> - 归档写入失败按 1s/2s/4s 退避，3 次失败 → 紧急冷备份 + 告警。
> - 归档提案未受理完成前，不允许开新活跃会话；多会话严格串行。

## 每一条都有「做错的自然版本」

**黄档冻结** —— 70% 就冻结比 79% 才归档"更保守"，听起来更安全。但冻结会话对用户
是直接的痛，而晚一点归档只是晚一点。手册特意写「只做准备，不冻结」，就是因为
这个错误太自然。

**滞留不报警** —— 状态机卡在 `archiving` 十分钟，用户看到的是「她死了」。
没有超时升级，一个异常就让整个应用静默不响应。

**退避次数差一** —— `attempt` 从 0 开始（第 1 次失败 → 1000ms）。写成从 1 开始时，
第 4 次失败才退避 4000ms，等于多重试一次。

**边界归属** —— 70% 算绿还是黄？80% 算黄还是红？手册用 `[70, 80)` 与 `[80, ∞)`，
所以 0.70 是黄、0.79 是黄、0.80 是红。差一个等号就有一整个百分点落在错误的档里。

**非法迁移静默回 idle** —— 「悄悄回到 idle」会让归档半途而废，而且没人知道。
拒绝必须**不改状态**并给出原因。

## 还查一件事：这个模块有没有接线

`archive-state.js` 逻辑再对，没人调用就等于不存在。门禁报告调用点数量——
0 处必须报出来，否则「实现了」会被误读成「生效了」。
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ONDRA = ROOT / 'plugin-profile' / 'node_modules' / '@ondra'
CORE = ONDRA / 'cordis-plugin-ondra-memory-core' / 'lib'
MODULE = CORE / 'archive-state.js'

fails: list[str] = []
oks: list[str] = []

if not MODULE.exists():
    print(f'FAIL 找不到 {MODULE.relative_to(ROOT)}')
    sys.exit(1)

src = MODULE.read_text(encoding='utf-8')

# ── 1. 常量与手册数字一致 ───────────────────────────────────────────────
EXPECT_CONST = {
    'WATER_YELLOW_MIN': ('0.7', '黄档起点 70%'),
    'WATER_RED_MIN': ('0.8', '红档起点 80%'),
    'HOLD_MS': ('3 * 60 * 1000', '滞留 3 分钟'),
    'ESCALATE_MS': ('15 * 60 * 1000', '升级 15 分钟'),
}
for name, (want, what) in EXPECT_CONST.items():
    if f'export const {name} = {want};' in src.replace('  ', ' '):
        oks.append(f'{name} = {want}（{what}）')
    else:
        fails.append(f'FAIL {name} 不是 {want}（{what}）')

if 'Object.freeze([1000, 2000, 4000])' in src:
    oks.append('退避序列 1s / 2s / 4s')
else:
    fails.append('FAIL 退避序列不是 [1000, 2000, 4000]')

# ── 2. 六状态迁移表 ─────────────────────────────────────────────────────
EXPECT_TRANSITIONS = {
    'idle': ['archiving'],
    'archiving': ['verifying', 'timeout_hold'],
    'verifying': ['locked', 'timeout_hold'],
    'locked': ['released'],
    'released': ['idle'],
    'timeout_hold': ['idle', 'archiving'],
}
for state, allowed in EXPECT_TRANSITIONS.items():
    pattern = f"{state}: [{', '.join(repr(a) for a in allowed)}]"
    # 允许单双引号差异
    if any(p in src for p in (
        f"{state}: [{', '.join(chr(39) + a + chr(39) for a in allowed)}]",
        f'{state}: [{", ".join(chr(34) + a + chr(34) for a in allowed)}]',
    )):
        oks.append(f'迁移表 {state} → {allowed}')
    else:
        fails.append(f'FAIL 迁移表 {state} 不是 {allowed}')

# ── 3. 真跑一遍全部边界 ─────────────────────────────────────────────────
PROBE = f"""
const m = await import({json.dumps(MODULE.as_uri())});

// 水位：逐个边界点，含边界值本身
const levels = [0, 0.5, 0.6999999, 0.70, 0.75, 0.7999999, 0.80, 0.95, 1.0]
  .map(r => ({{ r, ...m.waterLevel(r) }}));

// 非法输入
const weird = [null, undefined, NaN, 'abc', -1].map(v => ({{ v: String(v), ...m.waterLevel(v) }}));

// 迁移：全部 6×6 组合，看谁被允许
const states = ['idle', 'archiving', 'verifying', 'locked', 'released', 'timeout_hold'];
const transitions = [];
for (const from of states) for (const to of states) {{
  const r = m.transition(from, to);
  transitions.push({{ from, to, ok: r.ok, state: r.state }});
}}

// 滞留：三个关键点
const holds = [0, 180000, 180001, 900000, 900001]
  .map(ms => ({{ ms, ...m.checkHold('archiving', ms) }}));
const holdIdle = m.checkHold('idle', 999999);
const holdVerifying = m.checkHold('verifying', 180001);

// 退避：0..4
const retries = [0, 1, 2, 3, 4].map(n => ({{ n, ...m.retryPlan(n) }}));

// 开新会话
const sessions = [
  m.canOpenSession({{ proposalAccepted: false, activeSessions: 0 }}),
  m.canOpenSession({{ proposalAccepted: true, activeSessions: 1 }}),
  m.canOpenSession({{ proposalAccepted: true, activeSessions: 0 }}),
  m.canOpenSession({{}}),
];

console.log(JSON.stringify({{ levels, weird, transitions, holds, holdIdle, holdVerifying, retries, sessions }}));
"""
result = subprocess.run(['node', '--input-type=module', '-e', PROBE], capture_output=True, encoding='utf-8')
if result.returncode != 0:
    print(f'FAIL 跑 archive-state 失败：{(result.stderr or "").strip()[:300]}')
    sys.exit(1)
data = json.loads(result.stdout.strip().splitlines()[-1])

# 水位：边界归属
EXPECT_LEVEL = [
    (0, 'green', False), (0.5, 'green', False), (0.6999999, 'green', False),
    (0.70, 'yellow', False), (0.75, 'yellow', False), (0.7999999, 'yellow', False),
    (0.80, 'red', True), (0.95, 'red', True), (1.0, 'red', True),
]
bad = []
for (want_r, want_level, want_freeze), got in zip(EXPECT_LEVEL, data['levels']):
    if got['level'] != want_level or bool(got['freeze']) != want_freeze:
        bad.append(f"{got['r']} → {got['level']}/freeze={got['freeze']}，应为 {want_level}/{want_freeze}")
if not bad:
    oks.append('水位边界归属全对（0.6999999 绿 / 0.70 黄 / 0.7999999 黄 / 0.80 红）')
else:
    for item in bad:
        fails.append(f'FAIL 水位 {item}')

# 黄档不许冻结——单列一条，因为这是最容易做错的
yellow_frozen = [g for g in data['levels'] if g['level'] == 'yellow' and g['freeze']]
if not yellow_frozen:
    oks.append('黄档只做准备、不冻结（70–80% 区间不 freeze）')
else:
    fails.append(f'FAIL 黄档冻结了：{yellow_frozen}')

# 非法输入兜底：不能因为 NaN 就判红
weird_ok = all(g['level'] == 'green' for g in data['weird'])
if weird_ok:
    oks.append('非法用量（null/NaN/字符串/负数）一律按绿档，不误触发归档')
else:
    fails.append(f'FAIL 非法用量判档不对：{data["weird"]}')

# 迁移：允许组合恰好等于手册，且拒绝时 state 不变
allowed_pairs = {(t['from'], t['to']) for t in data['transitions'] if t['ok']}
expect_pairs = {(s, a) for s, items in EXPECT_TRANSITIONS.items() for a in items}
if allowed_pairs == expect_pairs:
    oks.append(f'6×6 迁移矩阵恰好等于手册（{len(allowed_pairs)} 条合法边，无多无少）')
else:
    extra = allowed_pairs - expect_pairs
    missing = expect_pairs - allowed_pairs
    fails.append(f'FAIL 迁移矩阵不符：多 {extra or "无"}，少 {missing or "无"}')

unchanged = [t for t in data['transitions'] if not t['ok'] and t['state'] != t['from']]
if not unchanged:
    oks.append('非法迁移被拒时状态不变（不悄悄回 idle）')
else:
    fails.append(f'FAIL 非法迁移改了状态：{unchanged[:2]}')

# 滞留：> 3 分钟冻结，> 15 分钟回 idle
hold_cases = {h['ms']: h for h in data['holds']}
if hold_cases[0]['action'] == 'none' and hold_cases[180000]['action'] == 'none':
    oks.append('未超 3 分钟不动（180000ms 恰好不触发，因为是「> 3 分钟」）')
else:
    fails.append(f'FAIL 未超阈值就动作了：{hold_cases[180000]}')
if hold_cases[180001]['action'] == 'freeze-session' and hold_cases[180001]['state'] == 'timeout_hold':
    oks.append('超 3 分钟 → timeout_hold + 冻结会话')
else:
    fails.append(f'FAIL 超 3 分钟没冻结：{hold_cases[180001]}')
if hold_cases[900000]['action'] == 'freeze-session':
    oks.append('15 分钟整仍是冻结（「> 15」不含等号）')
else:
    fails.append(f'FAIL 15 分钟整判错：{hold_cases[900000]}')
if hold_cases[900001]['action'] == 'escalate' and hold_cases[900001]['state'] == 'idle':
    oks.append('超 15 分钟 → 回 idle + 出紧急归档提案')
else:
    fails.append(f'FAIL 超 15 分钟没升级：{hold_cases[900001]}')
if data['holdIdle']['action'] == 'none':
    oks.append('非归档状态不检查滞留（idle 待多久都不算滞留）')
else:
    fails.append('FAIL idle 也被判滞留')
if data['holdVerifying']['action'] == 'freeze-session':
    oks.append('verifying 同样受滞留检查')
else:
    fails.append('FAIL verifying 不受滞留检查')

# 退避：0→1000, 1→2000, 2→4000, 3→升级
expect_retry = [(0, 1000, False), (1, 2000, False), (2, 4000, False), (3, None, True), (4, None, True)]
bad_retry = []
for (want_n, want_delay, want_escalate), got in zip(expect_retry, data['retries']):
    if got['delayMs'] != want_delay or bool(got['escalate']) != want_escalate:
        bad_retry.append(f"{got['n']} → {got['delayMs']}/{got['escalate']}，应为 {want_delay}/{want_escalate}")
if not bad_retry:
    oks.append('退避从 0 起算：第 1 次失败 1000ms，第 3 次失败即升级（不多重试一次）')
else:
    for item in bad_retry:
        fails.append(f'FAIL 退避 {item}')

# 开新会话：三态
s = data['sessions']
if s[0]['allowed'] is False and '提案未受理' in s[0]['reason']:
    oks.append('提案未受理完成前不许开新会话')
else:
    fails.append(f'FAIL 提案未受理还能开：{s[0]}')
if s[1]['allowed'] is False and ('串行' in s[1]['reason'] or '已有活跃' in s[1]['reason']):
    oks.append('已有活跃会话时不许再开（多会话严格串行）')
else:
    fails.append(f'FAIL 没做串行：{s[1]}')
if s[2]['allowed'] is True:
    oks.append('提案已受理且无活跃会话时允许开')
else:
    fails.append(f'FAIL 该允许的时候没允许：{s[2]}')
if s[3]['allowed'] is False:
    oks.append('空入参默认不许开（提案未受理）')
else:
    fails.append('FAIL 空入参默认允许开了')

# ── 4. 有没有接线 ───────────────────────────────────────────────────────
callers = []
for path in ONDRA.rglob('lib/*.js'):
    if path.name == 'archive-state.js':
        continue
    text = path.read_text(encoding='utf-8')
    for lineno, line in enumerate(text.splitlines(), start=1):
        # `export { ... } from './archive-state.js'` 也是接线：模块被引用了。
        # 只搜 `import` 会漏掉转出入口这一种（实测报「没有任何导入点」，而实际上有）。
        if 'archive-state' in line and ('import' in line or 'from' in line or 'require' in line):
            callers.append(f'{path.relative_to(ROOT)}:{lineno}')
if callers:
    oks.append(f'模块已接线：{len(callers)} 个导入点')
else:
    # 报而不判红：逻辑本身是对的，接线是另一个任务。但必须让人看见。
    print('WARN 模块**没有任何导入点**——逻辑对但没生效（waterLevel/checkHold/retryPlan/canOpenSession 都没人调）')

for line in oks:
    print(f'OK {line}')
for line in fails:
    print(line)
if fails:
    print(f'FAIL 归档水位与保护锁：{len(fails)} 项不合规 / {len(oks)} 项通过')
    sys.exit(1)
print(f'OK 归档水位与保护锁门禁通过（{len(oks)} 项断言）')
sys.exit(0)
