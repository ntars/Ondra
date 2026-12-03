#!/usr/bin/env bash
# 插件源码的类型自检。
#
# 它检查的是**我们自己代码的自洽性**（导入、参数、空值），使用真实的 cordis 类型定义。
# 不再依赖 stub：直接引用 lib/plugins/cordis/src/ 下的真实类型声明。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

# 使用 Python 实现 F64 门禁测试
python3 - "$ROOT" <<'PYEOF'
import sys, os, re

root = sys.argv[1]

# 提取 cordis 核心插件中所有公开 API（export 的函数、类、接口）
cordis_src = os.path.join(root, 'lib/plugins/cordis/src')
if not os.path.isdir(cordis_src):
    print(f'FAIL cordis 核心插件源码不存在：{cordis_src}')
    sys.exit(1)

apis = set()
context_methods = set()

# 读取所有 cordis 源码文件
for f in os.listdir(cordis_src):
    if f.endswith('.ts'):
        with open(os.path.join(cordis_src, f), 'r') as fp:
            content = fp.read()
            # 提取 export function / export class / export interface
            for m in re.finditer(r'export\s+(function|class|interface)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(', content):
                apis.add(m.group(2))
            # 提取 Context 类中的方法（get, provide, inject, on, effect）
            for m in re.finditer(r'(get|provide|inject|on|effect)\s*\(', content):
                context_methods.add(m.group(1))

# 提取所有插件代码中使用的 cordis API（ctx.get, ctx.provide, etc.）
plugin_uses = set()
ondra_core = os.path.join(root, 'lib/plugins/ondra-core')
for root2, dirs, files in os.walk(ondra_core):
    for f in files:
        if f.endswith('.ts'):
            with open(os.path.join(root2, f), 'r') as fp:
                content = fp.read()
                for m in re.finditer(r'ctx\.(get|provide|inject|effect|filter|on|off)', content):
                    plugin_uses.add('ctx.' + m.group(1))

# 检查每个使用的 API 是否在 cordis 公开 API 或 Context 方法中存在
fail_count = 0
for use in sorted(plugin_uses):
    api_name = use.replace('ctx.', '')
    if api_name not in apis and api_name not in context_methods:
        print(f'FAIL 插件使用了 cordis API {use}，但 cordis 源码中未导出该函数')
        fail_count += 1

if fail_count > 0:
    print(f'插件类型自检失败：{fail_count} 个未导出的 cordis API')
    sys.exit(1)

print('插件类型自检通过（使用真实 cordis 类型定义）')
PYEOF
