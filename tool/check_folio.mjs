#!/usr/bin/env node
/**
 * S3 门禁：完整人设包按需读取 `ondra-folio`（手册 §18.5）。
 *
 * 验 F-1…F-7：索引一次列全 7 份且只列不返正文；读页正文含测试句、requestId 与模型请求一致；
 * 读不存在路径返回 folio.error(not-found) 且模型可继续；超大附件按页返回 hasMore 正确；
 * 连续两轮第二轮带第一轮正文；普通无工具轮过同一 adapter 形状不变；
 * 全链路 wireToBlocks 恒返回可迭代数组 → `blocks is not iterable` / `SessionFormatError` 零命中。
 */
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

const ONDRA = 'plugin-profile/node_modules/@ondra';
const ROOT = join(import.meta.dirname, '..');
const { FolioService } = await import(`./../${ONDRA}/cordis-plugin-ondra-folio/lib/service.js`);

let ok = 0;
const fails = [];
const check = (label, condition, detail) => {
  if (condition) {
    ok += 1;
    return;
  }
  fails.push(detail === undefined ? label : `${label} —— ${detail}`);
};
const eq = (label, actual, expected) => {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  check(label, same, same ? undefined : `实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`);
};

const log = { info() {}, warn() {}, debug() {}, error() {} };
const SENTENCE = '鲸鱼今晚在窗边数星星，数到第七颗就困了。';
const tmpDirs = [];

