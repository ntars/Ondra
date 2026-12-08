#!/usr/bin/env node
/**
 * 门禁：试演动作只留在试演稿，「采用这句」只复制文字（手册实测表第 9 项）。
 *
 * 手册场景：用户在两种道歉说法里都演了「明天我会提醒你」，最后只想带走一句措辞；
 * 但记忆提炼、关系更新、承诺登记、玩法插件共享写入服务。整窗当虚构会漏真请求，
 * 整窗当真实会记两次。
 *
 * 修法落在本仓承诺链：试演轮的动作进内存里的 `rehearsalDrafts`，
 * **不写 working_todo / memory_promise**；`adoptDraft()` 只返还文字并明确要求
 * 再显式登记一次。真提醒的事项、时间、登记结果仍由正常入口单独给出。
 *
 * 用法：node tool/check_rehearsal_draft.mjs
 */
const ONDRA = 'plugin-profile/node_modules/@ondra';

let ok = 0;
const fails = [];
const check = (label, condition, detail) => {
  if (condition) {
    ok += 1;
    return;
  }
  fails.push(detail === undefined ? label : `${label} —— ${detail}`);
};

const { ProspectiveRepository } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-prospective/lib/service.js`);
const { completeConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-prospective/lib/settings.js`);
const { catchPromises } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-intake/lib/promise.js`);

const AT = Date.UTC(2026, 0, 5, 4, 0, 0);
const DUE = AT + 86400000;
const log = { info() {}, warn() {}, debug() {}, error() {} };

// ── §1 试演稿不进真提醒 ────────────────────────────────────────────────
{
  const repo = new ProspectiveRepository(undefined, undefined, completeConfig({ enable: true }), log, () => AT, () => new Date(AT));
  const recorded = repo.remember('明晚提醒我练习', { rehearsal: true, dueAt: DUE, at: AT });

  check('返回的是草稿，不是真承诺', recorded.draft === true, JSON.stringify(recorded));
  check('草稿带着事项与时间', recorded.text === '明晚提醒我练习' && recorded.dueAt === DUE, JSON.stringify(recorded));
  check('草稿列表里能看到', repo.listRehearsalDrafts().length === 1, JSON.stringify(repo.listRehearsalDrafts()));
  check('没有记忆内核也没抛错（草稿根本不碰记忆）', true);

  const adopted = repo.adoptDraft('明晚提醒我练习');
  check('采用只复制文字', adopted.copied === true && adopted.text === '明晚提醒我练习', JSON.stringify(adopted));
  check('明示还需要显式登记才算真提醒', adopted.needsExplicitRegistration === true, JSON.stringify(adopted));
  check('采用时顺手把时间也显示出来', adopted.dueAt === DUE, JSON.stringify(adopted));
  check('采用没有偷偷建真提醒（草稿还在）', repo.listRehearsalDrafts().length === 1);

  const missing = repo.adoptDraft('没说过的一句');
  check('采用不存在的稿子不会凭空造一条', missing.copied === false && missing.text === '没说过的一句', JSON.stringify(missing));
}

// ── §2 intake 把试演轮的动作当草稿计数 ────────────────────────────────
{
  const seen = [];
  const prospective = {
    available: true,
    detect: () => [{ kind: 'promise', text: '明晚提醒我练习', dueAt: DUE }],
    remember(text, options) {
      seen.push(options);
      return { draft: true, text };
    },
    addTodo() {
      seen.push('unexpected');
      return { draft: true };
    },
  };
  const lines = [{ role: 'user', text: '排练里说：明晚提醒我练习' }];
  const out = catchPromises(prospective, lines, log, AT, { rehearsal: true });

  check('rehearsal 标志确实传到登记入口', seen.length === 1 && seen[0]?.rehearsal === true, JSON.stringify(seen));
  check('算草稿，不算真承诺', out.drafts === 1 && out.promises === 0, JSON.stringify(out));
  check('也没算成待办', out.todos === 0, JSON.stringify(out));
}

// ── §3 正常轮次不受影响 ────────────────────────────────────────────────
{
  const seen = [];
  const prospective = {
    available: true,
    detect: () => [{ kind: 'promise', text: '明晚提醒我练习', dueAt: DUE }],
    remember(text, options) {
      seen.push(options);
      return { id: 'p-1' };
    },
    addTodo() {
      return {};
    },
  };
  const out = catchPromises(prospective, [{ role: 'user', text: '明晚提醒我练习' }], log, AT);
  check('正常轮不传 rehearsal', seen.length === 1 && seen[0]?.rehearsal === undefined, JSON.stringify(seen));
  check('正常轮照旧记成承诺', out.promises === 1 && out.drafts === 0, JSON.stringify(out));
}

if (fails.length > 0) {
  console.error(`FAIL 试演稿隔离（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK 试演稿隔离门禁通过（${ok} 项断言：草稿不进真提醒、采用只复制文字、真提醒需显式登记、正常轮不受影响）`);
