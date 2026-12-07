#!/usr/bin/env node
/**
 * 批量提炼闸门禁（手册 §5「满 12 条或安静 20 分钟再整理」）。
 *
 * ## 这条门禁要证明的四件事
 *
 * 1. **不满就攒着**：`batchSize` 以内的轮次只落原文，不调模型（省的是"反复读同一段上下文"）。
 * 2. **攒满就跑**：到上限的那一轮必须立刻提炼，且 request 里带着前面所有轮次的正文。
 * 3. **安静期到了就收**：不足上限时，隔了 `idleMinutes` 的下一轮要把积压一起送走。
 * 4. **关掉批量就退回每轮**：`batchSize<=1` 时行为与改动前一致（调试时的退路）。
 *
 * 还有一个反着来的断言：**被判定"先攒着"的那一轮绝不能丢**——原文必须先入队再判闸。
 * 顺序反了，原文进了库、事实永远抽不出来，症状与"她记不住"一模一样。
 *
 * 用法：node tool/check_intake_batch.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');

const fail = [];
const ok = [];
function check(condition, passText, failText) {
    if (condition)
        ok.push(passText);
    else
        fail.push(failText);
}

const intake = await import(`${ONDRA}/cordis-plugin-ondra-memory-intake/lib/index.js`);

/**
 * 造一个插件实例。
 * @param config 实例配置（批量阈值等）。
 * @returns `{ ingest, warnings, requests, rawTurns }`。
 */
function mount(config) {
    const requests = [];
    const rawTurns = [];
    const warnings = [];
    const log = {
        info: () => {},
        debug: () => {},
        error: () => {},
        warn: (fmt, ...args) => warnings.push(String(fmt).replace(/%[sd]/g, () => String(args.shift()))),
    };
    const core = new Proxy({ available: true }, {
        get(target, prop) {
            if (prop in target)
                return target[prop];
            if (prop === 'appendTurn') {
                return (input) => {
                    rawTurns.push(input);
                    return { id: `raw-${rawTurns.length}` };
                };
            }
            return () => undefined;
        },
    });
    const extractor = {
        available: true,
        extract: async (request) => {
            requests.push(request);
            return { ok: true, written: 0, facts: [] };
        },
    };
    const services = {
        'ondra-memory-core': core,
        'ondra-memory-extract': extractor,
    };
    const ctx = {
        logger: () => log,
        get: key => services[key],
        on: () => () => {},
        effect: fn => {
            const off = fn();
            return typeof off === 'function' ? off : () => {};
        },
        // 服务要真的接住：intake 用 `ctx.provide(INTAKE_SERVICE_KEY, service)` 注册，
        // 假 ctx 若丢掉这次调用，门禁就只能去猜服务对象——而 `core` 是 Proxy，
        // 它对任何属性都返回函数，猜出来的会是内核而不是 intake。
        provide: (key, value) => {
            services[key] = value;
            return () => {};
        },
    };
    intake.apply(ctx, { enable: true, extract: true, verbose: false, ...config });
    return { service: services['ondra-memory-intake'], requests, rawTurns, warnings };
}

/** 一轮对话。 */
function turn(id, text) {
    return { turnId: id, lines: [{ role: 'user', text }] };
}

// ── 1+2+3. 攒着 / 攒满 / 安静期 ────────────────────────────────────────
const run = mount({ batchSize: 3, idleMinutes: 20 });
const service = run.service;
if (service === undefined) {
    console.error('FAIL 取不到 intake 服务：假 ctx 的 provide 没接住');
    process.exit(1);
}

const r1 = await service.ingest(turn('t1', '第一轮说的话'), undefined);
check(r1?.reason === 'batched', '第 1 轮先攒着（reason=batched）', `第 1 轮 reason=${r1?.reason}`);
check(run.requests.length === 0, '第 1 轮没调模型', `第 1 轮就调了 ${run.requests.length} 次`);
check(run.rawTurns.length === 1, '第 1 轮原文照样落盘（先入队再判闸）', `第 1 轮原文落盘 ${run.rawTurns.length} 行`);

