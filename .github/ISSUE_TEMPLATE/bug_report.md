# 报障模板

请按下面四项填写，缺项会让定位时间显著变长。

## 1. 版本号
`pubspec.yaml` 的 `version:` 原文：

## 2. 复现步骤
1. 
2. 

## 3. 期望 / 实际（两边都逐字写，不要只写“坏了”）
期望：
实际：

## 4. 证据
- 日志：`~/.ondra/logs/` 下对应文件与行号：
- 门禁命令 + 退出码 + 关键行：
- 若与记忆库有关，附 `sqlite3 ~/.ondra/user/ondra.db "select count(*) from memory_fact;"` 的输出（不要附整库）：
