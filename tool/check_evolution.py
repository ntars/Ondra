#!/usr/bin/env python3
"""自我进化「止于提案」门禁（手册 §6.10 / F60）。

三条红线：

> 1. **只读外部、只写提案**：写只落在自己的 `evolution/` 目录
>    （`problems.json / candidates.json / matches.json / proposal/ / log/`），
>    **永不碰**核心状态文件。
> 2. **进化 = 提案，不是改动**：终点是「待批准」的 `proposal/*.md`；
>    真改动走「人批准 → 带验证施工」。**别让 AI 自己给自己动手术。**
> 3. **每轮审查都回看上一轮**：review 必须读 `proposal/`，
>    否则「审查发生在进化过后」断了。

四步环：`① 审查自身 → problems.json → ② 检索候选 → candidates.json →
③ 评估提炼 → matches.json → ④ 产出提案 → proposal/`

审批闭环：提案 → 人工门 → 施工 → 验收（**批准时记录的产物哈希与施工后比对；
不一致判失败，不许放行**）。

## 为什么每条红线都要有可执行断言

红线写成文档就是一句愿望。`assertInsideEvolution` 用**白名单**而不是黑名单——
黑名单永远漏，核心状态文件每加一个就漏一个。

## 门禁自己也要能失败

下面每条断言都配一个反向验证（在 `tool/check_evolution.py --self-test` 里跑）。
一个不能因为代码坏了而失败的断言，不是断言。
"""
from __future__ import annotations

import json
import os
import shutil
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
    result = subprocess.run(
        ['node', '--input-type=module', '-e', script],
        capture_output=True, encoding='utf-8',
    )
    return result.returncode == 0, (result.stdout or '') + (result.stderr or '')


# ── 1. 五个允许位置与四步环 ─────────────────────────────────────────────
EXPECT_PATHS = ['problems.json', 'candidates.json', 'matches.json', 'proposal', 'log']
for name in EXPECT_PATHS:
    if f"'{name}'" in src:
        oks.append(f'允许位置 {name} 在清单里')
    else:
        fails.append(f'FAIL 允许位置缺 {name}')

EXPECT_STAGES = ['problems', 'candidates', 'matches', 'proposal']
stage_ok, stage_out = run_node(f"""
const m = await import({json.dumps(MODULE.as_uri())});
console.log(JSON.stringify({{ stages: m.STAGES, outputs: m.STAGE_OUTPUT, allowed: m.ALLOWED_PATHS }}));
""")
if not stage_ok:
    print(f'FAIL 导入 evolution.js 失败：{stage_out[:300]}')
    sys.exit(1)
info = json.loads(stage_out.strip().splitlines()[-1])
if info['stages'] == EXPECT_STAGES:
    oks.append(f'四步环顺序与手册一致：{" → ".join(EXPECT_STAGES)}')
else:
    fails.append(f'FAIL 四步环不符：{info["stages"]}')
if sorted(info['allowed']) == sorted(EXPECT_PATHS):
    oks.append('白名单与手册的五个位置完全一致')
else:
    fails.append(f'FAIL 白名单不符：{info["allowed"]}')

