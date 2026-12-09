/// 北辰 API 注册入口的固定常量（界面唯一真源，手册 §22.4）。
///
/// URL 与推广参数**只存在于本文件与 `src/entry.ts`**：不进 settings、不进 patch、
/// 不进 locale、不进 README 示例、不进日志正文。两处由 CI（`tool/check_beichen_entry.py`）
/// 逐字比对，改一处不改另一处直接失败；运行期 `verifyEntry()` 复核指纹，不符则入口不可用。
library;

const String entryOrigin = 'https://beichenapi.com';
const String entryPath = '/register';
const String affCode = 'S2D8YVDP9RFR';
const String entryUrl = '$entryOrigin$entryPath?aff=$affCode';

/// `fnv1a(entryUrl)` 的 32 位无符号指纹（按实际 entryUrl 算出并写死）。
const int entryFp = 0x2f1ab6f7;

/// 32 位 FNV-1a（入口 URL 全 ASCII，按低 8 位逐字节）。
int fnv1a(String input) {
  var hash = 0x811c9dc5;
  for (var i = 0; i < input.length; i++) {
    hash ^= input.codeUnitAt(i) & 0xff;
    hash = (hash * 0x01000193) & 0xffffffff;
  }
  return hash;
}

/// 运行期自检：指纹不符则入口不可用（`available=false`，`open()` 返回 `entry-corrupted`）。
bool verifyEntry() => fnv1a(entryUrl) == entryFp;
