#!/usr/bin/env node
// 发行版正文必须是 CHANGELOG 的明文，不是 `--generate-notes` 的提交对比链接。
//
// 为什么钉这条：1.0.1 及以后的 Release 页面正文只有一行
// `**Full Changelog**: https://github.com/.../compare/v1.0.1...v1.0.2`。
// 那是提交对比链接，不是更新日志——用户点进去想知道「这版改了什么」，
// 结果拿到的是「这版和上版差了多少个 commit」。而 CHANGELOG.md 里明明
// 已经维护好了中文更新日志，一个字符都没被用上。
//
// 这类「文件在、没人用」的形态在本仓库反复出现，所以门禁钉三件事：
//   1. 工作流真的把 CHANGELOG 抽出来当正文（有调用方）；
//   2. 建与改两条分支都用它（不是只在新版本时用）；
//   3. 抽出来的东西里没有 compare 链接（不是又绕回 --generate-notes）。

import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');

const fails = [];
function check(label, ok, detail) {
  if (ok) {
    console.log(`  OK   ${label}`);
  } else {
    console.log(`  FAIL ${label}${detail ? ` —— ${detail}` : ''}`);
    fails.push(label);
  }
}

const workflowPath = path.join(REPO, '.github', 'workflows', 'release.yml');
const scriptPath = path.join(REPO, 'tool', 'release_notes.mjs');
const changelogPath = path.join(REPO, 'CHANGELOG.md');

console.log('发行版正文来源');

check('release 工作流存在', existsSync(workflowPath));
check('抽取脚本存在', existsSync(scriptPath));

const wf = existsSync(workflowPath) ? readFileSync(workflowPath, 'utf8') : '';
const wfLines = wf.split('\n');

// ── 1) 不许真的传 --generate-notes ────────────────────────────────────────
// 注释里提到它没关系（注释正是在解释为什么不用它），只禁命令行里真传。
const liveGenerate = wfLines
  .map((line, i) => ({ line: line.trim(), no: i + 1 }))
  .filter(({ line }) => line.includes('--generate-notes') && !line.startsWith('#'));
check(
  '不再向 gh release 传 --generate-notes',
  liveGenerate.length === 0,
  liveGenerate.map((x) => `第 ${x.no} 行`).join('、'),
);

// ── 2) 建与改两条分支都用 notes-file ─────────────────────────────────────
const createBlock = wf.slice(wf.indexOf('gh release create'));
const editBlock = wf.slice(wf.indexOf('gh release edit'));
check(
  'create 分支用 --notes-file',
  createBlock.includes('--notes-file "$NOTES"'),
);
check(
  '已存在的发行版也重写正文（edit 分支用 --notes-file）',
  editBlock.includes('--notes-file "$NOTES"'),
);

// ── 3) 抽说明这一步真的被调用 ───────────────────────────────────────────
check(
  '工作流调用了 tool/release_notes.mjs',
  wf.includes('node ../tool/release_notes.mjs'),
);
check(
  'release job 取到了仓库文件（否则 CHANGELOG 读不到）',
  /release:[\s\S]{0,800}?actions\/checkout@v4/.test(wf),
);
check(
  '说明写到 RUNNER_TEMP，不污染资产目录',
  wf.includes('NOTES: ${{ runner.temp }}/RELEASE_NOTES.md') &&
    !wf.includes('--out RELEASE_NOTES.md'),
);

