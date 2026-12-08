#!/usr/bin/env bash
# 体积回退告警：不阻断门禁，只报 warning。
# 手册验收线：runtime/macos-arm64 ≤ 175 MB。
# 超过时输出 GitHub Actions warning（CI 里可见，不标红）。
#
# ## 为什么不用 `du`
#
# 第一版是 `du -sm`，量的是**磁盘块占用**：一个 3KB 文件占 4KB 块，几千个小文件
# 就能凭空多出二十几 MB。内核从 dsh 0.2.1-rc.3 升到 0.2.2-rc.5 之后，文件数只涨
# 了 11%（5659 → 6274），`du` 读数却从 162MB 跳到 196MB —— 多出来的那 24MB 里
# 有 22MB 是块开销，永远不会出现在用户下载的 ZIP 里（ZIP 按字节压缩）。
#
# 验收线的本意是「发布包别太大」，所以量**字节和**；块大小随文件系统的
# `APFS`/`ext4`/`NTFS` 而变，那是本机的事，不是包的事。

set -euo pipefail

THRESHOLD_MB=175
RUNTIME_DIR="runtime/macos-arm64"

if [ ! -d "$RUNTIME_DIR" ]; then
  echo "::warning file=tool/check_volume.sh::$RUNTIME_DIR 不存在，跳过体积检查"
  exit 0
fi

# 字节和（不跟随符号链接：装配把重复副本换成了链接，跟随会重复计数）。
# 用 node 而不是 `du`/`stat`：三个平台的 `stat` 参数不一样，而装配本来就必须有 node。
SIZE_BYTES=$(node -e '
const fs = require("node:fs");
const path = require("node:path");
let total = 0;
const stack = [process.argv[1]];
while (stack.length > 0) {
  const cur = stack.pop();
  let stat;
  try { stat = fs.lstatSync(cur); } catch { continue; }
  if (stat.isSymbolicLink()) continue;
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(cur)) stack.push(path.join(cur, name));
  } else if (stat.isFile()) {
    total += stat.size;
  }
}
process.stdout.write(String(total));
' "$RUNTIME_DIR")

SIZE_MB=$(( SIZE_BYTES / 1048576 ))

if [ "$SIZE_MB" -gt "$THRESHOLD_MB" ]; then
  echo "::warning file=tool/check_volume.sh::$RUNTIME_DIR 体积 ${SIZE_MB} MB 超过验收线 ${THRESHOLD_MB} MB（字节和口径）"
else
  echo "体积检查通过：$RUNTIME_DIR = ${SIZE_MB} MB ≤ ${THRESHOLD_MB} MB（字节和口径，${SIZE_BYTES} 字节）"
fi

exit 0
