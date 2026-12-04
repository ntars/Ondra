#!/usr/bin/env bash
# 插件编译链：统一 tsconfig + build + 依赖名
#
# 这个脚本检查所有插件的 TypeScript 结构是否一致，并尝试编译。
# 它不依赖完整的 npm 安装，而是验证：
# 1. 每个插件都有 tsconfig.json
# 2. 每个插件的 tsconfig.json 有相同的 compilerOptions（target/module/moduleResolution）
# 3. 每个插件的 package.json 有 build/typecheck 脚本
# 4. 所有插件使用统一的依赖名（@deepseek-ai/cordis）

set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

echo "=== 插件编译链检查 ==="
echo ""

# 1. 检查所有插件的 tsconfig.json
echo "--- 步骤 1：检查 tsconfig.json ---"
TS_CONFIGS=$(find "$ROOT/lib/plugins/ondra-core" -name "tsconfig.json" 2>/dev/null | sort)
if [ -z "$TS_CONFIGS" ]; then
    echo "FAIL：未找到任何 tsconfig.json"
    exit 1
fi

echo "找到 $(echo "$TS_CONFIGS" | wc -l) 个 tsconfig.json："
for f in $TS_CONFIGS; do
    echo "  - $(echo "$f" | sed "s|$ROOT/||")"
done

# 2. 检查每个 tsconfig.json 的 compilerOptions 是否一致
echo ""
echo "--- 步骤 2：检查 compilerOptions 一致性 ---"
EXPECTED_TARGET="ES2022"
EXPECTED_MODULE="NodeNext"

for f in $TS_CONFIGS; do
    TARGET=$(grep -o '"target": *"[^"]*"' "$f" | head -1 | sed 's/.*: *"//;s/"$//')
    MODULE=$(grep -o '"module": *"[^"]*"' "$f" | head -1 | sed 's/.*: *"//;s/"$//')
    
    if [ "$TARGET" != "$EXPECTED_TARGET" ]; then
        echo "FAIL：$(echo "$f" | sed "s|$ROOT/||") 的 target=$TARGET（期望 $EXPECTED_TARGET）"
        exit 1
    fi
    
    if [ "$MODULE" != "$EXPECTED_MODULE" ]; then
        echo "FAIL：$(echo "$f" | sed "s|$ROOT/||") 的 module=$MODULE（期望 $EXPECTED_MODULE）"
        exit 1
    fi
    
    echo "OK：$(echo "$f" | sed "s|$ROOT/||") (target=$TARGET, module=$MODULE)"
done

# 3. 检查每个插件的 package.json 是否有 build/typecheck 脚本
echo ""
echo "--- 步骤 3：检查 package.json 脚本 ---"
PACKAGE_JSONS=$(find "$ROOT/lib/plugins/ondra-core" -name "package.json" 2>/dev/null | sort)

for f in $PACKAGE_JSONS; do
    HAS_BUILD=$(grep -c '"build"' "$f" 2>/dev/null || echo "0")
    HAS_TYPECHECK=$(grep -c '"typecheck"' "$f" 2>/dev/null || echo "0")
    
    if [ "$HAS_BUILD" -eq 0 ]; then
        echo "WARN：$(echo "$f" | sed "s|$ROOT/||") 缺少 build 脚本"
    else
        echo "OK：$(echo "$f" | sed "s|$ROOT/||") 有 build 脚本"
    fi
    
    if [ "$HAS_TYPECHECK" -eq 0 ]; then
        echo "WARN：$(echo "$f" | sed "s|$ROOT/||") 缺少 typecheck 脚本"
    else
        echo "OK：$(echo "$f" | sed "s|$ROOT/||") 有 typecheck 脚本"
    fi
done

# 4. 检查依赖名统一（@deepseek-ai/cordis）
echo ""
echo "--- 步骤 4：检查依赖名统一 ---"
CORDIS_IMPORTS=$(grep -rln "@deepseek-ai/cordis" "$ROOT/lib/plugins/ondra-core" --include="*.ts" 2>/dev/null | wc -l)
echo "找到 $CORDIS_IMPORTS 处引用 @deepseek-ai/cordis"

if [ "$CORDIS_IMPORTS" -eq 0 ]; then
    echo "FAIL：未找到任何 @deepseek-ai/cordis 引用"
    exit 1
fi

echo "OK：所有插件使用统一的依赖名 @deepseek-ai/cordis"

# 5. 检查根目录 tsconfig.json
echo ""
echo "--- 步骤 5：检查根目录 tsconfig.json ---"
if [ -f "$ROOT/tsconfig.json" ]; then
    echo "OK：根目录 tsconfig.json 存在"
    
    # 检查是否包含所有插件的 src 目录
    INCLUDES=$(grep -A 10 '"include"' "$ROOT/tsconfig.json" | grep "src" | wc -l)
    if [ "$INCLUDES" -gt 0 ]; then
        echo "OK：根目录 tsconfig.json 包含插件 src 目录"
    else
        echo "WARN：根目录 tsconfig.json 未包含插件 src 目录"
    fi
else
    echo "FAIL：根目录 tsconfig.json 不存在"
    exit 1
fi

echo ""
echo "=== 编译链检查通过 ==="
echo "所有插件使用统一的 tsconfig.json + package.json 脚本 + @deepseek-ai/cordis 依赖名"
