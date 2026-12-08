#!/usr/bin/env node
/**
 * 电脑操作域门禁（手册 §17.7 / §17.10 P7）。
 *
 * 本阶段不调真实截屏/输入：平台适配由 fake adapter 注入，沙箱与隐私服务用
 * 本仓既有实现，门禁只验证「权限 / 审计 / 熔断」闭环。
 *
 * 覆盖：
 * 1. 假截图 → find → click → 再截图确认状态变化
 * 2. 未授权应用被 act 拒绝并给出原因
 * 3. spend 级强制退出需二次确认
 * 4. 单轮 20 次输入上限触发中断并回报
 * 5. 审计每行字段齐全、argsHash 不含原文
 * 6. MCP tools/list 工具名与参数名全部合规
 * 7. 脱敏服务在截图送模型前被调用
 * 8. stdio 传输不监听 TCP
 *
 * 用法：node tool/check_computer_use.mjs
 */
import { readFileSync } from 'node:fs';

import { fileURLToPath, pathToFileURL } from 'node:url';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ONDRA = `${ROOT}/plugin-profile/node_modules/@ondra`;

const fail = [];
const ok = [];
function check(condition, passText, failText) {
    if (condition)
        ok.push(passText);
    else
        fail.push(failText);
}
function expectThrow(fn) {
    try {
        fn();
        return undefined;
    }
    catch (error) {
        return error;
    }
}
async function expectReject(fn) {
    try {
        await fn();
        return undefined;
    }
    catch (error) {
        return error;
    }
}
const near = (a, b) => Math.abs(a - b) < 1e-9;

// ── 0. 包元数据：两个都默认 disabled ─────────────────────────────────
const cuPkg = JSON.parse(readFileSync(`${ONDRA}/cordis-plugin-ondra-computer-use/package.json`, 'utf8'));
const mcpPkg = JSON.parse(readFileSync(`${ONDRA}/cordis-plugin-ondra-desktop-mcp/package.json`, 'utf8'));
check(cuPkg.ondra?.disabled === true, 'computer-use 在 package.json 里显式 disabled: true', 'computer-use 没有 disabled: true');
check(mcpPkg.ondra?.disabled === true, 'desktop-mcp 在 package.json 里显式 disabled: true', 'desktop-mcp 没有 disabled: true');
check(cuPkg.name === '@ondra/cordis-plugin-ondra-computer-use', 'computer-use 包名正确', `包名是 ${cuPkg.name}`);
check(mcpPkg.name === '@ondra/cordis-plugin-ondra-desktop-mcp', 'desktop-mcp 包名正确', `包名是 ${mcpPkg.name}`);
check(mcpPkg.ondra?.transport === 'stdio', 'desktop-mcp 元数据声明 stdio', 'desktop-mcp 没有声明 stdio');

// ── 1. 装载既有沙箱 / 隐私 / 假适配器 ────────────────────────────────
const { Sandbox, completeConfig: completeSandboxConfig } = await import(pathToFileURL(`${ONDRA}/cordis-plugin-ondra-sandbox/lib/index.js`));
const {
    PrivacyGate, ConsentStore, completeConfig: completePrivacyConfig,
} = await import(pathToFileURL(`${ONDRA}/cordis-plugin-ondra-privacy/lib/index.js`));
const {
    apply: applyComputerUse, createFakeAdapter, createPlatformAdapter, PLATFORM_ADAPTERS,
} = await import(pathToFileURL(`${ONDRA}/cordis-plugin-ondra-computer-use/lib/index.js`));
const {
    apply: applyDesktopMcp, StdioTransport, listTools, readMcpToken, assertLoopbackHost, TOOL_LEVELS, TOOL_NAMES,
} = await import(pathToFileURL(`${ONDRA}/cordis-plugin-ondra-desktop-mcp/lib/index.js`));

