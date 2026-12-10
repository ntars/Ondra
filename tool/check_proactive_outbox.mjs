#!/usr/bin/env node
/**
 * 主动联系收件记录门禁（手册 §6.8.7 / M11「本地收件记录是唯一送达真源」）。
 *
 * ## 为什么这条必须靠门禁而不是「跑一次看看」
 *
 * 手册列了四种会让人误以为「已经发出去了」的东西：到点、能发、已写入聊天、
 * 系统显示横幅。它们全都不报错，也全都不等于用户看见了。唯一能当证据的是
 * **本地收件记录**，而收件记录自己会错在三个地方：
 *
 * 1. 两名执行者同时申领 → 写进去两次（用户收到两遍，额度扣两次）；
 * 2. 收件与名额分两次写盘 → 崩在中间就留下半状态（都不报错）；
 * 3. 取消就把记录抹掉 → 聊天里留着一句无法被回答的话。
 *
 * 本门禁按手册的交付条件①–⑤逐条钉。
 *
 * 用法：node tool/check_proactive_outbox.mjs
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');

const fail = [];
const ok = [];
function check(condition, passText, failText) {
    if (condition)
        ok.push(passText);
    else
        fail.push(failText);
}

const { ProactiveGate } = await import(`${ONDRA}/cordis-plugin-ondra-proactive-gate/lib/service.js`);
const { completeConfig } = await import(`${ONDRA}/cordis-plugin-ondra-proactive-gate/lib/settings.js`);
const { outboxKeyOf, OUTBOX_CAP } = await import(`${ONDRA}/cordis-plugin-ondra-proactive-gate/lib/outbox.js`);

const logLines = [];
const log = {
    info: (...a) => logLines.push(['info', a.join(' ')]),
    warn: (...a) => logLines.push(['warn', a.join(' ')]),
    error: (...a) => logLines.push(['error', a.join(' ')]),
    debug: () => {},
};

/**
 * 每个 case 一份独立状态文件。
 *
 * 共用一份会让「case ① 写进去的记录」出现在 case ③ 的断言里——那不是被测代码错了，
 * 是门禁自己串了场。只有需要验「重启后仍在」的那一条才显式复用同一份文件。
 */
function freshFile() {
    return join(mkdtempSync(join(tmpdir(), 'ondra-outbox-')), 'proactive-state.json');
}

/** 白天 12:00（避开默认静默时段）。 */
const NOON = new Date(2026, 11, 7, 12, 0, 0).getTime();

function makeGate(settings = {}, reuseFile) {
    const config = completeConfig(settings);
    const file = reuseFile ?? freshFile();
    const gate = new ProactiveGate({
        settings: config,
        log,
        clock: () => undefined,
        path: () => ({ fileIn: (_layer, name) => join(dirname(file), name), prepareFile: () => {} }),
        now: () => NOON,
    });
    // 门禁自己在断言里要用到这份路径（验磁盘内容、验重启复用）。
    return Object.assign(gate, { stateFile: file });
}

function request(over = {}) {
    return {
        reason: 'promise',
        text: '该吃午饭了',
        conversationId: 'c1',
        personaId: 'alan',
        peerId: 'u1',
        itemId: 'lunch',
        batchId: '2026-12-07',
        at: NOON,
        ...over,
    };
}

// ── ① 两名执行者争同一提醒：只有一个写入 ─────────────────────────────
{
    const gate = makeGate();
    const first = gate.deliver(request());
    const second = gate.deliver(request());
    check(first.action === 'delivered' && first.delivered === true, '第一个执行者投递成功', `第一个执行者返回 ${first.action}`);
    check(second.action === 'duplicate' && second.delivered === false, '第二个执行者拿到 duplicate（不是我发的）', `第二个执行者返回 ${second.action}`);
    check(second.id === first.id, '第二个执行者拿到的是同一编号（能追溯到同一条）', `编号不同：${first.id} / ${second.id}`);
    check(gate.outbox().length === 1, '收件记录里只有一条', `收件记录里有 ${gate.outbox().length} 条`);
    const stats = gate.stats();
    check(stats.allowed === 1, '额度只结算了一次', `额度结算了 ${stats.allowed} 次`);
    check(gate.state.daySent === 1, '当日已发计数为 1（重复的那次没扣额度）', `当日已发计数是 ${gate.state.daySent}`);
    check(stats.duplicates === 1, '重复次数可读（自检看得见）', `duplicates 是 ${stats.duplicates}`);
}

