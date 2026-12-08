#!/usr/bin/env node
/**
 * 运行时资产获取器（手册 §17.5.3「运行时资产的获取与校验」/ §17.10 P3）。
 *
 * ## 它只在构建期跑，运行期一行网络代码都没有
 *
 * 手册把这件事拆成两半：**构建期**由本工具下载并写 `manifest.json`，**运行期不联网**。
 * 拆开的理由不是洁癖：
 *
 * 1. 运行期下载意味着「装上就能用」是一个假象——断网、镜像不可用、被墙，
 *    三种情况下用户看到的都是「本地模型不可用」，而真正的原因是网络；
 * 2. 运行期下载 + sha256 校验，等于**先信任再校验**：下载方与校验方是同一个进程，
 *    校验代码被替换时校验也一起通过。构建期下载才有独立的信任链。
 *
 * ## 三种来源，一条纪律
 *
 * | 来源 | 授权 | 用途 |
 * |---|---|---|
 * | llama.cpp 官方 release | MIT | 默认；本工具只做下载与记账，不改二进制 |
 * | 用户自编译 | 用户自己的 | `--source file:///path/to/dir` 或先把文件放进目录再 `--stamp` |
 * | MLX（wheel 依赖树） | Apple / mlx 各自授权 | 本工具不处理，由 MLX 分支自己的流程负责 |
 *
 * 纪律只有一条：**下载完必须算 sha256 写进清单，并随包带 NOTICE 段**（R-03）。
 * 二进制不入 git——体积与授权都不可控；入 git 的只有 `manifest.json`。
 *
 * ## `--dry-run` 是默认心智
 *
 * 本阶段（P3）不下载任何真实二进制：`--dry-run` 只做**结构校验**并打印将要写入的清单。
 * 校验判据与运行期**同一份**（直接 import 插件的 `validateManifestShape`）——
 * 两处各写一份判据，就会出现「工具说合法、运行期说非法」这种最难查的分歧。
 *
 * ## 用法
 *
 * ```sh
 * # 只校验（不下载）
 * node tool/fetch_runtime.mjs --platform macos --arch arm64 --dry-run
 *
 * # 真跑：从官方 release 的目录前缀拉，写完清单
 * node tool/fetch_runtime.mjs --platform linux --arch x64 \
 *   --source https://example.invalid/llama-b5320/ \
 *   --files llama-server,libggml.so --version b5320
 *
 * # 给定 sha256（离线校验自编译产物）
 * node tool/fetch_runtime.mjs --platform macos --arch arm64 --stamp
 * ```
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createReadStream } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = fileURLToPath(new URL('..', import.meta.url));
const PLUGIN = join(HERE, 'plugin-profile/node_modules/@ondra/cordis-plugin-ondra-magpie-llamacpp');
const { validateManifestShape, MANIFEST_NAME, hashFileSha256 } = await import(pathToFileURL(join(PLUGIN, 'lib/runtime.js')));

/** 手册接受的内置目录名（`runtime/<platform>-<arch>/`）。 */
export const PLATFORM_KEYS = Object.freeze([
    'macos-arm64',
    'macos-x64',
    'windows-x64',
    'windows-arm64',
    'linux-x64',
    'linux-arm64',
]);

/** 每个平台默认要拉的文件。只有 `llama-server` 是必需的。 */
export const DEFAULT_FILES = Object.freeze({
    'macos-arm64': ['llama-server'],
    'macos-x64': ['llama-server'],
    'windows-x64': ['llama-server.exe'],
    'windows-arm64': ['llama-server.exe'],
    'linux-x64': ['llama-server'],
    'linux-arm64': ['llama-server'],
});

/** 用法文本。 */
const USAGE = `用法：node tool/fetch_runtime.mjs --platform <macos|windows|linux> --arch <arm64|x64> [选项]

选项：
  --dry-run            只做结构校验并打印清单，不下载、不写盘（本阶段默认心智）
  --source <前缀>      文件来源前缀（URL 或本地目录；可省略）
  --files <a,b>        要拉的文件名列表（默认按平台取 llama-server）
  --version <字符串>   运行时版本号（默认读已有清单，否则 unknown）
  --engine <名字>      引擎名（默认 llamacpp）
  --out <目录>         输出目录（默认 runtime/<platform>-<arch>）
  --stamp              不下载，只给目录里已有文件算 sha256 并写清单（自编译产物用）
  --json               机器可读输出
  -h, --help           显示本文本

退出码：0 通过；1 校验失败；2 用法错误。`;

/** 极简参数解析：只认长选项，不引依赖（本轮禁止装依赖）。 */
function parseArgs(argv) {
    const out = { _: [] };
    for (let i = 0; i < argv.length; i += 1) {
        const token = argv[i];
        if (token === '-h' || token === '--help') {
            out.help = true;
            continue;
        }
        if (!token.startsWith('--')) {
            out._.push(token);
            continue;
        }
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) {
            out[key] = true;
            continue;
        }
        out[key] = next;
        i += 1;
    }
    return out;
}

function fail(message, code = 1) {
    console.error(`FAIL ${message}`);
    process.exit(code);
}

function textOf(error) {
    return error instanceof Error ? error.message : String(error);
}

