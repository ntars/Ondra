#!/usr/bin/env node
/**
 * §18.7 三问题联动验收（服务层）。
 *
 * 手册 §18.7 要求在同一轮跑通：造到期候选 → 巡查(modelCalls=0) → 选中 → 成稿一次 →
 * 预留 → 发送成功 → 会话一条 + 镜像一条(同 id) → 面板 used=1 → 同轮 folio_page 读附件 →
 * 下一轮请求里同时出现「发出去的那句 + 附件正文」→ 设置页搜「字号」命中并定位、writes=0。
 *
 * 判据：次数一致（used=会话=镜像）、模型调用（巡查0/成稿1）、正文唯一（三处逐字相同）、
 * 失败路径（三处0条+reserved释放+可再来）、设置目录只读。
 *
 * 跨端（Windows/mac/Web 真机各跑一遍）属用户排除的真机演示项，不在本门禁内。
 */
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const ONDRA = 'plugin-profile/node_modules/@ondra';
const { LedgerService } = await import(`./../${ONDRA}/cordis-plugin-ondra-ledger/lib/service.js`);
const { ImpulseService } = await import(`./../${ONDRA}/cordis-plugin-ondra-impulse/lib/service.js`);
const { FolioService } = await import(`./../${ONDRA}/cordis-plugin-ondra-folio/lib/service.js`);
const { CatalogService } = await import(`./../${ONDRA}/cordis-plugin-ondra-settings-catalog/lib/service.js`);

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
const clock = () => ({ dayKey: () => 'DAY1' });
const tmpDirs = [];
const newDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'ondra-link-'));
  tmpDirs.push(d);
  return d;
};
const makePath = (dir) => ({ fileIn: (area, ...s) => join(dir, area, ...s), prepareFile: (f) => mkdirSync(dirname(f), { recursive: true }) });
const makeLedger = (dir) => new LedgerService({ settings: { quota: 3, cooldownMs: 60_000, ttlMs: 10_000, enable: true }, log, clock, path: () => makePath(dir), now: () => 0 });

const SENTENCE = '附件里写着：鲸鱼今晚在窗边数星星。';
const SENT_OUT = '她轻轻开口：回来吧，我在等你。';

function makeImpulse({ sources, model, delivery, conversation, mirror, ledger }) {
  return new ImpulseService({
    log,
    clock,
    occasions: () => sources,
    ledger: () => ledger,
    ledgerWrite: () => ledger,
    model: () => model,
    delivery: () => delivery,
    conversation: () => conversation,
    mirror: () => mirror,
    scope: () => 's',
    now: () => 1000,
  });
}

