#!/usr/bin/env node
/**
 * W12 门禁：JSONL 存储的「追加 + 最后一条为准 + 坏行不毁整表」。
 *
 * 台账里这一项的风险是「整份重写」：每次写都把整个表序列化一遍再覆盖。断电或崩溃
 * 落在写的中段，表就变成半截 JSON —— 读的时候整表解析失败，用户看到的是**记忆全没了**。
 *
 * 官方审查认可的形状是追加日志：每行一条完整 JSON，读时按主键取**最后**出现的那条，
 * 坏行（崩在写的中段、手工编辑、磁盘错位）只损失那一行，其余照常可读。
 *
 * 这个门禁不改实现，只把上述性质钉住 —— 实现已经被后续重构覆盖过一次（D-14），
 * 没有门禁的「已经对了」等于运气。
 */
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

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

const { JsonlStore } = await import(`./../${ONDRA}/cordis-plugin-ondra-store-json/lib/port.js`);

const dir = mkdtempSync(join(tmpdir(), 'ondra-w12-'));
const SPEC = Object.freeze({
  name: 'note',
  columns: Object.freeze([
    Object.freeze({ name: 'id', type: 'text', primaryKey: true }),
    Object.freeze({ name: 'body', type: 'text' }),
    Object.freeze({ name: 'n', type: 'integer' }),
  ]),
});

const open = () => {
  const store = new JsonlStore(dir, dir, 1000, 0, false);
  store.ensureTable(SPEC);
  return store;
};

// ── §1 追加：每次写都只追加，不改已有行 ─────────────────────────────────
let store = open();
store.insert('note', { id: 'a', body: 'first', n: 1 });
store.insert('note', { id: 'b', body: 'second', n: 2 });
const dataFile = join(dir, 'note.jsonl');
check('数据文件是 .jsonl', existsSync(dataFile), dataFile);
const afterTwo = readFileSync(dataFile, 'utf8');
const linesOf = (text) => text.split('\n').filter((line) => line !== '');
eq('两行数据就是两行日志', linesOf(afterTwo).length, 2);

store.upsert('note', { id: 'a', body: 'first-updated', n: 3 });
const afterUpsert = readFileSync(dataFile, 'utf8');
check('更新是追加而不是覆盖', afterUpsert.startsWith(afterTwo), '原有内容被改写');
eq('更新后日志有三行', linesOf(afterUpsert).length, 3);

// ── §2 最后一条为准 ─────────────────────────────────────────────────────
const rows = store.select('note', {});
const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
eq('主键 a 取到最后那条', byId.a.body, 'first-updated');
eq('主键 a 的 n 也取到最后那条', byId.a.n, 3);
eq('主键 b 不受影响', byId.b.body, 'second');
eq('行数仍是 2（不是 3）', rows.length, 2);

// ── §3 坏行不毁整表 ─────────────────────────────────────────────────────
store.close();
appendFileSync(dataFile, '{"id":"c","body":"半截', 'utf8'); // 崩在写的中段
appendFileSync(dataFile, '\n', 'utf8');
appendFileSync(dataFile, '这不是 JSON\n', 'utf8'); // 手工编辑 / 磁盘错位
const reopened = open();
const rowsAfter = reopened.select('note', {});
eq('坏行之后的表仍可读', rowsAfter.length, 2);
eq('好行一条不少', Object.fromEntries(rowsAfter.map((row) => [row.id, row])).a.body, 'first-updated');
check('坏行被计数（不是静默跳过）', reopened.stats().corruptLines >= 2, JSON.stringify(reopened.stats().corruptLines));

// 坏行之后的追加仍然可用（不能因为中间坏了一行就整表只读）。
reopened.insert('note', { id: 'd', body: 'after-corrupt', n: 4 });
eq('坏行之后还能继续写', reopened.select('note', {}).length, 3);

// ── §4 压缩是原子重写（tmp + rename） ───────────────────────────────────
const beforeCompact = readFileSync(dataFile, 'utf8');
reopened.compact('note');
const afterCompact = readFileSync(dataFile, 'utf8');
check('压缩后每主键一行', linesOf(afterCompact).length === 3, `实际 ${linesOf(afterCompact).length} 行`);
check('压缩后不再有坏行', !afterCompact.includes('这不是 JSON'), '坏行还在');
check('压缩不丢数据', ['a', 'b', 'd'].every((id) => afterCompact.includes(`"${id}"`)), afterCompact);
check('压缩不改内容语义', reopened.select('note', {}).length === 3, '行数变了');
check('压缩不是原地截断（内容变短且完整）', afterCompact.length < beforeCompact.length, `${afterCompact.length} vs ${beforeCompact.length}`);

const { readFileSync: rf } = await import('node:fs');
const portSrc = rf(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-store-json/lib/port.js'), 'utf8');
check('压缩走 tmp + rename', /renameSync\(/.test(portSrc), '没有 rename');
check('压缩前 fsync', /fsyncSync\(/.test(portSrc), '没有 fsync');
check('坏行有独立的 issues 码', /corrupt-line-skipped/.test(portSrc), '没有');

reopened.close();
rmSync(dir, { recursive: true, force: true });

if (fails.length > 0) {
  console.error(`FAIL W12 JSONL 存储（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W12 JSONL 存储门禁通过（${ok} 项断言：只追加、最后一条为准、坏行不毁表、压缩原子）`);
