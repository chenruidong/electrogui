"""`.update-apps.json` names every other checkout whose code the server watches.

Once a watched Python file changes after startup, the server refuses to load results
("Explorer code changed. Restart the server before loading results.";
`ExplorerCache.check_code`).  The nightly update-apps run restarts the server's LaunchAgent
for such a change only in the checkouts this file declares, so it must cover what
`explorer_cache.code_files` watches outside this repository, and each entry must match some
of it.  The task-repository entry covers all of `imitation_utils` while the server watches only
the modules it imports: an extra night-time restart is harmless, a missed one is not.

update-apps reads the declaration in the app's main checkout and resolves it from there, so
this test does too, and maps each watched file to its own repository's main checkout: it
gives the same answer from a linked worktree of either repository.
"""
import fnmatch
import json
import os
import subprocess
import unittest
from functools import lru_cache
from pathlib import Path

from electro_gui import server
from electro_gui.explorer_cache import code_files

REPO = Path(__file__).resolve().parents[1]


@lru_cache(maxsize=None)
def checkout_of(directory):
    """(main checkout, this checkout) of the git repository holding `directory`, or (None, None)."""
    def ask(*args):
        done = subprocess.run(["git", "-C", str(directory), "rev-parse", *args], capture_output=True, text=True)
        return done.stdout.strip() if done.returncode == 0 else None
    top, common = ask("--show-toplevel"), ask("--path-format=absolute", "--git-common-dir")
    if not top or not common:
        return None, None
    return Path(os.path.realpath(Path(common).parent)), Path(os.path.realpath(top))


MAIN = checkout_of(REPO)[0] or REPO


def declared():
    """(checkout, patterns, candidates) per entry, resolved as update-apps does: from the main
    checkout, the first candidate present wins."""
    rows = json.loads((REPO / ".update-apps.json").read_text())["also_runs"]
    out = []
    for row in rows:
        candidates = [row["repo"]] if isinstance(row["repo"], str) else row["repo"]
        found = [Path(os.path.realpath(MAIN / c)) for c in candidates if (MAIN / c).is_dir()]
        out.append((found[0] if found else None, row["paths"], candidates))
    return out


def covered(path, entries):
    main, top = checkout_of(Path(path).resolve().parent)
    if main is None:
        return False
    relative = Path(os.path.realpath(path)).relative_to(top).as_posix()
    return any(checkout == main and any(fnmatch.fnmatchcase(relative, p) for p in patterns)
               for checkout, patterns, _ in entries)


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
        self.assertIsNotNone(checkout, "../analysis_imitation (README: Install) is not beside %s" % MAIN)


if __name__ == "__main__":
    unittest.main()