try {
  // ── 一轮完整链路：巡查零成本 → 成稿一次 → 发送 → 会话+镜像 ────────────────
  const ledger = makeLedger(newDir());
  const model = { calls: 0, async complete() { this.calls += 1; return SENT_OUT; } };
  const delivery = { calls: 0, async send(d) { this.calls += 1; return { ok: true, receiptId: `rx-${d.opportunityId}` }; } };
  const conversation = { items: [], append(r) { this.items.push(r); } };
  const mirror = { map: new Map(), get size() { return this.map.size; }, project(r) { if (!this.map.has(r.id)) this.map.set(r.id, { ...r }); }, withdraw(id) { this.map.delete(id); } };
  const sources = [{ id: 'due', available: true, collect: async () => [{ id: 'd1', source: 'due', at: 900, salience: 0.9, hint: '约定到期', expiresAt: 9_999_999 }] }];
  const impulse = makeImpulse({ sources, model, delivery, conversation, mirror, ledger });

  const inspBefore = await impulse.inspect(1000);
  eq('联动·巡查 modelCalls=0', inspBefore.modelCalls, 0);
  eq('联动·巡查后模型仍未调用', model.calls, 0);

  const out = await impulse.run({ id: 't1', at: 1000 });
  eq('联动·终态 delivered', out.kind, 'delivered');
  eq('联动·成稿恰一次', model.calls, 1);

  // 次数一致：used = 会话条数 = 镜像项数
  const used = ledger.inspect('s', 1000).used;
  eq('联动·次数一致（used=会话=镜像）', [used, conversation.items.length, mirror.size], [1, 1, 1]);
  eq('联动·used 来自账本(非巡查次数)', used, 1);

  // 正文唯一：会话/镜像/回执三处逐字相同
  const mirrorText = [...mirror.map.values()][0].text;
  eq('联动·正文唯一（会话=镜像=回执）', [conversation.items[0].text, mirrorText, out.receipt.text], [SENT_OUT, SENT_OUT, SENT_OUT]);

  // ── 同一轮里读附件（ondra-folio），下一轮请求同时带「发出去那句 + 附件正文」────
  const root = newDir();
  mkdirSync(join(root, 'references'), { recursive: true });
  writeFileSync(join(root, 'references/body.md'), `序言。\n${SENTENCE}\n`, 'utf8');
  const folio = new FolioService({ log, loader: () => ({ personaId: 'p1', root, files: [{ path: 'references/body.md', kind: 'text', summary: '正文', bytes: 64 }] }), now: () => 1000 });
  const page = folio.page({ path: 'references/body.md', personaId: 'p1' });
  const attachment = folio.wireToBlocks(folio.serialize(page))[0].text;
  const nextRequest = `${out.receipt.text}\n\n[附件] ${attachment}\n\n[用户] 接着聊`;
  check('联动·下一轮请求含发出去的那句', nextRequest.includes(SENT_OUT));
  check('联动·下一轮请求含附件正文', nextRequest.includes(SENTENCE));

  // ── 设置目录：writes=0；搜「字号」命中并定位；无写入口 ─────────────────────
  const catalog = new CatalogService({
    log,
    schemas: () => [{ id: 'general.fontSize', group: 'general', title: '字体大小', summary: '界面文字大小', keywords: ['字号', '文字大小'], control: { kind: 'segmented', options: [{ value: 's', label: '小' }, { value: 'l', label: '大' }] }, helpRef: 'help.fontSize', restartsApp: true }],
    help: () => ({ 'help.fontSize': '字号决定界面文字大小。' }),
    now: () => 1000,
  });
  eq('联动·设置快照 writes=0', catalog.snapshot().writes, 0);
  const hit = catalog.search.query('字号').find((h) => h.id === 'general.fontSize');
  check('联动·搜「字号」命中 general.fontSize', hit !== undefined);
  eq('联动·locate 定位锚点', catalog.search.locate('general.fontSize').anchor, 'setting-general.fontSize');
  check('联动·目录无写入口（值仍归 ondra-settings）', ['set', 'write', 'update', 'save'].every((m) => typeof catalog[m] === 'undefined'));

  // ── 失败路径：发送失败 → 三处 0 条，reserved 释放，可再来 ──────────────────
  {
    const l2 = makeLedger(newDir());
    const m2 = { calls: 0, async complete() { this.calls += 1; return '这句发不出去'; } };
    const d2 = { calls: 0, async send() { this.calls += 1; return { ok: false, detail: '网络断' }; } };
    const c2 = { items: [], append(r) { this.items.push(r); } };
    const mir2 = { map: new Map(), get size() { return this.map.size; }, project(r) { this.map.set(r.id, r); }, withdraw(id) { this.map.delete(id); } };
    const imp2 = makeImpulse({ sources, model: m2, delivery: d2, conversation: c2, mirror: mir2, ledger: l2 });
    const o2 = await imp2.run({ id: 'f1', at: 1000 });
    eq('联动·失败终态 send-failed', o2.kind, 'send-failed');
    const v = l2.inspect('s', 1000);
    eq('联动·失败后三处 0 条', [v.used, c2.items.length, mir2.size], [0, 0, 0]);
    eq('联动·失败后 reserved 已释放', v.reserved, 0);
    check('联动·失败后可再来（canReserve）', v.canReserve === true);
  }
} finally {
  for (const d of tmpDirs) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

if (fails.length > 0) {
  console.error(`FAIL §18.7 三问题联动（服务层）（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK §18.7 三问题联动（服务层）通过（${ok} 项断言：巡查零成本 · 成稿一次 · 次数一致 · 正文唯一 · 同轮附件正文 · 设置只读可搜 · 失败路径 fail-closed 可再来）。跨端真机部分属用户排除项。`);
