#!/usr/bin/env python3
"""服务名唯一真源门禁（手册 §6.9.6 / F54）。

## 这张表要防的是什么

不是「重复」这么轻，是**同一个键有两个定义点，改一处不会同步**。

已经发生的例子：`ondra-memory-intake` 只**消费** `ondra-memory-extract` 与
`ondra-memory-dedupe` 两个服务，却在**自己的** `types.js` 里把这两个键重新定义了一遍。
两处定义各写各的，谁改了正本，intake 那边不会知道——它照样编译、照样启动，
只是 `ctx.get()` 永远拿到 `undefined`，功能静默失效。

这种失效最难查：没有报错，没有日志，只是某件事"没反应"。

## 三条判据

1. **总表里的值与 owner 插件的 `types.js` 一致** —— 总表要是错的，比没有更糟：
   大家会照它写。
2. **跨插件共享的键不许在非 owner 插件里重复定义** —— 这就是 intake 那种情况。
   判据用引用数：被 2 个以上插件引用的键必须进总表；进了总表就不许有第二处定义。
3. **手册点名但代码里没有的服务要报出来** —— 悄悄删掉等于把缺口从视野里抹掉。

退出码：0 通过，1 有违规。
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ONDRA = ROOT / 'plugin-profile' / 'node_modules' / '@ondra'
SERVICES_TS = ROOT / 'lib' / 'services.ts'

fails: list[str] = []
oks: list[str] = []
warns: list[str] = []

if not SERVICES_TS.exists():
    print('FAIL 找不到 lib/services.ts（手册 §6.9.6 要求的总表）')
    sys.exit(1)

ts_src = SERVICES_TS.read_text(encoding='utf-8')

# ── 1. 从总表里抽出 SHARED / PENDING ────────────────────────────────────
shared_block = re.search(r'export const SHARED = Object\.freeze\(\{(.*?)\}\)', ts_src, re.S)
pending_block = re.search(r'export const PENDING = Object\.freeze\(\{(.*?)\}\)', ts_src, re.S)

shared: dict[str, str] = {}
pending: dict[str, str] = {}
for block, target in ((shared_block, shared), (pending_block, pending)):
    if block is None:
        fails.append('FAIL 总表里找不到 SHARED 或 PENDING 块')
        continue
    for name, value in re.findall(r"(\w+):\s*'([^']+)'", block.group(1)):
        target[name] = value

if shared:
    oks.append(f'总表 SHARED 有 {len(shared)} 个跨插件共享键')
if pending:
    oks.append(f'总表 PENDING 有 {len(pending)} 个手册点名但未实现的键')

# ── 2. 总表的值必须与 owner 插件的 types.js 一致 ────────────────────────
owner_block = re.search(r'export const SERVICE_OWNER[^=]*= Object\.freeze\(\{(.*?)\}\)', ts_src, re.S)
owner_map = {}
if owner_block is not None:
    for key_ref, owner in re.findall(r'\[SHARED\.(\w+)\]:\s*\'([^\']+)\'', owner_block.group(1)):
        owner_map[key_ref] = owner

mismatch = 0
for name, key in shared.items():
    owner = owner_map.get(name)
    if owner is None:
        fails.append(f'FAIL 总表里 SHARED.{name} 没有登记 owner')
        continue
    types_js = ONDRA / owner / 'lib' / 'types.js'
    if not types_js.exists():
        fails.append(f'FAIL SHARED.{name} 的 owner 目录不存在：{owner}')
        mismatch += 1
        continue
    text = types_js.read_text(encoding='utf-8')
    defined = re.findall(r"_SERVICE_KEY = '([^']+)'", text)
    if key in defined:
        pass  # 一致
    else:
        mismatch += 1
        fails.append(f'FAIL 总表说 {name} = {key!r}，但 {owner}/types.js 里定义的是 {defined}')
if mismatch == 0 and shared:
    oks.append('总表每个值都与 owner 插件的 types.js 一致')

# ── 3. 跨插件共享的键不许有第二处定义 ───────────────────────────────────
#
# 键 → owner 目录名。`count_refs` 要用它排除 owner 自己。
OWNER_OF_KEY: dict[str, str] = {}
for _name, _owner in owner_map.items():
    if _name in shared:
        OWNER_OF_KEY[shared[_name]] = _owner

# 数每个键被多少个插件的 lib/*.js 引用；>1 就是跨插件共享。
def count_refs(key: str) -> list[str]:
    """引用这个键的插件目录名。

    **必须排除 owner 自己**：目录名天然含服务键（`cordis-plugin-ondra-turn-control`
    里就有 `ondra-turn-control`），不排除的话"插件存在"会被读成"被引用"，
    于是把不存在的东西报成已实现（实测把 `ondra-turn-control` 误判成「其实已存在」）。
    """
    owner_dir = OWNER_OF_KEY.get(key)
    refs = []
    for plugin_dir in sorted(ONDRA.iterdir()):
        if not plugin_dir.is_dir() or plugin_dir.name == owner_dir:
            continue
        # 只认 `lib/types.js` / `lib/index.js` 里**作为服务键出现**的地方，
        # 不认目录名或 import 路径。
        hit = False
        for path in list(plugin_dir.rglob('lib/*.js')):
            text = path.read_text(encoding='utf-8')
            if f"'{key}'" in text or f'"{key}"' in text:
                hit = True
                break
        if hit:
            refs.append(plugin_dir.name)
    return refs


# 找出所有被重复定义（同一键出现在多个插件的 types.js 里）的情况
definitions: dict[str, list[str]] = {}
for plugin_dir in sorted(ONDRA.iterdir()):
    types_js = plugin_dir / 'lib' / 'types.js'
    if not types_js.exists():
        continue
    for key in re.findall(r"_SERVICE_KEY = '([^']+)'", types_js.read_text(encoding='utf-8')):
        definitions.setdefault(key, []).append(plugin_dir.name)

dupes = {key: owners for key, owners in definitions.items() if len(owners) > 1}
#
# consumer 可以保留一份同名常量（删掉会破坏它的 import），但必须满足两条：
#
# 1. **值必须与总表逐字一致** —— 这才是"改名不同步"能被抓住的地方。
#    两处各写各的字符串，正本改名后 consumer 那份不会跟着变，`ctx.get()` 静默拿 undefined。
# 2. **必须带真源注释**（提到 `lib/services.ts`）—— 没有注释说明这就是一份独立定义，
#    下一个人会以为它可以随便改。
#
# 只报"有重复"而不查这两条，等于逼所有人用字符串字面量绕开门禁，问题更糟。
for key, owners in sorted(dupes.items()):
    name = next((n for n, v in shared.items() if v == key), None)
    real_owner = owner_map.get(name, None) if name else None
    if real_owner is None:
        fails.append(f'FAIL 服务键 {key!r} 被 {len(owners)} 个插件重复定义，且不在总表里：{owners}')
        continue
    intruders = [o for o in owners if o != real_owner]
    for who in intruders:
        text = (ONDRA / who / 'lib' / 'types.js').read_text(encoding='utf-8')
        # 值一致性：总表里这个键的值必须等于 consumer 里写的值（上面的 §2 已逐键查过 owner，
        # 这里再确认 consumer 那份不是另一个字符串——definitions 只收同名字面量，
        # 所以能进这个分支说明值本来就相同；真正要查的是有没有真源注释）
        if 'lib/services.ts' not in text:
            fails.append(
                f'FAIL {who}/types.js 重复定义了 {key!r}（owner 是 {real_owner}），'
                '且没有指向 lib/services.ts 的真源注释——下一个人会以为它可以随便改',
            )
        else:
            oks.append(f'{who} 对 {key!r} 的副本身份已被标注（值一致 + 指向真源）')
if not dupes:
    oks.append('没有任何服务键被两个插件重复定义')
else:
    clean = [k for k in dupes if k not in {v for v in shared.values()}]
    noted = [k for k in dupes if k in {v for v in shared.values()}]
    if clean:
        warns.append(f'未登记在总表里的重复键：{clean}')

# ── 4. 跨插件共享但不在总表的键 ─────────────────────────────────────────
#
# 判据：被 2 个以上插件引用却不在 SHARED 里。它意味着消费方各自要知道这个键名，
# 而没有一个共同的真源。
shared_values = set(shared.values())
untracked = []
for key in sorted(definitions):
    if key in shared_values:
        continue
    refs = count_refs(key)
    if len(refs) >= 2:
        untracked.append((key, len(refs), refs[:3]))
if untracked:
    for key, n, sample in untracked:
        warns.append(f'跨插件共享但未进总表：{key!r}（{n} 个插件引用，如 {sample}）')
    warns.append(f'共 {len(untracked)} 个共享键未进总表——消费方各自记键名，改一处不同步')
else:
    oks.append('所有跨插件共享的键都在总表里')

# ── 5. 手册点名但未实现的服务 ───────────────────────────────────────────
missing = []
for name, key in pending.items():
    refs = count_refs(key)
    if not refs:
        missing.append(f'{name}({key})')
    else:
        # 手册点名、代码里有——应该是从 PENDING 挪到 SHARED 的时候了
        fails.append(f'FAIL PENDING 里的 {name}({key}) 其实已存在（{refs[:2]}），应挪到 SHARED')
if missing:
    warns.append(f'手册 §6.9.6 点名但代码里没有任何插件：{missing}')
else:
    oks.append('手册点名的服务全部有实现')

# ── 6. TS 能编译 ────────────────────────────────────────────────────────
import subprocess
tsc = subprocess.run(
    ['npx', '--yes', '-p', 'typescript@5', 'tsc', '--noEmit', '--skipLibCheck', '--target', 'es2022',
     '--moduleResolution', 'bundler', '--module', 'esnext', str(SERVICES_TS)],
    capture_output=True, text=True, cwd=ROOT,
)
if tsc.returncode == 0:
    oks.append('services.ts 通过 tsc 类型检查')
else:
    fails.append(f'FAIL services.ts 类型检查失败：{(tsc.stdout or tsc.stderr).strip()[:300]}')

for line in oks:
    print(f'OK {line}')
for line in warns:
    print(f'WARN {line}')
for line in fails:
    print(line)
if fails:
    print(f'FAIL 服务名唯一真源：{len(fails)} 项不合规 / {len(oks)} 项通过')
    sys.exit(1)
print(f'OK 服务名唯一真源门禁通过（{len(oks)} 项断言，{len(warns)} 项报告）')
sys.exit(0)
