#!/usr/bin/env node
/**
 * 种子清单门禁（手册 §6.9.10 交付条件 ④「无『装上了但没启用』的包」）。
 *
 * ## 这条为什么必须双向查
 *
 * 干净安装只铺 `x-ondra-snapshot.order` 里列出的包。所以三个方向的错法各不相同：
 *
 * - **磁盘有、清单没有**：仓库里能跑，干净安装后**缺包**。而 `cordis.patch.yml`
 *   照样会去加载它 → 四个功能静默缺失，没有任何报错。实测就发生过：
 *   `ondra-diary` / `ondra-dream-scheduler` / `ondra-emotion` / `ondra-relationship`
 *   四个包 `enable: true`，却不在清单里（79 vs 83）。
 * - **清单有、磁盘没有**：铺的时候找不到源，安装期报错或跳过。
 * - **配置引用、清单没有**：同一件事的更早一步——配置先于清单写好了。
 *
 * 用法：node tool/check_seed_manifest.mjs
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const PROFILE = join(ROOT, 'plugin-profile');
const PKG_DIR = join(PROFILE, 'node_modules', '@ondra');

const fail = [];
const ok = [];
function check(condition, passText, failText) {
    if (condition)
        ok.push(passText);
    else
        fail.push(failText);
}

const manifest = JSON.parse(readFileSync(join(PROFILE, 'package.json'), 'utf8'));
const snapshot = manifest['x-ondra-snapshot'];
check(snapshot !== undefined, '存在 x-ondra-snapshot', 'package.json 里没有 x-ondra-snapshot');

const order = (snapshot?.['order'] ?? []).map(name => name.split('/').pop());
const declared = Number(snapshot?.['packages']);
const disk = readdirSync(PKG_DIR, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort();

const missing = disk.filter(name => !order.includes(name));
const ghost = order.filter(name => !disk.includes(name));
check(missing.length === 0, '磁盘上的包都在清单里', `磁盘有、清单没有：${missing.join(' / ')}`);
check(ghost.length === 0, '清单里的包都在磁盘上', `清单有、磁盘没有：${ghost.join(' / ')}`);
check(declared === order.length, `packages 字段与实际条数一致（${order.length}）`, `packages=${declared}，实际 ${order.length} 条`);
check(declared === disk.length, `packages 与磁盘包数一致（${disk.length}）`, `packages=${declared}，磁盘 ${disk.length} 个`);
check(new Set(order).size === order.length, '清单没有重复条目', '清单里有重复条目');

// ── 配置引用的包必须都在清单里 ───────────────────────────────────────
const patchPath = join(PROFILE, 'cordis.patch.yml');
if (existsSync(patchPath)) {
    const patch = readFileSync(patchPath, 'utf8');
    const referenced = new Set();
    for (const match of patch.matchAll(/name:\s*'(@ondra\/[a-z0-9-]+)'/g)) {
        referenced.add(match[1].split('/').pop());
    }
    const notSeeded = [...referenced].filter(name => !order.includes(name));
    check(notSeeded.length === 0, `配置引用的 ${referenced.size} 个包都在种子清单里`, `配置引用了但不在清单里：${notSeeded.join(' / ')}`);

    // 反向：铺了但一条配置都没引用 = 装了不启用（允许，但要在报告里能看见）
    const unreferenced = disk.filter(name => !referenced.has(name));
    ok.push(`铺了但未在配置里引用（${unreferenced.length} 个，允许）：${unreferenced.join(' / ') || '无'}`);
}

if (fail.length > 0) {
    console.error(`FAIL 种子清单门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 种子清单门禁通过（${ok.length} 项，磁盘 ${disk.length} 包）`);
for (const line of ok)
    console.log(`  · ${line}`);
process.exit(0);
