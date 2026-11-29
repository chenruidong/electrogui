import argparse
import contextlib
import http.client
import io
import json
import os
from pathlib import Path
import sys
import subprocess
import tempfile
import threading
import time
import unittest
from unittest import mock

from electro_gui import cli, server as server_module
from imitation_phys.session_store import SessionStore
from electro_gui.server import Application, code_changed_since, make_server
from imitation_phys.synthetic_session import write_synthetic_session_file


class FontStartupTests(unittest.TestCase):
    def test_private_browser_font_index_and_lazy_svg_font_discovery(self):
        # The real CLI starts a fresh interpreter before imitation_phys imports pyplot.
        script = """
import os, sys
from pathlib import Path
from unittest.mock import patch, call
from electro_gui.exports import defer_system_fonts, export_svg
from tempfile import TemporaryDirectory
with TemporaryDirectory() as tmp:
    root = Path(tmp)
    defer_system_fonts(root)
    assert Path(os.environ['MPLCONFIGDIR']) == root / 'matplotlib/browser'
    assert 'MPL_IGNORE_SYSTEM_FONTS' not in os.environ
    from matplotlib import font_manager
    assert all('mpl-data' in p.fname for p in font_manager.fontManager.ttflist)
    result = dict(kind='unit', session_id='test', unit={'id': 1}, times=[], rows=[], groups=[],
                  settings={}, edges=[-1, 1], provenance={})
    with patch.object(font_manager, 'findSystemFonts', return_value=[]) as discover:
        assert b'<svg' in export_svg(result)
        assert b'<svg' in export_svg(result)
        assert discover.call_args_list == [call(fontext='afm'), call(fontext='ttf')]
"""
        env = {k: v for k, v in os.environ.items() if k not in ("MPLCONFIGDIR", "MPL_IGNORE_SYSTEM_FONTS", "MATPLOTLIBRC")}
        subprocess.run([sys.executable, "-c", script], env=env, check=True, timeout=45)


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = write_synthetic_session_file(Path(self.temp.name))
        self.sid = self.path.name.removesuffix("_session.nwb")
        store = SessionStore([], [self.path], Path(self.temp.name) / "cache")
        self.app = Application(store)
        self.server = make_server(self.app, port=0)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.app.close()
        self.thread.join()
        self.temp.cleanup()

    def get(self, path, method="GET", body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=30)
        hdr = {"Content-Type": "application/json", **(headers or {})}
        connection.request(method, path, body=json.dumps(body) if body is not None else None, headers=hdr)
        response = connection.getresponse()
        data = response.read()
        status = response.status
        connection.close()
        return status, data

    def job(self, request):
        status, data = self.get("/api/jobs", "POST", request)
        self.assertEqual(status, 202, data)
        job_id = json.loads(data)["id"]
        for _ in range(200):
            _, raw = self.get("/api/jobs/" + job_id)
            result = json.loads(raw)
            if result["status"] in ("error", "done"):
                return job_id, result
            time.sleep(.025)
        self.fail("Synthetic job did not complete")

    def test_result_viewer_notes_are_session_bound_read_only_and_authenticated(self):
        notes = Path(self.temp.name) / "viewer-notes"
        notes.mkdir()
        self.app.unit_notes_dir = notes
        path = notes / f"{self.sid}.json"
        path.write_text(json.dumps({"schema": "result-viewer.notebook/1", "session_id": self.sid,
                                   "units": {"1": {"unit_id": 1, "note": "reward dip", "flag": True}}}))
        before = path.read_bytes()
        route = f"/api/explorer/unit-notes?session={self.sid}"
        status, raw = self.get(route)
        self.assertEqual(status, 200, raw)
        self.assertEqual(json.loads(raw)["units"]["1"]["note"], "reward dip")
        self.assertEqual(path.read_bytes(), before)
        self.assertEqual(self.get(route, headers={"Host": "attacker.test"})[0], 403)
        self.assertEqual(self.get("/api/explorer/unit-notes?session=missing")[0], 404)
        self.assertEqual(self.get(route, "POST", {"note": "overwrite"})[0], 404)
        self.assertEqual(path.read_bytes(), before)

    def test_dynamic_load_computation_and_bound_export(self):
        status, data = self.get("/api/catalog")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(data)["sessions"][0]["id"], self.sid)
        _, load = self.job({"action": "load", "session_id": self.sid})
        self.assertEqual(load["status"], "done", load)
        self.assertEqual(len(load["result"]["units"]), 6)
        request = {"action": "unit", "session_id": self.sid, "unit_id": 1, "alignment": "object_outcome",
                   "pre": -.5, "post": .5, "bin": .05, "sigma": 0, "count_window": [0, .5], "stability": "all_complete"}
        job_id, computed = self.job(request)
        self.assertEqual(computed["status"], "done", computed)
        result = computed["result"]
        self.assertTrue(result["rows"])
        self.assertEqual(result["provenance"]["computation_identity"]["source_nwb"]["sha256"], load["result"]["source"]["sha256"])
        status, downloaded = self.get(f"/api/jobs/{job_id}/export?format=json")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(downloaded)["settings"], request)
        status, svg = self.get(f"/api/jobs/{job_id}/export?format=svg")
        self.assertEqual(status, 200)
        self.assertIn(b"<svg", svg)
        _, bad = self.job({**request, "unit_id": 99999})
        self.assertEqual(bad["status"], "error")

    def test_stable_selection_job_matches_verified_eligibility(self):
        _, job = self.job({"action": "stable_selection", "session_id": self.sid})
        self.assertEqual(job["status"], "done", job)
        result = job["result"]
        self.assertEqual(result["kind"], "stable_selection")
        self.assertEqual(result["session_id"], self.sid)
        loaded = self.app.store.get(self.sid)
        units = {u["id"]: u for u in loaded.units}
        self.assertTrue(result["unit_ids"])
        self.assertTrue(all(units[i]["quality"].lower() in ("sua", "mua") for i in result["unit_ids"]))
        eligible, _ = loaded.eligibility(result["unit_ids"], "verified_stable")
        self.assertEqual(set(result["trial_ids"]), eligible)
        self.assertEqual(result["coverage"], len(result["unit_ids"]) * len(eligible))

    def test_foreign_origin_host_and_unknown_paths_rejected(self):
        self.assertEqual(self.get("/api/catalog", headers={"Host": "attacker.test"})[0], 403)
        self.assertEqual(self.get("/api/jobs", "POST", {"action": "load", "session_id": self.sid}, {"Origin": "https://attacker.test"})[0], 403)
        self.assertEqual(self.get("/../../pyproject.toml")[0], 404)
        self.assertEqual(self.get("/api/jobs/missing")[0], 404)
        self.assertEqual(self.get("/api/jobs", "POST", {"action": "unknown"})[0], 400)


    def test_health_names_this_process_and_restart_stops_serving(self):
        status, data = self.get("/api/health")
        self.assertEqual(status, 200)
        health = json.loads(data)
        self.assertEqual((health["boot"], health["pid"]), (server_module.BOOT_ID, os.getpid()))
        self.assertIsInstance(health["code_changed"], list)
        self.assertEqual(self.get("/api/restart", "POST")[0], 400)  # a JSON body is required, as for every POST
        self.assertTrue(self.thread.is_alive())
        status, data = self.get("/api/restart", "POST", {})
        self.assertEqual(status, 202, data)
        self.assertEqual(json.loads(data), {"restarting": True, "boot": server_module.BOOT_ID})
        self.thread.join(5)
        self.assertFalse(self.thread.is_alive())  # stopped serving; cli.run does the re-exec
        self.assertTrue(self.server.restart_requested)

    def test_code_changed_since_lists_python_files_newer_than_the_start(self):
        self.assertIn("electro_gui/server.py", code_changed_since(0))
        self.assertEqual(code_changed_since(time.time() + 3600), [])


