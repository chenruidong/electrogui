"""Check precision and ownership at the boundaries of the interactive caches."""
import shutil
import subprocess
import unittest
from pathlib import Path


@unittest.skipUnless(shutil.which("node"), "node is not installed")
class FrontendCacheTests(unittest.TestCase):
    def test_cache_boundaries_and_superseded_requests(self):
        subprocess.run(["node", str(Path(__file__).with_name("frontend_caches.js"))],
                       check=True, capture_output=True, text=True, timeout=30)
