#!/usr/bin/env node
/**
 * W11 门禁：遗忘之后要有一句**能直接说给人听**的话。
 *
 * 台账里的问题是「删是删了，用户不知道删成了什么样」。`summary` 是报表口径
 * （「清了 6 面、共 42 条」），它对内合适，对对话不够：用户真正要知道的是
 * **还剩什么、下一步谁来做**。没有这句话，模型要么沉默（用户以为没生效），
 * 要么自己编一句「都忘干净啦」，而实际上有面删不掉、还有导出文件留着。
 *
 * 验收：`noticeOf()` 分开报「删掉的 / 删不掉的 / 动不了的 / 失败的」，
 * 清不干净时明说「还没清干净、要在应用里处理」，且不含安慰词。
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
const eq = (label, actual, expected) => {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  check(label, same, same ? undefined : `实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`);
};

const { noticeOf, runSummaryOf, outcomeOf, residueOf, isComplete, expectedSurfacesOf } = await import(`./../${ONDRA}/cordis-plugin-ondra-forget-right/lib/scrub.js`);

/** 造一次执行结果。`spec` 是 [surface, status, affected] 三元组。 */
function runOf(spec) {
  const outcomes = spec.map(([surface, status, affected]) => outcomeOf(surface, status, affected, '测试'));
  const expected = expectedSurfacesOf(
    spec.map(([surface, status]) => ({
      surface,
      capability: status === 'done' ? 'erase' : 'blind',
      targets: status === 'done' ? 1 : 0,
    })),
  );
  const base = {
    runId: 'forget-test',
    target: { kind: 'keyword', values: ['上周'], reason: '用户要求' },
    outcomes: Object.freeze(outcomes),
    complete: isComplete(outcomes, expected),
    erasedSurfaces: outcomes.filter((item) => item.status === 'done').length,
    erasedItems: outcomes.reduce((sum, item) => (item.status === 'done' ? sum + item.affected : sum), 0),
    residue: residueOf(outcomes),
    at: 1000,
  };
  return base;
}

// 取三个真实面名（面 id 从 spec 落表里拿，避免写死后改名就测不到）。
const { SURFACE_SPECS } = await import(`./../${ONDRA}/cordis-plugin-ondra-forget-right/lib/types.js`);
const ids = SURFACE_SPECS.map((spec) => spec.id);
check('面清单非空', ids.length >= 4, `只有 ${ids.length} 面`);
const [s1, s2, s3, s4] = ids;

// ── §1 全清干净 ─────────────────────────────────────────────────────────
const clean = runOf([[s1, 'done', 5], [s2, 'done', 3]]);
eq('全清干净时 complete 为真', clean.complete, true);
const cleanNotice = noticeOf(clean);
check('说清删掉了什么', cleanNotice.includes('已经删掉'), cleanNotice);
check('带上条数', cleanNotice.includes('5 条') && cleanNotice.includes('3 条'), cleanNotice);
check('明说不会再想起来', cleanNotice.includes('不会再被我想起来'), cleanNotice);
check('干净时不说「还没清干净」', !cleanNotice.includes('还没清干净'), cleanNotice);

// ── §2 有面删不掉：必须点名，且说下一步 ─────────────────────────────────
// 契约：`blind` / `absent` 不进 `complete`（它们是如实的上限，不是失败），
// 但**必须进 residue**。所以提示不能说「都删了、不会再想起来」。
const partial = runOf([[s1, 'done', 4], [s2, 'blind', 0]]);
eq('盲面按契约不影响 complete', partial.complete, true);
check('盲面进了残余清单', partial.residue.includes(s2), JSON.stringify(partial.residue));
const partialNotice = noticeOf(partial);
check('点名删不掉的面', partialNotice.includes('删不掉'), partialNotice);
check('删不掉的面用了中文名', partialNotice.includes(SURFACE_SPECS.find((spec) => spec.id === s2).zh), partialNotice);
check('有残余时不说「不会再被我想起来」', !partialNotice.includes('不会再被我想起来'), partialNotice);
check('说清下一步在应用里处理', partialNotice.includes('应用里'), partialNotice);

