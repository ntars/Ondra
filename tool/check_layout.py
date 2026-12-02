#!/usr/bin/env python3
"""目录与清单一致（手册 P3-04 的判据）。

四类不一致，每类都能单独判红：

1. **清单缺项**：磁盘上有 `plugin.json` 的插件目录，`LAYOUT.md` 里必须提到它。
2. **幽灵条目**：`LAYOUT.md` 里以插件形态出现的 `ondra-xxx`，磁盘上必须有对应目录
   （已知非插件的分类名与「已删除」标注由两份白名单显式排除，不靠猜）。
3. **kind 与实现不符**：
   - `kind: implementation` 必须有 `src/`（内核侧 TS）或 `ui/`（Flutter 投影）；
   - `kind: declaration` **不得**有 `src/`（手册 §2.2 R4：声明型插件不许有逻辑）。
4. **id 与目录名不符**：`plugin.json` 的 `id` 必须等于目录名（否则依赖图与装载都按错名字走）。

退出码：全部一致 → 0；任一条不一致 → 1（并逐条打印）。这样它能直接进 CI，
也能在 P3-06 的门禁里被当成一个 gate 调用。
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CORE = ROOT / "lib" / "plugins" / "ondra-core"
LAYOUT = ROOT / "lib" / "plugins" / "LAYOUT.md"

# 分类目录：树的组织者，不是插件。
CATEGORY_NAMES = {
    "ondra-core",
    "ondra-extensions",
    "dsh-base",
    "ondra-custom",
    "ondra-ui",
    # 容器目录：自己不是插件，子插件（log-dialog / log-plugin / log-system）在里面。
    "ondra-logs",
}
# 文档里明确写了「已删除」、但为了说清「为什么删」而保留在正文里的名字。
# 这不是宽容，是精确：白名单外的任何幽灵条目都算不一致。
DELETED_NAMES = {"ondra-flutter", "ondra-knowledge", "ondra-xxx", "ondra-breath"}


def plugin_dirs() -> dict[str, dict]:
    """所有带 `plugin.json` 的插件目录 → 其清单。"""
    found: dict[str, dict] = {}
    for manifest in sorted(CORE.rglob("plugin.json")):
        try:
            doc = json.loads(manifest.read_text(encoding="utf-8"))
        except json.JSONDecodeError as error:
            print(f"[清单解析失败] {manifest.relative_to(ROOT)}: {error}")
            found[manifest.parent.name] = {}
            continue
        found[manifest.parent.name] = doc
    return found


def main() -> int:
    problems: list[str] = []
    if not LAYOUT.exists():
        print(f"找不到清单：{LAYOUT.relative_to(ROOT)}")
        return 1
    layout_text = LAYOUT.read_text(encoding="utf-8")
    mentioned = set(re.findall(r"ondra-[a-z0-9-]+", layout_text))
    plugins = plugin_dirs()

    # 1. 清单缺项
    for name in sorted(plugins):
        if name not in mentioned:
            problems.append(f"[清单缺项] 磁盘有插件目录 `{name}`，LAYOUT.md 里没有提到它")

    # 2. 幽灵条目
    for name in sorted(mentioned - set(plugins)):
        if name in CATEGORY_NAMES or name in DELETED_NAMES:
            continue
        problems.append(f"[幽灵条目] LAYOUT.md 提到 `{name}`，但 `lib/plugins/ondra-core/` 下没有这个插件目录")

    # 3. kind 与实现不符　4. id 与目录名不符
    for name, doc in sorted(plugins.items()):
        directory = CORE.rglob(f"{name}/plugin.json")
        home = next(directory).parent
        kind = doc.get("kind")
        has_src = (home / "src").is_dir()
        has_ui = (home / "ui").is_dir()
        if kind is None:
            problems.append(f"[kind 缺失] `{name}/plugin.json` 没有 kind 字段（implementation / declaration）")
        elif kind == "implementation":
            if not has_src and not has_ui:
                problems.append(f"[kind 不符] `{name}` 标了 implementation，但既没有 src/ 也没有 ui/")
        elif kind == "declaration":
            if has_src:
                problems.append(f"[kind 不符] `{name}` 标了 declaration，却有 src/ —— 手册 §2.2 R4 说声明型不许有逻辑")
        else:
            problems.append(f"[kind 未知] `{name}` 的 kind=`{kind}`（只认 implementation / declaration）")
        if doc.get("id") != name:
            problems.append(f"[id 不符] `{name}/plugin.json` 的 id 是 `{doc.get('id')}`，与目录名不一致")

    # 汇总
    impl = sum(1 for doc in plugins.values() if doc.get("kind") == "implementation")
    decl = sum(1 for doc in plugins.values() if doc.get("kind") == "declaration")
    print(f"插件目录 {len(plugins)} 个：implementation {impl} / declaration {decl}")
    print(f"LAYOUT.md 提到的名字 {len(mentioned)} 个")
    if problems:
        print(f"\n发现 {len(problems)} 处不一致：")
        for line in problems:
            print(f"  {line}")
        return 1
    print("目录与清单一致")
    return 0


if __name__ == "__main__":
    sys.exit(main())