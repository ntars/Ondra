import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DailyLife } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-daily-life/lib/daily-life.js';

const personaId = 'xia-ningqi';
const wednesday = '2026-12-09';
const rule = (title, start, end, options = {}) => ({
    title, start, end, place: '学校', scope: 'weekly', days: [3], ...options,
});

function fixture(t, model = {}) {
    const root = mkdtempSync(join(tmpdir(), 'ondra-daily-life-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    let at = Date.parse(wednesday + 'T08:00:00+08:00');
    let calls = 0;
    const clock = {
        now: () => at,
        dayKey: (time = at) => new Date(time + 8 * 3600000).toISOString().slice(0, 10),
        hhmm: (time = at) => new Date(time + 8 * 3600000).toISOString().slice(11, 16),
        minuteOfDay: (time = at) => {
            const [hour, minute] = clock.hhmm(time).split(':').map(Number);
            return hour * 60 + minute;
        },
    };
    const deps = {
        clock,
        path: {
            fileIn: (dir, name) => join(root, dir, name),
            prepareFile: file => mkdirSync(dirname(file), { recursive: true }),
        },
        life: { asleep: () => false, plan: () => ({ reason: 'nothing' }), notes: () => [] },
        model: {
            available: () => true,
            day: async (...args) => { calls++; return await model.day?.(...args) ?? []; },
            draft: model.draft,
        },
        activePersona: () => personaId,
        diary: () => ({ read: () => [{ role: 'user', text: '  原话\n' }] }),
        log: { warn: message => assert.fail(message) },
    };
    const open = () => new DailyLife(deps);
    return {
        life: open(), open, calls: () => calls,
        move: (time, date = wednesday) => { at = Date.parse(date + 'T' + time + ':00+08:00'); },
    };
}

test('日期例外、通勤冲突、局部拟稿与手改版本', async t => {
    let respond;
    const { life } = fixture(t, { draft: () => new Promise(resolve => { respond = resolve; }) });
    const initial = life.save(personaId, { revision: 0, enable: true, rules: [
        rule('兼职', '14:00', '16:00', { days: [5], place: '店里' }),
        rule('自己改过的课名', '10:00', '11:40'),
    ] });
    const [job, lesson] = initial.rules;
    const localEdit = life.draft(personaId, { revision: initial.revision, instruction: '这周五改成三点上班' });
    respond({ upsert: [{ ...job, id: '', scope: 'date', replaces: job.id, date: '2026-12-11',
        start: '15:00', end: '17:00' }], remove: [] });
    const draft = await localEdit;
    const saved = life.save(personaId, draft);
    assert.equal(saved.rules.find(item => item.id === lesson.id).title, '自己改过的课名');
    assert.equal(life.view(personaId, '2026-12-11').items[0].startMinute, 15 * 60);
    assert.equal(life.view(personaId, '2026-12-18').items[0].startMinute, 14 * 60);
    const overlap = life.preview(personaId, { revision: saved.revision, rules: [...saved.rules,
        rule('取东西', '11:50', '12:30', { place: '公寓' }),
    ] });
    assert.equal(overlap.conflicts.length, 1);
    assert.throws(() => life.save(personaId, overlap), /路程冲突/u);
    const stale = life.draft(personaId, { revision: saved.revision, instruction: '换时间' });
    life.save(personaId, { revision: saved.revision, rules: saved.rules });
    respond({ upsert: [], remove: [] });
    await assert.rejects(stale, /设定已更新/u);
});

test('请假同步日程、生活经历和聊天上下文，持续情况不改周表', async t => {
    const { life, move, calls } = fixture(t);
    life.save(personaId, { revision: 0, enable: true, rules: [
        rule('上课', '10:00', '11:40'), rule('还书', '14:00', '15:00', { needsResult: true }),
    ] });
    await life.tick(personaId);
    move('09:00');
    life.change(personaId, { text: '发烧请假', blocks: true, until: '2026-12-10' }, { id: 'session:12', source: 'role-decision' });
    move('10:00');
    await life.tick(personaId);
    const view = life.view(personaId);
    assert.deepEqual(view.items.map(item => item.status), ['cancelled', 'postponed']);
    assert.match(view.experiences[0].result, /还书推迟/u);
    assert.equal(view.chats[0].text, '  原话\n');
    assert.match(JSON.parse(life.context(personaId)).current, /发烧请假/u);
    assert.equal(life.view(personaId, '2026-12-16').items[0].status, 'planned');
    assert.equal(calls(), 1);
});

test('跨时段重启、待确认结果、暂停与恢复', async t => {
    const { life, move, open, calls } = fixture(t, { day: () => [
        { title: '去邮局', place: '邮局', start: '15:00', end: '15:30', needsResult: true, scene: '门口换了一个很小的取号机' },
    ] });
    life.save(personaId, { revision: 0, enable: true, rules: [
        rule('上课', '09:00', '09:30'), rule('读书', '10:00', '11:00'),
    ] });
    await life.tick(personaId);
    move('09:00');
    await life.tick(personaId);
    assert.equal(life.view(personaId).items[0].status, 'active');
    move('14:00');
    const restarted = open();
    await restarted.tick(personaId);
    assert.deepEqual(restarted.view(personaId).items.slice(0, 2).map(item => item.status), ['unknown', 'unknown']);
    assert.equal(restarted.view(personaId).experiences.length, 0);
    move('15:00');
    await restarted.tick(personaId);
    move('15:25');
    await restarted.tick(personaId);
    move('15:30');
    await restarted.tick(personaId);
    const item = restarted.view(personaId).items.at(-1);
    assert.equal(item.status, 'awaiting-result');
    assert.equal(restarted.view(personaId).experiences.length, 1);
    restarted.change(personaId, { resultFor: item.id, text: '取到了包裹', success: true }, { id: 'package', source: 'user' });
    assert.equal(restarted.view(personaId).items.at(-1).status, 'completed');
    restarted.setEnabled(personaId, { revision: restarted.view(personaId).revision, enabled: false });
    move('11:00', '2026-12-10');
    await restarted.tick(personaId);
    assert.equal(restarted.view(personaId).items.length, 0);
    assert.equal(restarted.view(personaId).chats.length, 1);
    assert.equal(calls(), 1);
    move('08:00', '2026-12-11');
    restarted.setEnabled(personaId, { revision: restarted.view(personaId).revision, enabled: true });
    await restarted.tick(personaId);
    assert.deepEqual(restarted.view(personaId, '2026-12-10').items, []);
    assert.equal(calls(), 2);
});

test('一周草稿覆盖周一到周日，本周例外不修改下周重复事项', async t => {
    const requests = [];
    const { life } = fixture(t, { draft: (_id, rules, instruction, week) => {
        requests.push({ instruction, week });
        const classRule = rules.find(item => item.title === '周五课');
        return {
            upsert: [
                { id: classRule.id, start: '15:00', end: '16:30' },
                rule('周末复盘', '11:00', '12:00', { days: [6, 7] }),
            ],
        };
    } });
    const history = Array.from({ length: 160 }, (_, index) => rule('过往活动' + index, '08:00', '08:30', {
        scope: 'date', date: '2026-12-06',
    }));
    const saved = life.save(personaId, { revision: 0, enable: true, rules: [...history,
        rule('周五课', '13:00', '14:30', { days: [5] }),
    ] });
    const draft = await life.draft(personaId, {
        revision: saved.revision, weekStart: wednesday, instruction: '只把这周五的课移到三点，周末复盘',
    });
    assert.equal(requests.length, 1);
    assert.equal(draft.week.weekStart, '2026-12-07');
    assert.equal(draft.week.days.length, 7);
    assert.equal(draft.week.days[4].items[0].startMinute, 15 * 60);
    assert.equal(draft.week.days[5].items[0].title, '周末复盘');
    life.save(personaId, draft);
    const next = life.week(personaId, '2026-12-18');
    assert.equal(next.days[4].items[0].startMinute, 13 * 60);
    assert.deepEqual(next.days[5].items, []);
    assert.equal(life.record(personaId).rules.filter(item => item.date === '2026-12-06').length, 160);
});

test('关闭模型自动补充后，课表照常推进，重新开启每天仍最多请求一次', async t => {
    let pending;
    let signal;
    const { life, open, move, calls } = fixture(t, {
        day: (_persona, _date, _state, currentSignal) => new Promise(resolve => {
            pending = resolve;
            signal = currentSignal;
        }),
    });
    const initial = life.setAutoSupplement(personaId, { revision: 0, enabled: false });
    life.save(personaId, { revision: initial.revision, enable: true, rules: [
        rule('上课', '09:00', '10:00'),
    ] });
    const runtime = open();
    move('09:00');
    await runtime.tick(personaId);
    assert.equal(calls(), 0);
    assert.equal(runtime.week(personaId).autoSupplement, false);
    assert.equal(runtime.view(personaId).items[0].status, 'active');

    const toggle = enabled => runtime.setAutoSupplement(personaId, {
        revision: runtime.view(personaId).revision, enabled,
    });
    toggle(true);
    const generating = runtime.tick(personaId);
    assert.equal(calls(), 1);
    toggle(false);
    assert.equal(signal.aborted, true);
    pending([{ title: '去邮局', place: '邮局', start: '15:00', end: '15:30' }]);
    await generating;
    assert.equal(runtime.view(personaId).items.length, 1);
    toggle(true);
    await runtime.tick(personaId);
    assert.equal(calls(), 1);
});

test('共用自动补充设置跨角色生效，退出共用后恢复各自选择', t => {
    const { life, open } = fixture(t);
    const other = 'xiao-zhi';
    const individual = life.setAutoSupplement(personaId, { revision: 0, enabled: false });
    assert.equal(life.week(other).autoSupplement, true);
    const shared = life.setSupplementSharing(personaId, { revision: individual.revision, enabled: true });
    assert.equal(shared.supplementShared, true);
    assert.equal(life.week(other).autoSupplement, false);

    const reopened = open();
    assert.equal(reopened.week(other).autoSupplement, false);
    reopened.setAutoSupplement(other, { revision: 0, enabled: true });
    assert.equal(reopened.week(personaId).autoSupplement, true);
    reopened.setSupplementSharing(other, { revision: 0, enabled: false });
    assert.equal(reopened.week(personaId).autoSupplement, false);
    assert.equal(reopened.week(other).autoSupplement, true);
    assert.equal(open().week(other).supplementShared, false);
});
