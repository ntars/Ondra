# 变更记录

本文件只记**已发布**的变更；未完成项留在 `PROGRESS.md` / `TODO.md`，不在这里预写。

## 3.0.0-alpha+23（当前）

- §0.4 的 14 条机器判据全部 PASS，证据见 `docs/HANDOFF.md`。
- 记忆视图化：Dart 只读 `v_*` 视图，不直读基表；备份导入器保留唯一写侧豁免。
- 装配门禁：`check_inject_dag.py`、`check_dart_table_access.py` 进 `tool/`。
- §6.1.2 尾部：四张表、两个索引、`weight` 写入侧夹逼、提炼进度落盘。

## 更早

2.x 的变更记录未随本仓迁移，保留空档，不补写未经核对的历史。
