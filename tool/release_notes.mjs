#!/usr/bin/env node
// 从 CHANGELOG.md 取出某个版本的**明文**更新日志，供 GitHub Release 正文使用。
//
// 为什么要有它：发行版页面上原先只有一行
// `**Full Changelog**: https://github.com/.../compare/v1.0.1...v1.0.2`——
// 那是 GIthub 自动生成的提交对比链接，不是更新日志。用户点进 Releases
// 想知道的是「这一版改了什么」，不是「这一版和上一版差了多少个 commit」。
// 现在正文直接来自仓库里已经维护好的 CHANGELOG 小节，一处维护、两处显示。
//
// 用法：
//   node tool/release_notes.mjs 1.0.2                  # 打到 stdout
//   node tool/release_notes.mjs v1.0.2 --out notes.md  # 写文件
//
// 退出码：0 取到；2 CHANGELOG 里没有这一节（会把已有版本列出来）。

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const CHANGELOG = path.join(REPO, 'CHANGELOG.md');

/// 二级标题里带版本号的那种，如 `## 1.0.2（2026-12-08）`、`## 1.0.0（正式版）`。
const VERSION_HEADING = /^##\s+(\d+\.\d+\.\d+)\s*(.*)$/;

/// 把 CHANGELOG 拆成 { 版本号 → 正文行 }。
///
/// 只认 `##` 开头的二级标题：`###` 属于版本小节内部的结构，不能当作分节。
export function parseChangelog(md) {
  const sections = new Map();
  let current = null;
  for (const line of md.split('\n')) {
    const hit = VERSION_HEADING.exec(line);
    if (hit) {
      current = hit[1];
      sections.set(current, { title: line.trim(), note: hit[2].trim(), lines: [] });
      continue;
    }
    if (/^##\s/.test(line)) {
      // 「未发布」「附录」这类其它二级标题：结束当前版本小节。
      current = null;
      continue;
    }
    if (current) sections.get(current).lines.push(line);
  }
  return sections;
}

/// 取某个版本的正文，去掉首尾空行。
export function notesFor(md, version) {
  const sections = parseChangelog(md);
  const wanted = String(version).replace(/^v/, '').trim();
  const section = sections.get(wanted);
  if (!section) {
    const available = [...sections.keys()];
    const err = new Error(
      `CHANGELOG.md 里没有 ${wanted} 这一节。已有：${available.join('、') || '（一个都没有）'}`,
    );
    err.available = available;
    throw err;
  }
  const body = section.lines.join('\n').replace(/^\n+/, '').replace(/\s+$/, '');
  if (body.trim() === '') {
    const err = new Error(`CHANGELOG.md 的 ${wanted} 小节是空的`);
    err.available = [...sections.keys()];
    throw err;
  }
  return body;
}

function main(argv) {
  const positional = [];
  let out = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out') {
      out = argv[i + 1];
      i += 1;
    } else if (argv[i] === '-h' || argv[i] === '--help') {
      process.stdout.write(
        '用法：node tool/release_notes.mjs <版本号> [--out 文件]\n' +
          '从 CHANGELOG.md 取该版本的明文更新日志（不含 Full Changelog 链接）。\n',
      );
      return 0;
    } else {
      positional.push(argv[i]);
    }
  }
  if (positional.length !== 1) {
    process.stderr.write('用法：node tool/release_notes.mjs <版本号> [--out 文件]\n');
    return 2;
  }
  const md = readFileSync(CHANGELOG, 'utf8');
  let body;
  try {
    body = notesFor(md, positional[0]);
  } catch (e) {
    process.stderr.write(`FAIL ${e.message}\n`);
    return 2;
  }
  if (out) {
    writeFileSync(out, `${body}\n`, 'utf8');
    process.stdout.write(`OK 已写入 ${out}（${body.split('\n').length} 行）\n`);
  } else {
    process.stdout.write(`${body}\n`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exit(main(process.argv.slice(2)));
}