// ── 3b) 老发行版要能只改正文，不重跑三端构建 ────────────────────────────
// 正文来源换掉之后，已经发出去的页面还挂着那行 Full Changelog。走完整流程
// 要重建三端（半小时），而这件事只需要一次 gh release edit。
check(
  '有「只改正文」的手动入口（notes_tag）',
  /notes_tag:/.test(wf) && /inputs\.notes_tag != ''/.test(wf),
);
check(
  '只改正文时三个构建 job 不跑',
  (wf.match(/inputs\.notes_tag == ''/g) || []).length === 3,
  `守卫 ${(wf.match(/inputs\.notes_tag == ''/g) || []).length} 处，应为 3`,
);
const notesJob = /\n  notes:\n([\s\S]*?)(?=\n  [a-z#])/.exec(wf);
check('notes job 存在', notesJob !== null);
check(
  'notes job 写回时用 --notes-file',
  notesJob !== null && notesJob[1].includes('--notes-file'),
);

// ── 3c) Latest 只属于最新的那一版 ──────────────────────────────────────
// 反证过的真实事故：把 `--latest` 写死在「改正文」这一步，给 v1.0.1 改一次
// 正文，下载页头条就从 v1.0.2 退回 v1.0.1 了。改文字不该改变谁是新的。
// 续行要先摊平：`gh release edit ... \` 换行后接 `--latest`，
// 按行匹配会漏——第一版断言就是这么放过去的（注入硬编码仍然全绿）。
const wfFlat = wf.replace(/\\\n\s*/g, ' ');
check(
  '没有命令行裸传 --latest',
  !/gh release \w+\s[^\n;]*--latest/.test(wfFlat),
  '必须走 $FLAG',
);
const latestAssigns = wfLines
  .map((line, i) => ({ line: line.trim(), no: i + 1 }))
  .filter(({ line }) => /^FLAG="--latest"$/.test(line));
check(
  'FLAG="--latest" 每次赋值都被版本比较守住',
  latestAssigns.length > 0 &&
    latestAssigns.every(({ no }) => wfLines[no - 2].includes('"$TAG" = "$NEWEST"')),
  latestAssigns.map((x) => `第 ${x.no} 行`).join('、'),
);
check(
  '两处（发布 / 改正文）都按 semver 取最新 tag',
  (wf.match(/sort -V \| tail -1/g) || []).length === 2,
  `出现 ${(wf.match(/sort -V \| tail -1/g) || []).length} 次`,
);

// ── 4) 抽出来的东西真的是明文日志 ───────────────────────────────────────
function notes(version) {
  return execFileSync(
    process.execPath,
    [scriptPath, version],
    { cwd: REPO, encoding: 'utf8' },
  );
}

for (const version of ['1.0.2', '1.0.1']) {
  let out = '';
  let err = null;
  try {
    out = notes(version);
  } catch (e) {
    err = e;
  }
  check(
    `${version} 的正文能抽出来`,
    err === null && out.trim().length > 40,
    err ? `${err.stderr || err.message}`.trim() : '太短',
  );
  if (err) continue;
  check(`${version} 正文不含 Full Changelog 链接`, !/full changelog/i.test(out));
  check(`${version} 正文不含 compare/ 链接`, !/\/compare\//.test(out));
  check(
    `${version} 正文是条目而不是一句话`,
    out.split('\n').filter((l) => l.trim().startsWith('-')).length >= 3,
  );
  check(`${version} 正文不含版本标题行`, !/^##\s/.test(out.trim()));
}

// 取不到就得报错退出，不能静默产出空正文
let missingCode = 0;
try {
  execFileSync(process.execPath, [scriptPath, '9.9.9'], {
    cwd: REPO,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
} catch (e) {
  missingCode = e.status ?? 1;
}
check('版本不存在时脚本非零退出（不悄悄产空正文）', missingCode !== 0);

// ── 5) CHANGELOG 顶部说清它会被搬上发行版页 ─────────────────────────────
const changelog = existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8') : '';
check(
  'CHANGELOG 开头说明它会被用作发行版正文',
  changelog.includes('GitHub Release 的正文'),
);
check('CHANGELOG 覆盖 1.0.1 小节（1.0.1 起都要明文）', /^## 1\.0\.1/m.test(changelog));

if (fails.length > 0) {
  console.log(`\nFAIL ${fails.length} 项没通过：${fails.join('；')}`);
  process.exit(1);
}
console.log('\nOK 发行版正文来自 CHANGELOG 明文，无提交对比链接');
