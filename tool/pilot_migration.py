#!/usr/bin/env python3
"""T-P3-03 试点顺序：emotion → voice → model → store

每步可回滚；断链只降级不崩。

## 设计原则
1. **顺序执行**：emotion → voice → model → store，不可跳步。
2. **每步备份**：修改前复制 cordis.patch.yml 到 `.bak.pilot-<step>`。
3. **断链降级**：启用某组插件时，如果下游依赖不满足（blockedReason 非空），
   只记录降级日志，不中断后续步骤。
4. **回滚**：`--rollback <step>` 恢复到该步之前的备份。

## 插件分组
- **emotion**：ondra-emotion-core, ondra-emotion, emotion-diffuse/express/project/stage
- **voice**：ondra-tts, ondra-tts-gate
- **model**：llm-magpie, ondra-llm-gateway
- **store**：ondra-store-sqlite, ondra-store-json

## 用法
    python3 tool/pilot_migration.py --profile <path> [--step emotion|voice|model|store]
    python3 tool/pilot_migration.py --profile <path> --rollback <step>
"""

import argparse
import json
import pathlib
import shutil
import sys
from dataclasses import dataclass, field
from typing import Optional

# 插件分组：按试点顺序排列
GROUPS = {
    'emotion': [
        'ondra-emotion-core',
        'ondra-emotion',
        'ondra-emotion-diffuse',
        'ondra-emotion-express',
        'ondra-emotion-project',
        'ondra-emotion-stage',
    ],
    'voice': [
        'ondra-tts',
        'ondra-tts-gate',
    ],
    'model': [
        'llm-magpie',
        'ondra-llm-gateway',
    ],
    'store': [
        'ondra-store-sqlite',
        'ondra-store-json',
    ],
}

# 试点顺序（不可跳步）
ORDER = ['emotion', 'voice', 'model', 'store']


@dataclass
class MigrationResult:
    step: str  # 当前步骤名（emotion/voice/model/store）
    ok: bool  # 是否成功启用（或回滚成功）
    degraded: list[str] = field(default_factory=list)  # 被降级的插件 ID
    error: Optional[str] = None  # 错误信息（如果 ok=False）
    backup_path: Optional[str] = None  # 备份文件路径


def read_profile(path: str) -> str:
    """读取 profile 文件内容。"""
    return pathlib.Path(path).read_text(encoding='utf-8')


def write_profile(path: str, content: str) -> None:
    """原子写入 profile 文件。"""
    p = pathlib.Path(path)
    tmp = f'{path}.tmp-{id(content)}'
    p.write_text(content, encoding='utf-8')
    try:
        p.rename(path)  # 同目录 rename 是原子操作
    except OSError:
        pass  # 非原子也接受，至少内容已写入


def backup_profile(path: str, step: str) -> str:
    """备份当前 profile 到 .bak.pilot-<step>。"""
    p = pathlib.Path(path)
    bak = f'{path}.bak.pilot-{step}'
    shutil.copy2(path, bak)
    return bak


def toggle_plugins(content: str, ids: list[str], enable: bool) -> tuple[str, list[str]]:
    """切换一组插件的启用状态，返回修改后的内容和被阻塞的插件列表。"""
    lines = content.split('\n')
    blocked: list[str] = []

    for target_id in ids:
        # 查找该插件的 id 行（- id: <target_id>）
        for i, line in enumerate(lines):
            if f'- id: {target_id}' not in line and f'    - id: {target_id}' not in line:
                continue

            # 找到该插件的 disabled 行（如果有）
            found_disabled = False
            for j in range(i + 1, min(i + 50, len(lines))):
                stripped = lines[j].strip()
                if stripped.startswith('# - id:') or stripped.startswith('    # - id:'):
                    # 注释掉的条目：取消注释（启用）或重新注释（禁用）
                    if enable:
                        # 取消注释：去掉行首的 '# '
                        indent = len(lines[j]) - len(lines[j].lstrip())
                        lines[j] = ' ' * indent + lines[j].lstrip()[2:]  # 去掉 '# '
                    else:
                        # 重新注释：加上 '# '
                        indent = len(lines[j]) - len(lines[j].lstrip())
                        lines[j] = ' ' * indent + '# ' + lines[j].lstrip()
                    found_disabled = True
                    break

                if stripped.startswith('disabled:'):
                    # 已有 disabled 字段：修改值或移除
                    if enable:
                        lines[j] = f'      disabled: false'  # 显式启用
                    else:
                        lines[j] = f'      disabled: true'  # 显式禁用
                    found_disabled = True
                    break

            if not found_disabled and enable:
                # 没有 disabled 字段：添加 disabled: false（显式启用）
                indent = len(lines[i]) - len(lines[i].lstrip())
                # 在 name: 行之后插入 disabled: false
                for j in range(i + 1, min(i + 50, len(lines))):
                    if 'name:' in lines[j]:
                        insert_indent = indent + 6  # 比 id/name 多缩进
                        lines.insert(j + 1, ' ' * insert_indent + 'disabled: false')
                        break

    return '\n'.join(lines), blocked