// 真·全清干净（残余为空）时才可以说「不会再想起来」。
const fullyClean = runOf([[s1, 'done', 4], [s2, 'done', 1]]);
eq('全清干净时残余为空', fullyClean.residue.length, 0);
check('残余为空才说「不会再被我想起来」', noticeOf(fullyClean).includes('不会再被我想起来'), noticeOf(fullyClean));

// ── §3 上游没装（absent）与失败（failed）分开报 ────────────────────────
const mixed = runOf([[s1, 'done', 2], [s2, 'absent', 0], [s3, 'failed', 0]]);
const mixedNotice = noticeOf(mixed);
check('absent 说「暂时动不了」', mixedNotice.includes('暂时动不了'), mixedNotice);
check('failed 说「这次失败」，并给出可以再试', mixedNotice.includes('这次失败') && mixedNotice.includes('再来一次'), mixedNotice);
check('absent 与 failed 不混成一句', mixedNotice.indexOf('暂时动不了') !== mixedNotice.indexOf('这次失败'), mixedNotice);

// ── §4 一条都没删掉 ─────────────────────────────────────────────────────
const nothing = runOf([[s1, 'failed', 0]]);
const nothingNotice = noticeOf(nothing);
check('全失败时说「一条都没删掉」', nothingNotice.includes('一条都没删掉'), nothingNotice);
check('全失败时不说「已经删掉」', !nothingNotice.includes('已经删掉'), nothingNotice);

// ── §5 不含安慰词（手册 §2.2：遗忘是承诺，不是服务体验） ────────────────
const comfort = ['别担心', '没关系', '抱歉', '很遗憾', '理解你的'];
for (const word of comfort) {
  check(`不含安慰词「${word}」`, !cleanNotice.includes(word) && !partialNotice.includes(word), `${word} 出现在提示里`);
}

// ── §6 与 summary 分工：两种口径都在，且不是同一句话 ────────────────────
check('summary 仍然是报表口径', runSummaryOf(clean).includes('清了'), runSummaryOf(clean));
check('notice 与 summary 是两句不同的话', cleanNotice !== runSummaryOf(clean), '两者相同');

// ── §7 执行结果里真的带着这句话 ─────────────────────────────────────────
const { readFileSync } = await import('node:fs');
const { join } = await import('node:path');
const serviceSrc = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-forget-right/lib/service.js'), 'utf8');
check('run() 结果带 userNotice', /userNotice: noticeOf\(base\)/.test(serviceSrc), '没有');
check('summary 与 userNotice 同时存在', /summary: runSummaryOf\(base\), userNotice: noticeOf\(base\)/.test(serviceSrc), '只有一个');
const indexSrc = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-forget-right/lib/index.js'), 'utf8');
check('对外导出 noticeOf', /noticeOf/.test(indexSrc), '没导出');

// 计划阶段的两句话也还在（遗忘前要给人看）。
const { warningOf, planSummaryOf } = await import(`./../${ONDRA}/cordis-plugin-ondra-forget-right/lib/plan.js`);
const scrubs = [{ surface: s1, zh: '记忆', capability: 'erase', targets: 2 }, { surface: s2, zh: '导出文件', capability: 'blind', targets: 0 }];
check('计划摘要说清几面能删', planSummaryOf(scrubs, { hit: true, note: '' }).includes('能真删 1 面'), planSummaryOf(scrubs, { hit: true, note: '' }));
check('不可逆警示点名删不掉的面', warningOf(scrubs).includes('删不掉'), warningOf(scrubs));
check('警示带「不可逆」', warningOf(scrubs).includes('不可逆'), warningOf(scrubs));

if (fails.length > 0) {
  console.error(`FAIL W11 遗忘提示（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W11 遗忘提示门禁通过（${ok} 项断言：删了什么/还剩什么/谁来做，四类分开报，无安慰词）`);
