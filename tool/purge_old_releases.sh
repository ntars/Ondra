#!/usr/bin/env bash
# 删除 GitHub 上 v1.0.0 之外的全部 Release（连同其 tag）。
#
# 为什么需要它：`git push --delete` 只删 tag，Release 是独立对象。删了 tag 之后
# 那些 Release 会变成「挂在已删除 tag 上」的悬空条目，页面还在、点进去 404。
# 要「发行版列表只剩 1.0.0」，必须删 Release 本身。
#
# 用法：
#   gh auth login                      # 需要 repo 权限（或 GH_TOKEN 环境变量）
#   ./tool/purge_old_releases.sh       # 先看会删什么（dry-run，默认）
#   ./tool/purge_old_releases.sh --yes # 真删
#
# 保留清单只有 KEEP 一个值。要保留多个就空格分开：KEEP="v1.0.0 v1.1.0"

set -uo pipefail

REPO="ntars/Ondra"
KEEP="v1.0.0"
CONFIRM="${1:-}"

if ! command -v gh >/dev/null 2>&1; then
    echo "FAIL 没装 gh（brew install gh）" >&2
    exit 1
fi

if ! gh auth status >/dev/null 2>&1; then
    echo "FAIL gh 未登录：先跑 gh auth login，或设 GH_TOKEN" >&2
    exit 1
fi

# 列出全部 release 的 tag 名。用 --limit 一次取够，避免分页漏几条。
mapfile -t ALL < <(gh release list --repo "$REPO" --limit 200 --json tagName --jq '.[].tagName')

if [ "${#ALL[@]}" -eq 0 ]; then
    echo "OK 远端没有 Release"
    exit 0
fi

DOOMED=()
for tag in "${ALL[@]}"; do
    skip=0
    for keep in $KEEP; do
        [ "$tag" = "$keep" ] && skip=1
    done
    [ "$skip" -eq 0 ] && DOOMED+=("$tag")
done

echo "共 ${#ALL[@]} 个 Release，保留：$KEEP"
if [ "${#DOOMED[@]}" -eq 0 ]; then
    echo "OK 没有需要删除的"
    exit 0
fi

echo "待删 ${#DOOMED[@]} 个："
printf '  %s\n' "${DOOMED[@]}"

if [ "$CONFIRM" != "--yes" ]; then
    echo
    echo "（dry-run）真要删就加 --yes"
    exit 0
fi

failed=0
for tag in "${DOOMED[@]}"; do
    if gh release delete "$tag" --repo "$REPO" --yes --cleanup-tag 2>/dev/null; then
        echo "OK   $tag（Release + tag 已删）"
    elif gh release delete "$tag" --repo "$REPO" --yes 2>/dev/null; then
        # 没有对应 tag 时 --cleanup-tag 会失败，退回只删 Release
        echo "OK   $tag（Release 已删，tag 本就不在）"
    else
        echo "FAIL $tag"
        failed=$((failed + 1))
    fi
done

echo
if [ "$failed" -gt 0 ]; then
    echo "FAIL $failed 个没删掉"
    exit 1
fi
echo "OK 全部删除完成，剩余 Release："
gh release list --repo "$REPO" --limit 20