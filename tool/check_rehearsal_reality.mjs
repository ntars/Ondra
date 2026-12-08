#!/usr/bin/env node
/**
 * 门禁：排练里明确说「这件事是真的」要当成真请求（手册实测表第 9 项）。
 *
 * 手册场景：用户在两种道歉说法里都演了「明天我会提醒你」，最终只想带走
 * 一句措辞；另一种情形是排练中明确说「这件事是真的，明晚提醒我练习」。
 *
 * 把整窗都当虚构会**漏真请求**；把整窗都当真实会记两次。
 * 修法是在排练判定里认显式真实性声明，且优先级高于排练词——
 * 但整句被引号包住仍然先按台词处理。
 *
 * 用法：node tool/check_rehearsal_reality.mjs
 */
const ONDRA = 'plugin-profile/node_modules/@ondra';
const { isRehearsal, detectIn } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-prospective/lib/extract.js`);
const { readFileSync } = await import('node:fs');

let ok = 0;
const fails = [];
const check = (label, condition, detail) => {
  if (condition) {
    ok += 1;
    return;
  }
  fails.push(detail === undefined ? label : `${label} —— ${detail}`);
};

const AT = Date.UTC(2026, 0, 5, 4, 0, 0);
const detect = (text) => detectIn(text, AT, {
  soonHours: 24,
  clock: () => new Date(AT),
});

// ── §1 排练词照旧挡住 ──────────────────────────────────────────────────
{
  check('排练里的「明天我会提醒你」仍是台词', isRehearsal('排练一下，明天我会提醒你练琴'));
  check('整句引号优先于真实性声明', isRehearsal('「排练一下，这件事是真的，明晚提醒我练习」'));
  check('元话语「我准备这么说」仍是台词', isRehearsal('我准备这么说：明天提醒你'));
  check('排练台词不进承诺采集', detect('排练一下，明天我会提醒你练琴').length === 0);
}

// ── §2 明确说是真的 → 真请求，不漏 ────────────────────────────────────
{
  const text = '排练中，这件事是真的，明晚提醒我练习';
  check('排练中的真实性反转被认出来', !isRehearsal(text), text);
  const found = detect(text);
  check('真请求进入采集（事项/时间要单独可见）', found.length >= 1, JSON.stringify(found));
  check('采到的是提醒类事项', found.some((item) => item.kind === 'promise' || item.kind === 'todo'), JSON.stringify(found));
  check('时间被解析出来', found.some((item) => typeof item.dueAt === 'number' && item.dueAt > AT), JSON.stringify(found));
}

// ── §3 其他显式反转说法也要认 ─────────────────────────────────────────
{
  for (const text of [
    '不是台词，明晚提醒我练习',
    '我是认真的，明天我会提醒你',
    '说真的，排练完了明天提醒我',
  ]) {
    check(`「${text}」按真请求处理`, !isRehearsal(text));
  }
}

// ── §4 不泛化：单字「练」与强调「真的」不产生误判 ────────────────────
{
  check('「我练完琴明天告诉你」不是排练（单字不误伤）', !isRehearsal('我练完琴明天告诉你'));
  check('「真的」单独出现不算真实性声明（它只是强调）', !isRehearsal('我明天真的会提醒你'));
  check('普通台词短语仍然拦住', isRehearsal('彩排一遍：明天我会提醒你'));
}

// ── §5 判定顺序：反转必须排在排练词之前 ──────────────────────────────
{
  const src = readFileSync(`${ONDRA}/cordis-plugin-ondra-memory-prospective/lib/extract.js`, 'utf8');
  const realAt = src.indexOf('REALITY_ASSERTIONS.some');
  const markerAt = src.indexOf('REHEARSAL_MARKERS.some(marker => body.includes(marker))');
  const quotedAt = src.indexOf('WHOLE_QUOTED.test(body)');
  check('真实性声明判定存在', realAt >= 0);
  check('反转排在排练词之前（反了就永远不生效）', realAt > 0 && realAt < markerAt, `${realAt} vs ${markerAt}`);
  check('整句引号判定排在最前（引述台词仍算台词）', quotedAt < realAt, `${quotedAt} vs ${realAt}`);
}

if (fails.length > 0) {
  console.error(`FAIL 排练真实性反转（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK 排练真实性门禁通过（${ok} 项断言：台词照旧挡、真声明不漏、引号优先、单字不误伤、判定顺序正确）`);
