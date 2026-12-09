/**
 * 北辰 API 注册入口固定常量（编译产物；源在 src/entry.ts 与 ui/entry.dart）。
 * 与 ui/entry.dart 同值，由 tool/check_beichen_entry.py 逐字比对。
 */
export const entryOrigin = 'https://beichenapi.com';
export const entryPath = '/register';
export const affCode = 'S2D8YVDP9RFR';
export const entryUrl = `${entryOrigin}${entryPath}?aff=${affCode}`;

/** `fnv1a(entryUrl)` 的 32 位无符号指纹。 */
export const entryFp = 0x2f1ab6f7;

/** 32 位 FNV-1a（入口 URL 全 ASCII，按低 8 位逐字节）。 */
export function fnv1a(input) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
        hash ^= input.charCodeAt(i) & 0xff;
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
}

/** 指纹复核：不符则入口不可用。 */
export function verifyEntry() {
    return fnv1a(entryUrl) === entryFp;
}
