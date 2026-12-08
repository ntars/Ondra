#!/usr/bin/env node
/**
 * W08 门禁：音频要按**区间**取字节，并给出切片指纹。
 *
 * 官方审查的实测有两种错法，都出自「只认整个文件」：
 * 1. 上游给的是「这次录音的一段」（offset + length），实现却整份送去转写；
 * 2. 一个长录音因为**整份**超过 `maxAudioBytes` 被判 too-large，而用户要转的那 3 秒
 *    明明只有几十字节。
 *
 * 验收：只读区间内的字节（内容逐字节对得上）、上限按切片判、越界如实报错、
 * SHA-256 是切片的指纹（同段同值、换段换值）、老调用方（不给区间）语义不变。
 */
import { mkdtempSync, openSync, writeSync, closeSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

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

const { loadAudio, sniffAudio } = await import(`./../${ONDRA}/cordis-plugin-ondra-asr/lib/audio.js`);

const dir = mkdtempSync(join(tmpdir(), 'ondra-asr-range-'));

/** 造一个 RIFF/WAVE 头，后面跟 `payload` 字节的「音频」。 */
function wav(payload) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + payload.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(payload.length, 40);
  return Buffer.concat([header, payload]);
}

/** 把任意字节写进文件，返回路径。 */
function writeFile(name, bytes) {
  const path = join(dir, name);
  const fd = openSync(path, 'w');
  try {
    writeSync(fd, bytes);
  } finally {
    closeSync(fd);
  }
  return path;
}

// payload 每 320 字节填不同值：否则相邻两段字节完全相同，「指纹变不变」测不出来。
const payload = Buffer.alloc(3200);
for (let i = 0; i < payload.length; i += 1) payload[i] = i % 251;
const SECOND_WAV = wav(payload);
const path = writeFile('one.wav', SECOND_WAV);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

// ── §1 老调用方语义：不给区间就是整个文件 ───────────────────────────────
const whole = loadAudio(path, 1_000_000);
eq('整份读成功', whole.ok, true);
eq('读出整份字节', whole.bytes.length, SECOND_WAV.length);
eq('offset 为 0', whole.offset, 0);
eq('length 等于文件大小', whole.length, SECOND_WAV.length);
eq('给了 SHA-256', whole.sha256, sha(SECOND_WAV));
eq('魔数识别为 wav', whole.mime, sniffAudio(SECOND_WAV));

// ── §2 区间：只读这一段 ─────────────────────────────────────────────────
const HEAD = 44;
const SLICE_LEN = 320; // 10ms @16k/mono/16bit
const piece = loadAudio(path, 1_000_000, { offset: HEAD, length: SLICE_LEN });
eq('区间读成功', piece.ok, true);
eq('只读出区间的长度', piece.bytes.length, SLICE_LEN);
eq('读的是区间内的字节', piece.bytes.equals(SECOND_WAV.subarray(HEAD, HEAD + SLICE_LEN)), true);
eq('区间也带 offset', piece.offset, HEAD);
eq('区间也带 length', piece.length, SLICE_LEN);
eq('指纹是切片的指纹', piece.sha256, sha(SECOND_WAV.subarray(HEAD, HEAD + SLICE_LEN)));
check('切片指纹与整份不同', piece.sha256 !== whole.sha256, '两者相同，说明还在算整份');

// 同段两次：指纹一致（可作缓存键）。
const again = loadAudio(path, 1_000_000, { offset: HEAD, length: SLICE_LEN });
eq('同段指纹稳定', again.sha256, piece.sha256);

// 换一段：指纹变。
const other = loadAudio(path, 1_000_000, { offset: HEAD + SLICE_LEN, length: SLICE_LEN });
check('换段指纹变化', other.sha256 !== piece.sha256, '没变');

// ── §3 上限按切片判，不按整个文件 ───────────────────────────────────────
const bigPayload = Buffer.alloc(200_000, 7);
const bigPath = writeFile('big.wav', wav(bigPayload));
const wholeTooLarge = loadAudio(bigPath, 100_000);
eq('整份超限时判 too-large', wholeTooLarge.reason, 'too-large');
check('提示说的是「这段」而非「文件」', wholeTooLarge.detail.includes('这段'), wholeTooLarge.detail);
const smallPiece = loadAudio(bigPath, 100_000, { offset: 44, length: 3200 });
eq('同一文件取小段能过', smallPiece.ok, true);
eq('小段长度正确', smallPiece.bytes.length, 3200);

// ── §4 越界与坏区间 ─────────────────────────────────────────────────────
const beyond = loadAudio(path, 1_000_000, { offset: SECOND_WAV.length + 10, length: 100 });
eq('offset 越界判 bad-range', beyond.reason, 'bad-range');
check('越界提示带上真实大小', beyond.detail.includes(String(SECOND_WAV.length)), beyond.detail);

const clamp = loadAudio(path, 1_000_000, { offset: SECOND_WAV.length - 100, length: 999_999 });
eq('length 越界被夹到文件末尾', clamp.length, 100);
eq('夹住后仍能读', clamp.ok, true);
eq('夹住后字节数正确', clamp.bytes.length, 100);

const negative = loadAudio(path, 1_000_000, { offset: -5, length: -5 });
eq('负值当「没给区间」', negative.offset, 0);
eq('负值长度当整份', negative.length, SECOND_WAV.length);

const tiny = loadAudio(path, 1_000_000, { offset: 44, length: 4 });
eq('区间太短判 bad-audio', tiny.reason, 'bad-audio');

// 格式来自**文件头**，不来自切片：一段合法的中间切片也要被认成 wav。
const midFile = loadAudio(path, 1_000_000, { offset: 200, length: 3200 });
eq('中间切片也能认出格式（格式属于文件）', midFile.ok, true);
eq('中间切片的格式仍是 wav', midFile.mime, sniffAudio(SECOND_WAV));
eq('中间切片字节是那一段', midFile.bytes.equals(SECOND_WAV.subarray(200, 3400)), true);

// 文件头本身不是音频：整份与切片都要报 bad-audio。
const notAudio = writeFile('not-audio.bin', Buffer.alloc(4000, 9));
eq('不是音频的文件整份报 bad-audio', loadAudio(notAudio, 1_000_000).reason, 'bad-audio');
eq('不是音频的文件取切片也报 bad-audio', loadAudio(notAudio, 1_000_000, { offset: 100, length: 3200 }).reason, 'bad-audio');

// ── §5 服务层把区间传下去 ───────────────────────────────────────────────
const { readFileSync } = await import('node:fs');
const serviceSrc = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-asr/lib/service.js'), 'utf8');
check('服务层传 offset', /offset: input\.offset/.test(serviceSrc), '没传');
check('服务层传 length', /length: input\.length/.test(serviceSrc), '没传');

const audioSrc = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-asr/lib/audio.js'), 'utf8');
check('区间读取走 readSync 而非整份 readFileSync',
  /function readRange\([\s\S]{0,400}readSync\(/.test(audioSrc), '还是整份读');
check('只读区间（不把整个文件读进内存）', !/readRange[\s\S]{0,200}readFileSync/.test(audioSrc), '区间路径还整份读');

rmSync(dir, { recursive: true, force: true });

if (fails.length > 0) {
  console.error(`FAIL W08 音频字节范围（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W08 音频字节范围门禁通过（${ok} 项断言：只读区间字节、上限按段判、越界如实报、指纹按段算、老语义不变）`);
