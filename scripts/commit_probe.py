#!/usr/bin/env python3
"""commit_probe.py - 量「主机提交（commit）」这笔账，判断长会话 OOM 是不是显存问题。

为什么需要它：`CUDA error: out of memory` 不等于显卡满了。llama.cpp 保存 slot 状态
（prompt cache / 上下文检查点）用的是**钉住的主机页**，吃的是 Windows 提交
（commit = 物理内存 + 页面文件，全机共享）。默认预算就不小：

    --cache-ram 8192 MiB  +  --ctx-checkpoints 32 x ~68 MiB  ~=  10.1 GiB

在「47 GiB 物理 + 20 GiB 页面文件」的机器上，一个 35B-A3B 长上下文子实例私有提交
就能到 ~45 GiB，加上浏览器等进程很容易只剩 2 GiB 余量 ⇒ 预算越线 ⇒ 下一次存/取
slot 状态时在 `ggml_cuda_copy_tensor_n` 里 OOM，子实例以 -1073740791
（0xC0000409，fail-fast abort）退出，Router 不会自动重拉。

它做什么（纯只读，不改任何配置）：
  1. 读机器提交账本（上限 / 已用 / 余量，物理 vs 页面文件分开）；
  2. 列出疑似 llama-server 进程的私有提交（psapi 的 PrivateUsage，不是工作集）；
  3. 按给定的 `--cache-ram` / `--ctx-checkpoints` 算主机侧预算并给判定；
  4. 可选 `--sample` 采样一段时间，抓峰值（复现时用）。

纯 stdlib（Python 3.8+），Windows 专用；非 Windows 上只打印提示后退出 0。

用法：

  # 1) 现在这台机器的账本 + 正在跑的服务
  python commit_probe.py

  # 2) 判某个配置能不能活（不启动任何东西）
  python commit_probe.py --cache-ram 8192 --ctx-checkpoints 32
  python commit_probe.py --cache-ram 1024 --ctx-checkpoints 8

  # 3) 跑长会话的同时抓提交峰值（另开一个窗口）
  python commit_probe.py --sample 120 --interval 0.5

  # 4) 机器可读
  python commit_probe.py --budget --json

退出码：0 = 余量 OK；1 = 预算越线（会 OOM 的那种）；2 = 读不到提交信息。
"""
import argparse
import ctypes
import ctypes.wintypes as wt
import json
import os
import sys
import time

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def say(text):
    try:
        print(text)
    except Exception:
        print(str(text).encode("ascii", "replace").decode("ascii"))


MIB = 1 << 20

# llama.cpp 的默认值（`llama-server --help` 自己会打印）
CACHE_RAM_DEFAULT = 8192
CHECKPOINTS_DEFAULT = 32
# 实测常数：一条 64K 会话的 slot 状态（含 MTP 草稿）≈ 862 MiB ⇒ ≈13.4 MiB / 1K token；
# 一个上下文检查点（min-step 默认 8192，262K ctx q8_0）≈ 67.8 MiB。
MIB_PER_1K_TOK = 13.4
CHECKPOINT_MIB_DEFAULT = 67.8
LONG_SESSION_TOKENS = 65536


# --------------------------------------------------------------- commit ledger
class MEMORYSTATUSEX(ctypes.Structure):
    _fields_ = [("dwLength", wt.DWORD),
                ("dwMemoryLoad", wt.DWORD),
                ("ullTotalPhys", ctypes.c_ulonglong),
                ("ullAvailPhys", ctypes.c_ulonglong),
                ("ullTotalPageFile", ctypes.c_ulonglong),
                ("ullAvailPageFile", ctypes.c_ulonglong),
                ("ullTotalVirtual", ctypes.c_ulonglong),
                ("ullAvailVirtual", ctypes.c_ulonglong),
                ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]


def commit_ledger():
    """{'physMib','pageFileMib','limitMib','usedMib','freeMib'} or None."""
    if os.name != "nt":
        return None
    st = MEMORYSTATUSEX()
    st.dwLength = ctypes.sizeof(st)
    if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st)):
        return None
    limit = st.ullTotalPageFile / MIB
    free = st.ullAvailPageFile / MIB
    phys = st.ullTotalPhys / MIB
    return {"physMib": phys, "pageFileMib": limit - phys,
            "limitMib": limit, "usedMib": limit - free, "freeMib": free}


# ----------------------------------------------------------- process private commit
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000


