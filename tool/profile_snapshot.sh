#!/usr/bin/env bash
# 运行态 profile 的快照 / 回滚。
#
# 为什么需要它：P3 的每一步（试点合并版、装垫片、换键名）都是**在真实运行态上**动刀。
# 手册 P3-03 的验收第一句是「每步可回滚」——那就得有一个「回滚」是一个命令的东西，
# 否则「可回滚」只是嘴上说说。
#
# 只快照会变的那两处（`cordis.patch.yml` 与 `node_modules/@ondra`，合计约 6MB），
# 不 tar 整包：整包会把用户数据卷进来，回滚时连带把数据也退回去——那比不回滚更糟。
#
# 用法：
#   tool/profile_snapshot.sh save            打一份快照，打印路径与 sha256
#   tool/profile_snapshot.sh list            列出已有快照
#   tool/profile_snapshot.sh restore <文件>  回滚（先自动再存一份「回滚前」快照）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROFILE="${ONDRA_PROFILE_DIR:-$HOME/.ondra/dsh/profiles/ondra}"
SNAP_DIR="${ONDRA_SNAPSHOT_DIR:-$HOME/.ondra/snapshots}"

if [ ! -d "$PROFILE" ]; then
  echo "找不到运行态 profile：$PROFILE" >&2
  exit 1
fi
mkdir -p "$SNAP_DIR"

case "${1:-}" in
  save)
    stamp="$(date +%Y%m%d-%H%M%S)"
    out="$SNAP_DIR/profile-$stamp.tar.gz"
    tar -czf "$out" -C "$PROFILE" cordis.patch.yml node_modules/@ondra
    echo "$out"
    shasum -a 256 "$out" | awk '{print $1}'
    du -h "$out" | awk '{print "大小 " $1}'
    ;;
  list)
    ls -1t "$SNAP_DIR"/profile-*.tar.gz 2>/dev/null || echo "（还没有快照）"
    ;;
  restore)
    src="${2:?用法：profile_snapshot.sh restore <快照文件>}"
    # 删除前先确认解析出来的绝对路径真的是那个快照文件。
    abs="$(cd "$(dirname "$src")" && pwd)/$(basename "$src")"
    if [ ! -f "$abs" ]; then
      echo "快照不存在：$abs" >&2
      exit 1
    fi
    case "$abs" in
      "$SNAP_DIR"/*.tar.gz) ;;
      *) echo "拒绝：快照必须在 $SNAP_DIR 下（收到 $abs）" >&2; exit 1 ;;
    esac
    # 回滚本身也可能滚错，所以先把「现在」也存一份。
    "$0" save >/dev/null
    tar -xzf "$abs" -C "$PROFILE"
    echo "已回滚：$abs → $PROFILE"
    shasum -a 256 "$PROFILE/cordis.patch.yml" | awk '{print "patch.yml sha256 " $1}'
    ;;
  *)
    echo "用法：$0 {save|list|restore <文件>}" >&2
    exit 2
    ;;
esac