# ── 2. 真跑：三条红线 + 四步环 + 审批闭环 ───────────────────────────────
tmpdir = tempfile.mkdtemp(prefix='evolution-')
PROBE = f"""
const m = await import({json.dumps(MODULE.as_uri())});
const root = {json.dumps(tmpdir)};
const out = {{}};

// 红线①：路径穿越与白名单外，六个都要拒
out.traversal = ['../persona/core.md', '../../etc/passwd', 'evolution/../persona/core.md',
  '/etc/passwd', 'whatever.txt', 'log/../../x'].map(p => {{
  try {{ m.assertInsideEvolution(root, p); return {{ p, rejected: false }}; }}
  catch (e) {{ return {{ p, rejected: true }}; }}
}});

// 白名单内五个都要放行
out.allowed = ['problems.json', 'candidates.json', 'matches.json', 'proposal/p1.md', 'log/x.jsonl']
  .map(p => {{ try {{ m.assertInsideEvolution(root, p); return {{ p, ok: true }}; }}
               catch (e) {{ return {{ p, ok: false, why: e.message.slice(0, 40) }}; }} }});

// 红线②：改核心状态文件要拒；改既有提案正文也要拒（批准的是同一份东西）
out.proposalOnly = m.assertProposalOnly([
  {{ path: 'proposal/p1.md', kind: 'create' }},
  {{ path: 'persona/core.md', kind: 'modify' }},
], root);
out.modifyProposal = m.assertProposalOnly([{{ path: 'proposal/p1.md', kind: 'modify' }}], root);

// 红线③
out.readNo = m.reviewMustReadProposals(['log/x.jsonl'], root);
out.readYes = m.reviewMustReadProposals(['proposal/p1.md', 'log/x.jsonl'], root);

// 四步环：跳步、顺序、重复
out.skip = m.advance({{ done: [] }}, 'candidates');
let st = {{ done: [] }};
out.forward = [];
for (const s of ['problems', 'candidates', 'matches', 'proposal']) {{
  const r = m.advance(st, s);
  out.forward.push({{ s, ok: r.ok }});
  st = {{ done: r.done }};
}}
out.repeat = m.advance(st, 'matches');
out.unknown = m.advance({{ done: [] }}, 'nonsense');

// 审批闭环
const text = '# 提案\\n改什么：xxx\\n验证：yyy\\n回退：zzz';
const a = m.approve('p1', text, 1700000000000);
out.hashStable = m.proposalHash(text) === a.hash;
out.intact = m.verifyIntact(a, text);
out.tampered = m.verifyIntact(a, text + '\\n夹带一行');
out.noHash = m.verifyIntact({{}}, text);

// 落盘：写进去、读回来
out.write = m.writeProposal(root, 'p2', text);
out.readBack = m.readProposal(root, 'p2') === text;
out.badId = (() => {{ try {{ m.writeProposal(root, '../evil', text); return false; }} catch (e) {{ return true; }} }})();
out.stageOk = m.writeStage(root, 'problems', [{{ id: 'x' }}]);

console.log(JSON.stringify(out));
"""
ok, out = run_node(PROBE)
if not ok:
    print(f'FAIL 跑委托失败：{out[:400]}')
    sys.exit(1)
d = json.loads(out.strip().splitlines()[-1])

# 红线①：穿越全拒
passed = [x['p'] for x in d['traversal'] if x['rejected']]
if len(passed) == len(d['traversal']):
    oks.append(f'红线①：{len(passed)} 种越界路径全部被拒（含 `evolution/../persona/core.md` 这种前缀合法的）')
else:
    leaked = [x['p'] for x in d['traversal'] if not x['rejected']]
    fails.append(f'FAIL 红线①：越界路径被放过 {leaked}')

allowed_ok = all(x['ok'] for x in d['allowed'])
if allowed_ok:
    oks.append('红线①：白名单内五个位置全部放行（不误拒）')
else:
    bad = [x for x in d['allowed'] if not x['ok']]
    fails.append(f'FAIL 红线①：白名单内被误拒 {bad}')

# 红线②
if not d['proposalOnly']['ok'] and any('persona/core.md' in v for v in d['proposalOnly']['violations']):
    oks.append('红线②：改核心状态文件被拒（进化永不碰）')
else:
    fails.append(f'FAIL 红线②：改核心文件没被拒 {d["proposalOnly"]}')
if not d['modifyProposal']['ok']:
    oks.append('红线②：原地改既有提案正文被拒（批准的是同一份东西）')
else:
    fails.append('FAIL 红线②：提案正文可原地改')

# 红线③
if not d['readNo']['ok'] and 'proposal' in d['readNo']['reason']:
    oks.append('红线③：审查没读 proposal/ 被拒')
else:
    fails.append(f'FAIL 红线③：不读提案也能审 {d["readNo"]}')
if d['readYes']['ok']:
    oks.append('红线③：读过 proposal/ 才放行')
else:
    fails.append('FAIL 红线③：读了提案还被拒')

# 四步环
if not d['skip']['ok'] and 'problems' in d['skip']['reason']:
    oks.append('四步环：跳步被拒（candidates 之前必须先 problems）')
else:
    fails.append(f'FAIL 四步环：允许跳步 {d["skip"]}')
if all(x['ok'] for x in d['forward']):
    oks.append('四步环：顺序推进四步全部通过')
else:
    fails.append(f'FAIL 四步环：顺序推进有拒 {d["forward"]}')
if not d['repeat']['ok']:
    oks.append('四步环：已完成步骤不重复跑')
