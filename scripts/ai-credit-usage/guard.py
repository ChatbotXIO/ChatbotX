#!/usr/bin/env python3
"""Run one process tree with a RAM reserve, RSS ceiling and wall-clock timeout.
Only the process group created here is terminated. Never kills user processes.
Usage: python3 guard.py --rss-mb 8192 --reserve-mb 4096 --timeout 1800 -- COMMAND...
"""
import argparse
import os
from pathlib import Path
import signal
import subprocess
import sys
import time

parser = argparse.ArgumentParser()
parser.add_argument('--rss-mb', type=int, default=8192)
parser.add_argument('--reserve-mb', type=int, default=4096)
parser.add_argument('--timeout', type=int, default=1800)
parser.add_argument('command', nargs=argparse.REMAINDER)
args = parser.parse_args()
command = args.command[1:] if args.command[:1] == ['--'] else args.command
if not command:
    parser.error('a command is required')

def available_mb():
    for line in Path('/proc/meminfo').read_text().splitlines():
        if line.startswith('MemAvailable:'):
            return int(line.split()[1]) // 1024
    return 0

if available_mb() < args.reserve_mb + 1024:
    sys.exit('Not enough available RAM to start safely')
child = subprocess.Popen(command, start_new_session=True)
# Turbo/Lefthook start fresh process groups. Track ancestry as well as the
# original group, retaining start times so a reused PID is never signalled.
known = {}

def process_tree():
    rows = {}
    for entry in Path('/proc').iterdir():
        if not entry.name.isdigit():
            continue
        try:
            stat = (entry / 'stat').read_text().rsplit(')', 1)[1].split()
            rows[int(entry.name)] = (
                int(stat[1]), int(stat[2]), int(stat[19]),
                int(stat[21]) * os.sysconf('SC_PAGE_SIZE') // 1048576,
                stat[0],
            )
        except (OSError, ValueError, IndexError):
            pass
    owned = {pid for pid, row in rows.items()
             if known.get(pid) == row[2]}
    owned.update(pid for pid, row in rows.items()
                 if pid == child.pid or row[1] == child.pid)
    while True:
        descendants = {pid for pid, row in rows.items() if row[0] in owned}
        expanded = owned | descendants
        if expanded == owned:
            break
        owned = expanded
    for pid in owned:
        known[pid] = rows[pid][2]
    return {pid: rows[pid] for pid in owned if rows[pid][4] != 'Z'}

def signal_tree(signum):
    for pid in process_tree():
        try:
            # Recheck identity immediately before signalling.
            stat = Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()
            if int(stat[19]) == known[pid]:
                os.kill(pid, signum)
        except (ProcessLookupError, FileNotFoundError):
            pass

def forward_signal(signum, _frame):
    signal_tree(signum)

signal.signal(signal.SIGTERM, forward_signal)
signal.signal(signal.SIGINT, forward_signal)
started = time.monotonic()
peak = 0
reason = None
try:
    while child.poll() is None:
        rss = sum(row[3] for row in process_tree().values())
        peak = max(peak, rss)
        if rss > args.rss_mb:
            reason = f'process tree exceeded {args.rss_mb} MiB RSS'
        elif available_mb() < args.reserve_mb:
            reason = f'system RAM reserve fell below {args.reserve_mb} MiB'
        elif time.monotonic() - started > args.timeout:
            reason = 'timeout'
        if reason:
            signal_tree(signal.SIGTERM)
            break
        time.sleep(0.2)
    try:
        code = child.wait(timeout=10)
    except subprocess.TimeoutExpired:
        signal_tree(signal.SIGKILL)
        code = child.wait()
finally:
    # A parent can exit before its detached descendants. Clean them up too.
    signal_tree(signal.SIGTERM)
    deadline = time.monotonic() + 2
    while process_tree() and time.monotonic() < deadline:
        time.sleep(0.1)
    signal_tree(signal.SIGKILL)
print(f'RAM guard: peak={peak} MiB, elapsed={time.monotonic()-started:.1f}s, exit={code}, reason={reason or "completed"}', flush=True)
sys.exit(124 if reason else (code if code >= 0 else 128 - code))
