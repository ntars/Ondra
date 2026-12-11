#!/usr/bin/env node
/**
 * W07 门禁：端口要能被用户指定，且三处同源。
 *
 * 官方审查的实测是「端口写死，用户改不了」：默认 3425 被占时第一版让系统随机给一个，
 * 端口每次启动都可能变；用户若在防火墙/路由器里放行过固定端口，这个「随机」等于每次失效。
 *
 * 修法给了两条用户可见的入口：环境变量 `ONDRA_MAGPIE_PORT`、以及 `~/.ondra/magpie-port`
 * 单行文件。优先级 env > 文件 > 默认；三个来源都只给「首选」，被占仍退回系统端口
 * （否则写了个占用中的端口内核就永远起不来）。
 *
 * 这个门禁在 Dart 侧没有直接单测能覆盖「三处同源」的静态部分，所以查源码契约；
 * 行为断言在 `test/magpie_endpoint_test.dart` 的「自定义端口（W07）」组。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

let ok = 0;
const fails = [];
const check = (label, condition, detail) => {
  if (condition) {
    ok += 1;
    return;
  }
  fails.push(detail === undefined ? label : `${label} —— ${detail}`);
};

const root = join(import.meta.dirname, '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');
/** 去掉注释行：注释里会出现被禁的写法，静态判据只该看代码。 */
const codeOnly = (source) => source
  .split('\n')
  .filter((line) => {
    const trimmed = line.trim();
    return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*') && !trimmed.startsWith("'");
  })
  .join('\n');

const endpoint = codeOnly(read('lib/app/magpie_endpoint.dart'));
check('提供环境变量入口', /preferredPortFromEnv/.test(endpoint), '没有');
check('提供端口文件入口', /readPreferredPortFile/.test(endpoint), '没有');
check('环境变量优先于文件',
  /preferredPortFromEnv\(env\)\s*\?\?\s*\n?\s*readPreferredPortFile/.test(endpoint),
  '优先级没写在一起');
check('首选端口被占仍退回系统端口', /pickMagpiePort\(preferred: requested \?\? preferred/.test(endpoint), '没退回');
check('端口范围校验 1..65535', /port < 1 \|\| port > 65535/.test(endpoint), '没有校验');
check('坏值不抛（tryParse 而非 parse）', /int\.tryParse/.test(endpoint), '用了会抛的解析');

const transport = codeOnly(read('lib/plugins/ondra-core/ondra-ui/ondra-chat/ui/transport/stdio_transport_io.dart'));
check('桌面传输选择用户端点或随包进程内模型路由',
  transport.includes('userSource.existsSync() ? userSource : automatic'), '未选择真实模型来源');
check('桌面端启动内核时禁用隐式端口探测',
  /ONDRA_DESKTOP_IN_PROCESS/.test(read('lib/plugins/ondra-core/ondra-ui/ondra-chat/ui/transport/stdio_transport_io.dart')), '未声明进程内路由');

// 三处同源：patch 的 baseURL、子进程 env、日志都来自同一个 endpoint。
check('patch 的 baseURL 来自 endpoint', /final url = endpoint\.baseUrl/.test(endpoint), '不是同一个来源');
check('endpoint 自带 baseUrl', /final String baseUrl;/.test(endpoint), '没有 baseUrl 字段');

// 测试覆盖：这一条保证「写进测试文件了」，防止实现改了测试没跟上。
const tests = read('test/magpie_endpoint_test.dart');
check('有自定义端口的测试组', /自定义端口（W07）/.test(tests), '没有');
for (const label of ['环境变量指定端口就用它', '用户端口文件次优先', '环境变量盖过端口文件', '指定的端口被占时仍然起得来', '坏端口值当没写', '端口文件坏掉时当没写']) {
  check(`测试覆盖「${label}」`, tests.includes(label), '缺');
}

if (fails.length > 0) {
  console.error(`FAIL W07 自定义端口（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W07 自定义端口门禁通过（${ok} 项断言：两条用户入口、优先级、被占退回、坏值不抛、三处同源、测试在位）`);