class _StoppedServer:
    """make_server stand-in: serve_forever returns at once, as after POST /api/restart."""

    def __init__(self, restart):
        self.server_address, self.restart_requested = ("127.0.0.1", 43210), restart

    def serve_forever(self, poll_interval):
        pass

    def server_close(self):
        pass


class RestartHandoverTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        os.environ.pop(cli.RESTART_ENV, None)
        self.addCleanup(os.environ.pop, cli.RESTART_ENV, None)

    def run_cli(self, args):
        with contextlib.redirect_stdout(io.StringIO()), mock.patch.object(cli, "_lan_addresses", return_value=[]):
            cli.run(args)

    def args(self, *extra):
        return cli.add_arguments(argparse.ArgumentParser()).parse_args(
            ["--data-root", self.temp.name, "--cache-dir", self.temp.name,
             "--findings-dir", str(Path(self.temp.name) / "f"), "--port", "0", *extra])

    def test_a_requested_restart_reexecs_the_same_command_on_the_same_port_and_token(self):
        # A random LAN token must survive the restart, or every phone would be locked out.
        with mock.patch("electro_gui.server.make_server", return_value=_StoppedServer(True)) as make, \
                mock.patch("webbrowser.open"), mock.patch("os.closerange"), mock.patch("os.execve") as execve:
            self.run_cli(self.args("--host", "0.0.0.0", "--no-browser"))
        token = make.call_args.kwargs["token"]
        self.assertTrue(token)
        exe, argv, env = execve.call_args.args
        self.assertEqual(exe, sys.executable)
        self.assertEqual(argv, [sys.executable, *sys.orig_argv[1:]])
        self.assertEqual(json.loads(env[cli.RESTART_ENV]), {"port": 43210, "token": token})

    def test_no_restart_means_no_reexec(self):
        with mock.patch("electro_gui.server.make_server", return_value=_StoppedServer(False)), \
                mock.patch("os.execve") as execve:
            self.run_cli(self.args("--no-browser"))
        execve.assert_not_called()

    def test_the_restarted_process_takes_over_port_and_token_and_opens_no_browser(self):
        os.environ[cli.RESTART_ENV] = json.dumps({"port": 4321, "token": "tok"})
        with mock.patch("electro_gui.server.make_server", return_value=_StoppedServer(False)) as make, \
                mock.patch("webbrowser.open") as browser, mock.patch("os.execve"):
            self.run_cli(self.args())
        self.assertEqual((make.call_args.kwargs["port"], make.call_args.kwargs["token"]), (4321, "tok"))
        browser.assert_not_called()
        self.assertNotIn(cli.RESTART_ENV, os.environ)  # not inherited by anything it starts

    def test_an_explicit_token_wins_over_the_handed_over_one(self):
        os.environ[cli.RESTART_ENV] = json.dumps({"port": 4321, "token": "old"})
        with mock.patch("electro_gui.server.make_server", return_value=_StoppedServer(False)) as make:
            self.run_cli(self.args("--token", "fixed"))
        self.assertEqual(make.call_args.kwargs["token"], "fixed")

    def test_native_launch_uses_the_exact_origin_without_printing_the_token(self):
        origin = "https://node.ts.net:8443"
        output = io.StringIO()
        with mock.patch("electro_gui.server.make_server", return_value=_StoppedServer(False)) as make, \
                mock.patch("electro_gui.server.Tailnet") as tailnet, contextlib.redirect_stdout(output):
            cli.run(self.args("--no-browser", "--tailnet-origin", origin, "--token", "private-browser-token"))
        self.assertEqual(make.call_args.kwargs["tailnet_origin"], origin)
        self.assertIsNone(make.call_args.kwargs["tailnet"])
        tailnet.assert_not_called()
        self.assertIn(origin, output.getvalue())
        self.assertNotIn("private-browser-token", output.getvalue())


if __name__ == "__main__":
    unittest.main()
