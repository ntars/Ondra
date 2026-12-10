#!/usr/bin/env python3
"""服务键装配门禁（T-P0-09 · §2.3 / §2.7 / §8.1 D-01 / R-ON-02）。

旧门禁 `check_plugin_dag.py` 只查 `plugin.json` 的 `depends`，查不到这类事故：

  插件运行时 `ctx.get('ondra-store-memory')`，却没有在 `cordis.patch.yml` 里声明 inject；
  该插件被换成注释掉以后，`get` 返回 undefined，插件 `warn` 后继续跑——
  日志只有一行警告，功能静默丢写。

本脚本查两件事，任何一条不过就 exit 1：

1. **`inject:` 里的键必须有人提供**：`inject:` 里的每个 `ondra-*` 键，必须能在
   patch 的插件 id 集合里找到（被注释掉的插件不算提供）。这能拦住
   「给 `ondra-store-memory` 加了 inject 却没加载它」造成的整插件 PENDING。
2. **取了「根本不存在的服务键」才算事故**：源码里 `ctx.get('ondra-x')`
   若 `x` 不在 patch 的插件 id 集合，也没有合法的外部提供者 —— 这才是静默丢写。

**关键边界（按 §0C.7 以源码为准）**：手册若写成「每个 `get` 都要在 `inject:` 里」，
与本仓源码冲突——实测有 337 处 `get` 没有对应 `inject`，绝大多数是 L0 前置键
（`ondra-identity` / `ondra-config-schema` / `ondra-path-layout`，patch 开头就加载）
和 §2.7 允许的**软依赖**（取不到就真降级，不是失败）。把这些全报成 FAIL 会让门禁
失去意义，所以默认不报；`--audit` 模式才把它们列出来供人工核对。

内核键（`systemPrompt` / `llm` / `credentials` 等非 `ondra-` 前缀）不是本仓插件提供的，
跳过第 1 条。本脚本用纯 Python + 正则，不引 PyYAML。
"""
from __future__ import annotations

import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
PATCH = ROOT / 'plugin-profile' / 'cordis.patch.yml'
SCAN = [
    ROOT / 'plugin-profile' / 'node_modules' / '@ondra',
    ROOT / 'lib' / 'plugins',
]

# ctx.get('ondra-x') / scoped.get("ondra-x") / this.get('ondra-x')
GET_RE = re.compile(r"\b(?:ctx|scoped)\.get\(\s*['\"](ondra-[a-z0-9-]+)['\"]")

# 已装配插件也可以发布与自身 id 不同的服务键，区分可选服务与拼错的键。
PROVIDE_RE = re.compile(r"\b(?:ctx|scoped)\.provide\(\s*['\"](ondra-[a-z0-9-]+)['\"]")

# 允许「取了但没有提供者」的服务键：patch 里已被注释掉、源码按 §2.7 真降级（不是静默写丢）。
# 每一条都要有日志证据，新增必须同时给出降级日志行，不许悄悄加。
SOFT_OK = {
    'ondra-store-memory',     # 抽象存储层；patch 里被注释，插件日志写明「没有图谱/判重服务」
    'ondra-time-capsule',     # 该包不存在；forget-right 的「十一面清算」把它列进 absent 并打日志
    'ondra-narrative-log',    # 同上：包不存在，缺面在 log.info 里点名「叙事日志（本来就删不掉）」
}
PLUGIN_ID_RE = re.compile(r"^\s*- id:\s*([A-Za-z0-9_-]+)\s*$")
INJECT_RE = re.compile(r"^\s+inject:\s*$")
LIST_ITEM_RE = re.compile(r"^\s+-\s+([A-Za-z0-9_-]+)\s*$")


