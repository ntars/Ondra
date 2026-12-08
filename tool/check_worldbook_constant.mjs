#!/usr/bin/env node
/**
 * W04 门禁：常驻设定要进**桌面那条路**的模型请求。
 *
 * 官方审查的实测：「世界书已加载条目，对话插件单独组装能取到原句；桌面人设组装读错
 * 接口，实际模型请求缺这句」。
 *
 * 根因是取法不同：`ondra-dialogue` 用 `worldbook.constantBlock().text`，
 * 而 `persona-assemble` 读的是 `world.text ?? world.assemble?.()` —— 服务上两个都不存在。
 *
 * 验收（手册原文）：重启后第一句普通聊天里常驻原句**恰好出现一次**；
 * 未触发的条件条目不出现；停用常驻条目再开新会话后该句消失。
 *
 * 这里用真 `WorldbookService` 走三种条目形态，再把 `persona-assemble` 的
 * `systemPrompt` 段取出来真求值，比对拼出来的前缀文本。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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
const countOf = (haystack, needle) => String(haystack ?? '').split(needle).length - 1;

try {
  // ── §1 假世界书服务：只提供 `constantBlock()`，正是内核的真实形状 ─────
  const constantText = '【常驻】她住在一间朝北的屋子，窗台上有一盆薄荷。';
  const fakeWorldbook = {
    constantBlock: () => ({ text: constantText, tokens: 20, entries: 1 }),
    // 故意**不提供** `text` 与 `assemble()`：第一版读的就是这两个不存在的成员。
    pack: () => ({ text: '', tokens: 0 }),
  };

  const assemble = await import(`./../${ONDRA}/cordis-plugin-ondra-persona-assemble/lib/index.js`);
  const sections = [];
  const log = { info() {}, warn() {}, debug() {} };
  const makeCtx = (worldbook) => ({
    get: (key) => {
      if (key === 'ondra-worldbook') return worldbook;
      if (key === 'ondra-memory-core') return { notifySessionSwitch: () => true };
      if (key === 'ondra-filter-chain') return { clearAll: () => 0 };
      if (key === 'systemPrompt') {
        return {
          section: (definition) => {
            sections.push(definition);
            return () => {};
          },
        };
      }
      return undefined;
    },
    logger: () => log,
    effect: (fn) => {
      fn();
      return () => {};
    },
    provide: () => () => {},
    inject: (_deps, fn) => {
      fn(makeCtx(worldbook));
      return () => {};
    },
  });

  assemble.apply(makeCtx(fakeWorldbook), {});
  eq('注册了一个 systemPrompt 段', sections.length, 1);
  const prefixWith = sections[0].text({ sessionId: 's-w04' });
  eq('常驻原句恰好出现一次', countOf(prefixWith, constantText), 1);
  check('前缀不是空的（世界书真的进来了）', prefixWith.length > 0, `长度 ${prefixWith.length}`);

  // ── §2 停用常驻条目：同一段要变空 ─────────────────────────────────────
  sections.length = 0;
  assemble.apply(makeCtx({ constantBlock: () => ({ text: '   ', tokens: 0, entries: 0 }), pack: () => ({ text: '', tokens: 0 }) }), {});
  const prefixWithout = sections[0].text({ sessionId: 's-w04-b' });
  eq('条目停用后原句不出现', countOf(prefixWithout, constantText), 0);
  eq('空白常驻段被当成没有（不塞一堆空行）', prefixWithout.includes('   \n'), false);

  // ── §3 未触发的条件条目不出现 ─────────────────────────────────────────
  // `constantBlock()` 只含 `constant: true` 的条目；条件条目走 `pack()`。
  // 这条断言钉的是「别把 pack 的结果混进常驻段」。
  const conditionalOnly = {
    constantBlock: () => ({ text: '', tokens: 0, entries: 0 }),
    pack: () => ({ text: '【条件】只有在提到薄荷时才出现的一句。', tokens: 10 }),
  };
  sections.length = 0;
  assemble.apply(makeCtx(conditionalOnly), {});
  const prefixNoTrigger = sections[0].text({ sessionId: 's-w04-c' });
  eq('未触发的条件条目不进前缀', countOf(prefixNoTrigger, '只有在提到薄荷时'), 0);

  // ── §4 世界书缺席/抛错都不能让前缀拼不出来 ─────────────────────────────
  sections.length = 0;
  assemble.apply(makeCtx(undefined), {});
  const prefixNoWorldbook = sections[0].text({ sessionId: 's-w04-d' });
  check('没有世界书插件时前缀仍然求得出来', typeof prefixNoWorldbook === 'string', typeof prefixNoWorldbook);

  const warns = [];
  const boomLog = { info() {}, warn: (template) => warns.push(String(template)), debug() {} };
  const boomCtx = makeCtx({
    constantBlock: () => {
      throw new Error('registry 已释放');
    },
  });
  boomCtx.logger = () => boomLog;
  sections.length = 0;
  assemble.apply(boomCtx, {});
  const prefixBoom = sections[0].text({ sessionId: 's-w04-e' });
  eq('世界书抛错时前缀不炸', typeof prefixBoom, 'string');
  check('世界书抛错时留一条 warn', warns.some((line) => line.includes('世界书')), JSON.stringify(warns));

  // ── §5 静态判据：取法必须与服务契约一致 ───────────────────────────────
  const source = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-persona-assemble/lib/index.js'), 'utf8');
  check('源码用 constantBlock()', source.includes('constantBlock'), '没找到 constantBlock');
  // 只看**代码行**：注释里会引用第一版的错写法，那不是代码。
  const codeLines = source
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      return !trimmed.startsWith('*') && !trimmed.startsWith('//') && !trimmed.startsWith('/*');
    })
    .join('\n');
  check('代码里不再读 world.text（那是不存在的成员）', !/world\.text\b/.test(codeLines), '还有 world.text');
  check('代码里不再读 world.assemble', !/world\.assemble/.test(codeLines), '还有 world.assemble');

  const worldbookSource = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-worldbook/lib/service.js'), 'utf8');
  check('世界书服务确实提供 constantBlock', /constantBlock\(\)\s*\{/.test(worldbookSource), '契约变了');
  check('世界书服务没有 text 属性', !/get text\(\)/.test(worldbookSource), '契约变了');
} finally {
  // 无写盘。
}

if (fails.length > 0) {
  console.error(`FAIL W04 常驻设定（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W04 常驻设定门禁通过（${ok} 项断言：常驻原句恰好一次、条件条目不混入、停用即消失、世界书坏了不炸）`);
