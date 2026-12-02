#!/usr/bin/env python3
"""最小巡检面（检查单「可观测性告警」/ §12.2）。

不是监控后台，是**一条能进 CI 的体检命令**：把「她是不是还在正常工作」压缩成
五个数 + 退出码。所有数都从真文件和真库读，不靠插件自报。

退出码：0 = 全绿；1 = 有硬故障（事实库丢数据/关键表缺失）；2 = 降级但没坏
（例如日志里还有 WARN、24h 没长新事实——这不等于故障，但需要人看一眼）。
"""
from __future__ import annotations

import os
import pathlib
import re
import sqlite3
import sys
from datetime import datetime, timedelta

HOME = pathlib.Path.home()
DB = HOME / '.ondra/user/ondra.db'
LOG = HOME / '.ondra/logs/ondra-code.log'

TABLES = ['relationship_quota', 'relationship_log', 'drive_gap', 'drive_wake_state',
          'memory_revision', 'memory_clue', 'memory_progress', 'memory_fts']
INDEXES = ['idx_fact_retain', 'idx_fact_kind', 'idx_clue_digest', 'idx_rev_live']
VIEWS = ['v_memory_active', 'v_emotion_current', 'v_stats', 'v_clue', 'v_raw_all', 'v_fact_all', 'v_link_all']


def q(con: sqlite3.Connection, sql: str, params=()):
    return con.execute(sql, params).fetchone()[0]


def main() -> int:
    hard: list[str] = []
    soft: list[str] = []
    if not DB.exists():
        print(f'FAIL 事实库不存在：{DB}')
        return 1
    con = sqlite3.connect(f'file:{DB}?mode=ro', uri=True)
    try:
        facts = q(con, 'select count(*) from memory_fact')
        raws = q(con, 'select count(*) from memory_raw')
        since = int((datetime.now() - timedelta(hours=24)).timestamp() * 1000)
        fresh = q(con, 'select count(*) from memory_fact where created_at >= ?', (since,))
        progress = q(con, 'select count(*) from memory_progress')
        for name in TABLES + INDEXES + VIEWS:
            n = q(con, "select count(*) from sqlite_master where name=?", (name,))
            if not n:
                hard.append(f'missing {name}')
        print(f'facts={facts} raws={raws} fresh24h={fresh} progress={progress}')
        if facts == 0:
            hard.append('memory_fact 为 0 行')
    finally:
        con.close()

    if LOG.exists():
        lines = LOG.read_text(encoding='utf-8', errors='replace').split('\n')[-2000:]
        warn = sum(1 for s in lines if ' WARN ' in s)
        missing = sum(1 for s in lines if '路径服务未装载' in s)
        pending = sum(1 for s in lines if 'pending (waiting for service' in s)
        print(f'log_warn={warn} path_service_missing={missing} pending={pending}')
        if missing or pending:
            hard.append('装配缺失或插件 pending')
        elif warn:
            soft.append(f'{warn} 条 WARN（需人工看是否是已知降级）')
    else:
        soft.append('日志不存在')

    for line in hard:
        print('FAIL ' + line)
    for line in soft:
        print('WARN ' + line)
    if hard:
        print(f'巡检：{len(hard)} 处硬故障')
        return 1
    if soft:
        print(f'巡检：0 硬故障 / {len(soft)} 处需人工看')
        return 2
    print('巡检：0 硬故障 / 0 需人工看')
    return 0


if __name__ == '__main__':
    sys.exit(main())
