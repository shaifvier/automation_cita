"""Local Camoufox Playwright browser server bridge.

stdout is JSON-lines control data only. This process never receives applicant
or certificate data.
"""
import base64
import contextlib
import json
import re
import subprocess
import sys
import threading
from pathlib import Path
from urllib.parse import urlparse

ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")
ENDPOINT_RE = re.compile(r"ws://\S+")
LOCAL_HOSTS = ("127.0.0.1", "localhost", "::1")
FIREFOX_PREFS = {"security.enterprise_roots.enabled": True}


def emit(message):
    print(json.dumps(message), flush=True)


def parse_endpoint(line):
    """Extract and validate a loopback WebSocket endpoint from server output."""
    match = ENDPOINT_RE.search(ANSI_RE.sub("", line))
    if not match:
        return None
    endpoint = match.group(0)
    parsed = urlparse(endpoint)
    if parsed.scheme != "ws" or parsed.hostname not in LOCAL_HOSTS or not parsed.port:
        return None
    return endpoint


def build_launch_options(headless=False):
    """Build camelCase Playwright launchServer options using Camoufox."""
    from camoufox.server import to_camel_case_dict
    from camoufox.utils import launch_options, spoofs_window_dimensions

    kwargs = {
        "headless": headless,
        "locale": "es-ES",
        "humanize": True,
        "firefox_user_prefs": dict(FIREFOX_PREFS),
    }
    if sys.platform == "win32":
        kwargs["os"] = "windows"
    opts = launch_options(**kwargs)
    no_viewport = bool(spoofs_window_dimensions(opts))
    camel = to_camel_case_dict(opts)
    camel["host"] = "127.0.0.1"
    return camel, no_viewport


def shutdown_process(process):
    """Ask launchServer.js to close cleanly via stdin EOF, then terminate/kill."""
    if process is None:
        return
    if process.stdin and not process.stdin.closed:
        with contextlib.suppress(OSError):
            process.stdin.close()
    if process.poll() is not None:
        with contextlib.suppress(OSError):
            process.wait()
        return
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        with contextlib.suppress(OSError):
            process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            with contextlib.suppress(OSError):
                process.kill()
                process.wait(timeout=5)


def _drain(stream):
    with contextlib.suppress(OSError):
        for _ in stream:
            pass


def start_server(options):
    """Spawn Camoufox's Playwright launchServer helper bound to 127.0.0.1."""
    from camoufox.server import LAUNCH_SCRIPT, get_nodejs

    nodejs = get_nodejs()
    driver_package = Path(nodejs).parent / "package"
    process = subprocess.Popen(
        [nodejs, str(LAUNCH_SCRIPT), str(driver_package)],
        cwd=str(driver_package),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
    )
    assert process.stdin is not None and process.stdout is not None
    payload = base64.b64encode(json.dumps(options).encode("utf-8")).decode("ascii") + "\n"
    process.stdin.write(payload)
    process.stdin.flush()

    endpoint = None
    for line in process.stdout:
        endpoint = parse_endpoint(line)
        if endpoint:
            break
    if not endpoint:
        shutdown_process(process)
        raise RuntimeError("camofox_endpoint_missing")

    threading.Thread(target=_drain, args=(process.stdout,), daemon=True).start()
    return process, endpoint


def main():
    process = None
    try:
        with contextlib.redirect_stdout(sys.stderr):
            options, no_viewport = build_launch_options(headless=False)
            process, endpoint = start_server(options)
        emit({"event": "ready", "endpoint": endpoint, "noViewport": no_viewport})
        for line in sys.stdin:
            try:
                request = json.loads(line)
                if request.get("command") == "quit":
                    break
            except Exception:
                continue
    except Exception:
        emit({"event": "error", "error": "camofox_start_failed"})
        return 1
    finally:
        shutdown_process(process)
    return 0


if __name__ == "__main__":
    sys.exit(main())
