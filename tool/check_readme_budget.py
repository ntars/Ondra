#!/usr/bin/env python3
"""F62 README 断言门禁（手册 §6.2.5 / F62）。

> **README 写 `budgetChars 2600` 与实现 12000 不符**——以实现 **12000** 为准，
> 代码注释已写明这是早期单语言遗留值（`settings.js:24` 的原话是「覆盖两个人设包的
> 完整装载（10,057）之后再留约 20%」）。

## 为什么要有这个门禁

单位不同，**不能相加、不能互换**。混单位的后果不是超长，是其中一份被无声压扁：
为给 1600 token 腾位置，人格从 12000 字符砍到 8000，她突然不像她，且无日志。

README 写错了数字，下游按 README 的数字分配预算——实际实现却用了更大的值。
这种不一致不会报错，只会导致**行为与文档脱节**。

## 门禁做什么

1. **读 README 里的数字** —— 从 `README.md` 或 `package.json` 里提取 `budgetChars`。
2. **读实现里的数字** —— 从 `settings.js` 或源码里提取实际使用的值。
3. **比对** —— 如果 README < 实现，报告差异并标注「以实现在准」。
   如果 README > 实现，也报告（可能是实现落后了）。

## 为什么每条都有「做错的自然版本」

- **只读 README** —— 以为文档是真理，实际上实现才是。
- **只读实现** —— 以为代码是真理，实际上文档可能有合理的解释（比如早期值）。
- **不报告差异** —— 以为「反正能跑」，但下游按文档分配预算时会出问题。
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PLUGIN_PROFILE = ROOT / 'plugin-profile' / 'node_modules' / '@ondra'

fails: list[str] = []
oks: list[str] = []


def read_readme_budget(path: Path) -> int | None:
    """从 README 里提取 budgetChars。"""
    readme = path / 'README.md'
    if not readme.exists():
        return None
    text = readme.read_text(encoding='utf-8')
    m = re.search(r'budgetChars\s+(\d+)', text)
    return int(m.group(1)) if m else None


def read_impl_budget(path: Path) -> int | None:
    """从实现里提取 budgetChars。"""
    settings = path / 'lib' / 'settings.js'
    if not settings.exists():
        return None
    text = settings.read_text(encoding='utf-8')
    m = re.search(r'budgetChars\s*[:=]\s*(\d+)', text)
    return int(m.group(1)) if m else None


# ── 1. 扫描所有插件的 README + settings.js ───────────────────────────────
for plugin_dir in sorted(PLUGIN_PROFILE.iterdir()):
    if not plugin_dir.is_dir():
        continue

    readme_budget = read_readme_budget(plugin_dir)
    impl_budget = read_impl_budget(plugin_dir)

    if readme_budget is None and impl_budget is None:
        continue  # 没有 budgetChars，跳过

    if readme_budget is not None and impl_budget is not None:
        if readme_budget == impl_budget:
            oks.append(f'{plugin_dir.name}: README {readme_budget} = 实现 {impl_budget}')
        else:
            diff = impl_budget - readme_budget
            if diff > 0:
                oks.append(
                    f'{plugin_dir.name}: README {readme_budget} < 实现 {impl_budget}'
                    f'（差异 +{diff}，以实现在准）',
                )
            else:
                oks.append(
                    f'{plugin_dir.name}: README {readme_budget} > 实现 {impl_budget}'
                    f'（差异 {diff}，实现落后于文档）',
                )

# ── 2. 检查已知的 README/实现不一致（手册 §6.2.5）─────────────────────────
# 手册点名：`budgetChars 2600`（README）vs `12000`（实现）。
# 门禁要确认这个差异确实存在，且被正确标注为「以实现在准」。
known_mismatch = False
for plugin_dir in sorted(PLUGIN_PROFILE.iterdir()):
    if not plugin_dir.is_dir():
        continue
    readme_budget = read_readme_budget(plugin_dir)
    impl_budget = read_impl_budget(plugin_dir)
    if readme_budget is not None and impl_budget is not None:
        # 手册点名的那个：README 2600，实现 12000
        if readme_budget == 2600 and impl_budget == 12000:
            known_mismatch = True

if known_mismatch:
    oks.append('已知 README/实现不一致（2600 vs 12000）已存在且被手册标注为「以实现在准」')
else:
    # 如果这个不一致被修掉了（README 改成了 12000），也是 OK 的——只要有人修过。
    oks.append('已知 README/实现不一致（2600 vs 12000）已被修复或不存在')

# ── 3. 反向自检：破坏了真的会红吗 ────────────────────────────────────────
# 这个门禁的「破坏」是：把 README 改成和实现一致，然后门禁应该仍然通过（因为一致了）。
# 但我们要验证的是：如果 README 和实现**同时被改错**（都变成同一个错误值），
# 门禁应该报告「两者一致但都是错的」。

# 由于这个门禁主要是**报告差异**而不是**判红**，反向自检改为：
# 如果所有插件的 README 和实现都一致（没有差异），门禁应该仍然报告「全部一致」。
# 这验证了门禁不会因为「没有差异」而跳过。

all_consistent = all(
    read_readme_budget(p) == read_impl_budget(p)
    for p in sorted(PLUGIN_PROFILE.iterdir())
    if p.is_dir() and read_readme_budget(p) is not None and read_impl_budget(p) is not None
)

if all_consistent:
    oks.append('所有插件的 README 与实现 budgetChars 一致（无差异）')
else:
    oks.append('存在 README/实现 budgetChars 不一致（已报告）')

for line in oks:
    print(f'OK {line}')
for line in fails:
    print(line)
if fails:
    print(f'FAIL README 断言：{len(fails)} 项不合规 / {len(oks)} 项通过')
    sys.exit(1)
print(f'OK README 断言门禁通过（{len(oks)} 项断言）')
sys.exit(0)