else:
    fails.append('FAIL 四步环：重复跑没被拒')
if not d['unknown']['ok']:
    oks.append('四步环：未知步骤被拒')
else:
    fails.append('FAIL 四步环：未知步骤被放过')

# 审批闭环
if d['hashStable']:
    oks.append('提案哈希确定性（同文本同哈希，可复算）')
else:
    fails.append('FAIL 提案哈希不确定')
if d['intact']['ok']:
    oks.append('审批闭环：产物未改 → 放行')
else:
    fails.append(f'FAIL 审批闭环：未改却被判失败 {d["intact"]}')
if not d['tampered']['ok']:
    oks.append('审批闭环：产物被改 → 判失败（「批准的是那时那份东西，不是后来变成的任何东西」）')
else:
    fails.append('FAIL 审批闭环：产物被改仍放行')
if not d['noHash']['ok']:
    oks.append('审批闭环：没有批准哈希时无法校验 → 判失败（不放行）')
else:
    fails.append('FAIL 审批闭环：无哈希仍放行')

# 落盘
if d['readBack']:
    oks.append('提案落盘后能原样读回')
else:
    fails.append('FAIL 提案落盘读不回')
if d['badId']:
    oks.append('proposalId 含路径分隔符被拒（不许借提案名穿越）')
else:
    fails.append('FAIL proposalId 可含 ../')
if d['stageOk']:
    oks.append('阶段产出可通过唯一写入口落盘')
else:
    fails.append('FAIL 阶段产出入盘失败')

shutil.rmtree(tmpdir, ignore_errors=True)

# ── 3. 反向自检：破坏了真的会红吗 ────────────────────────────────────────
SELFTEST = [
    ('删掉白名单检查', """export function assertInsideEvolution(evolutionRoot, target) {
    const root = resolve(String(evolutionRoot ?? ''));
    const full = resolve(root, String(target ?? ''));
    const rel = relative(root, full);
    if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`)) {
        throw new Error('越界');
    }
    return full;
}"""),
    ('审批不比哈希', """export function verifyIntact(approval, currentText) {
    return { ok: true, reason: '放行' };
}"""),
    ('审查不查提案', """export function reviewMustReadProposals(readPaths, evolutionRoot) {
    return { ok: true, reason: '放行' };
}"""),
]
backup = src
mutated_any = False
for label, replacement in SELFTEST:
    os.environ.setdefault('X', '1')
    text = backup
    fn_name = ('assertInsideEvolution' if 'assertInsideEvolution' in replacement
               else 'verifyIntact' if 'verifyIntact' in replacement
               else 'reviewMustReadProposals')
    start = text.index(f'export function {fn_name}(')
    # 截到**下一个顶层 `export ``**为止，而不是第一个行首 `}`：
    # 函数体里有嵌套块，`index('\n}')` 会截进函数中间，替换出残缺代码——
    # 那样 import 直接失败，探针的 exit(1) 也成立，
    # 于是「破坏了但没变红」永远判不出来（实测就是这个原因）。
    next_export = text.find('\nexport ', start + 1)
    end = len(text) if next_export == -1 else next_export
    text = text[:start] + replacement + '\n' + text[end:]
    MODULE.write_text(text, encoding='utf-8')
    probe_ok, _ = run_node(f"""
const m = await import({json.dumps(MODULE.as_uri())});
const root = {json.dumps(tempfile.mkdtemp(prefix='evo-mut-'))};
let leaked = false;
// 这一项自检破坏的是**白名单**检查，探针就要测白名单：
// 原来测的是 `../persona/core.md`（穿越），而穿越检查没被删，所以永远不红——
// 探针测错对象，等于这条自检没有意义（实测：「删掉白名单检查」报「没变红」）。
try {{ m.assertInsideEvolution(root, 'whatever.txt'); leaked = true; }} catch (e) {{}}
const v = m.verifyIntact({{ hash: 'abc' }}, 'diff');
const r = m.reviewMustReadProposals([], root);
process.exit(leaked || v.ok || r.ok ? 1 : 0);
""")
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
    print(f'FAIL 自我进化止于提案：{len(fails)} 项不合规 / {len(oks)} 项通过')
    sys.exit(1)
print(f'OK 自我进化止于提案门禁通过（{len(oks)} 项断言）')
sys.exit(0)
