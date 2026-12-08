#!/usr/bin/env python3
"""关系字面量门禁：源码里 `relation in (...)` 用到的值必须在枚举内。

为什么需要它：`scoreForFact` 有一条
`select count(*) ... where relation in ('concession','refuse')`，
而手册 §6.1.2 的枚举是 `{same_topic, cooccur, approved, surreal}`——
`concession` / `refuse` 根本写不进库，这条 SQL **永远是 0**，
`open_links` 因子因此恒为常数。这种"查一个不存在的值"不会报错，
只会让某个因子悄悄失去作用，属于最难发现的一类。

判定口径：只扫 `relation in ('a','b')` / `relation = 'a'` 这类**字面量比较**，
不扫变量、不扫参数化查询（那些没法静态判）。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PLUGINS = ROOT / "plugin-profile" / "node_modules" / "@ondra"
TYPES = PLUGINS / "cordis-plugin-ondra-memory-graph" / "lib" / "types.js"

# `relation in ('a','b')` / `relation = 'a'`（忽略大小写、容忍多余空格）
# `(?<![A-Za-z_])` 必须加：`TABLE_RELATION = 'emotion_relation_state'` 里的 `RELATION`
# 是常量名的一部分，不是列名，不加边界会误报。
IN_RE = re.compile(r"(?<![A-Za-z0-9_])relation\s+in\s*\(([^)]*)\)", re.IGNORECASE)
EQ_RE = re.compile(r"(?<![A-Za-z0-9_])relation\s*=\s*'([^']+)'", re.IGNORECASE)
LITERAL_RE = re.compile(r"'([^']+)'")

# 已知缺口：手册内部打架，且**不臆造**地留着。
#
# §6.1.2 的枚举是四个值 `{same_topic, cooccur, approved, surreal}`；
# §6.3.4 的 `open_links` 偏偏用 `concession` / `refuse` 判「未结关联」。
# 两个定义不可能同时成立：要么枚举里没有这两个值（那这条 SQL 永远是 0），
# 要么这两个值写不进库（`memory-graph` 的 `link()` 会以 `bad-relation` 拒收）。
#
# 手册没给这两个关系的权重，`RELATION_PRESETS` 的注释也写明「第四条边的名字在
# 手册与语料里都不存在，本插件不编一个假名字」。所以这里**不补权重、不改枚举**，
# 只把缺口登记成事实：`open_links` 因子当前恒为 0，六因子里它不参与。
# 裁决一旦下来（补权重 or 改 open_links 判据），删掉这一条即可。
KNOWN_GAPS = {
    ("cordis-plugin-ondra-memory-core/lib/repository.js", "concession"),
    ("cordis-plugin-ondra-memory-core/lib/repository.js", "refuse"),
}


def relations() -> list[str]:
    """从 types.js 的 `RELATIONS` 读枚举真值（单一真源，不在这里抄一份）。"""
    text = TYPES.read_text(encoding="utf-8")
    match = re.search(r"export const RELATIONS\s*=\s*Object\.freeze\(Object\.keys\(([^)]*)\)\)", text)
    if match is None:
        raise SystemExit("FAIL 读不到 RELATIONS 定义（types.js 结构变了）")
    block = re.search(r"RELATION_PRESETS\s*=\s*Object\.freeze\(\{(.*?)\n\}\)", text, re.DOTALL)
    if block is None:
        raise SystemExit("FAIL 读不到 RELATION_PRESETS 定义")
    return re.findall(r"^\s{4}([a-z_]+):", block.group(1), re.MULTILINE)


def main() -> int:
    known = set(relations())
    if not known:
        raise SystemExit("FAIL 枚举为空")
    failures: list[str] = []
    gaps: list[str] = []
    scanned = 0
    literals = 0
    for path in sorted(PLUGINS.rglob("*.js")):
        # 只看插件自身的源码：`@ondra/*/lib/*.js`。
        # 注意不能写 `"/node_modules/" in str(path)`——那会把**全部**路径都排除掉
        # （前缀就是 node_modules），扫 0 个文件然后报 OK，是最典型的假通过。
        parts = path.relative_to(PLUGINS).parts
        if "node_modules" in parts or "lib" not in parts:
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        scanned += 1
        for number, line in enumerate(text.split("\n"), 1):
            stripped = line.strip()
            if stripped.startswith(("//", "*", "/*")):
                continue
            for match in IN_RE.finditer(line):
                for value in LITERAL_RE.findall(match.group(1)):
                    literals += 1
                    if value not in known:
                        rel = path.relative_to(ROOT)
                        key = (path.relative_to(PLUGINS).as_posix(), value)
                        if key in KNOWN_GAPS:
                            gaps.append(f"WARN {rel}:{number} 已知缺口 relation「{value}」：手册定义冲突，未补")
                            continue
                        failures.append(
                            f"FAIL {rel}:{number} 查了不存在的 relation「{value}」"
                            f"（枚举只有 {', '.join(sorted(known))}）——这条查询永远是 0"
                        )
            for value in EQ_RE.findall(line):
                literals += 1
                if value not in known:
                    rel = path.relative_to(ROOT)
                    failures.append(
                        f"FAIL {rel}:{number} 比较了不存在的 relation「{value}」"
                    )
    if gaps:
        print("\n".join(gaps))
    if failures:
        print("\n".join(failures))
        print(f"FAIL 关系字面量门禁：{len(failures)} 处取值不在枚举内")
        return 1
    extra = f"，{len(gaps)} 处已知缺口" if gaps else ""
    print(f"OK 关系字面量：扫 {scanned} 个文件 / {literals} 处字面量，全部在枚举 {sorted(known)} 内{extra}")
    return 0


if __name__ == "__main__":
    sys.exit(main())