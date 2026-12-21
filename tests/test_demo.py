import re
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from tools.build_demo import build


class StaticDemoTests(unittest.TestCase):
    def test_subpath_build_uses_only_bundled_assets(self):
        with TemporaryDirectory() as temp:
            root = Path(temp, "neural-architect")
            build(root)
            html = (root / "index.html").read_text("utf-8")
            self.assertIn("圖片不會上傳", html)
            self.assertIn("JavaScript", html)
            self.assertNotIn("{{", html)
            urls = re.findall(r'(?:src|href)="([^"#]+)"', html)
            self.assertIn("./static/studio.js", urls)
            for path in urls:
                self.assertTrue(path.startswith("./static/"))
                self.assertTrue((root / path).is_file())

    def test_worker_replaces_the_flask_transport(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            build(root)
            files = root / "static"
            adapter = (files / "processor.js").read_text("utf-8")
            self.assertIn("new Worker", adapter)
            for name in ["worker.js", "headers.mjs", "effects.mjs"]:
                self.assertTrue((files / name).is_file())
            for path in files.glob("*js"):
                text = path.read_text("utf-8")
                self.assertNotIn("/api/", text)
                self.assertNotIn("XMLHttpRequest", text)
                if path.name != "studio.js":
                    self.assertNotIn("fetch(", text)
                for link in re.findall(r'from "(\.[^"]+)"', text):
                    self.assertTrue((files / link).is_file(), link)
