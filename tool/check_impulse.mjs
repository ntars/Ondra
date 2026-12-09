#!/usr/bin/env node
/**
 * S2 门禁：主动开口机会编排 `ondra-impulse`（手册 §18.3）。
 *
 * 验 A-1…A-8：空巡查零模型调用/零落盘、有候选恰一次成稿、模型沉默即终态、
 * 发送失败 fail-closed 且不重发、三来源只选一条不丢失、按意图分条且会话逐字同源、
 * 镜像同 id 幂等、reserved 后崩溃由 rescue 交给账本 sweep 回收且不补发。
 *
 * 用 S1 的真 `ondra-ledger` 当账本（读写同一实例），模型/投递/会话/镜像用可控假件。
 */
import { mkdtempSync, readFileSync, rmSync, statSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const ONDRA = 'plugin-profile/node_modules/@ondra';
const ROOT = join(import.meta.dirname, '..');
const { ImpulseService } = await import(`./../${ONDRA}/cordis-plugin-ondra-impulse/lib/service.js`);
const { LedgerService } = await import(`./../${ONDRA}/cordis-plugin-ondra-ledger/lib/service.js`);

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
function newDir() {
  const dir = mkdtempSync(join(tmpdir(), 'ondra-impulse-'));
  tmpDirs.push(dir);
  return dir;
}
function makePath(dir) {
  return { fileIn: (area, ...seg) => join(dir, area, ...seg), prepareFile: (f) => mkdirSync(dirname(f), { recursive: true }) };
}
function makeLedger(dir, { quota = 3, ttlMs = 10_000 } = {}) {
  return new LedgerService({ settings: { quota, cooldownMs: 60_000, ttlMs, enable: true }, log, clock, path: () => makePath(dir), now: () => 0 });
}

/** Occasion 工厂。 */
function occ(id, source, salience, at = 900, expiresAt = 9_999_999) {
  return { id, source, at, salience, hint: `hint-${id}`, expiresAt };
}
/** 一个静态候选源。 */
function source(id, arr) {
  return { id, available: true, collect: async () => arr };
}
/** 可控模型。 */
function makeModel(behavior) {
  return {
    calls: 0,
    async complete(req) {
      this.calls += 1;
      return behavior(this.calls, req);
    },
  };
}
/** 可控投递。 */
function makeDelivery({ failAt = 0 } = {}) {
  return {
    calls: 0,
    sends: [],
    async send(draft) {
      this.calls += 1;
      this.sends.push(draft);
      if (failAt !== 0 && this.calls === failAt)
        return { ok: false, detail: 'boom' };
      return { ok: true, receiptId: `rx-${draft.opportunityId}` };
    },
  };
}
function makeConversation() {
  return { items: [], append(r) { this.items.push(r); } };
}
function makeMirror() {
  return {
    map: new Map(),
    get size() { return this.map.size; },
    project(r) {
      const k = r.id;
      if (!this.map.has(k))
        this.map.set(k, { ...r, drops: 0 });
      else
        this.map.get(k).drops += 1;
    },
    withdraw(id) { this.map.delete(id); },
  };
}

function makeImpulse({ sources = [], model, delivery, conversation, mirror, ledger }) {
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
  // ── A-1：连跑 20 次空巡查：model 0 次、账本 mtime 不变、Inspection 字面量 0 ──
  {
    const dir = newDir();
    const ledger = makeLedger(dir);
    const file = join(dir, 'user', 'ledger.json');
    ledger.reserve({ scope: 's', id: 'seed', at: 500 });
    ledger.release({ id: 'seed', reason: 'seed', at: 600 }); // 让文件存在
    const before = statSync(file);
    const model = makeModel(() => 'X');
    const impulse = makeImpulse({ sources: [], model, delivery: makeDelivery(), conversation: makeConversation(), mirror: makeMirror(), ledger });
    let zero = true;
    for (let i = 0; i < 20; i += 1) {
      const v = await impulse.inspect(1000);
      if (v.modelCalls !== 0 || v.writes !== 0) zero = false;
    }
    const after = statSync(file);
    eq('A-1 空巡查 model.complete 调用 0 次', model.calls, 0);
    check('A-1 20 次 inspect 均 modelCalls=0 且 writes=0', zero);
    check('A-1 账本文件 mtime/size 不变', before.mtimeMs === after.mtimeMs && before.size === after.size, `${before.mtimeMs}/${before.size} → ${after.mtimeMs}/${after.size}`);
  }

  // ── A-2：造 1 条到期候选：model 恰 1 次、产出 1 个 opportunityId、delivered ──
  {
    const ledger = makeLedger(newDir());
    const model = makeModel(() => '她在窗边等你回家。');
    const delivery = makeDelivery();
    const conversation = makeConversation();
    const mirror = makeMirror();
    const impulse = makeImpulse({ sources: [source('due', [occ('d1', 'due', 0.9)])], model, delivery, conversation, mirror, ledger });
    const out = await impulse.run({ id: 't2', at: 1000 });
    eq('A-2 model.complete 恰好 1 次', model.calls, 1);
    eq('A-2 终态 delivered', out.kind, 'delivered');
    check('A-2 产出 opportunityId', typeof out.opportunityId === 'string' && out.opportunityId === 'opp-d1', out && out.opportunityId);
    eq('A-2 账本 used=1', ledger.inspect('s', 1000).used, 1);
  }

  // ── A-3：模型返回沉默：silenced 终态，无发送、无预留、无第二次调用 ─────────
  {
    const ledger = makeLedger(newDir());
    const model = makeModel(() => '');
    const delivery = makeDelivery();
    const impulse = makeImpulse({ sources: [source('due', [occ('d1', 'due', 0.9)])], model, delivery, conversation: makeConversation(), mirror: makeMirror(), ledger });
    const out = await impulse.run({ id: 't3', at: 1000 });
    eq('A-3 终态 silenced', out.kind, 'silenced');
    eq('A-3 无发送', delivery.calls, 0);
    eq('A-3 无预留（reserved=0）', ledger.inspect('s', 1000).reserved, 0);
    eq('A-3 无第二次模型调用', model.calls, 1);
  }

  // ── A-4：发送失败：released true、会话镜像 0 条、同 tickId 重跑不再发 ──────
  {
    const ledger = makeLedger(newDir());
    const model = makeModel(() => '一句问候');
    const delivery = makeDelivery({ failAt: 1 });
    const conversation = makeConversation();
    const mirror = makeMirror();
    const impulse = makeImpulse({ sources: [source('due', [occ('d1', 'due', 0.9)])], model, delivery, conversation, mirror, ledger });
    const out = await impulse.run({ id: 't4', at: 1000 });
    eq('A-4 终态 send-failed', out.kind, 'send-failed');
    eq('A-4 released === true', out.released, true);
    eq('A-4 会话 0 条', conversation.items.length, 0);
    eq('A-4 镜像 0 条', mirror.size, 0);
    eq('A-4 账本无悬挂预留', ledger.inspect('s', 1000).reserved, 0);
    const again = await impulse.run({ id: 't4', at: 1200 });
    eq('A-4 同 tickId 重跑仍是 send-failed', again.kind, 'send-failed');
    eq('A-4 同 tickId 重跑不再发（send 仍 1 次）', delivery.calls, 1);
  }

  // ── A-5：三来源同时给候选：只选 1 条（最高 salience），其余留原样 ──────────
  {
    const ledger = makeLedger(newDir());
    const model = makeModel(() => '成稿');
    const delivery = makeDelivery();
    const srcs = [source('diary', [occ('a', 'diary', 0.4)]), source('due', [occ('b', 'due', 0.95)]), source('pending', [occ('c', 'pending', 0.2)])];
    const impulse = makeImpulse({ sources: srcs, model, delivery, conversation: makeConversation(), mirror: makeMirror(), ledger });
    const out = await impulse.run({ id: 't5', at: 1000 });
    eq('A-5 只选最高 salience（b）', out.opportunityId, 'opp-b');
    // 来源未被消费：再巡查仍能拿到 3 条候选
    const insp = await impulse.inspect(1000);
    eq('A-5 其余候选不丢失（仍是 3 条）', insp.candidates.length, 3);
    eq('A-5 单次只成稿一次', model.calls, 1);
  }

  // ── A-6：官方窗口空闲收到 1 条镜像，标题按 intent，会话逐字相同 ────────────
  {
    const ledger = makeLedger(newDir());
    const model = makeModel(() => '记得吃饭。');
    const delivery = makeDelivery();
    const conversation = makeConversation();
    const mirror = makeMirror();
    const impulse = makeImpulse({ sources: [source('due', [occ('d1', 'due', 0.9)])], model, delivery, conversation, mirror, ledger });
    const out = await impulse.run({ id: 't6', at: 1000 });
    eq('A-6 镜像 1 条', mirror.size, 1);
    const item = [...mirror.map.values()][0];
    eq('A-6 标题按 intent（due-nudge）', item.intent, 'due-nudge');
    eq('A-6 会话 1 条', conversation.items.length, 1);
    eq('A-6 会话与镜像正文逐字相同', conversation.items[0].text, item.text);
    eq('A-6 回执 text 与发出正文一致', out.receipt.text, item.text);
  }

  // ── A-7：刷新/重连：镜像项仍 1 条、id 不变 ────────────────────────────────
  {
    const ledger = makeLedger(newDir());
    const model = makeModel(() => '成稿');
    const delivery = makeDelivery();
    const mirror = makeMirror();
    const impulse = makeImpulse({ sources: [source('due', [occ('d1', 'due', 0.9)])], model, delivery, conversation: makeConversation(), mirror, ledger });
    const out = await impulse.run({ id: 't7', at: 1000 });
    mirror.project(out.receipt); // 模拟重连重复推送
    mirror.project(out.receipt);
    eq('A-7 镜像仍 1 条', mirror.size, 1);
    eq('A-7 镜像 id 不变', [...mirror.map.keys()][0], out.receipt.id);
  }

  // ── A-8：reserved 后进程被杀：重启 rescue 后账本无悬挂预留且未发送 ─────────
  {
    const dir = newDir();
    const ledger = makeLedger(dir, { ttlMs: 1_000 });
    // 模拟上一实例已 reserve 后崩溃（预留落盘、过期）
    ledger.reserve({ scope: 's', id: 'opp-orphan', ttlMs: 1_000, at: 1_000 });
    eq('A-8 崩溃后账本确有悬挂预留', ledger.inspect('s', 1_500).reserved, 1);
    const delivery = makeDelivery();
    const impulse2 = makeImpulse({ sources: [], model: makeModel(() => 'X'), delivery, conversation: makeConversation(), mirror: makeMirror(), ledger });
    const rep = impulse2.rescue(3000);
    check('A-8 rescue 回收 ≥1 条预留', rep.sweptReservations >= 1, `swept=${rep.sweptReservations}`);
    eq('A-8 重启后账本无悬挂预留', ledger.inspect('s', 3000).reserved, 0);
    eq('A-8 未发送', delivery.calls, 0);
    eq('A-8 used 仍 0（无扣额）', ledger.inspect('s', 3000).used, 0);
  }

  // ── 装配注册检查 ───────────────────────────────────────────────────────
  {
    const patch = readFileSync(join(ROOT, 'plugin-profile', 'cordis.patch.yml'), 'utf8');
    check('cordis.patch.yml 已注册 ondra-impulse', /id: ondra-impulse[\s\S]{0,120}name: '@ondra\/cordis-plugin-ondra-impulse'/.test(patch));
    const seed = readFileSync(join(ROOT, 'plugin-profile', 'package.json'), 'utf8');
    check('种子清单已含 ondra-impulse', seed.includes('@ondra/cordis-plugin-ondra-impulse'));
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
  console.error(`FAIL S2 主动开口 ondra-impulse（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK S2 主动开口 ondra-impulse 门禁通过（${ok} 项断言：空巡查零成本 · 恰一次成稿 · 沉默终态 · 失败不重发 · 三取一不丢 · 按意图分条 · 镜像幂等 · rescue 回收）`);