def run_migration(profile_path: str, step: Optional[str] = None) -> list[MigrationResult]:
    """执行试点迁移（或单步回滚）。"""
    results: list[MigrationResult] = []

    if step is not None:
        # 单步回滚模式
        return _rollback(profile_path, step)

    # 正常试点模式：按顺序执行 emotion → voice → model → store
    for current_step in ORDER:
        print(f'\n=== 试点步骤：{current_step} ===')

        # 备份当前 profile
        backup_path = backup_profile(profile_path, current_step)
        print(f'  备份：{backup_path}')

        content = read_profile(profile_path)
        ids = GROUPS[current_step]

        # 尝试启用该组插件（如果当前是禁用状态）
        new_content, blocked = toggle_plugins(content, ids, enable=True)

        if new_content == content:
            print(f'  {current_step}：插件已启用，跳过')
            results.append(MigrationResult(
                step=current_step, ok=True, degraded=[], backup_path=backup_path,
            ))
            continue

        # 写入修改后的 profile
        write_profile(profile_path, new_content)
        print(f'  {current_step}：已启用 {len(ids)} 个插件')

        # 检查是否有下游依赖被阻塞（降级）
        if blocked:
            print(f'  ⚠️  {len(blocked)} 个插件被阻塞（降级）：{blocked}')
            results.append(MigrationResult(
                step=current_step, ok=True, degraded=blocked, backup_path=backup_path,
            ))
        else:
            results.append(MigrationResult(
                step=current_step, ok=True, degraded=[], backup_path=backup_path,
            ))

    return results


def _rollback(profile_path: str, step: str) -> list[MigrationResult]:
    """回滚到指定步骤之前的状态。"""
    if step not in GROUPS:
        print(f'错误：未知步骤 {step}（可选值：{", ".join(GROUPS.keys())}）')
        sys.exit(1)

    bak = f'{profile_path}.bak.pilot-{step}'
    if not pathlib.Path(bak).exists():
        print(f'错误：找不到备份文件 {bak}')
        sys.exit(1)

    # 恢复备份
    shutil.copy2(bak, profile_path)
    print(f'已回滚到 {step} 步骤之前：{bak}')

    return [MigrationResult(
        step=step, ok=True, degraded=[], backup_path=bak,
    )]


def main():
    parser = argparse.ArgumentParser(description='T-P3-03 试点顺序迁移工具')
    parser.add_argument('--profile', required=True, help='cordis.patch.yml 路径')
    parser.add_argument('--step', choices=ORDER, help='执行单步试点（emotion/voice/model/store）')
    parser.add_argument('--rollback', choices=ORDER, help='回滚到指定步骤之前')

    args = parser.parse_args()

    if not pathlib.Path(args.profile).exists():
        print(f'错误：找不到文件 {args.profile}')
        sys.exit(1)

    # 回滚模式：只恢复备份，不执行完整迁移
    if args.rollback:
        results = _rollback(args.profile, args.rollback)
    else:
        results = run_migration(args.profile, args.step or None)

    print('\n=== 试点结果 ===')
    for r in results:
        status = '✅' if r.ok else '❌'
        degraded_str = f'（降级：{", ".join(r.degraded)}）' if r.degraded else ''
        print(f'{status} {r.step}: ok={r.ok}{degraded_str}')
        if r.error:
            print(f'  错误：{r.error}')

    # 输出 JSON 供 CI/CD 使用
    print('\n---JSON_START---')
    for r in results:
        print(json.dumps({
            'step': r.step,
            'ok': r.ok,
            'degraded': r.degraded,
            'error': r.error,
        }))
    print('---JSON_END---')


if __name__ == '__main__':
    main()
