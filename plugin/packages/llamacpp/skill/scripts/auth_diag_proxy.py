#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""auth_diag_proxy.py - find out WHO is failing auth against llama-server.

The problem
-----------
llama-server logs exactly one line for a rejected key:

    W srv    operator(): unauthorized: Invalid API Key

No IP, no User-Agent, no path, no port - and raising `-lv` does not help: the
string above is all it ever prints (verified at -lv 5). So "some program keeps
getting 401" is genuinely unanswerable from the server log alone.

What this does
--------------
It is a small stdlib reverse proxy. Point it at the Router and let clients talk
to IT instead; every request is logged with the facts the server omits, and 401s
get a loud, self-contained block:

    2026-12-05 10:41:02  401  CLIENT 192.168.10.23 (EXTERNAL, host=workstation-3)
                              POST /v1/chat/completions
                              model = Q9 Qwen3.6-35B-A3B-262K-MoE-IMG-MTP
                              ua    = "OpenAI/Python 1.40.0"
                              key   = sk-****...****  (given, 20 bytes)  != active key
                              -> this client holds a key that is no longer valid

`--scan` answers the same question retroactively for a log you already have
(it can give you the timestamps, which is often enough to recognise the client).

Usage
-----
  # 1) one-shot: who is talking to the running Router right now?
  python auth_diag_proxy.py --root <llama-cpp-dir> --scan logs/router-8082.log

  # 2) live: run the proxy, point suspicious clients at it (or all clients)
  python auth_diag_proxy.py --root <llama-cpp-dir> --port 8092
  #    then use http://127.0.0.1:8092/v1 instead of 8082/v1

Portability
-----------
No host path is baked in; every deployment path can be overridden:

    root      --root      > env LLAMA_ROOT      > parent of this script when it
                                                 sits in a "launcher" dir > CWD
    key file  --key-file  > env LLAMA_KEY_FILE  > <root>/launcher/api-key.txt
                                                 > <root>/api-key.txt
    log file  --log-file  > env LLAMA_LOG_FILE  > <root>/logs/auth-diag.log
    key value env LLAMA_API_KEY > key file

