#!/usr/bin/env node
/**
 * W10 门禁：朗读要真的被聊天链路叫到（源码侧）。
 *
 * 台账现象：开启朗读后模型已答完、日记已存双方消息，但 `ondra-tts-gate` 与语音合成
 * 调用次数均为 0；单独调用两者可正常工作。**判定与生成都在，聊天没调它**——
 * 和 W17（初见）/ W18（语感）完全同一个形状。
 *
 * 行为逻辑在 `test/chat_speech_plan_test.dart`（12 项）。这里钉的是**接线位置**：
 * 放在哪个分支、用什么顺序、失败怎么收，都是 Dart 单测看不见的东西。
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
const chatPath = 'lib/plugins/ondra-core/ondra-ui/ondra-chat/ui/chat_client.dart';
const planPath = 'lib/plugins/ondra-core/ondra-ui/ondra-chat/ui/speech_plan.dart';
const chat = readFileSync(join(root, chatPath), 'utf8');
const plan = readFileSync(join(root, planPath), 'utf8');

// ── §1 调用点真的存在，且在正确的分支里 ─────────────────────────────────
const notifyAt = chat.indexOf("OndraNotify.tell('空谷回你了'");
// 分条后一轮回答是多条气泡，念的是整轮拼接文本；只认调用点，不绑参数名。
const speakMatch = /unawaited\(_maybeSpeak\(/.exec(chat);
const speakAt = speakMatch ? speakMatch.index : -1;
const sentAt = chat.indexOf('return SendOutcome.sent;');
check('有通知那一句（正常有回答的分支锚点）', notifyAt > 0, '没找到');
check('真的调了 _maybeSpeak', speakAt > 0, '没调');
check('朗读在「有回答」分支内（通知之后、返回 sent 之前）', speakAt > notifyAt && speakAt < sentAt, `notify=${notifyAt} speak=${speakAt} sent=${sentAt}`);
check('用 unawaited 不拖住发送结果', /unawaited\(_maybeSpeak\(/.test(chat), '没包 unawaited');
check('多气泡时念整轮，不只念第一条',
    /bubbles\.values\.map\(\(bubble\) => bubble\.text\)\.join\(/.test(chat) &&
        /unawaited\(_maybeSpeak\(answer\)\)/.test(chat), '只念了第 0 段');

// ── §2 三道闸 ───────────────────────────────────────────────────────────
check('开关关着直接返回', /if \(!_speakReplies\) return;/.test(chat), '没有开关判定');
check('计划为空直接返回', /if \(paragraphs\.isEmpty\) return;/.test(chat), '没有');
check('按轮次去重', /_spoken\.claim\(key\)/.test(chat), '没有 claim');
check('去重键用轮次号而不是正文哈希', /'turn-\$_turnSeq'/.test(chat), '键不对');
check('每条回答领一个轮次号', /_turnSeq \+= 1;/.test(chat), '没有自增');

// ── §3 没念成要还键 ─────────────────────────────────────────────────────
check('speak 返回假时撤销记账', /if \(!ok\) \{[\s\S]{0,200}_spoken\.forget\(key\);/.test(chat), '没有还键');
check('账本有 forget', /void forget\(String key\)/.test(plan), '没有');

// ── §4 不抛、不阻塞、不重复念 ───────────────────────────────────────────
check('合成一次 speak（多段不排成队列）', /joinSpeech\(paragraphs\)/.test(chat), '没合并');
check('平台通道与桌宠同一个', /MethodChannel\('ondra\/speech'\)/.test(plan), '通道不对');
check('speak 失败不外抛', /catch \(_\) \{[\s\S]{0,120}return false;/.test(plan), '没有兜底');
check('stop 失败不外抛', /Future<void> stop\(\)[\s\S]{0,160}catch \(_\) \{\}/.test(plan), '没有兜底');

// ── §5 默认安静：开箱不念 ───────────────────────────────────────────────
check('默认关闭朗读', /bool speakReplies = false,/.test(chat), '默认值不是 false');
check('关掉时要停掉正在念的', /if \(!value\) unawaited\(_speaker\.stop\(\)\);/.test(chat), '没有叫停');
check('开关变化会通知界面', /_speakReplies = value;[\s\S]{0,120}notifyListeners\(\);/.test(chat), '没通知');

// ── §6 计划口径与手册一致：只念前两段 ───────────────────────────────────
check('默认最多两段', /int maxParagraphs = 2/.test(plan), '不是 2');
check('按空行分段', /split\(RegExp\(r'\\n\\s\*\\n'\)\)/.test(plan), '分段规则不对');
check('段内单换行不分段（注释里也写清了）', plan.includes('单个换行'), '没说明');

// ── §7 单测在位 ─────────────────────────────────────────────────────────
const test = readFileSync(join(root, 'test/chat_speech_plan_test.dart'), 'utf8');
check('单测存在', test.includes('朗读计划（W10）') && test.includes('朗读去重账本（W10）'), '没有');
check('单测覆盖「没念成可以重试」', test.includes('没念成可以还回去'), '没有');

if (fails.length > 0) {
  console.error(`FAIL W10 朗读接线（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W10 朗读接线门禁通过（${ok} 项断言：接线位置、三道闸、失败还键、默认安静、单测在位）`);
