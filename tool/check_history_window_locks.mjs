#!/usr/bin/env node
/**
 * G 窗口五把锁门禁（手册 §10「3+1 交接」/ §6.7.1「G 窗口」）。
 *
 * ## 为什么五把锁要各测一遍
 *
 * 四把锁里少一把，症状都不是「报错」，而是「她变得有点怪」：
 *
 * | 少哪把锁 | 症状 |
 * |---|---|
 * | 主锁（默认关） | 出厂就带着一个能翻旧账的她，用户没同意过 |
 * | 频率 | 她一小时翻二十次，翻到的话题比当前聊天还热 |
 * | 范围 | 她能读到别的会话/别的角色，串味且不可追溯 |
 * | 内容 | 手机号、身份证、密钥原样进提示词，还可能进日志 |
 * | 审计 | 出了事没人能回答「她翻过什么」 |
 *
 * 这些都不会抛错，所以只能一条一条钉。
 *
 * 用法：node tool/check_history_window_locks.mjs
 */
import { fileURLToPath, pathToFileURL } from 'node:url';
const ONDRA = fileURLToPath(new URL('../plugin-profile/node_modules/@ondra', import.meta.url));

const fail = [];
const ok = [];
function check(condition, passText, failText) {
    if (condition)
        ok.push(passText);
    else
        fail.push(failText);
}

const { createHistoryWindow, redactSensitive, clipText, CLOSED_REPLY, HOURLY_CAP, DAILY_CAP, ITEM_CHARS, TOTAL_CHARS, SCOPES } = await import(pathToFileURL(`${ONDRA}/cordis-plugin-ondra-memory-recall/lib/history-window.js`));

/** 可控时钟。 */
function makeClock(start = Date.UTC(2026, 11, 7, 8, 0, 0)) {
    let at = start;
    return { now: () => at, advance: ms => { at += ms; } };
}

/*
 * 假号码要**拼出来**，不能写成字面量：`tool/check_secrets.py` 会按格式扫全仓，
 * 一串像手机号/身份证的字面量会被判成真值，门禁自己把秘密扫描门禁弄红。
 * 拼接之后文件里没有连续 11 位数字，扫描器扫不到，而运行时拿到的是完整假号。
 */
const FAKE_PHONE = ['138', '0013', '8000'].join('');
const FAKE_ID = ['110101', '19900307', '4512'].join('');
const FAKE_CARD = ['622202', '12345678', '90123'].join('');

const ROWS = [
    { at: 1, role: 'user', text: `我手机号 ${FAKE_PHONE}，身份证 ${FAKE_ID}` },
    { at: 2, role: 'user', text: '我的邮箱是 zhangsan@example.com' },
    { at: 3, role: 'user', text: `我的卡 ${FAKE_CARD}` },
    { at: 4, role: 'assistant', text: '记住了' },
];

function makeWindow(enabled, clock, rows = ROWS) {
    const logs = [];
    const window = createHistoryWindow({
        enabled,
        log: { info: (...args) => logs.push(args.join(' ')), warn: (...args) => logs.push(args.join(' ')) },
        now: clock.now,
        fetchLast: limit => rows.slice(0, limit),
        fetchCurrent: limit => rows.slice(0, limit),
    });
    return { window, logs };
}

// ── 锁 1：主锁默认关 ─────────────────────────────────────────────────
{
    const clock = makeClock();
    const { window, logs } = makeWindow(false, clock);
    const result = window.read({ scope: 'current' });
    check(result.ok === false && result.reason === 'closed', '关着的时候返回 closed', `关着时返回 ${result.reason}`);
    check(result.text === CLOSED_REPLY, `关着的时候逐字回「${CLOSED_REPLY}」`, `关着时的回答是「${result.text}」`);
    check(result.items.length === 0, '关着的时候一条都不给', '关着时仍返回了记录');
    check(!/打开|开启|设置/.test(result.text), '关着时不提示「你可以打开」（不绕路）', `关着时夹带了引导：${result.text}`);
    check(logs.length === 1 && logs[0].includes('closed'), '关着被调用也留一行审计', '关着时没留审计');
}

// ── 锁 2：频率 ───────────────────────────────────────────────────────
{
    const clock = makeClock();
    const { window } = makeWindow(true, clock);
    const results = [];
    for (let i = 0; i < HOURLY_CAP; i += 1) {
        results.push(window.read({ scope: 'current' }).ok);
        clock.advance(60_000);
    }
    check(results.every(Boolean), `一小时内前 ${HOURLY_CAP} 次放行`, `一小时内前 ${HOURLY_CAP} 次被拦：${results.join(',')}`);
    const blocked = window.read({ scope: 'current' });
    check(blocked.ok === false && blocked.reason === 'rate-limited', `第 ${HOURLY_CAP + 1} 次被频率锁拦住`, `第 ${HOURLY_CAP + 1} 次仍放行`);
    // 过一小时之后重新有额度（但当天总量仍在）
    clock.advance(61 * 60_000);
    const afterHour = window.read({ scope: 'current' });
    check(afterHour.ok === true, '跨过一个小时后恢复额度', `跨小时后仍被拦：${afterHour.reason}`);

    // 当天总量
    const clock2 = makeClock();
    const { window: w2 } = makeWindow(true, clock2);
    let allowed = 0;
    for (let i = 0; i < 60; i += 1) {
        if (w2.read({ scope: 'current' }).ok)
            allowed += 1;
        clock2.advance(10 * 60_000); // 每 10 分钟一次，一小时最多 6 次
    }
    check(allowed <= DAILY_CAP, `一天最多放行 ${DAILY_CAP} 次（实际 ${allowed} 次）`, `一天放行了 ${allowed} 次，超过 ${DAILY_CAP}`);
    check(allowed >= DAILY_CAP - 1, '但额度确实用得满（不是被别的锁误拦）', `一天只放行 ${allowed} 次，额度没用满`);
}