Exit codes: 0 = ok, 2 = bad arguments / upstream unreachable.
"""
import argparse
import datetime
import http.client
import ipaddress
import json
import os
import re
import socket
import sys
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def _default_root():
    env = os.environ.get("LLAMA_ROOT")
    if env:
        return Path(env).expanduser()
    here = Path(__file__).resolve().parent
    if here.name.lower() == "launcher":       # deployment layout <root>\launcher\this.py
        return here.parent
    return Path.cwd()


def default_key_file(root):
    env = os.environ.get("LLAMA_KEY_FILE")
    if env:
        return Path(env).expanduser()
    for cand in (root / "launcher" / "api-key.txt", root / "api-key.txt"):
        if cand.exists():
            return cand
    return root / "launcher" / "api-key.txt"


ROOT_DIR = _default_root()
KEY_FILE = None
HOP_BY_HOP = {"connection", "keep-alive", "proxy-authenticate",
              "proxy-authorization", "te", "trailers", "transfer-encoding",
              "upgrade", "content-length"}
# 私有 / 链路本地网段。纯字符串前缀比对会漏掉 172.16/12 和 IPv6 ULA，
# 把本机或局域网的 401 来源标成「外网」，排查方向直接跑偏。
PRIVATE_NETS = tuple(ipaddress.ip_network(n) for n in (
    "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
    "169.254.0.0/16", "fc00::/7", "fe80::/10"))
LOCAL_PREFIXES = ("127.", "::1", "10.", "192.168.", "169.254.")   # 地址解析失败时的兜底
LOOPBACK = {"127.0.0.1", "::1", "localhost", "0:0:0:0:0:0:0:1"}

_lock = threading.Lock()
_stats = {}
_log_path = None


def now():
    return datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def emit(line, path=None):
    with _lock:
        print(line, flush=True)
        if path:
            try:
                with open(path, "a", encoding="utf-8") as f:
                    f.write(line + "\n")
            except OSError:
                pass


def own_addresses():
    """Every IP this machine answers on - used to tell 本机 from 局域网 from 外网."""
    out = set(LOOPBACK)
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None):
            out.add(info[4][0])
    except OSError:
        pass
    return out


OWN_IPS = own_addresses()


def parse_ip(ip):
    """Parsed address, IPv4-mapped IPv6 folded to IPv4; None when unparsable."""
    try:
        a = ipaddress.ip_address(ip.strip("[]").split("%")[0])
    except ValueError:
        return None
    if isinstance(a, ipaddress.IPv6Address) and a.ipv4_mapped is not None:
        return a.ipv4_mapped
    return a


def classify(ip):
    if ip in LOOPBACK or ip.startswith("127."):
        return "本机"
    if ip in OWN_IPS:
        return "本机(网卡IP)"
    a = parse_ip(ip)
    if a is None:
        return "局域网" if ip.startswith(LOCAL_PREFIXES) else "外网"
    if a.is_loopback:
        return "本机"
    if any(n.version == a.version and a in n for n in PRIVATE_NETS):
        return "局域网"
    return "外网"


def hostname_of(ip):
    if ip in LOOPBACK:
        return "localhost"
    try:
        return socket.gethostbyaddr(ip)[0]
    except OSError:
        return ""


def mask(key):
    if not key:
        return "(missing)"
    if len(key) <= 10:
        return key[:2] + "*" * (len(key) - 2)
    return "{}...{}({}B)".format(key[:7], key[-4:], len(key))


def key_source():
    if os.environ.get("LLAMA_API_KEY"):
        return "env LLAMA_API_KEY"
    if KEY_FILE is not None:
        return str(KEY_FILE)
    return "(not configured)"


def active_key():
    env = os.environ.get("LLAMA_API_KEY")
    if env:
        return env.strip()
    if KEY_FILE is not None and KEY_FILE.exists():
        try:
            return KEY_FILE.read_text(encoding="utf-8", errors="replace").strip()
        except OSError:
            return ""
    return ""


def client_key(headers):
    raw = headers.get("Authorization") or ""
    if raw.lower().startswith("bearer "):
        return raw[7:].strip()
    return raw.strip() if raw else ""


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "auth-diag-proxy"
    sys_version = ""

    # -------------------------------------------------------------- plumbing
    def log_message(self, fmt, *args):          # silence the default stderr spam
        return

    def _read_body(self):
        n = self.headers.get("Content-Length")
        if n:
            try:
                return self.rfile.read(int(n))
            except (ValueError, OSError):
                return b""
        return b""

    def _forward(self, body):
        conn = http.client.HTTPConnection(self.server.upstream_host,
                                          self.server.upstream_port, timeout=900)
        headers = {k: v for k, v in self.headers.items()
                   if k.lower() not in HOP_BY_HOP}
        headers["Host"] = "{}:{}".format(self.server.upstream_host,
                                         self.server.upstream_port)
        conn.request(self.command, self.path, body=body, headers=headers)
        return conn, conn.getresponse()

    def _relay(self, resp):
        self.send_response_only(resp.status, resp.reason)
        for k, v in resp.getheaders():
            if k.lower() not in HOP_BY_HOP:
                self.send_header(k, v)
        length = resp.getheader("Content-Length")
        chunked = "chunked" in (resp.getheader("Transfer-Encoding") or "").lower()
        if length is not None:
            self.send_header("Content-Length", length)
            self.end_headers()
            remaining = int(length)
            while remaining > 0:
                buf = resp.read(min(65536, remaining))
                if not buf:
                    break
                self.wfile.write(buf)
                self.wfile.flush()
                remaining -= len(buf)
            return
        # No length: stream it. Chunked framing keeps HTTP/1.1 clients happy and
        # is what makes SSE (stream=true) work through the proxy.
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        while True:
            buf = resp.read(8192)
            if not buf:
                break
            self.wfile.write(b"%x\r\n" % len(buf) + buf + b"\r\n")
            self.wfile.flush()
        self.wfile.write(b"0\r\n\r\n")
        self.wfile.flush()
        _ = chunked

    # ---------------------------------------------------------------- handle
    def _handle(self):
        ip = self.client_address[0]
        body = self._read_body()
        model = ""
        stream = False
        if body and "json" in (self.headers.get("Content-Type") or "").lower():
            try:
                payload = json.loads(body.decode("utf-8", "replace"))
                model = str(payload.get("model") or "")
                stream = bool(payload.get("stream"))
            except Exception:
                pass
        ua = self.headers.get("User-Agent") or ""
        given = client_key(self.headers)
        active = active_key()

        try:
            conn, resp = self._forward(body)
        except OSError as exc:
            emit("[{}] {} {} -> UPSTREAM FAILED: {}".format(
                now(), self.command, self.path, exc), _log_path)
            msg = b"upstream unreachable"
            self.send_response_only(502, "Bad Gateway")
            self.send_header("Content-Length", str(len(msg)))
            self.end_headers()
            self.wfile.write(msg)
            return
        try:
            status = resp.status
            self._relay(resp)
        except (BrokenPipeError, ConnectionResetError):
            status = -1                          # client hung up mid-stream
        finally:
            conn.close()

        tag = "OK " if status == 200 else str(status)
        base = ("[{}] {:>3} {} {:<6} {:<28} model={} ua={!r}".format(
            now(), tag, classify(ip), self.command, self.path[:28],
            model[:40] or "-", ua[:48]))
        emit(base, _log_path)

        with _lock:
            row = _stats.setdefault(ip, {"ok": 0, "401": 0, "other": 0})
            if status == 401:
                row["401"] += 1
            elif status == 200:
                row["ok"] += 1
            else:
                row["other"] += 1

        if status == 401:
            self._alert(ip, model, ua, given, active)

    def _alert(self, ip, model, ua, given, active):
        """The block that actually answers 'which program is this?'."""
        lines = []
        lines.append("")
        lines.append("  " + "!" * 68)
        lines.append("  [!] 401 鉴权失败  ——  下面是这个请求的全部线索")
        lines.append("      来源      : {}  [{}]{}".format(
            ip, classify(ip),
            "  host=" + hostname_of(ip) if hostname_of(ip) else ""))
        lines.append("      时间      : {}".format(now()))
        lines.append("      路径      : {}".format(self.path))
        if model:
            lines.append("      请求模型  : {}".format(model))
        lines.append("      客户端标识: {!r}".format(ua or "(空, 不是标准 SDK)"))
        if not given:
            lines.append("      携带的 key: 无  —— 这个程序根本没带 Authorization 头")
            lines.append("      ⇒ 多半是没配置 key 的脚本/面板，或走错了端口")
        elif active and given == active:
            lines.append("      携带的 key: {}  == 当前有效 key".format(mask(given)))
            lines.append("      ⇒ key 是对的却 401：那个子实例是换 key 之前启动的，"
                         "重启 Router 即可")
        else:
            lines.append("      携带的 key: {}  != 当前有效 key ({})".format(
                mask(given), mask(active) if active else "未配置"))
            lines.append("      ⇒ 这个客户端拿着旧 key / 别人的 key / 打错的 key")
        lines.append("  " + "!" * 68)
        emit("\n".join(lines), _log_path)

    do_GET = _handle
    do_POST = _handle
    do_PUT = _handle
    do_DELETE = _handle
    do_HEAD = _handle
    do_OPTIONS = _handle
    do_PATCH = _handle


# --------------------------------------------------------------------- scan
UNAUTH_RE = re.compile(r"unauthorized|Invalid API Key", re.I)
TS_RE = re.compile(r"^\s*\[\s*\d+\]\s*")


def cmd_scan(path, want_json):
    p = Path(path)
    if not p.is_absolute():
        p = ROOT_DIR / path
    if not p.exists():
        print("  [X] 找不到日志：{}".format(p))
        return 2
    events = []
    with p.open("r", encoding="utf-8", errors="replace") as f:
        for i, line in enumerate(f, 1):
            if UNAUTH_RE.search(line):
                events.append({"line": i, "text": line.rstrip("\n")})
    if want_json:
        print(json.dumps({"file": str(p), "count": len(events),
                          "events": events}, ensure_ascii=False))
        return 0
    print()
    print("=== {} ===".format(p))
    if not events:
        print("  没有 unauthorized 记录。")
        print("  （llama-server 只记这一行、不带 IP/UA——想抓到是谁，"
              "用 auth_diag_proxy.py 起代理，见 --help）")
        return 0
    print("  共 {} 次鉴权失败。llama-server 的原文只有时间戳，没有来源信息：".format(
        len(events)))
    print()
    for e in events[:60]:
        print("  L{:<7} {}".format(e["line"], TS_RE.sub("", e["text"])[:110]))
    if len(events) > 60:
        print("  ... 还有 {} 条".format(len(events) - 60))
    print()
    print("  怎么用这份时间线：把时间点和你当时开着的东西对一下——")
    print("  VS Code / DSH 面板 / 浏览器书签 / 后台脚本 / 另一台机器。")
    print("  要直接拿到 IP 和程序标识：")
    print("      python auth_diag_proxy.py --root <llama-cpp-dir> --port 8092")
    print("  然后让客户端连 8092（转发到 8082），再看 <root>/logs/auth-diag.log。")
    return 0


# ---------------------------------------------------------------------- main
def summary():
    if not _stats:
        return
    print()
    print("=== 按来源汇总（本次运行）===")
    print("  {:<18} {:<12} {:>6} {:>6} {:>6}".format("IP", "归属", "OK", "401", "其它"))
    for ip, row in sorted(_stats.items(), key=lambda kv: -(kv[1]["401"])):
        print("  {:<18} {:<12} {:>6} {:>6} {:>6}".format(
            ip, classify(ip), row["ok"], row["401"], row["other"]))
    bad = [ip for ip, r in _stats.items() if r["401"]]
    if bad:
        print()
        print("  鉴权失败来源：{}".format(", ".join(
            "{} [{}]".format(ip, classify(ip)) for ip in bad)))
        print("  ⇒ 先在那些机器/程序里改 key；改不了就关掉它，别让它一直 401。")


def port_in_use(host, port):
    """Windows lets two sockets bind the same port when SO_REUSEADDR is set, and
    the second one just never receives anything - a silent, very confusing
    failure. Probe with a real connection first."""
    probe_host = "127.0.0.1" if host in ("0.0.0.0", "::") else host
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(1.0)
        return s.connect_ex((probe_host, port)) == 0


def main(argv=None):
    ap = argparse.ArgumentParser(
        description="定位 llama.cpp 的 401 鉴权失败来自哪个 IP / 哪个程序",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__.split("Usage", 1)[-1])
    ap.add_argument("--root", default="",
                    help="部署根目录（默认 env LLAMA_ROOT；脚本位于 launcher/ 下时"
                         "取其上级；否则当前目录）。相对 --scan 路径也以它为基准")
    ap.add_argument("--key-file", default="",
                    help="当前有效 key 所在文件（默认 env LLAMA_KEY_FILE；"
                         "否则依次找 <root>/launcher/api-key.txt、<root>/api-key.txt）")
    ap.add_argument("--scan", metavar="LOG", default="",
                    help="只分析已有日志里的 unauthorized 记录（不启动代理）")
    ap.add_argument("--port", type=int, default=8092,
                    help="代理监听端口（默认 8092）")
    ap.add_argument("--host", default="0.0.0.0",
                    help="监听地址（默认 0.0.0.0，局域网/外网都能连进来才看得出来源）")
    ap.add_argument("--upstream", default="http://127.0.0.1:8082",
                    help="后端地址（默认 http://127.0.0.1:8082）")
    ap.add_argument("--log-file", default="",
                    help="同时写日志文件（默认 env LLAMA_LOG_FILE；"
                         "否则 <root>/logs/auth-diag.log）")
    ap.add_argument("--json", action="store_true", help="--scan 输出 JSON")
    args = ap.parse_args(argv)

    global ROOT_DIR, KEY_FILE, _log_path
    if args.root:
        ROOT_DIR = Path(args.root).expanduser().resolve()
    KEY_FILE = (Path(args.key_file).expanduser() if args.key_file
                else default_key_file(ROOT_DIR))

    if args.scan:
        return cmd_scan(args.scan, args.json)

    u = urllib.parse.urlsplit(args.upstream)
    if not u.hostname:
        print("  [X] --upstream 需要 http://host:port 形式")
        return 2
    _log_path = (args.log_file or os.environ.get("LLAMA_LOG_FILE")
                 or str(ROOT_DIR / "logs" / "auth-diag.log"))
    Path(_log_path).parent.mkdir(parents=True, exist_ok=True)

    if port_in_use(args.host, args.port):
        print("  [X] 端口 {} 已经在监听（可能是上次没退干净的代理）。".format(args.port))
        print("      先结束它再启动： Get-NetTCPConnection -State Listen -LocalPort {}".format(
            args.port))
        return 2

    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    srv.daemon_threads = True
    srv.upstream_host = u.hostname
    srv.upstream_port = u.port or 80

    key = active_key()
    print()
    print("=== 鉴权诊断代理 ===")
    print("  监听      : http://{}:{}/".format(args.host, args.port))
    print("  转发到    : http://{}:{}".format(srv.upstream_host, srv.upstream_port))
    print("  日志      : {}".format(_log_path))
    print("  当前 key  : {}  ({})".format(mask(key), key_source()))
    print()
    print("  把怀疑的客户端指向 {} 而不是 {}，则每次请求都会记下来源。".format(
        args.port, srv.upstream_port))
    print("  Ctrl+C 停止；停止时会打印按来源的汇总。")
    print()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.shutdown()
        summary()
    return 0


if __name__ == "__main__":
    sys.exit(main())
