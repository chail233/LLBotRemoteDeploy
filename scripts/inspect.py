"""Read-only LLBot CLI inventory. Input and output are JSON over SSH."""
import http.client
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

PACKAGES = {"llonebot-dist", "@luckylillia-dev/luckylillia"}
ENTRIES = {"llbot.js", "llbot-manager.js", "llbot-core.js"}
DEFAULTS = ["/opt/llbot", "/opt/LuckyLillia", "/usr/local/llbot",
            "~/llbot", "~/LuckyLillia", "~/LLBot"]


def regular(path):
    # Path.is_file() suppresses permission errors on Python 3.14.
    try:
        return stat.S_ISREG(path.stat().st_mode)
    except (FileNotFoundError, NotADirectoryError):
        return False


def read_json(path):
    if not regular(path):
        return {}
    with path.open("rb") as f:
        value = json.loads(f.read(262144))
    return value if isinstance(value, dict) else {}


def root_of(path):
    path = Path(path).expanduser().resolve()
    if path.name == "LuckyLillia.sh":
        return path.parent
    if path.parts[-2:] == ("bin", "llbot"):
        return path.parent.parent
    return path


def processes(warnings):
    found = {}
    # Filter locally. Never send command lines or process environments back.
    for proc in Path("/proc").glob("[0-9]*"):
        try:
            if (proc / "comm").read_bytes().strip() not in (b"node", b"nodejs"):
                continue
            with (proc / "cmdline").open("rb") as f:
                args = os.fsdecode(f.read(8192)).split("\0")
            entry = next((Path(a) for a in args[1:] if Path(a).name in ENTRIES), None)
            if not entry:
                continue
            core = ((proc / "cwd") / entry).resolve(strict=True).parent
            if core.parts[-2:] != ("bin", "llbot"):
                continue
            info = found.setdefault(root_of(core), {"pid": int(proc.name)})
            if entry.name == "llbot-manager.js":
                info["pid"] = int(proc.name)
            for index, arg in enumerate(args):
                if arg.startswith("--webui-port="):
                    info["port"] = arg.partition("=")[2]
                elif arg == "--webui-port" and index + 1 < len(args):
                    info["port"] = args[index + 1]
        except PermissionError:
            warnings.add("部分进程不可读")
        except (OSError, RuntimeError):
            continue
    return found


def services(warnings):
    found = {}
    for scope in ("system", "user"):
        try:
            result = subprocess.run(
                ["systemctl", "--" + scope, "show", "--no-pager",
                 "--property=Id,LoadState,ActiveState,UnitFileState,WorkingDirectory,ExecStart",
                 "llbot.service", "*llbot*.service", "*lucky[lL]illia*.service", "*LuckyLillia*.service"],
                capture_output=True, text=True, timeout=2, env=dict(os.environ, LC_ALL="C"))
        except (OSError, subprocess.TimeoutExpired):
            warnings.add("systemd 服务查询不可用")
            continue
        if not result.stdout.strip():
            warnings.add("系统服务状态不可用" if scope == "system" else "用户服务状态不可用")
        for block in result.stdout.strip().split("\n\n"):
            props = dict(line.split("=", 1) for line in block.splitlines() if "=" in line)
            if props.get("LoadState") != "loaded":
                continue
            path = props.get("WorkingDirectory", "")
            launcher = re.search(r"(?:path=|argv\[\]=| )(/[^ ;]*/LuckyLillia\.sh)(?: |;|$)",
                                 props.get("ExecStart", ""))
            if launcher:
                path = launcher.group(1)
            if not path.startswith("/") or path == "/":
                warnings.add("发现没有明确工作目录的 LLBot 服务，请指定安装目录")
                continue
            found[root_of(path)] = {
                "name": props.get("Id"), "scope": scope,
                "active": props.get("ActiveState"), "enabled": props.get("UnitFileState"),
            }
    return found


def panel(port):
    # The LLBot gateway marks authentication refusals. A generic HTTP 200 proves nothing.
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=1)
    try:
        conn.request("GET", "/api/config", headers={"Connection": "close"})
        response = conn.getresponse()
        if response.status in (401, 403) and response.getheader("X-Webui-Auth") in (
                "required", "locked", "unset"):
            return "online"
        return "unknown"
    except (OSError, http.client.HTTPException):
        return "unreachable"
    finally:
        conn.close()


def inspect_root(root, process, service, check_web, warnings):
    core = root / "bin/llbot"
    launcher = regular(root / "LuckyLillia.sh")
    main = regular(core / "llbot.js")
    marker = regular(root / ".remote-deploy.json")
    if not (launcher or main or marker or process or service):
        return None
    try:
        manifest = read_json(core / "package.json")
    except ValueError:
        manifest = {}
    known = manifest.get("name") in PACKAGES
    version = manifest.get("version")
    complete = (launcher and main and known and isinstance(version, str) and bool(version)
                and regular(core / "llbot-core.js") and regular(core / "llbot-manager.js"))
    if not (launcher or known or process or service or marker):
        return None
    managed = False
    if marker:
        try:
            meta = read_json(root / ".remote-deploy.json")
            managed = (meta.get("managedBy") == "luckylillia-plugin-remote-deploy"
                       and meta.get("installType") == "cli" and meta.get("schemaVersion") == 1)
        except ValueError:
            warnings.add("部署记录损坏")
    port = 3080
    try:
        config = read_json(core / "data/manager.json")
        raw = (process or {}).get("port", config.get("gateway", {}).get("port", 3080))
        port = int(raw)
        if not 1 <= port <= 65535:
            raise ValueError
    except (ValueError, TypeError, AttributeError, OSError, OverflowError):
        warnings.add("面板端口无法确认")
        port = None
    state = "unknown"
    if process:
        state = "running"
    elif service and service["active"] in ("inactive", "failed"):
        state = "stopped"
    elif complete and not service and "部分进程不可读" not in warnings:
        state = "idle"
    web = "unchecked"
    if complete and port and check_web and (process or (service and service["active"] == "active")):
        web = panel(port)
    return dict(path=str(root), complete=complete, managed=managed, state=state,
                version=version if known and isinstance(version, str) else None,
                pid=process and process["pid"], service=service, port=port, web=web)


def inspect(options):
    warnings = set()
    running = processes(warnings)
    units = services(warnings)
    manual = options.get("path")
    paths = [manual] if manual else list(running) + list(units) + DEFAULTS
    seen = set()
    items = []
    for path in paths:
        try:
            root = root_of(path)
            if root in seen:
                continue
            seen.add(root)
            if len(items) >= 8:
                warnings.add("仅显示前 8 项，请指定目录查看其他安装")
                break
            item = inspect_root(root, running.get(root), units.get(root), options["web"], warnings)
            if item:
                items.append(item)
        except (OSError, RuntimeError, ValueError):
            warnings.add("部分目录无法访问，请检查路径和读取权限")
    return dict(items=items, warnings=sorted(warnings))


if __name__ == "__main__":
    print(json.dumps(inspect(json.load(sys.stdin))))
