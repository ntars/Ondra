#!/usr/bin/env bash
# 合并版插件的编译链：把每个 `lib/plugins/**/src` 编成**同包**的 `lib/`。
#
# 为什么需要一个脚本而不是一个根 tsconfig：
# 这套源码是「一个目录一个包」，`src/` 与 `lib/` 同层（`pkg/src/x.ts` → `pkg/lib/x.js`）。
# 单个根 tsconfig 只有一个 `outDir`，做不到「每包输出到自己的 lib」（`outDir` 不会把
# 路径里的 `src` 换成 `lib`）。所以按包各跑一次 `tsc -p tsconfig.json`。
#
# 为什么临时装 typescript：本仓库不把 node_modules 提交进来，也不想让 `lib/` 的产物
# 依赖某个全局版本。装到临时目录、跑完就删，`typecheck_plugins.sh` 用的是同一套做法。
#
# 用法：
#   tool/build_plugins.sh               # 就地编译，产物落进各包 lib/
#   tool/build_plugins.sh --out /tmp/x  # 干跑：编到 /tmp/x/<相对路径>，不碰仓库
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

OUT=""
if [ "${1:-}" = "--out" ]; then
  OUT="${2:?--out 需要一个目录}"
  mkdir -p "$OUT"
fi

# 与 typecheck_plugins.sh 同一个 TypeScript 版本：两处若版本不同，
# 「自检过了、编出来不认」会变成一条查不出来的漂移。
npm install --prefix "$WORK" --silent --no-audit --no-fund typescript@5.6 @types/node >/dev/null 2>&1
TSC="$WORK/node_modules/.bin/tsc"
TYPES="$WORK/node_modules/@types"

# `@deepseek-ai/cordis` 的**最小声明**：本仓库没有 dsh-base 工作区，
# 装不出真实类型。stub 只覆盖插件真正用到的表面（少一个成员名，编译期就报，
# 不必等到运行时加载失败）。与 `typecheck_plugins.sh` 里那份必须是同一形状。
#
# 塞进 `@types` 目录是刻意的：`--typeRoots` 下每个包都会被自动包含，
# 不必给 17 个包的 tsconfig 各写一遍 `include`（那会让 stub 路径变成新的真源）。
mkdir -p "$TYPES/ondra-cordis-stub"
cat > "$TYPES/ondra-cordis-stub/index.d.ts" <<'TS'
declare module '@deepseek-ai/cordis' {
  export interface Context {
    effect(fn: () => (() => void) | void, label?: string): void
    on(event: string, listener: (...args: any[]) => any): () => void
    get(name: string): any
    provide(name: string, value: unknown): void
  }
  export class Service {
    protected readonly ctx: Context
    constructor(ctx: Context, key?: string)
  }
  const _default: unknown
  export default _default
}
TS

built=0
skipped=0
failed=0
failed_list=""

compile_one() {
  local pkg="$1"
  local rel="${pkg#"$ROOT"/}"
  local args=(-p "$pkg/tsconfig.json" --typeRoots "$TYPES")
  if [ -n "$OUT" ]; then
    args+=(--outDir "$OUT/$rel")
  fi
  if "$TSC" "${args[@]}" 2>"$WORK/last.err"; then
    # 就地编译时产物落在 `pkg/lib`；干跑时 `--outDir` 指向 `$OUT/$rel`，
    # 那一层**不叫 lib**（outDir 就是最终目录，不会再多套一层）。
    local dir="$pkg/lib"
    if [ -n "$OUT" ]; then dir="$OUT/$rel"; fi
    local count
    # `find` 找不到目录会返回非 0，配 `pipefail` 会让整条命令失败、脚本直接退出——
    # 「编译没产物」这种要报出来的情况反而会变成静默中止。所以显式吞掉 find 的退出码。
    count=$({ find "$dir" -maxdepth 1 -name '*.js' 2>/dev/null || true; } | wc -l | tr -d ' ')
    if [ "$count" = "0" ]; then
      failed=$((failed + 1))
      failed_list="$failed_list\n  ${rel}（编译没报错但没有产物）"
    else
      built=$((built + 1))
      printf '  %-72s %s 个 js\n' "$rel" "$count"
    fi
  else
    failed=$((failed + 1))
    failed_list="$failed_list\n  ${rel}（tsc 失败，见下）"
    sed -n '1,6p' "$WORK/last.err" | sed 's/^/      /'
  fi
}

echo "== 编译合并版插件 =="
while IFS= read -r src; do
  pkg="${src%/src}"
  # 框架本体（cordis/cosmokit）不属于「合并版插件」：它 extends 一个仓库里没有的
  # `lib/tsconfig.base.json`，且产物由上游发布，不在本仓编译。
  case "$pkg" in
    "$ROOT/lib/plugins/cordis") echo "  跳过 lib/plugins/cordis（框架本体，上游发布）"; continue ;;
  esac
  if [ ! -f "$pkg/tsconfig.json" ]; then
    skipped=$((skipped + 1))
    echo "  跳过 ${pkg#"$ROOT"/}（无 tsconfig.json）"
    continue
  fi
  compile_one "$pkg"
done < <(find "$ROOT/lib/plugins" -type d -name src | sort)

echo
echo "编译 ${built} 个包，跳过 ${skipped} 个，失败 ${failed} 个"
if [ "$failed" -gt 0 ]; then
  printf "失败清单：${failed_list}\n"
  exit 1
fi
if [ -n "$OUT" ]; then
  echo "（干跑：产物在 ${OUT}，仓库未改动）"
else
  echo "产物已落进各包 lib/"
fi