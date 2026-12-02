"""`.update-apps.json` names every other checkout whose code the server watches.

Once a watched Python file changes after startup, the server refuses to load results
("Explorer code changed. Restart the server before loading results.";
`ExplorerCache.check_code`).  The nightly update-apps run restarts the server's LaunchAgent
for such a change only in the checkouts this file declares, so it must cover what
`explorer_cache.code_files` watches outside this repository, and nothing it does not.
"""
import fnmatch
import json
import os
import unittest
from pathlib import Path

from electro_gui import server
from electro_gui.explorer_cache import code_files

REPO = Path(__file__).resolve().parents[1]


def declared():
    """(checkout, patterns) per entry, resolved as update-apps does: the first candidate present wins."""
    rows = json.loads((REPO / ".update-apps.json").read_text())["also_runs"]
    out = []
    for row in rows:
        candidates = [row["repo"]] if isinstance(row["repo"], str) else row["repo"]
        found = [Path(os.path.realpath(REPO / c)) for c in candidates if (REPO / c).is_dir()]
        out.append((found[0] if found else None, row["paths"], candidates))
    return out


def covered(path, entries):
    for checkout, patterns, _ in entries:
        if checkout is None:
            continue
        try:
            relative = Path(os.path.realpath(path)).relative_to(checkout).as_posix()
        except ValueError:
            continue
        if any(fnmatch.fnmatchcase(relative, pattern) for pattern in patterns):
            return True
    return False


class UpdateAppsWatch(unittest.TestCase):
    def test_every_watched_file_outside_this_repository_is_declared(self):
        entries = declared()
        own = Path(os.path.realpath(server._PACKAGES["electro_gui"]))
        watched = [p for p in code_files(server._PACKAGES.values())
                   if not Path(os.path.realpath(p)).is_relative_to(own)]
        self.assertTrue(watched, "the server watches imitation_phys at least")
        missing = sorted(str(p) for p in watched if not covered(p, entries))
        self.assertEqual(missing, [], "watched by the server but not declared in .update-apps.json "
                                      "(update-apps would not restart it for these)")

    def test_every_declared_entry_matches_watched_files(self):
        watched = code_files(server._PACKAGES.values())
        for checkout, patterns, candidates in declared():
            if checkout is None:
                continue  # the task repository is optional here; update-apps prints a note for it
            entry = [(checkout, patterns, candidates)]
            self.assertTrue(any(covered(p, entry) for p in watched),
                            "%s %s matches nothing the server watches" % (candidates, patterns))

    def test_analysis_imitation_is_found_where_it_is_declared(self):
        checkout = declared()[0][0]
        self.assertIsNotNone(checkout, "../analysis_imitation (README: Install) is not beside this checkout")


if __name__ == "__main__":
    unittest.main()