check(PLATFORM_ADAPTERS.darwin.capture === 'screencapture -x' && PLATFORM_ADAPTERS.win32.input === 'SendInput' && PLATFORM_ADAPTERS.linux.windows === 'wmctrl', '三平台适配命令形状与手册一致（macOS/Windows/Linux）', '平台适配描述与手册不一致');
const dryPlatform = createPlatformAdapter('darwin');
check(dryPlatform.dryRun === true, '未注入 runner 的平台适配是 dry-run（不执行真实命令）', '平台适配不是 dry-run');
const dryError = expectThrow(() => dryPlatform.capture({}));
check(dryError?.code === 'platform-adapter', 'dry-run 适配器执行时抛 platform-adapter（门禁不碰真机）', `dry-run 错误：${dryError?.code}`);

const log = { info() { }, warn() { }, debug() { }, error() { } };
const timeline = [];
const fakeAdapter = createFakeAdapter();
const adapter = {
    ...fakeAdapter,
    capture(...args) {
        timeline.push('adapter.capture');
        return fakeAdapter.capture(...args);
    },
};
const sandbox = new Sandbox({
    settings: completeSandboxConfig({ enable: true }),
    log,
    clock: () => undefined,
    path: () => undefined,
    now: () => Date.now(),
});
const privacyCalls = { declare: 0, evaluate: 0, scanSecrets: 0, redact: 0, grant: 0 };
const privacyGate = new PrivacyGate({
    settings: () => completePrivacyConfig({ enable: true, approvalMode: 'supervised', strictHosts: true, scanSecrets: true }),
    log,
    now: () => Date.now(),
    store: new ConsentStore({ ledger: null, now: () => Date.now(), log }),
    ledgerDisplay: () => undefined,
});
const privacy = new Proxy(privacyGate, {
    get(target, prop) {
        const value = Reflect.get(target, prop, target);
        if (prop === 'redact') {
            return (bytes, meta) => {
                privacyCalls.redact += 1;
                timeline.push('privacy.redact');
                return { bytes: Buffer.from(bytes), regions: meta.regions, maskedText: meta.maskedText };
            };
        }
        if (typeof value === 'function' && prop in privacyCalls) {
            return (...args) => {
                privacyCalls[prop] += 1;
                timeline.push(`privacy.${prop}`);
                return value.apply(target, args);
            };
        }
        return typeof value === 'function' ? value.bind(target) : value;
    },
});
function createCtx(seed = {}) {
    const services = new Map(Object.entries(seed));
    const disposers = [];
    return {
        get(key) {
            return services.get(key);
        },
        provide(key, value) {
            services.set(key, value);
            return () => services.delete(key);
        },
        effect(callback) {
            const dispose = callback();
            if (typeof dispose === 'function')
                disposers.push(dispose);
            return dispose;
        },
        logger() {
            return log;
        },
        services,
        disposers,
    };
}

const cuCtx = createCtx({ 'ondra-sandbox': sandbox, 'ondra-privacy': privacy });
applyComputerUse(cuCtx, { adapter, maxInputActions: 20 });
const computerUse = cuCtx.get('ondra-computer-use');
check(computerUse !== undefined, 'computer-use 服务已注册', 'computer-use 服务没有注册');
check(cuCtx.services.get('ondra-computer-use') === computerUse, '服务键是 ondra-computer-use', '服务键不对');

// 隐私服务：先登记能力（apply 已做），再对 local 主机点一次头。
const consent = privacy.grant('ondra-screen-capture@local');
check(consent.ok === true, '截图出站能力已登记，且拿到 local 主机的同意', `同意失败：${consent.detail}`);
check(privacyCalls.declare >= 1, 'apply 时向 ondra-privacy 登记了截图能力（不是零调用方）', '没有登记截图能力');

