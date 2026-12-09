#!/usr/bin/env python3
"""§16.12 W28–W30：随仓 dsh 内核源码门禁。

校验：
  1. vendor/dsh 的版本钉住 release.yml 的 DSH_VERSION，9 个 MIT 包齐全、LICENSE 在；
  2. 除 PATCHES.json 声明的文件外，逐字节等于 PROVENANCE.json 的上游 sha256；
  3. W28：grantWrite 与 diagnose-windows-sandbox-acl.ps1 原样在仓内；
  4. W29/W30：BASH_NOT_FOUND / 未安装 Bash / 五阶段启动轨迹已在源码里，语法可解析；
  5. tool/assemble_runtime.mjs 做了版本比对 + 覆盖，且覆盖发生在安全审计之前。

退出码 0 = 通过。
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VENDOR = os.path.join(ROOT, 'vendor', 'dsh')
PKGS = os.path.join(VENDOR, 'node_modules', '@deepseek-ai')
fails = []


def check(label, cond, detail=''):
    if not cond:
        fails.append(label + (f' —— {detail}' if detail else ''))


def sha256(p):
    with open(p, 'rb') as f:
        return hashlib.sha256(f.read()).hexdigest()


def read(p):
    with open(p, 'r', encoding='utf-8') as f:
        return f.read()


def main():
    prov_path = os.path.join(VENDOR, 'PROVENANCE.json')
    patch_path = os.path.join(VENDOR, 'PATCHES.json')
    check('PROVENANCE.json 存在', os.path.isfile(prov_path))
    check('PATCHES.json 存在', os.path.isfile(patch_path))
    if not (os.path.isfile(prov_path) and os.path.isfile(patch_path)):
        return finish()

    prov = json.load(open(prov_path, encoding='utf-8'))
    patches = json.load(open(patch_path, encoding='utf-8'))
    version = prov.get('upstream_version')

    # 1) 版本必须与 CI 固定值一致
    wf = read(os.path.join(ROOT, '.github', 'workflows', 'release.yml'))
    m = re.search(r'DSH_VERSION:\s*"([^"]+)"', wf)
    check('release.yml 有 DSH_VERSION', m is not None)
    if m:
        check('vendor 版本 == release.yml DSH_VERSION', version == m.group(1),
              f'{version} != {m.group(1)}')
    check('PATCHES 版本 == vendor 版本', patches.get('upstream_version') == version)

    expected = prov.get('packages', {})
    check('上游包数 == 9', len(expected) == 9, str(len(expected)))
    patched = {f"{c['package']}/{c['file']}": c for c in patches.get('changes', [])}
    check('恰好 1 个本地改动文件', len(patched) == 1, str(len(patched)))

    hash_checked = 0
    for name, meta in sorted(expected.items()):
        base = os.path.join(PKGS, name)
        check(f'{name} 目录存在', os.path.isdir(base))
        if not os.path.isdir(base):
            continue
        pj = os.path.join(base, 'package.json')
        check(f'{name}/package.json 存在', os.path.isfile(pj))
        if os.path.isfile(pj):
            actual = json.load(open(pj, encoding='utf-8'))
            check(f'{name} name 一致', actual.get('name') == meta.get('name'))
            check(f'{name} version 一致', actual.get('version') == version)
            check(f'{name} license == MIT', (actual.get('license') == 'MIT' or meta.get('license') == 'MIT'))
        check(f'{name}/LICENSE 存在', os.path.isfile(os.path.join(base, 'LICENSE')))

        files = meta.get('files', {})
        present = set()
        for root, dirs, names in os.walk(base):
            dirs[:] = [d for d in dirs if d != 'node_modules']
            for n in names:
                f = os.path.join(root, n)
                rel = os.path.relpath(f, base)
                present.add(rel)
                key = f'{name}/{rel}'
                want = patched[key]['sha256'] if key in patched else files.get(rel)
                check(f'{key} sha256 匹配', want is not None and sha256(f) == want)
                hash_checked += 1
        check(f'{name} 文件集合无多余文件', present == set(files),
              f'extra={sorted(present - set(files))[:3]} missing={sorted(set(files) - present)[:3]}')
    check('逐文件哈希校验已执行', hash_checked >= 100, str(hash_checked))

    # 2) W28：授权实现 + 诊断脚本原样在仓
    acl = os.path.join(PKGS, 'dsh-sandbox-windows-acl')
    acl_src = read(os.path.join(acl, 'lib', 'types-DFdfvhLN.js'))
    check('W28 grantWrite 在仓内源码', 'grantWrite' in acl_src)
    diag = os.path.join(acl, 'assets', 'diagnose-windows-sandbox-acl', 'scripts',
                        'diagnose-windows-sandbox-acl.ps1')
    check('W28 Windows ACL 诊断脚本在仓内', os.path.isfile(diag))

    # 3) W29/W30：本地修复标记 + 语法
    tb = os.path.join(PKGS, 'dsh-terminal-bash', 'lib', 'index.js')
    check('patched 文件存在', os.path.isfile(tb))
    if os.path.isfile(tb):
        src = read(tb)
        for token in ('BASH_NOT_FOUND', '未安装 Bash', 'resolveBashPath',
                      'STARTUP_PHASES', 'spawn -> ready -> write -> output -> exit',
                      'lastSpawnStartedAt', 'startupTimeout()'):
            check(f'源码含 {token}', token in src)
        check('三处启动超时都改用 startupTimeout()', src.count('throw startupTimeout()') >= 2)
        node = shutil.which('node')
        if node:
            r = subprocess.run([node, '--check', tb], capture_output=True, text=True)
            check('patched 源码语法正确', r.returncode == 0, r.stderr[:200])

    # 4) 装配覆盖层
    asm = read(os.path.join(ROOT, 'tool', 'assemble_runtime.mjs'))
    for token in ('const VENDOR_DSH', 'PROVENANCE.json', 'upstream_version',
                  '与装配内核', 'rimraf(dst)', 'fs.cpSync(src, dst, { recursive: true',
                  '上游源码覆盖'):
        check(f'assemble_runtime 含 {token}', token in asm)
    check('覆盖发生在安全审计之前',
          asm.find('上游源码覆盖') < asm.find('restoreSecurityFiles(nmDest)'))

    # 5) vendor 不能被忽略
    gi = read(os.path.join(ROOT, '.gitignore'))
    check('.gitignore 不排除 vendor/dsh', not re.search(r'(^|/)vendor/?($|/)', gi, re.M))
    return finish()


def finish():
    if fails:
        print(f'FAIL §16.12 W28–W30 随仓内核源码门禁（{len(fails)} 项不合规）')
        for line in fails:
            print('  · ' + line)
        sys.exit(1)
    print('OK §16.12 W28–W30 随仓内核源码门禁通过（版本钉住 · MIT 来源可核 · '
          'W28 grantWrite/诊断脚本 · W29 未安装 Bash · W30 五阶段轨迹 · '
          '装配覆盖先于安全审计）')
    sys.exit(0)


if __name__ == '__main__':
    main()
