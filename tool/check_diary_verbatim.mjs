#!/usr/bin/env node
/**
 * W22 门禁：日记要存**原文**。
 *
 * 官方审查的实测现象：日记确实收到了双方消息、内部换行也保留了，但
 * 「接收聊天事件时裁掉首尾空白」——用户发两行带缩进、首尾各一个空格的话，
 * 存进日记就变了样。这不是格式偏好，是**改写用户原话**。
 *
 * 判据只有一条：`append()` 拿到的字符串与消息里 `text` 块逐字相等。
 * 判空可以用 `trim()`，但**写进去的必须是原串**。
 *
 * 全程用假端口（假 layout / 假 event bus / 临时目录），不碰真实日记文件。
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

const root = mkdtempSync(join(tmpdir(), 'ondra-diary-'));
const cleanup = () => rmSync(root, { recursive: true, force: true });

try {
  const { DiaryService } = await import(`./../${ONDRA}/cordis-plugin-ondra-diary/lib/service.js`);
  const log = { info() {}, warn() {}, debug() {} };
  // `baseDir` 是函数（宿主给的取值器），`dir` 是相对它的一段路径。
  const service = new DiaryService({
    settings: { enable: true, dir: '', keepDays: 30, format: 'jsonl' },
    log,
    baseDir: () => root,
  });

  // ── §1 原文逐字相等 ────────────────────────────────────────────────────
  const samples = [
    ['首尾各一个空格', ' 你好 '],
    ['两行带缩进', '第一行\n    第二行缩进四个空格'],
    ['尾部两个换行', '说完了\n\n'],
    ['行尾空格', '这一行尾部有空格   \n下一行'],
    ['全角空格与制表符', '\u3000开头全角\t制表符'],
    ['只有内部空白', 'a   b\t\tc'],
  ];
  for (const [label, text] of samples) {
    const receipt = service.append({ role: 'user', text, at: Date.UTC(2026, 11, 8, 3, 0, 0), session: 's1', turn: '1' });
    eq(`append 收下「${label}」`, receipt.ok, true);
  }

  // 落盘后读回逐字比对：这一步才是「重开日记逐字比对」。
  // 注意别直接 grep 文件：JSONL 把换行存成 `\n` 两个字符，grep 原文永远不中。
  const files = readdirSync(root).filter((name) => name.endsWith('.jsonl'));
  check('日记落了一个文件', files.length === 1, files.join(','));
  const day = '2026-12-08';
  const entries = service.read(day);
  const texts = entries.map((entry) => entry.text);
  for (const [label, text] of samples) {
    check(`日记里逐字保留「${label}」`, texts.includes(text), `读回 ${texts.length} 条，没有 ${JSON.stringify(text)}`);
  }
  // 顺序也要对：日记是流水账，串行写入不该重排。
  eq('条目顺序与写入顺序一致', texts.slice(0, samples.length), samples.map(([, text]) => text));

  // ── §2 判空仍要用 trim ────────────────────────────────────────────────
  eq('纯空格不算说过话', service.append({ role: 'user', text: '   ' }).ok, false);
  eq('纯换行不算说过话', service.append({ role: 'user', text: '\n\n' }).ok, false);
  eq('空串不算说过话', service.append({ role: 'user', text: '' }).ok, false);
  eq('非字符串不算说过话', service.append({ role: 'user', text: undefined }).ok, false);
  eq('判空拒收时给的原因明确', service.append({ role: 'user', text: ' \t ' }).reason, '空文本');

  // ── §3 重复事件仍然只记一次（原文变了要算不同的一条）──────────────────
  const at = Date.UTC(2026, 11, 8, 4, 0, 0);
  const first = service.append({ role: 'user', text: ' 同一个 ', at, session: 's2', turn: '9' });
  const dup = service.append({ role: 'user', text: ' 同一个 ', at, session: 's2', turn: '9' });
  eq('第一次写入成功', first.ok, true);
  eq('同一条消息重投只记一次', dup.ok, false);
  eq('重投被识别成重复事件', dup.reason, '重复事件');
  // 首尾空格不同的两条是**两条不同的原话**，不能被当成重复吞掉。
  const variant = service.append({ role: 'user', text: '同一个', at, session: 's2', turn: '9' });
  eq('去掉首尾空格的变体是新的一条', variant.ok, true);

  // ── §4 助手自己的话也要保原文 ──────────────────────────────────────────
  const spoken = '  她说的这句前面有空格\n第二行  ';
  service.append({ role: 'assistant', text: spoken, at: Date.UTC(2026, 11, 8, 5, 0, 0), session: 's3', turn: '1' });
  const spokenBack = service.read(day).filter((entry) => entry.role === 'assistant').map((entry) => entry.text);
  check('助手原话也逐字保留', spokenBack.includes(spoken), `读回 ${JSON.stringify(spokenBack)}`);

  // ── §5 事件入口：textOf 不再 trim（静态判据）──────────────────────────
  // 运行时那一步走 `session/event` → `textOf()`。这里直接读源码断言它没有
  // `.trim()`，因为「取文本」与「改文本」的边界就在这一行。
  const source = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-diary/lib/index.js'), 'utf8');
  const textOfBlock = source.slice(source.indexOf('function textOf('), source.indexOf('function messageOf('));
  check('textOf 存在', textOfBlock.length > 0, '没找到 textOf');
  check('textOf 不 trim（取文本不等于改文本）', !textOfBlock.includes('.trim()'), textOfBlock.slice(0, 200));
  check('事件入口用 trim 判空', source.includes("text.trim() === ''"), '判空没走 trim');
} finally {
  cleanup();
}

if (fails.length > 0) {
  console.error(`FAIL W22 日记原文（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W22 日记原文门禁通过（${ok} 项断言：首尾空白/缩进/行尾空格逐字保留，判空仍用 trim）`);
