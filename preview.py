"""
preview.py — 免 Git 本機即時熱預覽伺服器（Live Reload + 修正 Windows .mjs MIME）
================================================================================
用法：雙擊 preview.bat，或執行：
  C:\\Users\\user\\AppData\\Local\\Python\\pythoncore-3.14-64\\python.exe preview.py
"""

from __future__ import annotations

import argparse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import threading
import time
import urllib.parse
import webbrowser

ROOT = Path(__file__).resolve().parent

MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".csv": "text/csv; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".ico": "image/x-icon",
}

LIVE_RELOAD_SNIPPET = b"""
<script>
(() => {
  if (!window.EventSource) return;
  let lastVer = null;
  const es = new EventSource('/__livereload');
  es.onmessage = (e) => {
    if (lastVer !== null && e.data !== lastVer) {
      location.reload();
    }
    lastVer = e.data;
  };
})();
</script>
"""


class FileWatcher:
    """輕量級輪詢檔案異動，有存檔時自動推播瀏覽器重新整理。"""

    def __init__(self, root: Path, interval: float = 0.3) -> None:
        self.root = root
        self.interval = interval
        self.version = 1
        self._cond = threading.Condition()
        self._snapshot = self._scan()
        self._stop = False
        self._thread = threading.Thread(target=self._loop, daemon=True)
        self._thread.start()

    def _scan(self) -> dict[str, int]:
        state: dict[str, int] = {}
        for name in ("index.html", "demo.html"):
            p = self.root / name
            if p.is_file():
                state[str(p)] = p.stat().st_mtime_ns
        for sub in ("arena_sim/web", "arena_sim/shared"):
            base = self.root / sub
            if base.is_dir():
                for p in base.rglob("*"):
                    if p.is_file() and p.suffix.lower() in {".html", ".css", ".mjs", ".js", ".json"}:
                        state[str(p)] = p.stat().st_mtime_ns
        return state

    def _loop(self) -> None:
        while not self._stop:
            time.sleep(self.interval)
            cur = self._scan()
            if cur != self._snapshot:
                self._snapshot = cur
                with self._cond:
                    self.version += 1
                    self._cond.notify_all()

    def wait_next(self, known_version: int, timeout: float = 15.0) -> int:
        with self._cond:
            if self.version == known_version:
                self._cond.wait(timeout=timeout)
            return self.version

    def stop(self) -> None:
        self._stop = True
        with self._cond:
            self._cond.notify_all()


def resolve_path(req_path: str) -> Path | None:
    clean = urllib.parse.unquote(req_path.split("?", 1)[0])
    # 同時相容 Docker Nginx (/arena/, /shared/) 與 GitHub Pages (/arena_sim/web/) 路徑
    if clean.startswith("/arena/"):
        rel = clean[len("/arena/") :] or "index.html"
        target = (ROOT / "arena_sim" / "web" / rel).resolve()
    elif clean.startswith("/shared/"):
        rel = clean[len("/shared/") :]
        target = (ROOT / "arena_sim" / "shared" / rel).resolve()
    else:
        rel = clean.lstrip("/") or "index.html"
        target = (ROOT / rel).resolve()

    if not target.is_relative_to(ROOT):
        return None
    if target.is_dir():
        target = target / "index.html"
    return target if target.is_file() else None


def make_handler(watcher: FileWatcher):
    class PreviewHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args) -> None:
            # 僅印出非輪詢請求，保持終端機乾淨
            if args and isinstance(args[0], str) and "/__livereload" in args[0]:
                return
            super().log_message(fmt, *args)

        def _send_common_headers(self, content_type: str, length: int | None = None) -> None:
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
            self.send_header("Pragma", "no-cache")
            self.send_header("Expires", "0")
            if length is not None:
                self.send_header("Content-Length", str(length))

        def do_GET(self) -> None:
            path_only = self.path.split("?", 1)[0]

            if path_only in {"/arena", "/arena_sim/web"}:
                self.send_response(HTTPStatus.MOVED_PERMANENTLY)
                self.send_header("Location", path_only + "/")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return

            if path_only == "/__livereload":
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Connection", "keep-alive")
                self.end_headers()
                ver = watcher.version
                try:
                    self.wfile.write(f"data: {ver}\n\n".encode("utf-8"))
                    self.wfile.flush()
                    while not watcher._stop:
                        nxt = watcher.wait_next(ver, timeout=15.0)
                        if nxt != ver:
                            ver = nxt
                            self.wfile.write(f"data: {ver}\n\n".encode("utf-8"))
                        else:
                            self.wfile.write(b": keepalive\n\n")
                        self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                    return
                return

            target = resolve_path(self.path)
            if target is None:
                body = b"404 Not Found"
                self.send_response(HTTPStatus.NOT_FOUND)
                self._send_common_headers("text/plain; charset=utf-8", len(body))
                self.end_headers()
                self.wfile.write(body)
                return

            data = target.read_bytes()
            ext = target.suffix.lower()
            ctype = MIME_TYPES.get(ext, "application/octet-stream")
            if ext in {".html", ".htm"}:
                marker = b"</body>"
                idx = data.lower().rfind(marker)
                if idx != -1:
                    data = data[:idx] + LIVE_RELOAD_SNIPPET + data[idx:]
                else:
                    data = data + LIVE_RELOAD_SNIPPET

            self.send_response(HTTPStatus.OK)
            self._send_common_headers(ctype, len(data))
            self.end_headers()
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

    return PreviewHandler


def main() -> None:
    parser = argparse.ArgumentParser(description="drone_pid_sim 本機即時熱預覽伺服器")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--no-open", action="store_true")
    args = parser.parse_args()

    watcher = FileWatcher(ROOT)
    server = ThreadingHTTPServer((args.host, args.port), make_handler(watcher))
    url = f"http://{args.host}:{args.port}/"
    print(f"[preview] 已啟動本機即時熱預覽伺服器：{url}")
    print(f"[preview] 3D 模擬器入口：{url}arena_sim/web/  （別名：{url}arena/）")
    print("[preview] 任何 .html / .css / .mjs 修改存檔後，瀏覽器將自動重新整理。按 Ctrl+C 結束。")

    if not args.no_open:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[preview] 正在關閉伺服器...")
    finally:
        watcher.stop()
        server.server_close()


if __name__ == "__main__":
    main()
