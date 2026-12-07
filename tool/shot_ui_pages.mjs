#!/usr/bin/env node
/**
 * 逐页截图（设计文档 `docs/images/` 的来源）。
 *
 * ## 为什么走语义树，不用鼠标
 *
 * headless Chrome 里 Flutter 画在 canvas 上，CDP 的 `Input.dispatchMouseEvent`
 * 打到的是 canvas，命中不到任何控件。所以这里按 `flt-semantics` 的**文本**点，
 * 前提是页面开着语义树（`--enable-flutter-semantics` 或首帧强制开启）。
 *
 * 用法：
 *   chrome --headless=new --remote-debugging-port=9222 --window-size=1440,900 <url>
 *   node tool/shot_ui_pages.mjs <url> docs/images [zh|en]
 *
 * 前置：本机 Flutter web 构建已起在 `<url>`；截图前先确认 9222 有 page target。
 */
// 逐页截图：语义树点击（headless 里 canvas 收不到 CDP 鼠标，只能走 a11y 节点）。
const [,, url, outDir, lang = 'zh'] = process.argv;
const fs = await import('node:fs');
const list = await (await fetch('http://127.0.0.1:9222/json/list')).json();
const page = list.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const send = (method, params = {}) =>
  new Promise((res) => {
    const mid = ++id;
    pending.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
await new Promise((r) => (ws.onopen = r));
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result ?? m); pending.delete(m.id); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evaluate = async (expression) =>
  (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;

const clickText = (text) => evaluate(`(() => {
  const els = [...document.querySelectorAll('flt-semantics, [role="button"], [role="tab"], [role="listitem"]')]
    .filter((e) => (e.textContent || '').trim() === ${JSON.stringify(text)});
  if (!els.length) return 'MISS:' + ${JSON.stringify(text)};
  els[els.length - 1].click();
  return 'ok:' + ${JSON.stringify(text)};
})()`);

const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(`${outDir}${name}.png`, Buffer.from(r.data, 'base64'));
  console.log('shot', name);
};

await send('Page.enable');
await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
await send('Page.navigate', { url });
await sleep(5200);
await evaluate(`document.querySelector('flt-semantics-placeholder')?.click()`);
await sleep(1200);

const pages = [
  ['聊天', 'ui-status'],
  ['记忆星图', 'ui-memory'],
  ['历史对话', 'ui-history'],
  ['插件扩展', 'ui-plugins'],
  ['备份还原', 'ui-backup'],
  ['导入导出', 'ui-transfer'],
  ['使用教程', 'ui-guide'],
];
if (lang === 'en') {
  pages.length = 0;
  pages.push(
    ['Chat', 'ui-status'], ['Memory', 'ui-memory'], ['History', 'ui-history'],
    ['Plugins', 'ui-plugins'], ['Backup', 'ui-backup'], ['Transfer', 'ui-transfer'], ['Guide', 'ui-guide'],
  );
}

for (const [text, name] of pages) {
  const r = await clickText(text);
  if (r.startsWith('MISS')) { console.log(r); continue; }
  await sleep(1100);
  await shot(name);
}

const logs = lang === 'zh'
  ? [['对话日志', 'ui-log-dialog'], ['插件日志', 'ui-log-plugin'], ['系统日志', 'ui-log-system']]
  : [['Chat Log', 'ui-log-dialog'], ['Plugin Log', 'ui-log-plugin'], ['System Log', 'ui-log-system']];
for (const [text, name] of logs) {
  console.log(await clickText(text));
  await sleep(1100);
  await shot(name);
}
ws.close();
process.exit(0);
