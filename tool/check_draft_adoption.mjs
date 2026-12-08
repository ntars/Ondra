#!/usr/bin/env node
/**
 * 门禁：采用动作记具体稿件版本，对调顺序不改采用结果（手册实测表第 8 项后半）。
 *
 * 手册实测：定稿「把灯留着」，只对调备选顺序，采用结果变成「等月亮升起来」。
 * 根因是用数组位置记采用，换序即换句。
 *
 * 用法：node tool/check_draft_adoption.mjs
 */
const { draftOf, reorder, adopt } = await import('./draft_adoption.mjs');

let ok = 0;
const fails = [];
const check = (label, condition, detail) => {
  if (condition) {
    ok += 1;
    return;
  }
  fails.push(detail === undefined ? label : `${label} —— ${detail}`);
};
const eq = (label, actual, expected) => check(label, actual === expected, `实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`);

const lamp = draftOf('a', '把灯留着', 1000);
const moon = draftOf('b', '等月亮升起来', 1000);
const drafts = [lamp, moon];
const adopted = adopt(drafts, { id: 'a', version: lamp.version }, 2000);

// ── §1 按稿件身份采用 ──────────────────────────────────────────────────
{
  eq('采用的是定稿那句', adopted?.text, '把灯留着');
  eq('采用记下具体版本', adopted?.version, lamp.version);
  eq('采用记下时刻', adopted?.adoptedAt, 2000);
  check('采用结果不可被外部改写', Object.isFrozen(adopted));
}

// ── §2 对调顺序不改采用结果 ────────────────────────────────────────────
{
  const swapped = reorder(drafts, ['b', 'a']);
  eq('顺序确实变了', swapped[0].id, 'b');
  const afterSwap = adopt(swapped, { id: 'a', version: lamp.version }, 3000);
  eq('换序后采用的还是同一句', afterSwap?.text, '把灯留着');
  eq('换序后版本仍是同一个', afterSwap?.version, lamp.version);
  check('重排不重建稿件对象', swapped[1] === lamp);
}

// ── §3 反例：下标采用会换句 ────────────────────────────────────────────
{
  eq('换序后第 0 份变成另一句', drafts[0].text, '把灯留着');
  eq('这就是修复前的错误结果', reorder(drafts, ['b', 'a'])[0].text, '等月亮升起来');
  let threw = false;
  try {
    adopt(reorder(drafts, ['b', 'a']), 0);
  } catch {
    threw = true;
  }
  check('数字下标被明确拒绝（不给静默换句的机会）', threw);
}

// ── §4 版本不符不静默替换 ──────────────────────────────────────────────
{
  const changed = draftOf('a', '把灯关掉', 4000);
  check('正文改了版本就变了', changed.version !== lamp.version);
  check('旧版本锚点在新稿件上取不到（不静默采用新句）', adopt([changed], { id: 'a', version: lamp.version }) === undefined);
  eq('不带 version 时按 id 取当前稿（调用方要的就是当前就明说）', adopt([changed], { id: 'a' })?.text, '把灯关掉');
}

// ── §5 正文相同也不是同一份稿件 ────────────────────────────────────────
{
  const duplicate = draftOf('c', '把灯留着', 5000);
  check('同文不同 id 仍是两份稿件', duplicate.id !== lamp.id && duplicate.version === lamp.version);
  eq('按 id 采用不会串到同文的另一份', adopt([duplicate, lamp], { id: 'a' })?.id, 'a');
}

if (fails.length > 0) {
  console.error(`FAIL 稿件采用版本锚定（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK 稿件采用门禁通过（${ok} 项断言：按 id+版本采用、换序不改结果、下标被拒、版本不符不静默替换）`);