// ── ② 事务结算：一次投递只写一次盘，收件与名额同时落盘 ───────────────
const sharedFile = freshFile();
{
    const gate = makeGate({}, sharedFile);
    const before = gate.stats().writes;
    gate.deliver(request({ itemId: 'dinner', text: '晚饭别忘了', at: NOON + 60_000 }));
    const after = gate.stats().writes;
    check(after === before + 1, '一次投递只写一次盘（不是两次）', `写盘次数变化 ${after - before}`);
    const onDisk = JSON.parse(readFileSync(gate.stateFile, 'utf8'));
    check(Array.isArray(onDisk.outbox) && onDisk.outbox.length === 1, '磁盘上收件记录与内存一致', `磁盘上 ${onDisk.outbox?.length} 条`);
    check(onDisk.daySent === 1, '磁盘上当日已发计数同时更新（同一次 rename）', `磁盘上 daySent=${onDisk.daySent}`);
    const ids = onDisk.outbox.map(item => item.id);
    check(new Set(ids).size === ids.length, '磁盘上没有重复编号', '磁盘上有重复编号');
}

// ── ③ 不放行时不写收件（断网/静默/额度耗尽）───────────────────────────
{
    const gate = makeGate();
    // 超过 `hardMaxLen`（默认 3000）：硬拒，不是「扫一遍再看」。
    const blocked = gate.deliver(request({ text: '你想我了吗' + '呀'.repeat(4000) }));
    check(blocked.action === 'blocked', '超长正文被判定拦下', `返回 ${blocked.action}`);
    check(blocked.delivered === false, '被拦下时 delivered 为 false', '被拦下时仍标记 delivered');
    check(gate.outbox().length === 0, '被拦下时不写收件记录', `被拦下却写了 ${gate.outbox().length} 条`);

    /*
     * 静默时段只拦**主动开口**，不拦明确约定——这是合同里的取舍
     * （「一周前明确约定的提醒，不该被今天的普通好奇挤掉」的反面）。
     * 所以要验静默，必须用 `reason: 'active'`。
     */
    const quiet = makeGate({ quietStart: '11:00', quietEnd: '13:00' });
    const quietResult = quiet.deliver(request({ itemId: 'quiet', reason: 'active' }));
    check(quietResult.action === 'blocked', '静默时段的投递被拦下', `静默时段返回 ${quietResult.action}`);
    check(quiet.outbox().length === 0, '静默时段不写收件记录', '静默时段仍写了收件');
}

// ── ④ 取消：保留已投递，只拦尚未发出的横幅 ───────────────────────────
{
    const gate = makeGate();
    const delivered = gate.deliver(request({ itemId: 'tea', text: '喝点水' }));
    const cancel = gate.cancel(delivered.id, NOON + 1000);
    check(cancel.action === 'cancelled', '取消成功', `取消返回 ${cancel.action}`);
    check(cancel.keptDelivery === true, '已投递的结果保留（聊天里那句话仍可被回答）', '取消把已投递结果抹掉了');
    check(cancel.bannerBlocked === true, '尚未发出的横幅被拦住', '取消没能拦住横幅');
    const after = gate.outbox().find(item => item.id === delivered.id);
    check(after !== undefined && after.status === 'cancelled', '收件记录标为 cancelled 而不是删除', `记录状态是 ${after?.status}`);

    // 已经通知过的：取消不再撤回已看见的东西
    // 同会话冷却仍在：第二条必须错开，否则测的是冷却而不是取消。
    const second = gate.deliver(request({ itemId: 'coffee', text: '咖啡在桌上', at: NOON + 60_000 }));
    gate.notified(second.id, NOON + 61_000);
    const cancel2 = gate.cancel(second.id, NOON + 62_000);
    check(cancel2.bannerBlocked === false && cancel2.keptDelivery === true, '已通知的取消只保留结果、不再宣称拦住横幅', `bannerBlocked=${cancel2.bannerBlocked}`);
    check(gate.cancel('dl-not-exist', NOON).action === 'missing', '取消不存在的编号返回 missing（不抛）', '取消不存在编号抛错或返回其它');
}

