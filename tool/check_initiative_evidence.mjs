#!/usr/bin/env node
/**
 * 门禁：主动被回应不靠自激改长期状态（手册实测表第 11 项）。
 * 用法：node tool/check_initiative_evidence.mjs
 */
const { judgeInitiativePromotion, PROMOTION_KINDS, QUALIFYING_EVIDENCE, DISQUALIFYING_EVIDENCE } = await import(
  './../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-proactive-gate/lib/initiative_evidence.js'
);
const { readFileSync } = await import('node:fs');
const serviceSrc = readFileSync('plugin-profile/node_modules/@ondra/cordis-plugin-ondra-proactive-gate/lib/service.js', 'utf8');

let ok = 0;
const fails = [];
const check = (label, condition, detail) => {
  if (condition) ok += 1;
  else fails.push(detail === undefined ? label : `${label} —— ${detail}`);
};

check('三类长期变化都覆盖', PROMOTION_KINDS.length === 3);
check('明确约定能生效', judgeInitiativePromotion('contact-frequency', 'agreement').allowed === true);
check('明确正向内容能生效', judgeInitiativePromotion('relationship-stage', 'positive-content').allowed === true);
check('没依据不生效（不因被回应自激）', judgeInitiativePromotion('contact-frequency', undefined).allowed === false);
check('空依据按 none 处理', judgeInitiativePromotion('long-term-personality', [])?.evidence[0] === 'none');
for (const kind of DISQUALIFYING_EVIDENCE.filter((item) => item !== 'none')) {
  check(`${kind} 不能推动长期变化`, judgeInitiativePromotion('contact-frequency', kind).allowed === false);
}
{
  const mixed = judgeInitiativePromotion('contact-frequency', ['agreement', 'politeness']);
  check('礼貌与约定混在一起时不生效（排除情境）', mixed.allowed === false, JSON.stringify(mixed));
  check('不允许时仍留当次感受与反思', typeof mixed.note === 'string' && mixed.note.includes('感受'));
}
{
  const blocked = judgeInitiativePromotion('relationship-stage', 'situation');
  check('挡住时说明原因', blocked.reason.includes('礼貌') && blocked.reason.includes('长期状态'), blocked.reason);
}
{
  let threw = false;
  try { judgeInitiativePromotion('unknown', 'agreement'); } catch { threw = true; }
  check('未知变化类别直接抛错（不默认放行）', threw);
  check('资格集合没有被意外改写', QUALIFYING_EVIDENCE.length === 2 && Object.isFrozen(QUALIFYING_EVIDENCE));
}
// ── 接线：判定必须有真实调用方，不然又是一次「接口写好了没人调」 ──
check('markReplied 导入了判定', serviceSrc.includes("import { judgeInitiativePromotion }"));
check('回应登记处调用了判定', /markReplied\(id, at, options/.test(serviceSrc) && /judgeInitiativePromotion\(options\.promotion, options\.evidence\)/.test(serviceSrc));
check('允许时才写 promotions', /if \(decision\.allowed\)/.test(serviceSrc) && /outbox: next, promotions/.test(serviceSrc));
check('挡住时只留当次感受与反思', /this\.lastReflection = decision\.note/.test(serviceSrc));
check('不传 promotion 时保持旧行为', /options\.promotion === undefined/.test(serviceSrc));

if (fails.length > 0) {
  console.error(`FAIL 主动自激闸门（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK 主动自激闸门门禁通过（${ok} 项断言：明确依据才生效、礼貌情境诱导不推动长期状态、缺依据只留感受与反思）`);
