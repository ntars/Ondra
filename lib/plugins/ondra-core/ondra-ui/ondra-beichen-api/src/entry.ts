/**
 * 北辰 API 注册入口固定常量（TS 侧，仅用于 `verify()` 复核；界面真源在 `ui/entry.dart`）。
 *
 * 与 `ui/entry.dart` 同值，由 `tool/check_beichen_entry.py` 逐字比对，不一致直接失败。
 * URL / aff 不进 settings、patch、locale、README、日志。
 */
export const entryOrigin = 'https://beichenapi.com'
export const entryPath = '/register'
export const affCode = 'S2D8YVDP9RFR'
export const entryUrl = `${entryOrigin}${entryPath}?aff=${affCode}`

/** `fnv1a(entryUrl)` 的 32 位无符号指纹。 */
export const entryFp = 0x2f1ab6f7

/** 32 位 FNV-1a（入口 URL 全 ASCII，按低 8 位逐字节）。 */
export function fnv1a(input: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i) & 0xff
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

/** 指纹复核：不符则入口不可用。 */
export function verifyEntry(): boolean {
  return fnv1a(entryUrl) === entryFp
}