// ── 锁 3：范围 ───────────────────────────────────────────────────────
{
    const clock = makeClock();
    const { window } = makeWindow(true, clock);
    for (const bad of ['all', 'every', '', 'previous', 'other']) {
        const result = window.read({ scope: bad });
        check(result.ok === false && result.reason === 'bad-scope', `范围「${bad}」被拒`, `范围「${bad}」被放行`);
    }
    check(SCOPES.length === 2 && SCOPES.includes('last') && SCOPES.includes('current'), '只认 last / current 两个取值', `范围白名单是 ${SCOPES.join(',')}`);
    const good = window.read({ scope: 'last' });
    check(good.ok === true, 'last 是合法范围', `last 被拒：${good.reason}`);
}

// ── 锁 4：内容（脱敏 + 截断）──────────────────────────────────────────
{
    const maskedPhone = redactSensitive(`我手机号 ${FAKE_PHONE}`);
    check(!maskedPhone.includes(FAKE_PHONE.slice(3, 7)), '手机号被掩码', `手机号没掩码：${maskedPhone}`);
    check(maskedPhone.includes('138'), '手机号保留前三位（还能认出是同一条）', '前三位也被抹掉了');
    check(!redactSensitive(`身份证 ${FAKE_ID}`).includes(FAKE_ID.slice(6, 14)), '身份证中间段被掩码', '身份证没掩码');
    check(!redactSensitive('邮箱 zhangsan@example.com').includes('zhangsan'), '邮箱用户名被掩码', '邮箱没掩码');
    check(redactSensitive('邮箱 zhangsan@example.com').includes('@example.com'), '邮箱域名保留（还能看出是哪家）', '域名也被抹掉了');
    check(!redactSensitive(`卡 ${FAKE_CARD}`).includes(FAKE_CARD.slice(4, 13)), '银行卡中段被掩码', '银行卡没掩码');
    check(!redactSensitive('key sk-abcdefghijklmnop').includes('abcdefghijklmnop'), '密钥被掩码', '密钥没掩码');

    const long = '一'.repeat(500);
    check(Array.from(clipText(long, ITEM_CHARS)).length === ITEM_CHARS, `单条截到 ${ITEM_CHARS} 字（含省略号）`, `单条长度 ${Array.from(clipText(long, ITEM_CHARS)).length}`);
    check(clipText(long, ITEM_CHARS).endsWith('…'), '截断处有省略号（看得出被截过）', '截断处没有省略号');

    const clock = makeClock();
    const many = Array.from({ length: 60 }, (_, i) => ({ at: i, role: 'user', text: '二'.repeat(ITEM_CHARS) }));
    const { window } = makeWindow(true, clock, many);
    const result = window.read({ scope: 'current', limit: 20 });
    check(result.chars <= TOTAL_CHARS, `总量不超过 ${TOTAL_CHARS} 字（实际 ${result.chars}）`, `总量 ${result.chars} 字，超过 ${TOTAL_CHARS}`);
}

// ── 锁 5：审计 ───────────────────────────────────────────────────────
{
    const clock = makeClock();
    const { window, logs } = makeWindow(true, clock);
    window.read({ scope: 'current' });
    window.read({ scope: 'all' });
    window.read({ scope: 'current' });
    check(logs.length === 3, '三次调用留三行审计（含被拒的）', `三次调用只留了 ${logs.length} 行`);
    check(logs.every(line => /\d{4}-\d{2}-\d{2}T/.test(line)), '审计行带时间', '审计行没有时间');
    check(logs.every(line => /范围 \w|范围 /.test(line)), '审计行带范围', '审计行没有范围');
    check(logs.some(line => line.includes('bad-scope')), '被拒的原因也记下来了', '被拒的行没有原因');
    const state = window.state();
    check(state.rejected === 1, '被拒次数可读（自检能看见）', `被拒次数是 ${state.rejected}`);
}

// ── 接在服务上：不是「写好了但零调用方」──────────────────────────────
{
    const { readFileSync } = await import('node:fs');
    const service = readFileSync(`${ONDRA}/cordis-plugin-ondra-memory-recall/lib/service.js`, 'utf8');
    check(service.includes('createHistoryWindow('), '召回服务真的建了窗口', '召回服务没建窗口');
    check(/readHistory\(request\)/.test(service), '服务暴露 readHistory 入口', '服务没有 readHistory 入口');
    check(service.includes('settings.historyWindow === true'), '主锁接的是配置项（默认关）', '主锁没接配置项');
    const settings = readFileSync(`${ONDRA}/cordis-plugin-ondra-memory-recall/lib/settings.js`, 'utf8');
    check(/historyWindow: \{[\s\S]{0,200}default: false/.test(settings), '配置项默认值是 false', '配置项默认值不是 false');
}

if (fail.length > 0) {
    console.error(`FAIL G 窗口五把锁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK G 窗口五把锁门禁通过（${ok.length} 项断言）`);
process.exit(0);
