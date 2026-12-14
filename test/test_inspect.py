"""Run with python3 -B test/test_inspect.py on Linux."""
import json
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

probe = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/inspect.py"))


class Panel(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(403)
        self.send_header("X-Webui-Auth", "required")
        self.end_headers()

    def log_message(self, *args):
        pass


class InventoryTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "My CLI's path"
        self.core = self.root / "bin/llbot"
        self.core.mkdir(parents=True)

    def install(self):
        (self.root / "LuckyLillia.sh").touch()
        for name in probe["ENTRIES"]:
            (self.core / name).touch()
        (self.core / "package.json").write_text(json.dumps(
            {"name": "llonebot-dist", "version": "9.0.13"}))

    def test_missing_partial_and_stopped(self):
        check = probe["inspect_root"]
        self.assertIsNone(check(self.root, None, None, False, set()))
        (self.root / "LuckyLillia.sh").touch()
        self.assertFalse(check(self.root, None, None, False, set())["complete"])
        self.install()
        result = check(self.root, None, {"active": "inactive"}, True, set())
        self.assertTrue(result["complete"])
        self.assertEqual(result["state"], "stopped")
        self.assertEqual(result["web"], "unchecked")
        self.assertEqual(probe["root_of"](self.core), self.root)

    def test_user_service(self):
        response = subprocess.CompletedProcess([], 0, stdout=(
            "Id=llbot.service\nLoadState=loaded\nActiveState=inactive\nUnitFileState=enabled\n"
            "ExecStart={ path=/opt/demo/LuckyLillia.sh ; argv[]=/opt/demo/LuckyLillia.sh ; }\n"))
        with patch("subprocess.run", return_value=response):
            service = probe["services"](set())[Path("/opt/demo")]
        self.assertEqual(service["scope"], "user")
        self.assertEqual(service["enabled"], "enabled")

    def test_permission_failure(self):
        with patch.dict(probe["inspect"].__globals__, processes=lambda w: {}, services=lambda w: {}):
            with patch.object(Path, "stat", side_effect=PermissionError):
                result = probe["inspect"]({"path": str(self.root), "web": False})
        self.assertTrue(result["warnings"])
        self.assertFalse(result["items"])

    def test_running_process_and_gateway(self):
        self.install()
        server = HTTPServer(("127.0.0.1", 0), Panel)
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        (self.core / "data").mkdir()
        (self.core / "data/manager.json").write_text(json.dumps(
            {"gateway": {"port": server.server_port}}))
        # Synthetic CLI process with the same cwd and argv layout as a Node manager.
        node = self.core / "node"
        node.symlink_to(sys.executable)
        (self.core / "llbot-manager.js").write_text("import time; print('ready',flush=True); time.sleep(20)")
        with subprocess.Popen([str(node), "llbot-manager.js"], cwd=self.core, stdout=subprocess.PIPE) as child:
            try:
                self.assertEqual(child.stdout.readline(), b"ready\n")
                result = probe["inspect"]({"path": "", "web": True})
                item = next(i for i in result["items"] if i["path"] == str(self.root))
                self.assertEqual(item["pid"], child.pid)
                self.assertEqual(item["state"], "running")
                self.assertEqual(item["web"], "online")
            finally:
                child.terminate()


if __name__ == "__main__":
    unittest.main()