const mcpCtx = createCtx({ 'ondra-sandbox': sandbox, 'ondra-computer-use': computerUse });
const caps = {
    fs: {
        list: path => [`${path}/a.txt`],
        read: path => `file-body:${path}`,
        write: (path, content) => ({ path, bytes: content.length }),
    },
    shell: {
        exec: ({ argv }) => ({ code: 0, stdout: argv.join(' ') }),
    },
};
const appliedMcp = applyDesktopMcp(mcpCtx, {
    caps,
    currentSubject: () => 'Fake Editor',
    startTransport: false,
});
const desktopMcp = mcpCtx.get('ondra-desktop-mcp');
check(desktopMcp !== undefined, 'desktop-mcp 服务已注册', 'desktop-mcp 服务没有注册');
check(appliedMcp.transport.transport === 'stdio', 'desktop-mcp 装配出的传输是 stdio', '传输不是 stdio');
check(appliedMcp.transport.started === false, 'startTransport:false 时没有擅自起传输', '传输被擅自启动');

// ── 2. tools/list：工具名与参数名全部合规 ────────────────────────────
const NAME_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const listed = listTools();
const listedNames = listed.tools.map(tool => tool.name);
check(listed.tools.length === TOOL_NAMES.length, `tools/list 返回 ${listed.tools.length} 个工具`, `工具数 ${listed.tools.length} 与声明 ${TOOL_NAMES.length} 不一致`);
check(listedNames.every(name => NAME_RE.test(name)), 'tools/list 的工具名全部满足 ^[a-z][a-z0-9_-]{1,63}$', '有工具名不合规');
const topParams = listed.tools.flatMap(tool => Object.keys(tool.inputSchema.properties));
check(topParams.every(name => NAME_RE.test(name)), 'tools/list 的参数名全部合规（x/y 已改成 pos_x/pos_y）', '有参数名不合规');
const regionSchema = listed.tools.find(tool => tool.name === 'screen_capture').inputSchema.properties.region;
check(regionSchema?.type === 'object' && Object.keys(regionSchema.properties).every(name => NAME_RE.test(name)), 'region 的嵌套键名也合规（left/top/width/height）', 'region 嵌套键名不合规');
for (const required of ['screen_capture', 'mouse_move', 'mouse_click', 'mouse_drag', 'mouse_scroll', 'key_press', 'type_text', 'window_list', 'window_focus', 'app_launch', 'app_quit', 'fs_list', 'fs_read', 'fs_write', 'shell_exec']) {
    check(listedNames.includes(required), `tools/list 覆盖 ${required}`, `tools/list 缺 ${required}`);
}
check(Object.keys(TOOL_LEVELS).every(name => NAME_RE.test(name)), '权限表里的工具名也全部合规', '权限表里有不合规工具名');

// ── 3. 按应用授权：白名单粒度是应用，不是工具 ────────────────────────
const auth = computerUse.authorizeApp({ app: 'Fake Editor' });
check(auth.subject === 'fake-editor', '应用名被折成 sandbox 主体 fake-editor', `主体是 ${auth.subject}`);
check(auth.tickets >= 15, `一次按应用授权签了 ${auth.tickets} 张票（computer-use + MCP 工具名）`, `只签了 ${auth.tickets} 张票`);
const snap = sandbox.snapshot();
const subjectTickets = snap.tickets.filter(ticket => ticket.subject === 'fake-editor');
check(subjectTickets.length === auth.tickets, '票据全部落在应用主体上（不是工具主体）', '票据主体不一致');
check(subjectTickets.some(ticket => ticket.action === 'computer-use.mouse'), '同一应用下 mouse 动作有票', 'mouse 没有票');
check(subjectTickets.some(ticket => ticket.action === 'key_press'), '同一应用下 MCP 工具 key_press 有票', 'key_press 没有票');

