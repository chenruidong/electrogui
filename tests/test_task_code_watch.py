"""The server watches the task code it runs, not every script in `imitation_utils`.

`ExplorerCache.check_code` refuses to load results once watched code changes after
startup.  From the task repository the explorer runs only the trial-strategy
classifier and what it imports, so an unrelated script committed there (a Globus
watcher, say) must not stop the server, while a change to the classifier, to its
imports, or task code imported after startup must.  Each test runs against a small
task repository of its own, with `imitation_utils` imported afresh from it.
"""
import importlib
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from electro_gui.explorer_cache import ExplorerCache

CLASSIFIER = "from imitation_utils.stimulus_identity import KIND\n\ndef classify_trial_intention(*args, **kwargs):\n    return None\n"


class TaskCodeWatch(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.utils = root / "imitation" / "imitation_utils"
        self.utils.mkdir(parents=True)
        for name, text in {"__init__.py": "", "event_times.py": "", "stimulus_identity.py": "KIND = 1\n",
                           "trial_intention.py": CLASSIFIER, "globus_watch.py": "HOURS = 2\n"}.items():
            (self.utils / name).write_text(text)
        self.package = root / "code"
        self.package.mkdir()
        (self.package / "explorer.py").write_text("VERSION = 1\n")
        self.cache_dir = root / "cache"
        # Import imitation_utils from this repository only; restore the real one afterwards.
        for patcher in (mock.patch.dict(os.environ, {"IMITATION_REPO": str(self.utils.parent)}),
                        mock.patch.dict(sys.modules), mock.patch.object(sys, "path", list(sys.path))):
            patcher.start()
            self.addCleanup(patcher.stop)
        for name in [n for n in sys.modules if n.split(".")[0] in ("imitation_utils", "trial_intention", "stimulus_identity")]:
            del sys.modules[name]
        importlib.invalidate_caches()

    def cache(self):
        return ExplorerCache(self.cache_dir, [self.package])

    def task_files(self, cache):
        return {p.name for p in cache.code if p.is_relative_to(self.utils)}

    def test_watches_the_classifier_and_its_imports_only(self):
        self.assertEqual(self.task_files(self.cache()), {"__init__.py", "stimulus_identity.py", "trial_intention.py"})

    def test_unrelated_task_scripts_may_change(self):
        cache = self.cache()
        (self.utils / "globus_watch.py").write_text("HOURS = 24  # changed\n")
        (self.utils / "new_script.py").write_text("print('new')\n")
        cache.check_code()

    def test_classifier_or_its_imports_changing_refuses(self):
        for name, text in (("trial_intention.py", CLASSIFIER + "# changed\n"), ("stimulus_identity.py", "KIND = 22\n")):
            with self.subTest(name=name):
                cache = self.cache()
                (self.utils / name).write_text(text)
                with self.assertRaisesRegex(ValueError, "code changed"):
                    cache.check_code()

    def test_task_code_imported_after_startup_refuses(self):
        cache = self.cache()
        importlib.import_module("imitation_utils.globus_watch")
        with self.assertRaisesRegex(ValueError, r"code changed \(imitation_utils/globus_watch\.py\)"):
            cache.check_code()

    def test_whole_package_is_watched_when_the_classifier_does_not_import(self):
        (self.utils / "trial_intention.py").write_text("def classify_trial_intention(:\n")
        cache = self.cache()
        self.assertIn("globus_watch.py", self.task_files(cache))
        (self.utils / "globus_watch.py").write_text("HOURS = 24  # changed\n")
        with self.assertRaisesRegex(ValueError, "code changed"):
            cache.check_code()


if __name__ == "__main__":
    unittest.main()