class PROCESS_MEMORY_COUNTERS_EX(ctypes.Structure):
    _fields_ = [("cb", wt.DWORD),
                ("PageFaultCount", wt.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
                ("PrivateUsage", ctypes.c_size_t)]


def _pids():
    psapi = ctypes.windll.psapi
    arr = (wt.DWORD * 4096)()
    needed = wt.DWORD()
    if not psapi.EnumProcesses(arr, ctypes.sizeof(arr), ctypes.byref(needed)):
        return []
    return list(arr[:needed.value // ctypes.sizeof(wt.DWORD)])


def _name_and_commit(pid):
    """(exe name, private commit MiB) or (None, None) when inaccessible."""
    k32 = ctypes.windll.kernel32
    psapi = ctypes.windll.psapi
    h = k32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not h:
        return None, None
    try:
        buf = ctypes.create_unicode_buffer(1024)
        size = wt.DWORD(ctypes.sizeof(buf))
        name = None
        # QueryFullProcessImageNameW: 只在 Win Vista+ 有，最省权限
        if k32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
            name = os.path.basename(buf.value)
        pmc = PROCESS_MEMORY_COUNTERS_EX()
        pmc.cb = ctypes.sizeof(pmc)
        commit = None
        if psapi.GetProcessMemoryInfo(h, ctypes.byref(pmc), pmc.cb):
            commit = pmc.PrivateUsage / MIB
        return name, commit
    finally:
        k32.CloseHandle(h)


def llama_processes(match="llama-server"):
    """[(pid, name, privateCommitMib)] for processes whose exe name contains `match`."""
    out = []
    for pid in _pids():
        if pid == 0:
            continue
        name, commit = _name_and_commit(pid)
        if name and match.lower() in name.lower():
            out.append({"pid": pid, "name": name,
                        "privateMib": None if commit is None else round(commit)})
    return out


# ------------------------------------------------------------------- host budget
def host_budget(cache_ram, checkpoints, checkpoint_mib, session_tokens,
                mib_per_1k=MIB_PER_1K_TOK):
    cache = cache_ram * 1.0
    ckpt_total = checkpoints * checkpoint_mib
    session = session_tokens / 1024.0 * mib_per_1k
    return {"cacheRamMib": cache, "checkpoints": checkpoints,
            "checkpointMib": checkpoint_mib, "checkpointTotalMib": ckpt_total,
            "sessionTokens": session_tokens, "sessionStateMib": session,
            "budgetMib": cache + ckpt_total}


def verdict(budget_mib, free_mib, safe_mib, reserve_mib):
    """(ok, reason). 预算本身 <= safe 且 预算 + reserve <= 当前余量。"""
    if budget_mib > safe_mib:
        return False, ("预算 {:.2f} GiB 已超过判据线 {:.2f} GiB"
                       .format(budget_mib / 1024.0, safe_mib / 1024.0))
    if free_mib is not None and budget_mib + reserve_mib > free_mib:
        return False, ("预算 {:.2f} GiB + 预留 {:.2f} GiB 超过当前余量 {:.2f} GiB"
                       .format(budget_mib / 1024.0, reserve_mib / 1024.0,
                               free_mib / 1024.0))
    return True, ("预算 {:.2f} GiB ≤ 判据线 {:.2f} GiB，且预算+预留 {:.2f} GiB ≤ 余量 {}"
                  .format(budget_mib / 1024.0, safe_mib / 1024.0,
                          (budget_mib + reserve_mib) / 1024.0,
                          "?" if free_mib is None
                          else "{:.2f} GiB".format(free_mib / 1024.0)))


def main(argv=None):
    ap = argparse.ArgumentParser(
        description="量主机提交（commit）账本，判断长会话 OOM 是不是显存问题",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__.split("它做什么", 1)[-1])
    ap.add_argument("--cache-ram", type=int, default=None, metavar="MIB",
                    help="--cache-ram 的值（默认 %d，llama.cpp 默认）"
                         % CACHE_RAM_DEFAULT)
    ap.add_argument("--ctx-checkpoints", type=int, default=None, metavar="N",
                    help="--ctx-checkpoints（别名 --swa-checkpoints）的值"
                         "（默认 %d）" % CHECKPOINTS_DEFAULT)
    ap.add_argument("--checkpoint-mib", type=float, default=CHECKPOINT_MIB_DEFAULT,
                    metavar="MIB", help="单个检查点的大小（默认 %.1f，262K q8_0 实测；"
                                        "小 ctx 会更小）" % CHECKPOINT_MIB_DEFAULT)
    ap.add_argument("--session-tokens", type=int, default=LONG_SESSION_TOKENS,
                    metavar="N", help="按多大的会话估状态（默认 %d）"
                                      % LONG_SESSION_TOKENS)
    ap.add_argument("--mib-per-1k", type=float, default=MIB_PER_1K_TOK,
                    metavar="MIB", help="每 1K token 的状态大小（默认 %.1f）"
                                        % MIB_PER_1K_TOK)
    ap.add_argument("--safe-mib", type=int, default=2560, metavar="MIB",
                    help="预算判据线（默认 2560 = 2.5 GiB）")
    ap.add_argument("--reserve-mib", type=int, default=1536, metavar="MIB",
                    help="预算之外还要留的提交余量（默认 1536）")
    ap.add_argument("--budget", action="store_true",
                    help="只算预算与判定（不列进程）")
    ap.add_argument("--process-match", default="llama-server", metavar="NAME",
                    help="进程名匹配（默认 llama-server）")
    ap.add_argument("--sample", type=float, default=0.0, metavar="SECONDS",
                    help="采样这么多秒，记录提交/进程私有提交的峰值（0 = 不采样）")
    ap.add_argument("--interval", type=float, default=0.5, metavar="SECONDS",
                    help="采样间隔（默认 0.5）")
    ap.add_argument("--json", action="store_true", help="机器可读输出")
    args = ap.parse_args(argv)

    ledger = commit_ledger()
    cache = CACHE_RAM_DEFAULT if args.cache_ram is None else args.cache_ram
    ckpt = (CHECKPOINTS_DEFAULT if args.ctx_checkpoints is None
            else args.ctx_checkpoints)
    budget = host_budget(cache, ckpt, args.checkpoint_mib,
                         args.session_tokens, args.mib_per_1k)
    procs = [] if args.budget else llama_processes(args.process_match)
    ok, reason = (None, "无提交数据") if ledger is None else verdict(
        budget["budgetMib"], ledger["freeMib"], args.safe_mib, args.reserve_mib)

    peak = None
    if args.sample and args.sample > 0:
        peak = {"usedMib": 0.0, "freeMib": float("inf"), "procMib": 0.0}
        t_end = time.time() + args.sample
        while time.time() < t_end:
            lg = commit_ledger()
            if lg:
                peak["usedMib"] = max(peak["usedMib"], lg["usedMib"])
                peak["freeMib"] = min(peak["freeMib"], lg["freeMib"])
            for p in llama_processes(args.process_match):
                if p["privateMib"]:
                    peak["procMib"] = max(peak["procMib"], p["privateMib"])
            time.sleep(max(0.1, args.interval))
        if peak["freeMib"] == float("inf"):
            peak["freeMib"] = None
        peak = {k: (None if v is None else round(v)) for k, v in peak.items()}

    if args.json:
        say(json.dumps({"ok": ok, "reason": reason, "commit": None if not ledger else
                        {k: round(v) for k, v in ledger.items()},
                        "budget": {k: round(v, 1) if isinstance(v, float) else v
                                   for k, v in budget.items()},
                        "processes": procs, "peak": peak,
                        "criteria": {"safeMib": args.safe_mib,
                                     "reserveMib": args.reserve_mib}},
                       ensure_ascii=False))
        return 0 if ok is not False else 1

    if ledger is None:
        say("[!] 读不到提交信息（非 Windows 或 GlobalMemoryStatusEx 失败）。")
        say("    只看预算：cache-ram %d + %d 检查点 x %.1f = %.2f GiB"
            % (cache, ckpt, args.checkpoint_mib, budget["budgetMib"] / 1024.0))
        return 2

    say("=" * 74)
    say("  主机提交（commit）账本   —— 这是长会话 OOM 的红线，不是显存")
    say("=" * 74)
    say("  物理内存   : %9.0f MiB" % ledger["physMib"])
    say("  页面文件   : %9.0f MiB   （提交上限 - 物理内存）" % ledger["pageFileMib"])
    say("  提交上限   : %9.0f MiB" % ledger["limitMib"])
    say("  已提交     : %9.0f MiB" % ledger["usedMib"])
    say("  余量       : %9.0f MiB   (%.2f GiB)"
        % (ledger["freeMib"], ledger["freeMib"] / 1024.0))
    if args.sample:
        say("  采样峰值   : 已用 %s MiB / 最低余量 %s MiB"
            % (peak["usedMib"], peak["freeMib"]))

    if procs:
        say("-" * 74)
        say("  %-8s %-28s %s" % ("PID", "进程", "私有提交 MiB"))
        for p in procs:
            say("  %-8d %-28s %s" % (p["pid"], p["name"][:28],
                                     p["privateMib"] if p["privateMib"] else "?"))
        total = sum(p["privateMib"] or 0 for p in procs)
        say("  合计私有提交 {:,.0f} MiB ({:.2f} GiB)".format(total, total / 1024.0))

    say("-" * 74)
    say("  主机侧状态预算（llama.cpp 会在这两个上限内保留已保存的 slot 状态）")
    say("    --cache-ram        %6.0f MiB" % budget["cacheRamMib"])
    say("    --ctx-checkpoints  %6d x %.1f = %.1f MiB"
        % (ckpt, args.checkpoint_mib, budget["checkpointTotalMib"]))
    say("    合计               %6.0f MiB (%.2f GiB)"
        % (budget["budgetMib"], budget["budgetMib"] / 1024.0))
    say("    参考：一条 %dK 会话的状态 ≈ %.0f MiB"
        % (args.session_tokens // 1024, budget["sessionStateMib"]))
    say("-" * 74)
    say("  判定：{}   {}".format("OK" if ok else "!! 越线", reason))
    if not ok:
        say("  建议：--cache-ram 1024 + --ctx-checkpoints 8 ≈ 1.55 GiB；")
        say("        或加页面文件（提高提交上限）。实测这两项对速度几乎无影响，")
        say("        但 cache-ram 0 会丢前缀缓存（同前缀要整段重算）。")
    say("  失败特征：ggml_cuda_copy_tensor_n + cudaStreamSynchronize + ")
    say("            CUDA error: out of memory，子实例退出码 -1073740791。")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