// ── 4. 闭环：截图 → 找按钮 → 点击 → 再截图确认状态变化 ──────────────
computerUse.beginTurn({ turnId: 'gate-turn-1' });
const before = computerUse.capture({ display: 0, forModel: true });
check(Buffer.isBuffer(before) && before.length > 8, '截图返回 PNG bytes', '截图没有返回 Buffer');
check(before.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), '截图带 PNG 魔数', '截图不是 PNG 魔数');
const beforeState = JSON.parse(before.subarray(8).toString('utf8'));
check(beforeState.button === 'off', '点击前按钮状态是 off', `点击前是 ${beforeState.button}`);
const found = computerUse.find({ text: 'OK' });
check(found?.x === 120 && found?.y === 80, 'find 找到按钮坐标 (120, 80)', `find 返回 ${JSON.stringify(found)}`);
const click = computerUse.mouse({ action: 'click', x: found.x, y: found.y, subject: 'fake-editor' });
check(click?.ok === true && click?.button === 'on', '点击后适配器状态翻到 on', `点击返回 ${JSON.stringify(click)}`);
const after = computerUse.capture({ display: 0, forModel: true });
const afterState = JSON.parse(after.subarray(8).toString('utf8'));
check(afterState.button === 'on', '再截图确认按钮状态变成 on（闭环成立）', `再截图是 ${afterState.button}`);
check(before.toString('hex') !== after.toString('hex'), '前后两张截图字节不同', '前后截图字节相同');

// ── 5. 脱敏在截图送模型前被调用 ──────────────────────────────────────
check(privacyCalls.evaluate >= 1, '截图送模型前调用了 ondra-privacy.evaluate()', '没有调用隐私判定');
check(privacyCalls.redact >= 1, '截图送模型前调用了 ondra-privacy.redact()', '没有调用隐私脱敏');
check(before.redaction?.redactor === 'privacy', '截图带脱敏结果标记 redactor=privacy', `脱敏标记是 ${JSON.stringify(before.redaction)}`);
const captureIndex = timeline.indexOf('adapter.capture');
const redactIndex = timeline.indexOf('privacy.redact');
check(captureIndex >= 0 && redactIndex > captureIndex, '事件顺序是「先取图、后脱敏」', `顺序 capture=${captureIndex} redact=${redactIndex}`);
check(before.redaction?.regions?.some(region => region.reason === 'password-field'), '密码框区域被纳入脱敏范围', '密码框没有纳入脱敏');
check(before.redaction?.regions?.some(region => region.reason === 'sensitive-window-title'), '敏感窗口标题导致整帧纳入脱敏范围', '敏感标题没有纳入脱敏');
const mcpCapture = await desktopMcp.callTool('screen_capture', { display: 0, for_model: true }, { subject: 'fake-editor' });
check(Buffer.isBuffer(mcpCapture.result) && mcpCapture.result.redaction?.redactor === 'privacy', 'MCP screen_capture 也走同一条脱敏路径', 'MCP screen_capture 没有脱敏');

// ── 6. 未授权应用被 act 拒绝并给出原因 ──────────────────────────────
const denied = expectThrow(() => computerUse.mouse({ action: 'click', x: 1, y: 1, subject: 'unauthorized-app' }));
check(denied !== undefined, '未授权应用的 mouse 被拒', '未授权应用竟然被放行');
check(denied?.code === 'sandbox-denied', `未授权应用错误码是 sandbox-denied（实际 ${denied?.code}）`, `错误码是 ${denied?.code}`);
check(denied?.reason === 'no-ticket', '拒绝原因指向 no-ticket（default-deny）', `原因是 ${denied?.reason}`);
check(String(denied?.message ?? '').includes('一张票都没有'), '拒绝消息说清「这个应用一张票都没有」', `消息是 ${denied?.message}`);
const mcpDenied = await expectReject(() => desktopMcp.callTool('key_press', { combo: 'Cmd+N' }, { subject: 'unauthorized-app' }));
check(mcpDenied?.code === 'sandbox-denied' && mcpDenied?.reason === 'no-ticket', 'MCP act 级对未授权应用同样 no-ticket 拒绝', `MCP 错误：${mcpDenied?.code}/${mcpDenied?.reason}`);