/** 下载一个文件到目标路径并算 sha256；失败抛。 */
async function download(url, target) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url} 返回 ${response.status}`);
    await fs.promises.mkdir(resolve(target, '..'), { recursive: true });
    const hash = createHash('sha256');
    const body = response.body;
    if (body === null) throw new Error(`${url} 没有响应体`);
    const out = fs.createWriteStream(target);
    let bytes = 0;
    for await (const chunk of body) {
        hash.update(chunk);
        bytes += chunk.length;
        if (!out.write(chunk)) await new Promise(r => out.once('drain', r));
    }
    await new Promise((resolveDone, rejectDone) => {
        out.end(err => (err ? rejectDone(err) : resolveDone()));
    });
    return { bytes, sha256: hash.digest('hex') };
}

/** 本地已有文件算 sha256 + 尺寸。 */
async function stamp(path) {
    const stat = fs.statSync(path);
    return { bytes: stat.size, sha256: await hashFileSha256(path) };
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help === true) {
        console.log(USAGE);
        return 0;
    }
    const platform = typeof args.platform === 'string' ? args.platform : '';
    const arch = typeof args.arch === 'string' ? args.arch : '';
    if (platform === '' || arch === '') fail(`缺 --platform / --arch\n\n${USAGE}`, 2);

    const key = `${platform}-${arch}`;
    if (!PLATFORM_KEYS.includes(key)) {
        fail(`平台不存在：${key}（接受 ${PLATFORM_KEYS.join(' / ')}）`);
    }

    const out = typeof args.out === 'string' && args.out !== '' ? args.out : join('runtime', key);
    const manifestPath = join(out, MANIFEST_NAME);
    const dryRun = args['dry-run'] === true || args.dryRun === true;
    const doStamp = args.stamp === true;
    const engine = typeof args.engine === 'string' ? args.engine : 'llamacpp';

    const existing = readManifestOrDefault(manifestPath);
    const version = typeof args.version === 'string' && args.version !== ''
        ? args.version
        : (existing?.version ?? 'unknown');
    const files = (typeof args.files === 'string'
        ? args.files.split(',').map(item => item.trim()).filter(Boolean)
        : DEFAULT_FILES[key]);

    if (dryRun) {
        // 只校验：读已有清单（没有就构造一份「将要写」的形状再判）。
        const candidate = existing ?? {
            engine,
            version,
            platform: key,
            files: files.map(name => ({ path: name, size: 0, sha256: '0'.repeat(64) })),
        };
        const shape = validateManifestShape(candidate);
        if (!shape.ok) fail(`清单结构不合法：${shape.detail}`);
        const missing = (existing?.files ?? []).filter(file => typeof file.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(file.sha256.trim()));
        if (missing.length > 0) {
            fail(`清单里有 ${missing.length} 个文件缺 sha256：${missing.map(file => file.path).join(' / ')}`);
        }
        if (args.json === true) {
            console.log(JSON.stringify({ ok: true, dryRun: true, platform: key, dir: out, manifest: shape.manifest }, null, 2));
        } else {
            console.log(`OK 平台 ${key} 存在；清单结构合法（${shape.manifest.files.length} 个文件，引擎 ${shape.manifest.engine}，版本 ${shape.manifest.version}）`);
            console.log(`OK dry-run：不下载、不写盘。目标目录 ${out}`);
            for (const file of shape.manifest.files) {
                console.log(`   - ${file.path} size=${file.size} sha256=${String(file.sha256).slice(0, 12)}…`);
            }
            if (existing === undefined) {
                console.log(`WARN ${manifestPath} 还不存在：真跑一次才会生成（本阶段不下载二进制）`);
            }
        }
        return 0;
    }

    // 非 dry-run：要么从来源拉，要么给已有文件盖章。
    const entries = [];
    if (doStamp) {
        for (const name of files) {
            const path = join(out, name);
            if (!fs.existsSync(path)) fail(`--stamp 需要文件已存在：${path}`);
            const info = await stamp(path);
            entries.push({ path: name, size: info.bytes, sha256: info.sha256 });
        }
    } else {
        const source = typeof args.source === 'string' ? args.source : '';
        if (source === '') fail('非 dry-run 需要 --source 或 --stamp');
        for (const name of files) {
            const url = source.endsWith('/') ? `${source}${name}` : `${source}/${name}`;
            const target = join(out, name);
            console.log(`下载 ${url} → ${target}`);
            let info;
            try {
                if (url.startsWith('file://')) {
                    // 本地来源：复制 + 算哈希，走同一条记账路径。
                    const from = fileURLToPath(url);
                    fs.mkdirSync(out, { recursive: true });
                    await fs.promises.copyFile(from, target);
                    info = await stamp(target);
                } else {
                    info = await download(url, target);
                }
            } catch (error) {
                fail(`下载失败：${url}（${textOf(error)}）`);
            }
            entries.push({ path: name, size: info.bytes, sha256: info.sha256 });
        }
    }

    const manifest = {
        engine,
        version,
        platform: key,
        source: typeof args.source === 'string' ? args.source : 'local-build',
        license: 'MIT (llama.cpp)',
        files: entries,
    };
    const shape = validateManifestShape(manifest);
    if (!shape.ok) fail(`写盘前校验失败（不会写出半份清单）：${shape.detail}`);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(manifestPath, `${JSON.stringify(shape.manifest, null, 2)}\n`);
    console.log(`OK 写出 ${manifestPath}（${entries.length} 个文件，引擎 ${engine}，版本 ${version}）`);
    console.log('提示：二进制不进 git；NOTICE 段要随包带上 llama.cpp 的 MIT 授权（R-03）');
    return 0;
}

function readManifestOrDefault(path) {
    try {
        const parsed = JSON.parse(fs.readFileSync(path, 'utf8'));
        return typeof parsed === 'object' && parsed !== null ? parsed : undefined;
    } catch {
        return undefined;
    }
}

const code = await main();
process.exit(code ?? 0);
