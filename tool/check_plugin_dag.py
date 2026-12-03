#!/usr/bin/env python3
"""插件依赖 DAG 门禁（手册 §2.3 / R-ON-04 / T-P3-06）。

> `tool/check_plugin_dag.py`（纯 Python，无第三方）：收集 id 与 depends → 未知 id 报错
> → 拓扑排序有环打印环链 → 校验 `id == 目录名` → `layer` 与目录一致 → `core/` 下
> `closable` 全 false。输出 `FAIL <id> <原因>` 或 `OK <n> plugins`。

## 这个脚本查的六件事，各自的后果

1. **`depends` 指向不存在的 id** —— 启动时那个依赖永远等不到，插件永远不 apply。
   症状是"功能没反应"，日志里没有错误，因为它是在等一个不会来的东西。
2. **有环** —— 环上所有插件互相等，全都不启动。而**打印环链**是关键：只说"有环"
   的话，在 32 个插件里找那几条边要靠人肉。环链直接指出来。
3. **`id != 目录名`** —— 加载器按目录名找、按 id 注册，两者不一致时，
   "注册了"和"加载了"会指向不同东西。
4. **`layer` 与目录不一致** —— 目录结构就是分层声明（`core/` 是底座）。不一致时
   "这个插件在哪一层"有两个互相矛盾的答案。
5. **`core/` 下 `closable: true`** —— 底座可以被关掉，等于允许关掉别人依赖的资源。
6. **`closable` / `layer` 字段缺失** —— 缺失会被当成 false/undefined 静默通过，
   所以缺失本身就要报。

退出码：0 全部通过，1 有 FAIL。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PLUGINS = ROOT / 'lib' / 'plugins'

# 目录是**多层嵌套**的：`ondra-core/ondra-ui/ondra-logs/<插件>/plugin.json`。
# 所以判"属于哪一层"不能看紧邻的上一级目录（那永远是 `ondra-ui` 或 `ondra-logs`），
# 要看**整条相对路径里有没有 `ondra-core`**。
CORE_DIR_NAME = 'ondra-core'

fails: list[str] = []
oks: list[str] = []


def read_manifests() -> list[dict]:
    """读所有 plugin.json，附带目录名与相对路径。"""
    items: list[dict] = []
    for path in sorted(PLUGINS.rglob('plugin.json')):
        rel = path.relative_to(ROOT)
        try:
            data = json.loads(path.read_text(encoding='utf-8'))
        except json.JSONDecodeError as error:
            fails.append(f'FAIL {rel} plugin.json 不是合法 JSON：{error}')
            continue
        parts = rel.parts
        items.append({
            'path': path,
            'rel': rel,
            'dir': path.parent.name,
            # 整条相对路径里含 `ondra-core` 才算底座层。取紧邻上一级会永远拿到
            # `ondra-ui` / `ondra-logs`，于是 core 规则一条都不生效（假通过）。
            'in_core': CORE_DIR_NAME in parts[:-1],
            'data': data,
        })
    return items


def check_identity(items: list[dict]) -> None:
    """id == 目录名；layer 与目录一致。"""
    bad_id = 0
    bad_layer = 0
    for item in items:
        pid = item['data'].get('id')
        if pid != item['dir']:
            bad_id += 1
            fails.append(f"FAIL {item['dir']} id 与目录名不一致：id={pid!r} 目录={item['dir']!r}")
        # layer 字段必须存在：缺失会被静默当成 undefined
        if 'layer' not in item['data']:
            bad_layer += 1
            fails.append(f"FAIL {item['dir']} 缺 layer 字段（缺失会被静默当成 undefined）")
            continue
        # 底座层必须标 core；非底座层不许标 core（否则"它在哪一层"有两个答案）
        expected = 'core' if item['in_core'] else None
        actual = item['data']['layer']
        if expected == 'core' and actual != 'core':
            bad_layer += 1
            fails.append(f"FAIL {item['dir']} 在 {CORE_DIR_NAME}/ 下但 layer={actual!r}（应为 'core'）")
        elif expected is None and actual == 'core':
            bad_layer += 1
            fails.append(f"FAIL {item['dir']} 不在 {CORE_DIR_NAME}/ 下却标 layer='core'")
    if bad_id == 0:
        oks.append(f'id 与目录名全部一致（{len(items)} 个）')
    if bad_layer == 0:
        oks.append('layer 与目录一致，无缺失')


def check_core_closable(items: list[dict]) -> None:
    """core/ 下 closable 全 false；且每个插件都必须显式声明 closable。"""
    bad = 0
    missing = 0
    core_count = 0
    for item in items:
        data = item['data']
        if 'closable' not in data:
            missing += 1
            fails.append(f"FAIL {item['dir']} 缺 closable 字段（缺失会被静默当成 false，等于没声明）")
            continue
        if item['in_core']:
            core_count += 1
            if data['closable'] is not False:
                bad += 1
                fails.append(
                    f"FAIL {item['dir']} core/ 下 closable={data['closable']!r}"
                    '——底座被关掉等于允许关掉别人依赖的资源',
                )
    if bad == 0:
        oks.append(f'core/ 下 {core_count} 个插件 closable 全 false')
    if missing == 0:
        oks.append('closable 字段全部显式声明')


def check_depends(items: list[dict]) -> dict[str, list[str]]:
    """depends 指向的 id 必须存在；返回邻接表。"""
    known = {item['data'].get('id') for item in items}
    graph: dict[str, list[str]] = {}
    unknown = 0
    self_dep = 0
    for item in items:
        pid = item['data'].get('id') or item['dir']
        deps = item['data'].get('depends') or []
        if not isinstance(deps, list):
            fails.append(f"FAIL {pid} depends 不是数组：{deps!r}")
            deps = []
        graph[pid] = []
        for dep in deps:
            if dep == pid:
                self_dep += 1
                fails.append(f'FAIL {pid} 依赖自己——它会永远等自己')
                continue
            if dep not in known:
                unknown += 1
                fails.append(f'FAIL {pid} 依赖不存在的 id：{dep!r}（永远等不到，日志里不会有错）')
                continue
            graph[pid].append(dep)
    if unknown == 0:
        oks.append('depends 全部指向已存在的 id')
    if self_dep == 0:
        oks.append('无自依赖')
    return graph


def check_cycle(graph: dict[str, list[str]]) -> None:
    """拓扑排序；有环时打印环链本身。"""
    # 1 = 在栈上，2 = 已完成
    state: dict[str, int] = {}
    stack: list[str] = []

    def visit(node: str) -> bool:
        state[node] = 1
        stack.append(node)
        for nxt in graph.get(node, []):
            if state.get(nxt) == 1:
                # 找到环：从栈里 nxt 第一次出现的位置截到末尾
                start = stack.index(nxt)
                chain = stack[start:] + [nxt]
                fails.append(f'FAIL 依赖成环：{" → ".join(chain)}')
                return False
            if state.get(nxt) is None and not visit(nxt):
                return False
        stack.pop()
        state[node] = 2
        return True

    cyclic = False
    for node in sorted(graph):
        if state.get(node) is None and not visit(node):
            cyclic = True
            # 一个环就够了：继续跑会把同一个环按不同起点重复报一遍
            break
    if not cyclic:
        oks.append(f'依赖无环（拓扑排序通过，{len(graph)} 个节点）')


def main() -> int:
    if not PLUGINS.is_dir():
        print(f'FAIL 找不到插件目录：{PLUGINS.relative_to(ROOT)}')
        return 1
    items = read_manifests()
    if not items:
        print('FAIL lib/plugins 下一个 plugin.json 都没找到——门禁扫不到文件时通过等于没门禁')
        return 1

    check_identity(items)
    check_core_closable(items)
    graph = check_depends(items)
    check_cycle(graph)

    for line in oks:
        print(f'OK {line}')
    for line in fails:
        print(line)
    if fails:
        print(f'FAIL {len(fails)} 项 / OK {len(oks)} 项')
        return 1
    print(f'OK {len(items)} plugins')
    return 0


if __name__ == '__main__':
    sys.exit(main())