// ── 7. spend 级强制退出需二次确认 ───────────────────────────────────
const quitsBefore = fakeAdapter.stats.quits;
const noConfirm = expectThrow(() => computerUse.quit({ pid: 123, force: true, subject: 'fake-editor' }));
check(noConfirm !== undefined, '无 confirm 的强制退出被拒', '无 confirm 竟然执行了');
check(noConfirm?.reason === 'confirm-required', `无 confirm 的原因是 confirm-required（实际 ${noConfirm?.reason}）`, `原因是 ${noConfirm?.reason}`);
check(fakeAdapter.stats.quits === quitsBefore, '无 confirm 时适配器根本没被执行（quit 次数不变）', '无 confirm 仍触碰了适配器');
const confirmed = computerUse.quit({ pid: 123, force: true, subject: 'fake-editor', confirm: 'computer-use.quit' });
check(confirmed?.ok === true, '带 confirm 的强制退出执行成功', `带 confirm 仍失败：${JSON.stringify(confirmed)}`);
check(fakeAdapter.stats.quits === quitsBefore + 1, '带 confirm 后适配器 quit 次数 +1', '适配器 quit 次数没有增加');
const mcpNoConfirm = await expectReject(() => desktopMcp.callTool('app_quit', { pid: 456, force: true }, { subject: 'fake-editor' }));
check(mcpNoConfirm?.reason === 'confirm-required', 'MCP app_quit 无 confirm 也被拒', `MCP app_quit 错误：${mcpNoConfirm?.reason}`);
const mcpConfirmed = await desktopMcp.callTool('app_quit', { pid: 456, force: true, confirm: 'app_quit' }, { subject: 'fake-editor' });
check(mcpConfirmed.allowed === true && fakeAdapter.stats.quits === quitsBefore + 2, 'MCP app_quit 带 confirm 后执行成功', 'MCP app_quit 带 confirm 没有执行');

// ── 8. 单轮 20 次输入上限触发中断并回报 ─────────────────────────────
computerUse.beginTurn({ turnId: 'gate-turn-budget' });
const inputsBefore = fakeAdapter.stats.inputs;
for (let index = 0; index < 20; index += 1) {
    const moved = computerUse.mouse({ action: 'move', x: index, y: index, subject: 'fake-editor' });
    if (moved?.ok !== true)
        throw new Error(`第 ${index + 1} 次移动失败`);
}
check(fakeAdapter.stats.inputs === inputsBefore + 20, '前 20 次输入动作都执行了', `只执行了 ${fakeAdapter.stats.inputs - inputsBefore} 次`);
const tripped = expectThrow(() => computerUse.mouse({ action: 'move', x: 21, y: 21, subject: 'fake-editor' }));
check(tripped !== undefined, '第 21 次输入被中断', '第 21 次输入没有被中断');
check(tripped?.code === 'input-budget-exceeded', `熔断错误码是 input-budget-exceeded（实际 ${tripped?.code}）`, `熔断错误码是 ${tripped?.code}`);
check(tripped?.report?.limit === 20 && tripped?.report?.count === 20 && tripped?.report?.attempted === 21, '熔断报告回传 limit=20 / count=20 / attempted=21', `报告是 ${JSON.stringify(tripped?.report)}`);
check(tripped?.report?.tripped === true, '熔断报告标记 tripped=true', '报告没有 tripped 标记');
check(fakeAdapter.stats.inputs === inputsBefore + 20, '第 21 次没有落到适配器（中断在执行前）', '第 21 次仍触碰了适配器');
const turnReport = computerUse.endTurn();
check(turnReport.inputCount === 20 && turnReport.tripped === true, '本轮报告保留 inputCount=20 与 tripped=true', `本轮报告 ${JSON.stringify(turnReport)}`);