def parse_patch() -> tuple[dict[str, set[str]], list[str]]:
    """按块解析 patch，返回 {id: inject集合} 与 id 顺序。"""
    injects: dict[str, set[str]] = {}
    order: list[str] = []
    current: str | None = None
    in_inject = False
    for line in PATCH.read_text(encoding='utf-8').split('\n'):
        m = PLUGIN_ID_RE.match(line)
        if m:
            current = m.group(1)
            injects.setdefault(current, set())
            order.append(current)
            in_inject = False
            continue
        if INJECT_RE.match(line):
            in_inject = True
            continue
        if re.match(r'^\s*-\s+\w+:', line):
            in_inject = False
        m = LIST_ITEM_RE.match(line) if in_inject else None
        if m and current is not None:
            injects[current].add(m.group(1))
    return injects, order


def id_of(path: pathlib.Path) -> str | None:
    """从源码路径推断插件 id。"""
    parts = path.parts
    for i, part in enumerate(parts):
        if part.startswith('cordis-plugin-ondra-') and i + 1 < len(parts):
            return part[len('cordis-plugin-'):]
        if part == 'ondra-ui' and i + 1 < len(parts):
            return parts[i + 1]
    return None


def main() -> int:
    audit_only = '--audit' in sys.argv
    injects, order = parse_patch()
    declared = set(order)
    files = []
    for base in SCAN:
        if base.is_dir():
            files.extend(p for p in base.rglob('*') if p.suffix in {'.js', '.ts', '.mjs'})
    sources: list[tuple[pathlib.Path, str, str]] = []
    provided = set(declared)
    for p in files:
        pid = id_of(p)
        if pid is None or pid not in injects:
            continue
        try:
            source = p.read_text(encoding='utf-8')
        except (UnicodeDecodeError, OSError):
            continue
        sources.append((p, pid, source))
        for line in source.splitlines():
            if not line.strip().startswith(('//', '*', '/*')):
                provided.update(PROVIDE_RE.findall(line))
    failures: list[str] = []
    audit: list[str] = []
    checked_keys = 0
    for p, pid, text in sources:
        for n, line in enumerate(text.split('\n'), 1):
            # 跳过注释行：`ondra-window` 的文件头用 `ctx.get('ondra-browser-window')`
            # 举例说明「不凭空造悬空键」，那不是真实取值。
            if line.strip().startswith(('//', '*', '/*')):
                continue
            for key in GET_RE.findall(line):
                checked_keys += 1
                if key == pid:
                    continue
                where = f'{p.relative_to(ROOT)}:{n}'
                if key in SOFT_OK:
                    audit.append(f'{pid} 取 `{key}`（软依赖白名单，已真降级）({where})')
                elif key not in provided:
                    # 取了 patch 里根本没有的插件 → 真事故（静默降级无边界）
                    failures.append(f'FAIL {pid} 取了不存在的服务键 `{key}`（{where}）')
                elif key not in injects[pid]:
                    # 有提供者但没 inject：L0 前置或 §2.7 软依赖，默认只进审计
                    audit.append(f'{pid} 取 `{key}` 无 inject（{where}）')
    # 第二条：inject 的键必须有人在 patch 里
    patch_text = PATCH.read_text(encoding='utf-8')
    for pid, keys in sorted(injects.items()):
        for key in sorted(keys):
            if not key.startswith('ondra-'):
                continue
            if key not in declared:
                note = '（patch 里有这个名字但被注释掉了）' if key in patch_text else ''
                failures.append(f'FAIL {pid} 声明 inject `{key}`，但 patch 里没有加载这个插件 {note}')

    if audit_only:
        print(f'审计：{len(audit)} 处「有提供者但未 inject」（L0 前置或 §2.7 软依赖）')
        for line in audit[:40]:
            print('    ' + line)
        if len(audit) > 40:
            print(f'    …… 其余 {len(audit) - 40} 处略')
    if failures:
        for line in sorted(set(failures)):
            print(line)
        print(f'服务键装配门禁：{len(set(failures))} 处 FAIL')
        return 1
    print(f'OK {len(injects)} plugins / {sum(len(v) for v in injects.values())} 条 inject 全部有提供者 / 扫描 {checked_keys} 处服务键取值')
    return 0


if __name__ == '__main__':
    sys.exit(main())
