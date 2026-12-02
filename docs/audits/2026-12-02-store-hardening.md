# F23–F29 · ondra-store 的 §6.1.5 硬约束

日期：2026-12-02 · 台账 `F23`–`F29`（手册 1346/1347/1354/1361/1363/1365）。

## A 判定

`StoreService` 原先只做「原子写 + 坏文件吞回退」。实测缺口：
构造器 `new StoreService(dir,...)` 不校验绝对路径；`mkdir` 无 mode；
`read()` 的 `catch { return fallback }` 把坏 JSON 静默吞掉，既不改名也不告警，
更没有 8MB 判定；`snapshot()` 只写不裁；`service.d.ts` 没有 `remove`/`keys`；
没有 `today()`（手册要求本地时区，不是 UTC）。

## B 动作

`lib/plugins/ondra-core/ondra-ui/ondra-store/{lib,src}/service.ts|js` 与声明同步改：

1. 构造器校验非空与绝对路径（POSIX `/` 或 Windows `X:\`），不合法即抛。
2. `ensureDir()`：`mkdir(recursive, mode 0o700)` + `chmod 0700`（旧目录也收紧）；
   写临时文件 `mode 0o600`。
3. `quarantine(key, reason)`：坏文件 `rename` 到 `<key>.corrupt-<ts>-<reason>.json`，
   `warn` 一条；原件不覆盖。`read()` 对 `SyntaxError` / 超 8MB / IO 错分别隔离，
   只有 `ENOENT` 才是平静的「没有这个键」。
4. `snapshot()` 写完后列同前缀文件、按时间戳倒序裁到 `keepSnapshots`（默认 7）份。
5. `remove(key)` 返回 `{ok:true}` / `{ok:true,absent:true}` / `{ok:false,error}`；
   `keys()` 排除 `.corrupt-`。
6. `today(at)` 用 `getFullYear/getMonth/getDate`（本地时区），不用 `toISOString()`。
7. `index.js` / `src/index.ts` 透传 `remove/keys/today` 并把 `keepSnapshots/compactEvery`
   传进构造器。

## C 证据

```
$ ./runtime/macos-arm64/node /tmp/t-store.mjs
RELATIVE_REJECTED= true
DIR_MODE= 700 FILE_MODE= 600
BROKEN_READ= {"fallback":true}
QUARANTINED= 1 WARN= true
SNAPSHOTS_KEPT= 1
REMOVE= {"ok":true} {"ok":true,"absent":true}
KEYS_HAS_CORRUPT= false
TODAY_LOCAL= 2026-12-02
AFTER_CULL= 3 ["state.2020-01-05T00-00-00-000Z.json","state.2026-12-02T11-35-05-118Z.json","state.2026-12-02T11-35-05-124Z.json"]
[exit=0]

$ tool/typecheck_plugins.sh
插件类型自检通过
[exit=0]
```

`AFTER_CULL` 之前人为塞了 5 份旧快照 + 1 份真快照，共 7 份，裁剪后正好 3 份，
且留下的是最新的两份加旧快照里字典序最大的那份。

## D 对账

- PASS：F23 相对路径拒绝；F27 目录 0700、文件 0600。
- PASS：F28 坏 JSON 改名 + warn + 回落；8MB 分支已写（未造 8MB 文件实测）。
- PASS：F24 快照裁剪 7 → 3。
- PASS：F26 `remove` 的 ENOENT 语义与 `keys()` 排除隔离文件。
- PASS：F29 本地时区 `today()`（`2026-12-02T23:30` 仍算 12-02）。
- 未验：8MB 超大文件分支（只读侧代码路径已写，未造真文件）。
- 未做：F25 `compactEvery` 的定时整理执行点——配置与字段已透传，
  但没有在写入计数达到阈值时真正压缩；台账保留该项为未做。
- 口径：手册 1347 写 `keepSnapshots 7`，实现默认 7 且可由配置改成 1–30；
  这是配置的既有语义，没有改测试期望。