const r2 = await service.ingest(turn('t2', '第二轮说的话'), 30_000);
check(r2?.reason === 'batched', '第 2 轮继续攒着', `第 2 轮 reason=${r2?.reason}`);
check(run.requests.length === 0, '第 2 轮没调模型', `第 2 轮累计调了 ${run.requests.length} 次`);

const r3 = await service.ingest(turn('t3', '第三轮说的话'), 30_000);
check(run.requests.length === 1, `攒满 3 轮触发一次提炼（实际 ${run.requests.length} 次）`, `攒满 3 轮没触发（${run.requests.length} 次）`);
check(r3?.reason !== 'batched', '触发那一轮不再标记 batched', `触发那一轮 reason=${r3?.reason}`);
const firstRequest = run.requests[0];
check(firstRequest?.messages?.length === 3, `批量请求带上 3 轮正文（实际 ${firstRequest?.messages?.length} 条）`, `批量请求只有 ${firstRequest?.messages?.length} 条正文`);
check(firstRequest?.messages?.[0]?.text === '第一轮说的话', '批量请求保留了最早一轮的正文', `最早一轮是 ${JSON.stringify(firstRequest?.messages?.[0]?.text)}`);
check(firstRequest?.turnId === 't1', '批量请求的 turnId 取这批的第一轮', `turnId=${firstRequest?.turnId}`);
check(firstRequest?.rawId === 'raw-3', '批量请求的原文锚点取这批最后一轮', `rawId=${firstRequest?.rawId}`);

// ── 3. 安静期 ──────────────────────────────────────────────────────────
const r4 = await service.ingest(turn('t4', '第四轮说的话'), 30_000);
check(r4?.reason === 'batched', '队列清空后重新攒（第 4 轮 batched）', `第 4 轮 reason=${r4?.reason}`);
check(run.requests.length === 1, '第 4 轮没额外调模型', `第 4 轮累计调了 ${run.requests.length} 次`);

const r5 = await service.ingest(turn('t5', '第五轮说的话'), 21 * 60_000);
check(run.requests.length === 2, `安静 21 分钟后触发提炼（实际 ${run.requests.length} 次）`, `安静期没触发（${run.requests.length} 次）`);
check(r5?.reason !== 'batched', '安静期触发的那一轮不标记 batched', `reason=${r5?.reason}`);
const secondRequest = run.requests[1];
check(secondRequest?.messages?.length === 2, `安静期把积压的 2 轮一起送走（实际 ${secondRequest?.messages?.length} 条）`, `安静期只送了 ${secondRequest?.messages?.length} 条`);
check(secondRequest?.messages?.[0]?.text === '第四轮说的话', '安静期送走的包含上一轮', `第一条是 ${JSON.stringify(secondRequest?.messages?.[0]?.text)}`);

// ── 4. 关掉批量退回每轮 ────────────────────────────────────────────────
const perTurn = mount({ batchSize: 1, idleMinutes: 0 });
const s2 = perTurn.service;
for (let index = 1; index <= 3; index += 1) {
    await s2.ingest(turn(`p${index}`, `每轮第 ${index} 句`), 10_000);
}
check(perTurn.requests.length === 3, `关掉批量后每轮都提炼（3 轮 3 次，实际 ${perTurn.requests.length}）`, `关掉批量后 ${perTurn.requests.length} 次（应为 3）`);
check(perTurn.requests.every(item => item.messages.length === 1), '关掉批量时每次只送本轮正文', '关掉批量时仍合并了多轮');

// ── 5. 没有路径服务时必须说出来 ────────────────────────────────────────
const noPath = mount({ batchSize: 3, idleMinutes: 20 });
// warn 在第一次真正排队的轮次上打（懒加载），所以要喂一轮进去。
await noPath.service.ingest(turn('n1', '没有路径服务的一轮'), undefined);
check(
    noPath.warnings.some(line => line.includes('只在内存里')),
    '没有路径服务时明确 warn（不假装队列会持久）',
    `没有路径服务时的 warn：${JSON.stringify(noPath.warnings.slice(0, 3))}`,
);

if (fail.length > 0) {
    console.error(`FAIL 批量提炼闸：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 批量提炼闸门禁通过（${ok.length} 项断言）`);
process.exit(0);
