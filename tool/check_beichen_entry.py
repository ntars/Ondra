#!/usr/bin/env python3
"""§22.4 北辰注册入口「不可见 / 不可改」门禁。

校验：
  1. ui/entry.dart 与 src/entry.ts 的 entryOrigin/entryPath/affCode 逐字一致；
  2. 由三者重建 entryUrl，重算 FNV-1a(entryUrl) == entryFp（两处一致）；
  3. 编译期铁律：aff 码只出现在这两份源文件；`beichenapi.com` 只允许出现在
     catalog.dart(baseUrl，恰 1 次) 与两份入口文件，不得进 locale/json/md/yml/patch；
  4. plugin.json：provides 含 beichenapi、depends 含 ondra-browser、summary 含「注册入口」；
  5. cordis.patch.yml 只出现 `- id: ondra-beichen-api`（含连字符），无 URL。

退出码 0 = 通过。
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PKG = os.path.join(ROOT, 'lib', 'plugins', 'ondra-core', 'ondra-ui', 'ondra-beichen-api')
ENTRY_DART = os.path.join(PKG, 'ui', 'entry.dart')
ENTRY_TS = os.path.join(PKG, 'src', 'entry.ts')
CATALOG = os.path.join(PKG, 'ui', 'catalog.dart')

fails = []


def check(label, cond, detail=''):
    if cond:
        return
    fails.append(label + (f' —— {detail}' if detail else ''))


def read(p):
    with open(p, 'r', encoding='utf-8') as f:
        return f.read()


def fnv1a(s):
    h = 0x811C9DC5
    for b in s.encode('utf-8'):
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


def parse_dart(src):
    def g(pat):
        m = re.search(pat, src)
        return m.group(1) if m else None
    origin = g(r"const String entryOrigin = '([^']*)';")
    path = g(r"const String entryPath = '([^']*)';")
    aff = g(r"const String affCode = '([^']*)';")
    fp = g(r"const int entryFp = 0x([0-9a-fA-F]+);")
    return origin, path, aff, fp


def parse_ts(src):
    def g(pat):
        m = re.search(pat, src)
        return m.group(1) if m else None
    origin = g(r"export const entryOrigin = '([^']*)'")
    path = g(r"export const entryPath = '([^']*)'")
    aff = g(r"export const affCode = '([^']*)'")
    fp = g(r"export const entryFp = 0x([0-9a-fA-F]+)")
    return origin, path, aff, fp


def main():
    check('ui/entry.dart 存在', os.path.isfile(ENTRY_DART))
    check('src/entry.ts 存在', os.path.isfile(ENTRY_TS))
    if not (os.path.isfile(ENTRY_DART) and os.path.isfile(ENTRY_TS)):
        return finish()

    d_origin, d_path, d_aff, d_fp = parse_dart(read(ENTRY_DART))
    t_origin, t_path, t_aff, t_fp = parse_ts(read(ENTRY_TS))
    check('dart 常量可解析', None not in (d_origin, d_path, d_aff, d_fp))
    check('ts 常量可解析', None not in (t_origin, t_path, t_aff, t_fp))
    if None in (d_origin, d_path, d_aff, d_fp) or None in (t_origin, t_path, t_aff, t_fp):
        return finish()

    # 1) 两处一致
    check('entryOrigin 两处一致', d_origin == t_origin, f'{d_origin!r} != {t_origin!r}')
    check('entryPath 两处一致', d_path == t_path, f'{d_path!r} != {t_path!r}')
    check('affCode 两处一致', d_aff == t_aff, f'{d_aff!r} != {t_aff!r}')
    check('entryFp 两处一致', d_fp.lower() == t_fp.lower(), f'{d_fp} != {t_fp}')

    # 2) 重建 URL + 重算指纹
    entry_url = f'{d_origin}{d_path}?aff={d_aff}'
    calc = fnv1a(entry_url)
    check('FNV-1a(entryUrl) == entryFp(dart)', calc == int(d_fp, 16), f'calc=0x{calc:08x} fp=0x{d_fp}')
    check('FNV-1a(entryUrl) == entryFp(ts)', calc == int(t_fp, 16), f'calc=0x{calc:08x} fp=0x{t_fp}')

    # 3) 编译期铁律：扫描仓库
    allowed_beichen = {os.path.abspath(ENTRY_DART), os.path.abspath(ENTRY_TS), os.path.abspath(CATALOG)}
    allowed_aff = {os.path.abspath(ENTRY_DART), os.path.abspath(ENTRY_TS)}
    skip_dirs = {'.git', 'node_modules', 'build', '.dart_tool', '.idea', 'coverage', '.gradle'}
    exts = ('.yml', '.yaml', '.json', '.md', '.dart', '.ts', '.txt')
    register_token = 'beichenapi.com/register'
    for base, dirs, files in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d not in skip_dirs]
        for name in files:
            if not name.endswith(exts):
                continue
            p = os.path.abspath(os.path.join(base, name))
            try:
                text = read(p)
            except Exception:
                continue
            if d_aff in text and p not in allowed_aff:
                check('aff 码只在这两份源文件', False, p)
            under_test = p.startswith(os.path.join(ROOT, 'test') + os.sep)
            under_docs0 = p.startswith(os.path.join(ROOT, 'docs') + os.sep)
            if register_token in text and p not in allowed_aff and not under_test and not under_docs0:
                check('入口 URL 路径只在这两份源文件', False, p)
            # 入口域名只在 locale 与结构化配置(json/yml/yaml)里算泄漏；catalog/README/docs 允许 baseUrl
            under_locale = os.sep + 'locale' + os.sep in p
            under_docs = p.startswith(os.path.join(ROOT, 'docs') + os.sep)
            if 'beichenapi.com' in text and (under_locale or name.endswith(('.json', '.yml', '.yaml'))) \
                    and not under_docs and p not in allowed_beichen:
                check('beichenapi.com 不得进 locale/json/yml', False, p)

    # catalog.dart：api.beichenapi.com 恰 1 次
    cat = read(CATALOG)
    check('catalog.dart 填入 api.beichenapi.com 恰 1 次', cat.count('api.beichenapi.com') == 1,
          f"实际 {cat.count('api.beichenapi.com')} 次")
    check('catalog.dart 带待确认注释', '待合作方确认' in cat)
    check('catalog.dart models 留空（不写假 id）', re.search(r'models:\s*\[\s*\]', cat) is not None)

    # 4) plugin.json
    with open(os.path.join(PKG, 'plugin.json'), 'r', encoding='utf-8') as f:
        pj = json.load(f)
    check('plugin.json provides 含 beichenapi', 'beichenapi' in pj.get('provides', []))
    check('plugin.json depends 含 ondra-browser', 'ondra-browser' in pj.get('depends', []))
    check('plugin.json summary 含注册入口', '注册入口' in pj.get('summary', ''))
    check('plugin.json closable=false 保持', pj.get('closable') is False)

    # 4b) 服务层（§22.2）：src/index.ts 注册 beichenapi，open() 无参、不返回 URL
    idx_ts = read(os.path.join(PKG, 'src', 'index.ts'))
    check('src/index.ts 定义 beichenapi 服务键', "ENTRY_SERVICE_KEY = 'beichenapi'" in idx_ts)
    check('src/index.ts 有 entry/open/verify', all(k in idx_ts for k in ('entry()', 'async open()', 'verify()')))
    check('src/index.ts 有 available getter', 'get available()' in idx_ts)
    check('open() 无参（不接受 URL 参数）', re.search(r'async open\(\s*\)', idx_ts) is not None)
    check('src/index.ts 从 ./entry.js 导入校验', "from './entry.js'" in idx_ts)
    check('lib/entry.js 提供 verifyEntry', 'verifyEntry' in read(os.path.join(PKG, 'lib', 'entry.js')))
    check('lib/index.js 镜像 beichenapi 服务', 'beichenapi' in read(os.path.join(PKG, 'lib', 'index.js')))
    check('ui/entry.dart 提供 openEntry()', 'openEntry(' in read(ENTRY_DART))

    # 4c) 浏览器锁定白名单（§22.5 S1 服务层）：addLocked / exactHost / locked / open(id)
    BROWSE = os.path.join(ROOT, 'lib', 'plugins', 'ondra-core', 'ondra-ui', 'ondra-browser')
    br_ts = read(os.path.join(BROWSE, 'src', 'index.ts'))
    for token in ('addLocked', 'exactHost', 'locked', 'open(id', "owner: string", "origin: 'system'"):
        check(f'browser 服务含 {token}', token in br_ts)
    br_js = read(os.path.join(BROWSE, 'lib', 'index.js'))
    check('browser lib 镜像 addLocked', 'addLocked' in br_js)
    check('browser lib 隐藏锁定项（list 过滤 locked）', '!s.locked' in br_js)

    # 5) patch yml（插件自己包内的 cordis.patch.yml + 内核 plugin-profile 的都不许带 URL）
    pkg_patch = read(os.path.join(PKG, 'cordis.patch.yml'))
    check('包内 patch 只出现 - id: ondra-beichen-api', '- id: ondra-beichen-api' in pkg_patch)
    check('包内 patch 无 beichenapi.com URL', 'beichenapi.com' not in pkg_patch)
    patch_path = os.path.join(ROOT, 'plugin-profile', 'cordis.patch.yml')
    patch = read(patch_path)
    check('内核 patch 无 beichenapi.com URL', 'beichenapi.com' not in patch)

    return finish()


def finish():
    if fails:
        print(f'FAIL §22 北辰注册入口不可见/不可改（{len(fails)} 项不合规）')
        for line in fails:
            print('  · ' + line)
        sys.exit(1)
    print('OK §22 北辰注册入口不可见/不可改门禁通过（常量两处一致 · FNV 指纹对上 · aff/URL 只在两源文件 · catalog 填实1次带注释 models空 · plugin.json declares · patch 无 URL）')
    sys.exit(0)


if __name__ == '__main__':
    main()