// ── 9. 审计：字段齐全、argsHash 不存原文 ────────────────────────────
computerUse.beginTurn({ turnId: 'gate-turn-audit' });
const secretText = 'top-secret-screenshot-payload';
computerUse.type({ text: secretText, subject: 'fake-editor' });
await desktopMcp.callTool('type_text', { text: secretText }, { subject: 'fake-editor' });
await desktopMcp.callTool('fs_read', { path: '/tmp/secret.txt' }, { subject: 'fake-editor' });
const cuLines = computerUse.audit.all();
const mcpLines = desktopMcp.audit.all();
const expectedFields = ['at', 'tool', 'subject', 'level', 'ticketId', 'allowed', 'argsHash', 'durationMs', 'result'];
const fieldSet = line => Object.keys(line).sort().join(',');
check(cuLines.length > 0 && mcpLines.length > 0, '两套审计都落了行', '审计没有落行');
check(cuLines.every(line => fieldSet(line) === [...expectedFields].sort().join(',')), 'computer-use 每行字段齐全（九个）', 'computer-use 审计字段不齐');
check(mcpLines.every(line => fieldSet(line) === [...expectedFields].sort().join(',')), 'desktop-mcp 每行字段齐全（九个）', 'desktop-mcp 审计字段不齐');
check(cuLines.every(line => /^[0-9a-f]{64}$/.test(line.argsHash)), 'computer-use 的 argsHash 是 64 位十六进制', 'computer-use argsHash 形状不对');
check(mcpLines.every(line => /^[0-9a-f]{64}$/.test(line.argsHash)), 'desktop-mcp 的 argsHash 是 64 位十六进制', 'desktop-mcp argsHash 形状不对');
check(!JSON.stringify(cuLines).includes(secretText), 'computer-use 审计不含输入原文', 'computer-use 审计泄漏了原文');
check(!JSON.stringify(mcpLines).includes(secretText), 'desktop-mcp 审计不含输入原文', 'desktop-mcp 审计泄漏了原文');
check(!JSON.stringify(mcpLines).includes('/tmp/secret.txt'), 'desktop-mcp 审计不含文件路径原文', 'desktop-mcp 审计泄漏了路径');
check(cuLines.some(line => line.tool === 'type' && line.level === 'act' && line.subject === 'fake-editor' && line.allowed === true), 'computer-use 的 act 行带应用主体与 allowed=true', '缺 act 审计行');
check(cuLines.some(line => line.allowed === false && String(line.result).startsWith('denied:')), '被拒调用也有审计行（allowed=false）', '被拒调用没有审计行');
check(mcpLines.some(line => line.tool === 'type_text' && line.level === 'act' && line.subject === 'fake-editor'), 'desktop-mcp 的 type_text 行带应用主体与 act 级', '缺 type_text 审计行');
check(mcpLines.some(line => line.tool === 'fs_read' && line.level === 'read' && line.allowed === true), '既有文件能力 fs_read 也落审计行', '缺 fs_read 审计行');
check(mcpLines.some(line => line.tool === 'type_text' && typeof line.ticketId === 'string' && line.ticketId.startsWith('tk-')), 'desktop-mcp 的 act 审计行带真实 ticketId', 'desktop-mcp act 行没有 ticketId');
check(cuLines.some(line => line.tool === 'quit' && line.level === 'spend' && typeof line.ticketId === 'string' && line.ticketId.startsWith('tk-')), 'computer-use 的 spend 审计行带真实 ticketId', 'spend 审计行没有 ticketId');