// ── ④b 未确认的送达：标未知，且不盲目重发 ─────────────────────────────
{
    const gate = makeGate();
    const sent = gate.deliver(request({ itemId: 'net', text: '网断了' }));
    const unknown = gate.markUnknown(sent.id, NOON + 1000);
    check(unknown.action === 'unknown', '标未知成功', `标未知返回 ${unknown.action}`);
    const row = gate.outbox().find(item => item.id === sent.id);
    check(row.status === 'unknown', '记录状态是 unknown（不是 delivered）', `状态是 ${row?.status}`);
    // 重新申领要过同会话冷却——那是另一条正确的规则，不该被这条用例绕过。
    const again = gate.deliver(request({ itemId: 'net', text: '网断了', at: NOON + 60_000 }));
    check(again.action === 'delivered', '未知的键不算已投递（冷却后可重新申领）', `返回 ${again.action}`);
    check(gate.markUnknown('dl-none', NOON).action === 'missing', '标未知不存在的编号返回 missing', '标未知不存在编号抛错');
}

// ── ⑤ 用户回话：一个候选关联，两个候选澄清 ────────────────────────────
{
    const gate = makeGate();
    const one = gate.deliver(request({ itemId: 'only', text: '在忙吗' }));
    const target = gate.replyTarget(NOON + 3 * 60_000);
    check(target.action === 'link' && target.id === one.id, '只有一个候选时关联它', `返回 ${target.action}`);
    gate.markReplied(one.id, NOON + 3 * 60_000);
    check(gate.replyTarget(NOON + 4 * 60_000).action === 'none', '已关联过的不会再关联第二轮', '同一条被关联了两次');

    /*
     * 两条必须错开半分钟以上：同会话有滚动冷却（默认几秒），同一时刻的第二条会被
     * `cooldown` 拦下——那是**另一条正确的规则**，不该为了测澄清去绕过它。
     * 间隔半分钟既满足冷却，也仍在「十分钟内两条」的歧义窗口里。
     */
    const a = gate.deliver(request({ itemId: 'two-a', text: '第一句', at: NOON + 20_000 }));
    const b = gate.deliver(request({ itemId: 'two-b', text: '第二句', at: NOON + 80_000 }));
    check(b.action === 'delivered', '隔一分钟的第二条投递成功（冷却已过）', `第二条返回 ${b.action}：${b.verdict?.detail ?? ''}`);
    const ambiguous = gate.replyTarget(NOON + 3 * 60_000);
    check(ambiguous.action === 'clarify', '十分钟内两条候选时要求澄清（不默认挑最近）', `返回 ${ambiguous.action}`);
    check(Array.isArray(ambiguous.ids) && ambiguous.ids.length === 2, '澄清时给出两个编号', `给了 ${ambiguous.ids?.length} 个`);
    check(ambiguous.ids.includes(a.id) && ambiguous.ids.includes(b.id), '澄清的两个编号就是那两条', '澄清的编号不对');
}

// ── ⑥ 重启后收件记录仍在（含保留窗口与上限）──────────────────────────
{
    const reopened = makeGate({}, sharedFile);
    check(reopened.outbox().length > 0, '重启后收件记录还在（落盘真的生效）', '重启后收件记录是空的');
    check(reopened.outbox(1).length === 1, 'limit 生效', 'limit 没生效');
    check(OUTBOX_CAP === 200, '上限是手册的 200 条', `上限是 ${OUTBOX_CAP}`);
}

// ── ⑦ 键的构成：缺字段不能互相顶替 ────────────────────────────────────
{
    const k1 = outboxKeyOf({ personaId: 'a', peerId: 'u', itemId: 'i', batchId: 'b' });
    const k2 = outboxKeyOf({ personaId: 'a', peerId: 'u', itemId: 'i2', batchId: 'b' });
    const k3 = outboxKeyOf({ personaId: 'a', peerId: 'u', itemId: 'i', batchId: 'b2' });
    check(k1 !== k2, '换了事项就是另一次机会', '不同事项算成了同一次');
    check(k1 !== k3, '换了到期批次就是另一次机会', '不同批次算成了同一次');
    check(k1.startsWith('a|u|i|b'), '键包含角色/对象/事项/批次四段', `键是 ${k1}`);
}

if (fail.length > 0) {
    console.error(`FAIL 主动联系收件门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 主动联系收件门禁通过（${ok.length} 项断言）`);
process.exit(0);
