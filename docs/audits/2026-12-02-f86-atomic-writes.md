# F86 · 原子写入门禁（§6.3.8 硬规则 6）

日期：2026-12-02 · 台账 `F86`（手册 1744「所有 JSON 写入用『临时文件 + rename』原子替换」）。

## A 判定

F85 结尾记了「规则 6 与规则 7 本轮没查，不能记成已实现也不能记成未实现」。
本轮查规则 6。

规则 6 不是建议，是硬规则，理由很具体：非原子写入的后果是**半截文件**。
进程在 `writeFileSync` 中途被杀（断电、OOM、用户强退），落盘的是一个被截断的 JSON；
下次启动 `JSON.parse` 直接抛错——而这些状态文件里存的是记忆、约定、关系、账本，
抛错就等于「她的过去读不出来了」。

查法不能靠人眼扫。写成门禁 `tool/check_atomic_writes.py`：

- 每处 `writeFileSync(a, ...)` 的第一个实参必须是**局部临时变量**；
- 同一个文件里必须存在 `renameSync(<同一变量>, ...)`；
- 两者缺一 → `FAIL`；有 rename 但变量名看不出是临时文件 → `WARN`。

`appendFileSync` 不在范围内：追加写半截只丢最后一行，不会毁掉整个文件。

## B 动作

1. 新增 `tool/check_atomic_writes.py`。
2. 接入 `.github/workflows/gates.yml` 的 `python gates` 段（该段第 9 个脚本；
   CI 一共 12 个检查点 = `typecheck_plugins.sh` + 9 个 python 脚本 + `check_scope_isolation.mjs` + `check_version.dart`）。
3. 跑出 1 处违规，逐条判定。

## C 证据

```
$ python3 tool/check_atomic_writes.py
FAIL cordis-plugin-ondra-path-layout/lib/index.js:256 writeFileSync(target) 之后没有 renameSync(target, ...)
     ——不是原子替换，中断会留下半截 JSON
FAIL 原子写入门禁：1 处直接写目标路径（共扫 16 个文件 / 16 处写入）
[exit=1]
```

看现场：

```js
prepareFile(filePath) {
    const target = resolvePath(filePath);
    ...
    if (!existsSyncQuiet(target)) {
        writeFileSync(target, '', { mode: ..., flag: 'wx' });
```

**这是误报，判我自己错。** 它写的是**空字符串**、`flag: 'wx'` 排他创建——
空串没有「写一半」的中间态，`wx` 又保证不会覆盖已存在文件，原子性在这里没有意义。
按「已知例外」登记并写明原因，而不是把门禁改成「扫 0 处」或放宽规则。

```
$ python3 tool/check_atomic_writes.py
OK 原子写入：扫 16 个文件 / 16 处写入，全部走「临时文件 + rename」
[exit=0]
```

**反向验证**（每道新门禁必做）：往 `lexicon/lib/state.js` 末尾注入一个真的直接写入：

```js
export function bogusDirectWrite(path, body) {
    writeFileSync(path, body, { encoding: 'utf8' });
}
```

```
FAIL cordis-plugin-ondra-lexicon/lib/state.js 第 165 行（探针注入位置，已还原）writeFileSync(path) 之后没有 renameSync(path, ...)   〔探针注入时行号；探针已还原，当前文件到 163 行为止〕
FAIL 原子写入门禁：1 处直接写目标路径（共扫 16 个文件 / 17 处写入）
[exit=1]

# 还原后
OK 原子写入：扫 16 个文件 / 16 处写入，全部走「临时文件 + rename」
[exit=0]
```

## D 对账

- **判定：规则 6 已实现。** 16 个文件 / 16 处 `writeFileSync`，全部走「临时文件 + rename」，
  外加 1 处空占位文件登记为例外。这是**最理想的一种未完成**：不是缺实现，是缺一个
  把纪律固定下来的检查。补上门禁之后，将来谁直接写目标路径会被 CI 拦下。
- PASS：门禁有反向验证（注入 → `exit=1`；还原 → `exit=0`）。
- PASS：例外登记带原因，且不是靠放宽正则通过的。
- PASS：已接入 CI（`python gates` 段 9 个 python 脚本；最初我按 `grep -c "python3 tool/"` 数成 9 就以为「第 10 道」，
  实际 `typecheck_plugins.sh` 不以 `python3` 开头、没被计入。口径已改正）。
- **未做**：规则 7「单写多读：同一时刻只有一个写者，且只能是记忆底座」**仍未查**。
  这条比规则 6 难：要判断「谁在写」，得先有一份写者清单 + 运行期互斥的证据，
  静态扫描做不到。留作独立一张卡。
- 观察：门禁只认「同一文件内有 `renameSync(<同名变量>)`」。跨函数复用变量名
  （比如 A 函数写 tmp、B 函数 rename）会被误判为 FAIL。当前 16 处都是同函数内配对，
  但这个假设写进门禁了，将来误报时应该改门禁而不是改代码——先记在这里。