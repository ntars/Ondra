#!/usr/bin/env python3
"""插件依赖图门禁（手册 §6.9.7 · R-ON-02）。

纯 Python、无第三方依赖。检查六件事，任何一条不过就 `FAIL <id> <原因>` 并以 1 退出：

1. **`id` 与目录名一致**——依赖图、装载、配置段都按 id 走，名字对不上就是两套真源。
2. **`layer` 与所在分类目录一致**——`ondra-core/` 下只能是 `core`，
   `ondra-extensions/` 下只能是 `extensions`，`ondra-custom/` 下只能是 `custom`。
3. **`core/` 下 `closable` 全 false**——核心插件不可关闭（LAYOUT §一）。
4. **`depends` 不许指向不存在的 id**——拓扑排序的前提。
5. **不许有环**——有环就打环链（`a → b → a`），而不是只打一句「有环」。
6. **`kind` 合法**——`implementation` / `declaration`（与 `check_layout.py` 同口径）。

另外报一条**顺序提示**（不算 FAIL）：`store` 这类「别人都在等它」的插件如果排在很多插件之后，
只是提示，因为真实装载顺序由 `cordis.patch.yml` 的 `inject` 拓扑决定，不是本脚本能改的。

用法：
    python3 tool/check_plugin_dag.py            # 严格：任一条不过 → exit 1
    python3 tool/check_plugin_dag.py --report   # 只报数据，恒 exit 0（给 CI 之外的人看现状）
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PLUGINS = ROOT / "lib" / "plugins"

# 分类目录 → 该目录下允许的 layer 值。
LAYER_OF_DIR = {
    "ondra-core": "core",
    "ondra-extensions": "extensions",
    "ondra-custom": "custom",
}
VALID_KINDS = {"implementation", "declaration"}


def collect() -> dict[str, dict]:
    """扫出所有 plugin.json，返回 id → {清单, 目录, 分类}。"""
    found: dict[str, dict] = {}
    for manifest in sorted(PLUGINS.rglob("plugin.json")):
        parts = manifest.relative_to(PLUGINS).parts
        if len(parts) < 2:
            continue
        category = parts[0]
        if category not in LAYER_OF_DIR:
            continue
        try:
            doc = json.loads(manifest.read_text(encoding="utf-8"))
        except json.JSONDecodeError as error:
            found[manifest.parent.name] = {"doc": {}, "dir": manifest.parent, "category": category, "error": str(error)}
            continue
        found[manifest.parent.name] = {"doc": doc, "dir": manifest.parent, "category": category}
    return found


def find_cycles(edges: dict[str, list[str]]) -> list[list[str]]:
    """DFS 找环，返回环链（每个环只报一次）。"""
    WHITE, GRAY, BLACK = 0, 1, 2
    state = {node: WHITE for node in edges}
    stack: list[str] = []
    cycles: list[list[str]] = []

    def visit(node: str) -> None:
        state[node] = GRAY
        stack.append(node)
        for nxt in edges.get(node, []):
            if nxt not in state:
                continue
            if state[nxt] == GRAY:
                start = stack.index(nxt)
                cycles.append(stack[start:] + [nxt])
            elif state[nxt] == WHITE:
                visit(nxt)
        stack.pop()
        state[node] = BLACK

    for node in list(edges):
        if state[node] == WHITE:
            visit(node)
    return cycles


def main(argv: list[str]) -> int:
    report_only = "--report" in argv
    plugins = collect()
    failures: list[str] = []
    edges: dict[str, list[str]] = {}

    for name, item in sorted(plugins.items()):
        doc = item["doc"]
        if "error" in item:
            failures.append(f"FAIL {name} plugin.json 解析失败：{item['error']}")
            continue
        pid = doc.get("id")
        if pid != name:
            failures.append(f"FAIL {name} id 与目录名不一致（id={pid}）")
        expected_layer = LAYER_OF_DIR[item["category"]]
        if doc.get("layer") != expected_layer:
            failures.append(f"FAIL {name} layer={doc.get('layer')} 与目录 {item['category']} 不符（应为 {expected_layer}）")
        if item["category"] == "ondra-core" and doc.get("closable") is not False:
            failures.append(f"FAIL {name} 在 ondra-core/ 下却 closable={doc.get('closable')}（核心插件不可关闭）")
        kind = doc.get("kind")
        if kind not in VALID_KINDS:
            failures.append(f"FAIL {name} kind={kind}（只认 {' / '.join(sorted(VALID_KINDS))}）")
        depends = doc.get("depends", [])
        if not isinstance(depends, list):
            failures.append(f"FAIL {name} depends 不是数组")
            depends = []
        edges[name] = [dep for dep in depends if isinstance(dep, str)]

    known = set(edges)
    for name, deps in edges.items():
        for dep in deps:
            if dep not in known:
                failures.append(f"FAIL {name} depends 指向不存在的 id `{dep}`")

    for cycle in find_cycles(edges):
        failures.append(f"FAIL {' → '.join(cycle)} 依赖成环")

    if report_only:
        print(f"插件 {len(plugins)} 个，依赖边 {sum(len(v) for v in edges.values())} 条")
        for name in sorted(edges):
            if edges[name]:
                print(f"  {name} ← {', '.join(edges[name])}")
        if failures:
            print(f"\n（report 模式）会发现 {len(failures)} 处问题：")
            for line in failures:
                print(f"  {line}")
        else:
            print("\n（report 模式）无问题")
        return 0

    if failures:
        for line in failures:
            print(line)
        return 1
    print(f"OK {len(plugins)} plugins")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))