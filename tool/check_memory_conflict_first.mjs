#!/usr/bin/env node
/**
 * 门禁：反悔不能被判成复述（手册实测表第 1 项）。
 *
 * 实测现象：先写「同意把周五读书会开场改到下午三点」，再改「不同意」
 * → 第二句被判**复述丢弃**，事实表仍是「同意」，旧事实提及数 0→1。
 * 把「同意」原句再说一遍，结果完全相同。
 *
 * 根因是**判据的顺序**：复述判据问「文字像不像」，冲突判据问「意思反没反」。
 * 像不像先答，反没反就永远轮不到。所以极性闸与数字闸必须挡在复述判据之前。
 *
 * 这里钉四件事：
 * 1. 否定方向变了 → conflict（不是 drop），且照常写新条（两次来源都留着）；
 * 2. 两边都带数字但取值不同 → conflict；
 * 3. 纯复述仍 drop（改了不能把正常复述变成一堆冲突）；
 * 4. 正常补充仍 merge/append（同上）。
 */
import { join } from 'node:path';

const ONDRA = 'plugin-profile/node_modules/@ondra';
const LIB = `${ONDRA}/cordis-plugin-ondra-memory-dedupe/lib`;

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

const { judge, isSlotReplacement } = await import(`./../${LIB}/judge.js`);
const {
  bigramsOf, containmentOf, noveltyOf, freshCountOf, normalizeForCompare, effectiveChars,
} = await import(`./../${LIB}/similarity.js`);
const { completeConfig } = await import(`./../${LIB}/settings.js`);
const { readFileSync } = await import('node:fs');

const settings = completeConfig({ enable: true });

/** 用真实相似度算候选，不手写 `containment`：手写就测不到「像不像」这条判据本身。 */
function candidateOf(oldText, newText, id = 'm-old') {
  const nOld = normalizeForCompare(oldText);
  const nNew = normalizeForCompare(newText);
  const gOld = bigramsOf(nOld);
  const gNew = bigramsOf(nNew);
  return {
    id,
    containment: containmentOf(gNew, gOld),
    novelty: noveltyOf(gNew, gOld),
    freshGrams: freshCountOf(gNew, gOld),
    slotMatch: isSlotReplacement(nOld, nNew, settings.slotCoverage, settings.maxSlotChars),
    text: oldText,
    category: 'event',
    kind: 'fact',
    subject: 'user',
    timesSaid: 1,
    revisions: 0,
    createdAt: 0,
  };
}

function verdictFor(oldText, newText, extra = {}) {
  const candidate = candidateOf(oldText, newText);
  return judge({
    request: { text: newText, ...extra },
    candidates: [candidate],
    tombstoned: false,
    chars: effectiveChars(newText),
    settings,
  });
}

// ── §1 手册原例：先说同意，后说不同意 ─────────────────────────────────
const AGREE = '同意把周五读书会开场改到下午三点';
const DISAGREE = '不同意把周五读书会开场改到下午三点';
const flip = verdictFor(AGREE, DISAGREE);
eq('否定方向变了判成冲突，不是复述', flip.action, 'conflict');
check('冲突指向旧条', flip.targetId === 'm-old', String(flip.targetId));
check('冲突里带出两边否定词数量', Array.isArray(flip.conflict?.polarity), JSON.stringify(flip.conflict));
eq('旧条（含否定 0）与新条（含否定 1）', flip.conflict?.polarity, [0, 1]);
check('理由里说清「在复述线内但方向相反」', /否定方向相反/.test(flip.reasons.join('；')), flip.reasons.join('；'));
check('相似度确实在复述线内（否则这条用例不成立）',
  candidateOf(AGREE, DISAGREE).containment >= settings.duplicateThreshold,
  `包含度 ${candidateOf(AGREE, DISAGREE).containment}`);

// ── §2 反方向也成立（先说不同意，后说同意）─────────────────────────────
const back = verdictFor(DISAGREE, AGREE);
eq('反过来说同样判冲突', back.action, 'conflict');
eq('极性对调', back.conflict?.polarity, [1, 0]);

// ── §3 纯复述仍然 drop（改了不能把正常复述变成一堆冲突）────────────────
const repeat = verdictFor(AGREE, AGREE);
eq('原句重复一遍仍是复述', repeat.action, 'drop');
eq('复述指向旧条', repeat.targetId, 'm-old');

// ── §4 数字取值变了也是冲突 ───────────────────────────────────────────
const digitsFlip = verdictFor('我每周跑 3 公里', '我每周跑 3.5 公里');
eq('两边都有数字且不同 → 冲突', digitsFlip.action, 'conflict');
check('冲突里标出数字不同', digitsFlip.conflict?.digitsDiffer === true, JSON.stringify(digitsFlip.conflict));
check('理由里说清「取值变了」', /取值/.test(digitsFlip.reasons.join('；')), digitsFlip.reasons.join('；'));

// ── §5 旧条没数字、新条有数字：不能被当成复述 ───────────────────────────
const addedDigits = verdictFor('周五下午开会', '周五下午 3 点开会');
check('旧条无数字时不会按复述丢弃', addedDigits.action !== 'drop', addedDigits.action);
check('要么新建要么冲突，总之不丢', ['add', 'merge', 'append', 'conflict'].includes(addedDigits.action), addedDigits.action);

// ── §6 正常补充不被误判 ───────────────────────────────────────────────
const addition = verdictFor('周五读书会在北门', '周五读书会在北门，带上那本书');
check('加了新内容不是冲突', addition.action !== 'conflict', addition.action);
check('也不该被丢掉', addition.action !== 'drop', addition.action);

// ── §7 不相干的话不会被判成冲突 ───────────────────────────────────────
const unrelated = verdictFor('周五读书会在北门', '我昨天换了手机号');
check('不同的事不会被判冲突', unrelated.action !== 'conflict', unrelated.action);

// ── §8 落库侧必须保留两次来源 ─────────────────────────────────────────
const service = readFileSync(`${LIB}/service.js`, 'utf8');
const conflictBranch = service.slice(service.indexOf("case 'conflict':"), service.indexOf("default: {"));
check('冲突分支照常写新条（保留两次来源）', /record = this\.write\(core, request, at\)/.test(conflictBranch), '没写');
check('写新条之前没有 return（不会提前退出）', !/return/.test(conflictBranch.split('record = this.write')[0]), '提前退出了');
check('seal-old 策略下旧条退出活跃位', /conflictPolicy === 'seal-old'/.test(conflictBranch) && /core\.seal\(/.test(conflictBranch), '没有');

if (fails.length > 0) {
  console.error(`FAIL 反悔判成复述（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK 反悔不被判成复述门禁通过（${ok} 项断言：极性闸在前、数字闸在前、复述仍 drop、补充仍合并）`);