// ── 10. stdio 传输不监听 TCP ────────────────────────────────────────
const writes = [];
const transport = new StdioTransport({ output: { write: line => writes.push(line) } });
transport.start();
await transport.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
const response = JSON.parse(writes.at(-1));
check(response.result?.tools?.length === listed.tools.length, 'MCP 客户端经 stdio 能读到 tools/list', 'stdio tools/list 失败');
check(transport.transport === 'stdio', '传输形态是 stdio', '传输形态不是 stdio');
check(transport.supportsTcp === false, '传输显式声明不支持 TCP', '传输没有声明不支持 TCP');
check(transport.address() === null, '传输没有监听地址（address() 为 null）', `address() 返回 ${JSON.stringify(transport.address())}`);
const listenError = expectThrow(() => transport.listen());
check(listenError?.code === 'tcp-disabled', '显式调用 listen() 会抛 tcp-disabled', `listen 错误是 ${listenError?.code}`);
const transportSource = readFileSync(`${ONDRA}/cordis-plugin-ondra-desktop-mcp/lib/transport.js`, 'utf8');
check(!/from\s+['"]node:net['"]|require\(['"]node:net['"]|net\.createServer\s*\(/.test(transportSource), 'transport 源码不 import net / 不 createServer', 'transport 源码出现了 net 或 createServer');
check(assertLoopbackHost('127.0.0.1') === '127.0.0.1', '环回守卫放行 127.0.0.1', '环回守卫拒绝了 127.0.0.1');
const publicBind = expectThrow(() => assertLoopbackHost('0.0.0.0'));
check(publicBind?.code === 'non-loopback', '环回守卫拒绝 0.0.0.0', `0.0.0.0 没有被拒：${publicBind?.code}`);
const goodToken = readMcpToken({
    home: '/tmp/ondra-home',
    fs: { statSync: () => ({ mode: 0o100600 }), readFileSync: () => 'tok_abc\n' },
});
check(goodToken.path.endsWith('/.ondra/mcp/token') && goodToken.token === 'tok_abc', 'token 从 ~/.ondra/mcp/token 读取', `token 路径/值不对：${goodToken.path}`);
const badMode = expectThrow(() => readMcpToken({
    home: '/tmp/ondra-home',
    fs: { statSync: () => ({ mode: 0o100644 }), readFileSync: () => 'tok_abc\n' },
}));
check(badMode?.code === 'bad-token-mode', 'token 权限不是 0600 时拒绝读取', `权限检查错误：${badMode?.code}`);

// ── 11. 与既有实现的契约：两套工具表一致 ────────────────────────────
const cuTypes = await import(pathToFileURL(`${ONDRA}/cordis-plugin-ondra-computer-use/lib/types.js`));
check(Object.keys(cuTypes.MCP_TOOL_LEVELS).sort().join(',') === Object.keys(TOOL_LEVELS).sort().join(','), 'computer-use 的 MCP 工具表与 desktop-mcp 的权限表逐项对齐', '两个包的工具表不一致');
check(Object.entries(cuTypes.MCP_TOOL_LEVELS).every(([tool, level]) => TOOL_LEVELS[tool] === level), '两张表不仅工具名一致，级别也一致', '两张表的级别不一致');
check(near(cuTypes.DEFAULT_INPUT_LIMIT, 20), '默认输入上限是 20（手册 §17.7.1）', `默认上限是 ${cuTypes.DEFAULT_INPUT_LIMIT}`);

// ── 汇报 ────────────────────────────────────────────────────────────
const total = ok.length + fail.length;
if (fail.length > 0) {
    console.error(`FAIL 电脑操作域门禁：${fail.length} 项不合规 / ${total} 项断言（通过 ${ok.length}）`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 电脑操作域门禁通过：${total} 项断言全绿`);
console.log(`  · 假截图闭环：PNG bytes → find(120,80) → click(off→on) → 再截图确认`);
console.log(`  · 权限：未授权应用 no-ticket 拒绝；spend 级 quit 无 confirm 不执行`);
console.log(`  · 熔断：单轮 20 次后第 21 次中断，报告 limit/count/attempted 齐全`);
console.log(`  · 审计：${cuLines.length} 行 computer-use + ${mcpLines.length} 行 desktop-mcp，argsHash 不存原文`);
console.log(`  · MCP：${listed.tools.length} 个工具名/参数名合规；stdio 不监听 TCP`);
console.log(`  · 脱敏：截图送模型前 evaluate() + redact() 均被调用（密码框与敏感标题纳入）`);
process.exit(0);