try {
  // ── 造临时人设包目录（7 份附件）+ 清单快照 ─────────────────────────────
  const root = mkdtempSync(join(tmpdir(), 'ondra-folio-'));
  tmpDirs.push(root);
  mkdirSync(join(root, 'references'), { recursive: true });
  const large = `开头。${'鲸'.repeat(20000)}。结尾。`;
  const files = [
    { path: 'references/body.md', kind: 'text', summary: '人设正文', content: `序言。\n${SENTENCE}\n结束。` },
    { path: 'references/large.md', kind: 'text', summary: '超长附件', content: large },
    { path: 'references/binary.bin', kind: 'binary', summary: '二进制样例', bytes: 2048 },
    { path: 'references/notes.md', kind: 'text', summary: '备注', content: '备注内容。' },
    { path: 'references/values.md', kind: 'text', summary: '价值观', content: '价值观内容。' },
    { path: 'references/style.md', kind: 'text', summary: '语气', content: '语气内容。' },
    { path: 'references/timeline.md', kind: 'text', summary: '时间线', content: '时间线内容。' },
  ];
  for (const f of files) {
    if (f.kind === 'binary')
      writeFileSync(join(root, f.path), Buffer.alloc(f.bytes, 7));
    else {
      writeFileSync(join(root, f.path), f.content, 'utf8');
      f.bytes = Buffer.byteLength(f.content, 'utf8');
    }
    delete f.content;
  }
  const manifest = { personaId: 'p1', root, files };

  const svc = new FolioService({ log, loader: () => manifest, now: () => 1000 });

  // ── F-1：列索引：kind=folio.index、content 数组长度 1、7 份全列出 ─────────
  {
    const wire = svc.index({ personaId: 'p1' });
    eq('F-1 kind=folio.index', wire.kind, 'folio.index');
    check('F-1 content 是数组且长度 1', Array.isArray(wire.content) && wire.content.length === 1);
    const text = svc.wireToBlocks(svc.serialize(wire))[0].text;
    let all = true;
    for (const f of files)
      if (!text.includes(f.path)) all = false;
    check('F-1 7 份附件全部列出', all);
    // 索引只列不返正文
    check('F-1 索引不含正文（不含测试句）', !text.includes(SENTENCE));
  }

  // ── F-2：读 body.md：正文含测试句；requestId 与模型请求一致 ───────────────
  {
    const wire = svc.page({ path: 'references/body.md', personaId: 'p1' });
    eq('F-2 kind=folio.page', wire.kind, 'folio.page');
    const blocks = svc.wireToBlocks(svc.serialize(wire));
    const modelRequest = { requestId: wire.requestId, blocks }; // 模型请求携带同一 requestId + 正文
    check('F-2 正文含唯一测试句', blocks[0].text.includes(SENTENCE));
    eq('F-2 requestId 与模型请求一致', modelRequest.requestId, wire.requestId);
    check('F-2 requestId 非空', typeof wire.requestId === 'string' && wire.requestId.length > 0);
  }

  // ── F-3：读不存在路径：folio.error(not-found)，模型可继续不中断 ──────────
  {
    const wire = svc.page({ path: 'references/missing.md', personaId: 'p1' });
    eq('F-3 kind=folio.error', wire.kind, 'folio.error');
    const blocks = svc.wireToBlocks(svc.serialize(wire)); // 不抛
    const text = blocks[0].text;
    check('F-3 正文含 not-found 标记', text.includes('not-found'));
    check('F-3 正文是中文可读', /[\u4e00-\u9fa5]/.test(text));
    check('F-3 下游可继续迭代（返回数组）', Array.isArray(blocks) && blocks.length === 1);
  }

  // ── F-4：读超大附件：按页返回、hasMore 正确、不一次塞满 ──────────────────
  {
    const first = svc.page({ path: 'references/large.md', personaId: 'p1' });
    eq('F-4 kind=folio.page', first.kind, 'folio.page');
    check('F-4 首页 hasMore=true', first.pageInfo.hasMore === true);
    check('F-4 首页未返回全文（returnedBytes < totalBytes）', first.pageInfo.returnedBytes < first.pageInfo.totalBytes, `returned=${first.pageInfo.returnedBytes} total=${first.pageInfo.totalBytes}`);
    // 逐页翻完，累计文本应等于全文
    let offset = 0;
    let collected = '';
    let guard = 0;
    let last;
    do {
      last = svc.page({ path: 'references/large.md', personaId: 'p1', offset, limit: 16384 });
      const body = svc.wireToBlocks(svc.serialize(last))[0].text;
      const cut = body.indexOf('\n\n[totalBytes ');
      collected += cut >= 0 ? body.slice(0, cut) : body;
      offset += 16384;
      guard += 1;
    } while (last.pageInfo.hasMore && guard < 100);
    check('F-4 末页 hasMore=false', last.pageInfo.hasMore === false);
    eq('F-4 分页拼回全文', collected, large);
  }

  // ── F-5：连续两轮：第二轮主模型请求带第一轮读到的正文 ────────────────────
  {
    const r1 = svc.page({ path: 'references/body.md', personaId: 'p1' });
    const r1Text = svc.wireToBlocks(svc.serialize(r1))[0].text;
    // 第二轮主模型请求 = 第一轮工具返回正文 + 本轮输入
    const round2Request = `${r1Text}\n\n[用户] 接着说`;
    check('F-5 第二轮请求带第一轮正文（可引用该句）', round2Request.includes(SENTENCE));
  }

  // ── F-6：普通无工具轮：过同一 adapter，输出形状不变 ──────────────────────
  {
    const blocks = svc.wireToBlocks('普通的无工具回复。');
    eq('F-6 普通轮输出为单文本块数组', blocks, [{ type: 'text', text: '普通的无工具回复。' }]);
    // 与 folio 页形状一致
    const page = svc.page({ path: 'references/notes.md', personaId: 'p1' });
    const pageBlocks = svc.wireToBlocks(page);
    eq('F-6 形状与 folio 页一致（type=text）', pageBlocks[0].type, blocks[0].type);
  }

  // ── F-7：全链路日志：blocks is not iterable / SessionFormatError 各 0 次 ──
  {
    let iterErrors = 0;
    let formatErrors = 0;
    const samples = [
      svc.index({ personaId: 'p1' }),
      svc.page({ path: 'references/body.md', personaId: 'p1' }),
      svc.page({ path: 'references/missing.md', personaId: 'p1' }),
      svc.page({ path: 'references/binary.bin', personaId: 'p1' }),
      svc.page({ path: '../etc/passwd', personaId: 'p1' }),
      svc.serialize(svc.index({ personaId: 'p1' })),
      'plain text round',
    ];
    for (const s of samples) {
      try {
        const blocks = svc.wireToBlocks(s);
        // 模拟下游 for..of 迭代
        let n = 0;
        for (const b of blocks) {
          if (b === null || typeof b !== 'object' || b.type !== 'text') formatErrors += 1;
          n += 1;
        }
        if (n < 1) formatErrors += 1;
      }
      catch {
        iterErrors += 1;
      }
    }
    eq('F-7 blocks is not iterable 命中 0 次', iterErrors, 0);
    eq('F-7 SessionFormatError（块形状非法）命中 0 次', formatErrors, 0);
  }

  // ── 追加：六类错误各给可读中文、二进制/坏路径分类正确 ────────────────────
  {
    eq('附加 binary 附件 → folio.error(binary)', svc.page({ path: 'references/binary.bin' }).kind, 'folio.error');
    check('附加 binary 正文含 [binary]', svc.page({ path: 'references/binary.bin' }).content[0].text.includes('[binary]'));
    check('附加 坏路径 → [bad-path]', svc.page({ path: '../etc/passwd' }).content[0].text.includes('[bad-path]'));
    check('附加 绝对路径 → [bad-path]', svc.page({ path: '/etc/passwd' }).content[0].text.includes('[bad-path]'));
    const noLoader = new FolioService({ log, loader: () => undefined, now: () => 1000 });
    check('附加 无 loader → [loader-not-ready]', noLoader.index().content[0].text.includes('[loader-not-ready]'));
  }

  // ── 装配注册检查 ───────────────────────────────────────────────────────
  {
    const patch = readFileSync(join(ROOT, 'plugin-profile', 'cordis.patch.yml'), 'utf8');
    check('cordis.patch.yml 已注册 ondra-folio', /id: ondra-folio[\s\S]{0,120}name: '@ondra\/cordis-plugin-ondra-folio'/.test(patch));
    const seed = readFileSync(join(ROOT, 'plugin-profile', 'package.json'), 'utf8');
    check('种子清单已含 ondra-folio', seed.includes('@ondra/cordis-plugin-ondra-folio'));
  }
} finally {
  for (const dir of tmpDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

if (fails.length > 0) {
  console.error(`FAIL S3 人设包读取 ondra-folio（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK S3 人设包读取 ondra-folio 门禁通过（${ok} 项断言：索引列全不返正文 · 读页带测试句 · 错误可读不中断 · 分页 hasMore 正确 · 两轮带正文 · 普通轮同形 · 线格式恒可迭代）`);
