"""electro_gui 0.2 explorer: server payloads and browser-side computations.

The explorer computes rasters/PSTHs in the browser (``electro_gui/static/core.js``)
from three payloads built by ``electro_gui/explorer.py``.  These tests pin the
payloads to the v0.1 selection rules in ``analysis.prepare_rows`` and, when node
is available, pin core.js's PSTH to ``analysis.compute_unit`` on the same rows.
"""
from concurrent.futures import Future, ThreadPoolExecutor
import gzip
import html
import re
import http.client
import hashlib
import os
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import unittest
from unittest import mock
from urllib.parse import parse_qs

import numpy as np

from electro_gui import explorer
from electro_gui.explorer_cache import ExplorerCache, GzipBody, signature
from electro_gui.analysis import compute_unit, prepare_rows
from electro_gui.server import Application, make_server
from imitation_phys import explorer_core
from imitation_phys.session_store import HIDDEN_EVENTS, SessionStore, alignment_keys
from imitation_phys.synthetic_session import write_synthetic_session_file

CORE_JS = Path(__file__).resolve().parents[1] / "electro_gui" / "static" / "core.js"


class _Tailnet:
    """server.Tailnet stand-in: a fixed owner and MagicDNS name, no tailscale CLI."""

    def __init__(self, owner="owner@example.com", names=("mac.tail.ts.net",)):
        self.owner, self.names = owner, set(names)


class ExplorerPayloadTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        path = write_synthetic_session_file(Path(cls.temp.name))
        cls.sid = path.name.removesuffix("_session.nwb")
        cls.store = SessionStore([], [path], Path(cls.temp.name) / "cache")
        cls.loaded = cls.store.get(cls.sid)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def test_table_rows_match_v01_candidates_in_session_order(self):
        table = explorer.alignment_table(self.loaded, "object_outcome")
        complete = {t["id"] for t in self.loaded.trials if t["complete"] is True}
        expected = sorted((r for r in self.loaded.rows if r["event"] in explorer.OUTCOMES and r["trial"] in complete),
                          key=lambda r: (r["t"], r["row_id"]))
        self.assertEqual(table["row_id"], [r["row_id"] for r in expected])
        self.assertEqual(table["n"], len(expected))
        self.assertEqual(table["t"], sorted(table["t"]))
        columns = {c["key"]: c for c in table["columns"]}
        self.assertIn("world", columns)
        world = columns["world"]
        self.assertEqual(world["kind"], "cat")
        decoded = [None if c < 0 else world["levels"][c] for c in world["codes"]]
        self.assertEqual(decoded, [r["world"] for r in expected])
        for key in ("row_id", "t", "event", "complete", "session_time"):
            self.assertNotIn(key, columns)
        for column in table["columns"]:
            if column.get("relative"):
                self.assertTrue(column["key"].endswith("_t"))
        with self.assertRaises(KeyError):
            explorer.alignment_table(self.loaded, "no_such_event")

    def test_spikes_are_half_open_and_relative(self):
        lo, hi = -1.0, 1.5
        raster = explorer.unit_raster(self.loaded, "object_outcome", 1, "all_complete", lo, hi)
        table = explorer.alignment_table(self.loaded, "object_outcome")
        spikes = np.sort(self.loaded.spikes(1))
        self.assertEqual(raster["row_id"], table["row_id"])
        for t, got in zip(table["t"], raster["spikes"]):
            want = spikes[(spikes >= t + lo) & (spikes < t + hi)] - t
            np.testing.assert_allclose(got, want, atol=1e-5)
        with self.assertRaises(ValueError):
            explorer.unit_raster(self.loaded, "object_outcome", 99999, "all_complete", lo, hi)
        with self.assertRaises(ValueError):
            explorer.unit_raster(self.loaded, "object_outcome", 1, "all_complete", 1.0, -1.0)

    def test_span_rule_reproduces_prepare_rows_eligibility(self):
        for policy in ("all_complete", "verified_stable"):
            for pre, post in ((-0.5, 0.5), (-2.0, 1.0), (-6.0, 4.0)):
                raster = explorer.unit_raster(self.loaded, "object_outcome", 2, policy, pre - 1, post + 1)
                shown = {rid for rid, span in zip(raster["row_id"], raster["span"])
                         if span and pre - explorer.GUARD_S >= span[0] - 1e-9 and post + explorer.GUARD_S <= span[1] + 1e-9}
                request = {"pre": pre, "post": post, "bin": 0.05, "sigma": 0, "count_window": [pre, post],
                           "stability": policy, "alignment": "object_outcome", "recipe": {"enabled": False, "cohorts": []}}
                rows, _, _ = prepare_rows(self.loaded, request, [2])
                self.assertEqual(shown, {r["row_id"] for r in rows}, (policy, pre, post))

    def test_object_spawn_is_not_offered_anywhere(self):
        # A trial the animal never initiates times out with every object spawned
        # and none shown (sub-Ravel_ses-2026_09_15 trial 314), so a spawn-aligned
        # row can belong to an object that was never presented.
        self.assertEqual(HIDDEN_EVENTS, {"object_spawn"})
        spawn = {"event": "object_spawn", "trial": 1, "t": 1.0, "row_id": 10 ** 6, "object_uid": "x"}
        self.assertEqual(alignment_keys([spawn, {"event": "trial_initiation"}]), ["object_avoided", "object_outcome", "object_touched", "trial_initiation"])
        with mock.patch.object(self.loaded, "rows", [*self.loaded.rows, spawn]):
            summary = explorer.session_summary(self.loaded)
            self.assertNotIn("object_spawn", summary["events"])
            self.assertNotIn("object_spawn", [a["key"] for a in summary["alignments"]])
            with self.assertRaises(KeyError):
                explorer.event_times(self.loaded, "object_spawn")
            with self.assertRaises(KeyError):
                explorer.alignment_rows(self.loaded, "object_spawn")
            request = {"pre": -0.1, "post": 0.5, "bin": 0.05, "sigma": 0.05, "stability": "all_complete",
                       "alignment": "object_spawn", "recipe": {"enabled": False, "cohorts": []}}
            with self.assertRaises(ValueError):
                prepare_rows(self.loaded, request, [2])

    def test_touched_and_avoided_pool_their_outcome_events(self):
        touched = {"prey_capture", "predator_contact"}
        avoided = {"prey_miss", "predator_avoid"}
        for key, members in (("object_touched", touched), ("object_avoided", avoided)):
            rows = explorer.alignment_rows(self.loaded, key)
            self.assertTrue(rows)
            self.assertEqual({r["event"] for r in rows} - members, set())
            self.assertGreaterEqual(explorer.event_times(self.loaded, key)["n"], len(rows))  # no complete-trial filter
            self.assertEqual(explorer.alignment_counts(self.loaded)[key], len(rows))
        self.assertEqual(len(explorer.alignment_rows(self.loaded, "object_touched"))
                         + len(explorer.alignment_rows(self.loaded, "object_avoided")),
                         len(explorer.alignment_rows(self.loaded, "object_outcome")))

    def test_event_times_cover_every_valid_occurrence(self):
        name = next(r["event"] for r in self.loaded.rows if r["event"] in explorer.OUTCOMES)
        events = explorer.event_times(self.loaded, name)
        expected = [r for r in self.loaded.rows if r["event"] == name]
        self.assertEqual(events["n"], len(expected))
        self.assertEqual(events["t"], sorted(events["t"]))
        union = explorer.event_times(self.loaded, "object_outcome")
        self.assertGreaterEqual(union["n"], events["n"])

    def test_session_summary_carries_peak_channels_and_alignment_counts(self):
        summary = explorer.session_summary(self.loaded)
        self.assertTrue(all("peak_channel" in u for u in summary["units"]))
        self.assertEqual({u["id"]: u["peak_channel"] for u in summary["units"]}[2], 3)
        counts = {a["key"]: a["n"] for a in summary["alignments"]}
        self.assertEqual(counts["object_outcome"], explorer.alignment_table(self.loaded, "object_outcome")["n"])

    def test_spike_train_is_every_spike_of_the_unit(self):
        # The behavior timeline's spike lane: the unit's whole train, no eligibility rule, as
        # integer tick differences on the session clock.
        for uid in (1, 2):
            train = explorer.spike_train(self.loaded, uid)
            expected = np.sort(self.loaded.spikes(uid))
            self.assertEqual(train["n"], len(expected))
            self.assertEqual(train["unit"]["id"], uid)
            self.assertTrue(all(isinstance(d, int) for d in train["dt"]))
            np.testing.assert_allclose(np.cumsum(train["dt"]) * train["tick_s"], expected, atol=train["tick_s"] / 2 + 1e-9)
        with self.assertRaises(ValueError):
            explorer.spike_train(self.loaded, 99999)
        with self.assertRaises(ValueError):
            explorer.spike_train(self.loaded, True)

    @unittest.skipUnless(shutil.which("node"), "node is not installed")
    def test_core_js_spike_lane_helpers(self):
        train = explorer.spike_train(self.loaded, 1)
        script = """
const C = require(process.argv[1]);
const train = JSON.parse(require('fs').readFileSync(0, 'utf8'));
const t = C.decodeSpikeTrain(train);
const sparse = C.spikeColumns(Float64Array.from([0.05, 0.15, 0.95, 1.0, 2.5]), 0, 1, 10);
const dense = C.spikeColumns(Float64Array.from([...Array(20)].map((_, i) => 0.01 + i * 0.001).concat([0.55, 0.95])), 0, 1, 10);
const empty = C.spikeColumns(new Float64Array(0), 0, 1, 4);
process.stdout.write(JSON.stringify({t: Array.from(t), sparse: [Array.from(sparse.counts), sparse.ref, sparse.n],
  dense: [Array.from(dense.counts), dense.ref, dense.n], empty: [Array.from(empty.counts), empty.ref, empty.n]}));
"""
        done = subprocess.run(["node", "-e", script, str(CORE_JS)], input=json.dumps(train),
                              capture_output=True, text=True, timeout=60, check=True)
        js = json.loads(done.stdout)
        np.testing.assert_allclose(js["t"], np.sort(self.loaded.spikes(1)), atol=train["tick_s"] / 2 + 1e-9)
        # [t0, t1) into equal columns: 1.0 and 2.5 are outside; sparse spikes shade as plain ticks (ref 1).
        self.assertEqual(js["sparse"], [[1, 1, 0, 0, 0, 0, 0, 0, 0, 1], 1, 3])
        # A 20-spike burst in one column: ref is the 95th percentile of non-empty columns, so the
        # burst is at full shade and the lone spikes are faint.
        self.assertEqual(js["dense"], [[20, 0, 0, 0, 0, 1, 0, 0, 0, 1], 20, 22])
        self.assertEqual(js["empty"], [[0, 0, 0, 0], 1, 0])

    def test_behavior_timeline_lists_every_resolved_object_once(self):
        behavior = explorer.behavior_timeline(self.loaded)
        outcome_rows = {}
        for r in sorted((r for r in self.loaded.rows if r["event"] in explorer.OUTCOMES), key=lambda r: (r["t"], r["row_id"])):
            outcome_rows.setdefault((r["trial"], str(r["object_uid"])), r)
        objects = behavior["objects"]
        self.assertEqual(len(objects["t"]), len(outcome_rows))
        self.assertEqual(objects["t"], sorted(objects["t"]))
        for k, (trial, uid) in enumerate(zip(objects["trial"], objects["uid"])):
            row = outcome_rows[(trial, uid)]
            self.assertEqual(objects["row_id"][k], row["row_id"])
            self.assertAlmostEqual(objects["t"][k], row["t"], places=6)
            self.assertEqual(objects["outcome"][k], row["event"])
            for key in ("role", "action", "correct", "bar", "image_id"):
                self.assertEqual(objects[key][k], row[key], key)
            onsets = [r["t"] for r in self.loaded.rows if r["event"] == "object_visible_onset"
                      and r["trial"] == trial and str(r["object_uid"]) == uid]
            self.assertEqual(objects["onset"][k], round(min(onsets), 6) if onsets else None)
        trials = behavior["trials"]
        self.assertEqual(trials["start"], sorted(trials["start"]))
        by_id = {t["id"]: t for t in self.loaded.trials}
        self.assertEqual(set(trials["id"]), {t["id"] for t in self.loaded.trials if t["start"] is not None})
        for i, tid in enumerate(trials["id"]):
            self.assertEqual(trials["world"][i], by_id[tid]["world"])
            self.assertLessEqual(trials["start"][i], trials["stop"][i])

    @unittest.skipUnless(shutil.which("node"), "node is not installed")
    def test_core_js_behavior_helpers(self):
        behavior = explorer.behavior_timeline(self.loaded)
        # Displayed colours of equal-luminance stimuli, read from the most common opaque pixel of
        # mworks/imitation/stimulus_set/<id>.png (2026-09-28).
        measured = {"squarequalum_0_big_uniform": "#fe4848", "squarequalum_10_big_uniform": "#c57500",
                    "squarequalum_14_big_uniform": "#a18600", "squarequalum_34_big_uniform": "#00d804",
                    "squarequalum_52_big_uniform": "#00b2c4", "squarequalum_71_big_uniform": "#8563fe",
                    "squarequalum_80_big_uniform": "#ce3efe", "squarequalum_94_big_uniform": "#fe3c8d",
                    "squarequalum_99_big_uniform": "#fe455b", "barsequalum_43_big_uniform": "#00c46c"}
        script = """
const C = require(process.argv[1]);
const fs = require('fs');
const [behavior, ids] = JSON.parse(fs.readFileSync(0, 'utf8'));
const B = C.prepareBehavior(behavior);
const n = B.trials.n, pos = [];
for (let p = 0; p <= n; p += 0.25) pos.push([p, C.posAtTime(B, C.timeAtPos(B, p))]);
const v = C.behaviorView(B, 0, 3), w = C.behaviorView(B, n + 5, 3), all = C.behaviorView(B, 1, 10 * n);
const yk = (c, count, centre, min) => { const r = C.yokedTrials(B, C.behaviorView(B, c, count), centre, min); return [r.first, r.last]; };
const vt = (c, count) => { const r = C.viewTrials(B, C.behaviorView(B, c, count)); return [r.first, r.last]; };
const yoke = {view: [vt(1.5, 3), vt(4.5, 3), vt(5, 2.5)], widened: yk(1.5, 3, 1, 5), covers: yk(1.5, 3, 7, 5),
  centred: yk(5, 2, 5, 5), wide: yk(4, 6, 0, 5), all: yk(1.5, 3, 1, 20)};
process.stdout.write(JSON.stringify({colors: ids.map(C.stimulusColor), other: [C.stimulusColor('foo_1'), C.stimulusColor(null)], yoke,
  lanes: Array.from(B.objects.lane), laneCounts: Array.from(B.objects.lanes), tpos: Array.from(B.objects.tpos), pos,
  views: [[v.a, v.b], [w.a, w.b], [all.a, all.b]], starts: Array.from(B.trials.start).map((s, p) => C.timeAtPos(B, p) - s)}));
"""
        done = subprocess.run(["node", "-e", script, str(CORE_JS)], input=json.dumps([behavior, list(measured)]),
                              capture_output=True, text=True, timeout=60, check=True)
        js = json.loads(done.stdout)
        self.assertEqual(js["colors"], list(measured.values()))
        self.assertEqual(js["other"], [None, None])
        for p, back in js["pos"]:
            self.assertAlmostEqual(p, back, places=6)
        np.testing.assert_allclose(js["starts"], 0, atol=1e-9)
        n = len(behavior["trials"]["id"])
        self.assertEqual(js["views"], [[0, min(3, n)], [n - min(3, n), n], [0, n]])
        # Yoked rasters: the view's trials (centres in [a, b)), widened to `min` around the centre
        # trial but always covering the view, clamped to the session.  The synthetic session has 8 trials.
        self.assertEqual(n, 8)
        self.assertEqual(js["yoke"], {"view": [[0, 2], [3, 5], [4, 5]], "widened": [0, 4], "covers": [0, 4],
                                      "centred": [3, 7], "wide": [1, 6], "all": [0, 7]})
        objects = behavior["objects"]
        pos = {tid: i for i, tid in enumerate(behavior["trials"]["id"])}
        self.assertEqual(js["tpos"], [pos.get(t, -1) for t in objects["trial"]])
        groups = {}
        for k, (trial, role) in enumerate(zip(objects["trial"], objects["role"])):
            groups.setdefault((trial, role), []).append(k)
        for (trial, role), ks in groups.items():
            ks.sort(key=lambda k: (objects["order"][k] if objects["order"][k] is not None else 1e9, objects["t"][k]))
            self.assertEqual([js["lanes"][k] for k in ks], list(range(len(ks))))
            self.assertEqual({js["laneCounts"][k] for k in ks}, {len(ks)})

    @unittest.skipUnless(shutil.which("node"), "node is not installed")
    def test_core_js_psth_matches_compute_unit(self):
        pre, post, bin_, sigma = -1.0, 1.0, 0.05, 0.05
        table = explorer.alignment_table(self.loaded, "object_outcome")
        raster = explorer.unit_raster(self.loaded, "object_outcome", 3, "all_complete", pre - 0.65, post + 0.65)
        request = {"unit_id": 3, "alignment": "object_outcome", "pre": pre, "post": post, "bin": bin_, "sigma": sigma,
                   "count_window": [-0.5, 0.0], "stability": "all_complete", "recipe": {"enabled": False, "cohorts": []}}
        v01 = compute_unit(self.loaded, request)
        self.assertEqual(len(v01["groups"]), 1)
        script = """
const C = require(process.argv[1]);
const fs = require('fs');
const [table, raster] = JSON.parse(fs.readFileSync(0, 'utf8'));
const T = C.prepareTable(table);
const spikes = raster.spikes.map(a => Float64Array.from(a));
const elig = C.eligibility(raster, %(pre)s, %(post)s);
const rows = []; for (let i = 0; i < T.n; i++) if (!elig[i]) rows.push(i);
const grid = C.psthGrid(%(pre)s, %(post)s, %(bin)s, %(sigma)s);
const byTrial = C.psth(rows, i => spikes[i], T.trial, grid, 'trial');
const rates = C.windowRates(rows, i => spikes[i], T.trial, -0.5, 0.0, 'event');
process.stdout.write(JSON.stringify({rows: rows.map(i => T.rowId[i]), times: Array.from(grid.times),
  mean: Array.from(byTrial.mean), sem: Array.from(byTrial.sem), n: byTrial.n, values: rates.values}));
""" % {"pre": pre, "post": post, "bin": bin_, "sigma": sigma}
        done = subprocess.run(["node", "-e", script, str(CORE_JS)], input=json.dumps([table, raster]),
                              capture_output=True, text=True, timeout=60, check=True)
        js = json.loads(done.stdout)
        group = v01["groups"][0]
        self.assertEqual(sorted(js["rows"]), sorted(r["row_id"] for r in v01["rows"]))
        self.assertEqual(js["n"], group["trials"])
        np.testing.assert_allclose(js["times"], v01["times"], atol=1e-9)
        np.testing.assert_allclose(js["mean"], group["mean"], atol=1e-6)
        np.testing.assert_allclose(js["sem"], group["sem"], atol=1e-6)
        by_id = {r["row_id"]: r["rate"] for r in v01["rows"]}
        np.testing.assert_allclose(js["values"], [by_id[r] for r in js["rows"]], atol=1e-9)

    @unittest.skipUnless(shutil.which("node"), "node is not installed")
    def test_core_js_smooth_rows_is_a_renormalised_gaussian(self):
        # The rate-by-row strip beside the raster: v0.1's per-row window rates, each averaged
        # with its neighbours under Gaussian weights that stop at 3 sigma and renormalise at the ends.
        rates = [r["rate"] for r in compute_unit(self.loaded, {
            "unit_id": 3, "alignment": "object_outcome", "pre": -1.0, "post": 1.0, "bin": 0.05, "sigma": 0.05,
            "count_window": [-0.5, 0.0], "stability": "all_complete", "recipe": {"enabled": False, "cohorts": []}})["rows"]]
        script = """
const C = require(process.argv[1]);
const values = JSON.parse(require('fs').readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify([0, 4, 15].map(s => Array.from(C.smoothRows(values, s)))
  .concat([Array.from(C.smoothRows([], 4)), Array.from(C.smoothRows([4], 4))])));
"""
        done = subprocess.run(["node", "-e", script, str(CORE_JS)], input=json.dumps(rates),
                              capture_output=True, text=True, timeout=60, check=True)
        js = json.loads(done.stdout)
        x = np.asarray(rates)
        for sigma, got in zip((0, 4, 15), js):
            reach = int(np.ceil(3 * sigma))
            want = []
            for j in range(len(x)):
                q = np.arange(max(0, j - reach), min(len(x), j + reach + 1))
                w = np.exp(-0.5 * ((q - j) / sigma) ** 2) if sigma else np.ones(len(q))
                want.append(np.sum(w * x[q]) / np.sum(w))
            np.testing.assert_allclose(got, want, atol=1e-9)
        self.assertEqual(js[3:], [[], [4]])

class PopulationWorkspaceTests(unittest.TestCase):
    """The explorer's population fit reuses v0.1's basis and v0.1's eligibility rule."""

    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        path = write_synthetic_session_file(Path(cls.temp.name))
        cls.sid = path.name.removesuffix("_session.nwb")
        cls.loaded = SessionStore([], [path], Path(cls.temp.name) / "cache").get(cls.sid)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def v01(self, method="pca", scaling="zscore"):
        request = {"unit_ids": [1, 2, 3, 4, 5, 6], "alignment": "object_outcome", "pre": -1.0, "post": 1.0, "bin": 0.05,
                   "sigma": 0.05, "count_window": [-0.5, 0.0], "stability": "all_complete", "method": method,
                   "scaling": scaling, "components": 2}
        from electro_gui.population import compute_population
        return request, compute_population(self.loaded, request)

    def fit(self, request, v01, **overrides):
        groups = [{"key": g["name"], "label": g["label"], "row_ids": [r["row_id"] for r in v01["rows"] if r["group"] == g["name"]]}
                  for g in v01["groups"]]
        body = {"unit_ids": request["unit_ids"], "alignment": request["alignment"], "policy": "all_complete",
                "pre": request["pre"], "post": request["post"], "bin": request["bin"], "sigma": request["sigma"],
                "weight": "trial", "method": request["method"], "scaling": request["scaling"],
                "components": request["components"], "groups": groups}
        body.update(overrides)
        return explorer.population_fit(self.loaded, body)

    def test_fit_reproduces_v01_means_and_variance(self):
        request, v01 = self.v01()
        got = self.fit(request, v01)
        self.assertEqual(got["active_unit_ids"], v01["active_unit_ids"])
        keep = [request["unit_ids"].index(u) for u in got["active_unit_ids"]]
        for mine, theirs in zip(got["groups"], v01["groups"]):
            np.testing.assert_allclose(mine["means"], np.array(theirs["input_means"])[:, keep], atol=1e-3)
            coords, ref = np.array(mine["coords"]), np.array(theirs["coordinates"])
            for k in range(2):  # signs are normalised in the explorer
                self.assertTrue(np.allclose(coords[:, k], ref[:, k], atol=1e-4) or np.allclose(coords[:, k], -ref[:, k], atol=1e-4))
        np.testing.assert_allclose(got["explained_variance_ratio"], v01["diagnostics"]["explained_variance_ratio"], atol=1e-6)
        np.testing.assert_allclose(got["component_r2"], got["explained_variance_ratio"], atol=1e-6)
        loadings = np.array(got["loadings"])
        for k in range(2):
            self.assertGreater(loadings[np.argmax(np.abs(loadings[:, k])), k], 0)

    def test_fit_rejects_rows_outside_the_eligibility_rule(self):
        request, v01 = self.v01()
        table = explorer.alignment_table(self.loaded, "object_outcome")
        spans = explorer_core.population_spans(self.loaded, "object_outcome", [1, 2], "all_complete")
        wide = next((rid for rid, span in zip(spans["row_id"], spans["span"]) if span and -6 - 0.4 < span[0]), None)
        with self.assertRaises(ValueError):
            self.fit(request, v01, groups=[{"key": "a", "row_ids": [table["row_id"][0], table["row_id"][0]]}])
        with self.assertRaises(ValueError):
            self.fit(request, v01, groups=[{"key": "a", "row_ids": [999999]}])
        if wide is not None:
            with self.assertRaises(ValueError):
                self.fit(request, v01, pre=-6.0, groups=[{"key": "a", "row_ids": [wide]}])
        with self.assertRaises(ValueError):
            self.fit(request, v01, unit_ids=[1])

    def test_ica_and_fa_run_with_event_weighting(self):
        for method in ("ica", "fa"):
            request, v01 = self.v01(method=method, scaling="center")
            got = self.fit(request, v01, weight="event")
            self.assertEqual(got["method"], method)
            self.assertEqual(len(got["component_r2"]), 2)
            self.assertTrue(all(np.isfinite(np.array(g["coords"])).all() for g in got["groups"]))

    def test_cumulative_variance_ends_at_the_joint_fit(self):
        for method in ("pca", "ica", "fa"):
            with self.subTest(method=method):
                request, v01 = self.v01(method=method)
                got = self.fit(request, v01, components=4)
                cum, single = np.array(got["cumulative_r2"]), np.array(got["component_r2"])
                self.assertEqual(len(cum), 4)
                self.assertAlmostEqual(cum[-1], got["reconstruction_r2"], places=5)
                self.assertTrue(np.all(np.diff(cum) >= -1e-6))
                if method != "fa":  # uncorrelated scores: the curve is the running sum of the bars
                    np.testing.assert_allclose(cum, np.cumsum(single), atol=1e-5)

    def test_component_count_is_capped_by_the_data_not_ten(self):
        request, v01 = self.v01()
        with self.assertRaisesRegex(ValueError, "nonconstant units"):  # 6 units: past the old 2-10 check
            self.fit(request, v01, components=11)
        with self.assertRaisesRegex(ValueError, f"Choose 2-{explorer.MAX_COMPONENTS} components"):
            self.fit(request, v01, components=explorer.MAX_COMPONENTS + 1)

    def test_single_trial_cloud_is_centred_on_the_trajectory(self):
        for method in ("pca", "ica", "fa"):
            for weight in ("trial", "event"):
                with self.subTest(method=method, weight=weight):
                    request, v01 = self.v01(method=method, scaling="zscore")
                    fitted = self.fit(request, v01, weight=weight)
                    groups = [{"key": g["name"], "label": g["label"], "row_ids": [r["row_id"] for r in v01["rows"] if r["group"] == g["name"]]}
                              for g in v01["groups"]]
                    body = {"unit_ids": request["unit_ids"], "alignment": "object_outcome", "policy": "all_complete",
                            "pre": -1.0, "post": 1.0, "bin": 0.05, "sigma": 0.05, "weight": weight, "method": method,
                            "scaling": "zscore", "components": 2, "groups": groups, "probe_times": [0.0, -0.37]}
                    probe = explorer.population_probe(self.loaded, body)
                    self.assertEqual(probe["unit"], weight)
                    for p in probe["probes"]:
                        self.assertEqual(p["bin_index"], int(np.floor((p["t"] + 1.0) / 0.05 + 1e-9)))
                        for mine, g in zip(p["groups"], fitted["groups"]):
                            points = np.array(mine["points"])
                            expected_n = g["trials"] if weight == "trial" else g["events"]
                            self.assertEqual(len(points), expected_n)
                            np.testing.assert_allclose(points.mean(axis=0), g["coords"][p["bin_index"]], atol=1e-4)
        with self.assertRaises(ValueError):
            explorer.population_probe(self.loaded, {**body, "probe_times": [5.0]})
        with self.assertRaises(ValueError):
            explorer.population_probe(self.loaded, {**body, "probe_times": []})

    def test_stability_masks_decode_to_eligibility(self):
        import base64
        masks = explorer.stability_masks(self.loaded)
        for unit in self.loaded.units:
            bits = base64.b64decode(masks["units"][str(unit["id"])])
            decoded = {t for i, t in enumerate(masks["trials"]) if bits[i >> 3] >> (i & 7) & 1}
            self.assertEqual(decoded, set(self.loaded.eligibility([unit["id"]], "verified_stable")[0]))
        common = explorer_core.population_spans(self.loaded, "object_outcome", [1, 2, 3], "verified_stable")["common_trials"]
        self.assertEqual(common, len(self.loaded.eligibility([1, 2, 3], "verified_stable")[0]))


class ExplorerServerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        path = write_synthetic_session_file(Path(self.temp.name))
        self.sid = path.name.removesuffix("_session.nwb")
        store = SessionStore([], [path], Path(self.temp.name) / "cache")
        self.app = Application(store, findings_dir=Path(self.temp.name) / "findings")
        self.servers = []

    def tearDown(self):
        for server, thread in self.servers:
            server.shutdown(); server.server_close(); thread.join()
        self.app.close()
        self.temp.cleanup()

    def serve(self, **kwargs):
        server = make_server(self.app, port=0, **kwargs)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.servers.append((server, thread))
        return server.server_address[1]

    def request(self, port, path, method="GET", body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
        connection.request(method, path, body=json.dumps(body) if body is not None else None,
                           headers={"Content-Type": "application/json", **(headers or {})})
        response = connection.getresponse()
        data = response.read()
        result = response.status, dict(response.getheaders()), data
        connection.close()
        return result

    def test_explorer_endpoints_findings_and_gzip(self):
        port = self.serve()
        status, _, body = self.request(port, f"/api/explorer/session?session={self.sid}")
        self.assertEqual(status, 200, body)
        summary = json.loads(body)
        self.assertEqual(summary["session_id"], self.sid)
        status, headers, body = self.request(port, f"/api/explorer/table?session={self.sid}&alignment=object_outcome",
                                             headers={"Accept-Encoding": "gzip"})
        self.assertEqual(status, 200)
        table = json.loads(gzip.decompress(body) if headers.get("Content-Encoding") == "gzip" else body)
        self.assertGreater(table["n"], 0)
        status, _, body = self.request(port, f"/api/explorer/raster?session={self.sid}&alignment=object_outcome&unit=1&policy=all_complete&lo=-1&hi=1")
        self.assertEqual(status, 200, body)
        self.assertEqual(json.loads(body)["n"], table["n"])
        status, _, body = self.request(port, f"/api/explorer/raster?session={self.sid}&alignment=object_outcome&unit=1&policy=bogus&lo=-1&hi=1")
        self.assertEqual(status, 400)
        status, _, _ = self.request(port, f"/api/explorer/table?session={self.sid}&alignment=nope")
        self.assertEqual(status, 404)
        status, _, body = self.request(port, f"/api/explorer/behavior?session={self.sid}")
        self.assertEqual(status, 200, body)
        self.assertGreater(len(json.loads(body)["objects"]["t"]), 0)
        status, _, body = self.request(port, f"/api/explorer/spiketrain?session={self.sid}&unit=1")
        self.assertEqual(status, 200, body)
        train = json.loads(body)
        self.assertEqual((train["unit"]["id"], len(train["dt"])), (1, train["n"]))
        self.assertGreater(train["n"], 0)
        status, _, _ = self.request(port, f"/api/explorer/spiketrain?session={self.sid}&unit=abc")
        self.assertEqual(status, 400)
        status, _, body = self.request(port, "/api/findings", "POST", {"title": "demo", "state": {"session": self.sid, "unit": 1},
                                                                       "evidence": {"session_id": self.sid}})
        self.assertEqual(status, 201, body)
        saved = json.loads(body)
        status, _, body = self.request(port, "/api/findings")
        self.assertEqual([f["state"] for f in json.loads(body)["findings"]], [{"session": self.sid, "unit": 1}])
        self.request(port, f"/api/findings/{saved['id']}", "POST", {"delete": True})
        self.assertEqual(json.loads(self.request(port, "/api/findings")[2])["findings"], [])
        status, _, body = self.request(port, f"/api/explorer/popspans?session={self.sid}&alignment=object_outcome&units=1,2&policy=all_complete")
        self.assertEqual(status, 200, body)
        spans = json.loads(body)
        self.assertEqual(spans["n"], table["n"])
        status, _, body = self.request(port, f"/api/explorer/stability?session={self.sid}")
        self.assertEqual(status, 200, body)
        self.assertIn("1", json.loads(body)["units"])
        status, _, body = self.request(port, f"/api/explorer/stable_roster?session={self.sid}")
        self.assertEqual(status, 200, body)
        rows = [rid for rid, span in zip(spans["row_id"], spans["span"]) if span and -1.4 >= span[0] and 1.4 <= span[1]]
        fit = {"session_id": self.sid, "unit_ids": [1, 2, 3], "alignment": "object_outcome", "policy": "all_complete",
               "pre": -1, "post": 1, "bin": 0.05, "sigma": 0.02, "weight": "event", "method": "pca", "scaling": "zscore",
               "components": 2, "groups": [{"key": "all", "label": "all", "row_ids": rows}]}
        status, _, body = self.request(port, "/api/explorer/popfit", "POST", fit)
        self.assertEqual(status, 200, body)
        self.assertEqual(len(json.loads(body)["groups"][0]["coords"]), 40)
        status, _, body = self.request(port, "/api/explorer/popfit", "POST", {**fit, "groups": [{"key": "x", "row_ids": [123456]}]})
        self.assertEqual(status, 400, body)
        status, _, body = self.request(port, "/api/explorer/popprobe", "POST", {**fit, "probe_times": [0.0]})
        self.assertEqual(status, 200, body)
        self.assertEqual(len(json.loads(body)["probes"][0]["groups"][0]["points"]), len(rows))
        status, _, body = self.request(port, "/")
        self.assertEqual(status, 200)
        self.assertIn(b"explorer.js", body)
        status, _, body = self.request(port, "/classic/")
        self.assertEqual(status, 200)
        self.assertIn(b"/classic/app.js", body)

    def test_train_raster_http_representation_and_format_validation(self):
        port = self.serve()
        args = f"?session={self.sid}&alignment=object_outcome&unit=1&policy=all_complete&lo=-1&hi=1"
        path = "/api/explorer/raster" + args
        status, headers, data = self.request(port, path + "&format=train", headers={"Accept-Encoding": "gzip"})
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "application/octet-stream")
        self.assertEqual(headers["Content-Encoding"], "gzip")
        packet = gzip.decompress(data)
        status, headers, data = self.request(port, path + "&format=train")
        self.assertEqual(status, 200)
        self.assertNotIn("Content-Encoding", headers)
        self.assertEqual(data, packet)
        expected = explorer.unit_raster(self.app._loaded(self.sid), "object_outcome", 1, "all_complete", -1., 1., train=True)
        self.assertEqual(packet, expected)
        status, headers, data = self.request(port, path)
        self.assertEqual(status, 200)
        self.assertTrue(headers["Content-Type"].startswith("application/json"))
        self.assertEqual(json.loads(data), self.app.explore("raster", parse_qs(args[1:])))
        for suffix in ("&format=other", "&format=", "&format", "&format=train&format=other",
                       "&format=train&format=train", "&format=train&format="):
            status, _, data = self.request(port, path + suffix)
            self.assertEqual(status, 400, suffix)
            self.assertIn("format", json.loads(data)["error"])
        status, _, _ = self.request(port, "/api/explorer/open" + args + "&format=train")
        self.assertEqual(status, 400)
        status, _, data = self.request(port, "/api/explorer/open" + args)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(data)["raster"], self.app.explore("raster", parse_qs(args[1:])))

    @unittest.skipUnless(shutil.which("node"), "node is not installed")
    def test_core_js_decode_unit_view_matches_json_raster_and_spiketrain(self):
        loaded = self.app._loaded(self.sid)
        pkt = explorer.unit_raster(loaded, "object_outcome", 1, "all_complete", -1.0, 1.0, train=True)
        expected_raster = explorer.unit_raster(loaded, "object_outcome", 1, "all_complete", -1.0, 1.0)
        expected_train = explorer.spike_train(loaded, 1)
        script = """
const fs = require('fs');
const C = require(process.argv[1]);
const buf = fs.readFileSync(0);
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const {raster, train} = C.decodeUnitView(ab);
process.stdout.write(JSON.stringify({
  n: raster.n, span: raster.span, status: raster.status,
  spikes: raster.spikesT.map(a => Array.from(a)),
  train: Array.from(train),
}));
"""
        done = subprocess.run(["node", "-e", script, str(CORE_JS)], input=pkt, capture_output=True, timeout=60, check=True)
        got = json.loads(done.stdout)
        self.assertEqual(got["n"], expected_raster["n"])
        self.assertEqual(got["span"], expected_raster["span"])
        self.assertEqual(got["status"], expected_raster["status"])
        self.assertEqual(len(got["spikes"]), len(expected_raster["spikes"]))
        for a, b in zip(got["spikes"], expected_raster["spikes"]):
            np.testing.assert_allclose(a, b, atol=1e-12, rtol=0)
        np.testing.assert_allclose(got["train"], np.cumsum(expected_train["dt"]) * expected_train["tick_s"], atol=1e-12, rtol=0)

    def test_restarted_http_open_prefetches_packed_and_json_followups_from_disk(self):
        self.app.warm_default(self.sid)
        store = self.app.store
        self.app.close()
        self.app = Application(SessionStore([], store.session_files, store.cache_dir))
        port = self.serve()
        query = f"?session={self.sid}&alignment=object_outcome&policy=verified_stable&lo=-3&hi=2.5"
        started, resume, finished = threading.Event(), threading.Event(), threading.Event()
        read = self.app._read_followups

        def delayed(*args):
            started.set()
            if resume.wait(timeout=5):
                read(*args)
                finished.set()

        with mock.patch.object(self.app.store, "get", side_effect=AssertionError("unexpected NWB load")), \
                mock.patch.object(self.app, "_read_followups", side_effect=delayed):
            try:
                status, _, data = self.request(port, "/api/explorer/open" + query)
                self.assertEqual(status, 200)
                unit = json.loads(data)["raster"]["unit"]["id"]
                self.assertTrue(started.wait(5))
            finally:
                resume.set()
            self.assertTrue(finished.wait(5))
            with mock.patch.object(self.app.response_cache, "read", side_effect=AssertionError("unexpected disk read")):
                for route in ("behavior", "spiketrain", "table", "raster"):
                    url = "/api/explorer/" + route + query + f"&unit={unit}"
                    if route == "raster":
                        url += "&format=train"
                    self.assertEqual(self.request(port, url)[0], 200)

    def test_warmup_and_navigation_share_an_inflight_open_without_disk(self):
        self.app.response_cache.enabled = False
        building, joined = threading.Event(), threading.Event()
        opens = []
        original = self.app._explore_loaded

        class TrackedFuture(Future):
            def result(self, timeout=None):
                joined.set()
                return super().result(timeout=5)

        def build(loaded, what, query):
            if what == "open":
                opens.append(loaded.session_id)
                building.set()
                self.assertTrue(joined.wait(5))
            return original(loaded, what, query)

        with mock.patch("electro_gui.server.Future", TrackedFuture), \
                mock.patch.object(self.app, "_explore_loaded", side_effect=build), ThreadPoolExecutor(2) as pool:
            warm = pool.submit(self.app.warm_default, self.sid)
            self.assertTrue(building.wait(5))
            query = parse_qs(f"session={self.sid}&alignment=object_outcome&policy=verified_stable&lo=-3&hi=2.5")
            view = json.loads(gzip.decompress(self.app.explorer_response("open", query)))
            warm.result(timeout=5)
        self.assertEqual(opens, [self.sid])
        self.assertEqual(view["summary"]["session_id"], self.sid)
        self.assertFalse(self.app.open_requests)
        with mock.patch.object(self.app.store, "get", side_effect=AssertionError("unexpected NWB load")):
            notes = self.app.explorer_response("unit-notes", query)
        self.assertEqual(notes["units"], {})

    def test_index_inlines_exact_catalog_and_preloads_the_default_open(self):
        port = self.serve()
        sid = "a & b/<example>"
        sessions = [{"id": sid, "path": "/data/</script>"}]
        with mock.patch.object(self.app.store, "catalog", return_value=sessions):
            _, _, page = self.request(port, "/")
            _, _, api = self.request(port, "/api/catalog")
        page = page.decode()
        data = re.search(r'<script type="application/json" id="catalog-data">(.*?)</script>', page)[1]
        self.assertEqual(json.loads(data), json.loads(api))
        self.assertNotIn("<", data)
        link = re.search(r'<link rel="preload" as="fetch" crossorigin href="([^"]+)">', page)[1]
        self.assertEqual(html.unescape(link), "/api/explorer/open?session=a%20%26%20b%2F%3Cexample%3E"
                         "&alignment=object_outcome&policy=verified_stable&lo=-3&hi=2.5")
        with mock.patch.object(self.app.store, "catalog", return_value=[]):
            self.assertNotIn(b'rel="preload"', self.request(port, "/index.html")[2])

    def test_cache_hit_reads_live_unit_notes_without_opening_nwb(self):
        query = {"session": [self.sid]}
        self.app.explorer_response("session", query)
        store = self.app.store
        folder = Path(self.temp.name) / "notes"
        folder.mkdir()
        restarted = Application(SessionStore([], store.session_files, store.cache_dir), unit_notes_dir=folder)
        self.addCleanup(restarted.close)
        with mock.patch.object(restarted.store, "get", side_effect=AssertionError("unexpected NWB load")):
            for value in ("first", "edited"):
                (folder / f"{self.sid}.json").write_text(json.dumps({"schema": "result-viewer.notebook/1",
                    "session_id": self.sid, "units": {"1": {"unit_id": 1, "note": value}}}))
                notes = restarted.explorer_response("unit-notes", query)
                self.assertEqual(notes["units"]["1"]["note"], value)

    def test_keepalive_reuses_get_connection_and_closes_on_unexpected_body(self):
        conn = http.client.HTTPConnection("127.0.0.1", self.serve(), timeout=5)
        self.addCleanup(conn.close)
        conn.request("GET", "/api/catalog")
        conn.getresponse().read()
        sock = conn.sock
        self.assertIsNotNone(sock)
        conn.request("GET", "/api/catalog")
        conn.getresponse().read()
        self.assertIs(conn.sock, sock)
        conn.request("GET", "/api/catalog", body=b"unexpected")
        rejected = conn.getresponse()
        self.assertEqual((rejected.status, rejected.getheader("Connection")), (400, "close"))
        rejected.read()
        self.assertIsNone(conn.sock)

    def test_open_bundle_matches_endpoints_and_survives_restart(self):
        port = self.serve()
        params = f"session={self.sid}&alignment=trial_initiation&unit=2&policy=all_complete&lo=-2&hi=1"

        def get(name):
            status, _, body = self.request(port, f"/api/explorer/{name}?{params}")
            self.assertEqual(status, 200, body)
            return json.loads(body)

        bundle = get("open")
        for part, endpoint in (("summary", "session"), ("table", "table"), ("raster", "raster")):
            self.assertEqual(bundle[part], get(endpoint))
        self.assertEqual(bundle["raster"]["unit"]["id"], 2)
        original = self.app.store
        restarted = Application(SessionStore([], original.session_files, original.cache_dir))
        self.addCleanup(restarted.close)
        with mock.patch.object(restarted.store, "get", side_effect=AssertionError("unexpected NWB load")):
            self.assertEqual(json.loads(gzip.decompress(restarted.explorer_response("open", parse_qs(params)))), bundle)

    def test_fresh_tab_and_saved_unit_reuse_one_verified_bundle(self):
        query = {"session": [self.sid], "alignment": ["object_outcome"], "lo": ["-1"], "hi": ["1"],
                 "policy": ["all_complete"]}
        first = self.app.explorer_response("open", query)
        unit = json.loads(gzip.decompress(first))["raster"]["unit"]["id"]
        with mock.patch.object(self.app.store, "get", side_effect=AssertionError("unexpected NWB load")):
            self.assertEqual(first, self.app.explorer_response("open", query))
            self.assertEqual(first, self.app.explorer_response("open", {**query, "unit": [str(unit)]}))

    def test_unfingerprinted_loader_dependency_prevents_ram_and_disk_reuse(self):
        loaded = self.app._loaded(self.sid)
        extra = Path(self.temp.name) / "custom_loader.py"
        extra.write_text("# external loader dependency")
        loaded.code_paths.append(extra)
        query = parse_qs(f"session={self.sid}&alignment=object_outcome&policy=all_complete&lo=-1&hi=1")
        self.app.explorer_response("open", query)
        self.assertFalse(self.app.recent_opens)
        self.assertFalse(self.app.recent_rosters)
        self.assertFalse(self.app.response_cache.root.exists())

    def test_nwb_and_label_changes_invalidate_explorer_responses(self):
        store = self.app.store
        path = Path(store.catalog()[0]["path"])
        directory = Path(self.temp.name) / "labels"
        directory.mkdir()
        self.app.labels_dir = directory
        query = {"session": [self.sid]}
        def summary():
            return json.loads(gzip.decompress(self.app.explorer_response("session", query)))

        first = summary()
        label = directory / f"{self.sid}_observations.json"
        with mock.patch.object(store, "get", wraps=store.get) as get:
            self.assertEqual(summary(), first)
            get.assert_not_called()
            label.write_text("{}")
            summary()
            self.assertEqual(get.call_count, 1)
            stamp = label.stat()
            label.write_text("[]")
            os.utime(label, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
            self.assertEqual(label.stat().st_size, stamp.st_size)
            summary()
            self.assertEqual(get.call_count, 2)
            other_dir = directory.with_name("other-labels")
            other_dir.mkdir()
            self.app.labels_dir = other_dir
            summary()
            self.assertEqual(get.call_count, 3)
            # A replacement with the original size and mtime still has a new inode.
            other = path.with_suffix(".replacement")
            shutil.copy2(path, other)
            before = signature(path)
            os.replace(other, path)
            after = signature(path)
            self.assertEqual(before[2:4], after[2:4])
            self.assertNotEqual(before[1], after[1])
            self.assertEqual(summary(), first)
            self.assertEqual(get.call_count, 4)
            with path.open("ab") as f:
                f.write(b"checksum change")
            self.assertEqual(summary()["source"]["sha256"], hashlib.sha256(path.read_bytes()).hexdigest())
            self.assertEqual(get.call_count, 5)

    def test_cache_rejects_changed_code_corrupt_and_misplaced_entries(self):
        root = Path(self.temp.name)
        package = root / "project" / "code"
        package.mkdir(parents=True)
        module = package / "transform.py"
        module.write_text("VERSION = 1")
        cache = ExplorerCache(root / "cache", [package])
        source = cache.source(self.app.store, self.sid, None)
        key = cache.key(source, self.sid, "session", {})
        other_key = cache.key(source, self.sid, "behavior", {})
        body = GzipBody.from_json({"value": 42})
        cache.write(key, "a" * 64, body)
        self.assertEqual(cache.read(key), body)
        file = cache.root / key.hex()
        shutil.copyfile(file, cache.root / other_key.hex())
        self.assertIsNone(cache.read(other_key))
        file.write_bytes(file.read_bytes()[:-1])
        self.assertIsNone(cache.read(key))
        module.write_text("VERSION = 2")
        with self.assertRaisesRegex(ValueError, "code changed"):
            cache.check_code()
        restarted = ExplorerCache(root / "cache", [package])
        self.assertNotEqual(restarted.key(source, self.sid, "session", {}), key)

    def test_cache_enforces_lru_and_skips_oversized_entries(self):
        cache = self.app.response_cache
        keys = [bytes([n]) * 32 for n in range(4)]
        cache.limit = 2 * 8192
        body = os.urandom(7900)
        for key in keys[:2]:
            cache.write(key, "0" * 64, body)
        os.utime(cache.root / keys[1].hex(), (1, 1))
        self.assertEqual(cache.read(keys[0]), body)
        cache.write(keys[2], "0" * 64, body)
        cache.write(keys[3], "0" * 64, body * 3)
        self.assertEqual([cache.read(k) is not None for k in keys], [True, False, True, False])
        self.assertLessEqual(sum(p.stat().st_size for p in cache.root.iterdir()), cache.limit)

    def test_lan_mode_requires_token(self):
        with self.assertRaises(ValueError):
            make_server(self.app, host="0.0.0.0", port=0)
        port = self.serve(token="s3cret")
        status, _, _ = self.request(port, "/api/catalog")
        self.assertEqual(status, 403)
        status, headers, _ = self.request(port, "/api/catalog?token=wrong")
        self.assertEqual(status, 403)
        status, headers, _ = self.request(port, "/api/catalog?token=s3cret")
        self.assertEqual(status, 200)
        self.assertIn("electro_token=s3cret", headers.get("Set-Cookie", ""))
        status, _, _ = self.request(port, "/api/catalog", headers={"Cookie": "electro_token=s3cret", "Host": "192.168.1.5:8765"})
        self.assertEqual(status, 200)

    def test_token_on_loopback_serves_behind_an_https_proxy(self):
        # tailscale serve forwards https://<host>:8443 to a loopback server: the Host header
        # is the public name and the browser's Origin is https, so neither may trip the guards.
        port = self.serve(token="s3cret")
        proxied = {"Host": "mac.tail.ts.net:8443", "Origin": "https://mac.tail.ts.net:8443"}
        status, _, _ = self.request(port, "/api/catalog?token=s3cret", headers=proxied)
        self.assertEqual(status, 200)
        status, _, _ = self.request(port, "/api/catalog", headers=proxied)
        self.assertEqual(status, 403)
        status, _, _ = self.request(port, "/api/catalog?token=s3cret",
                                   headers={"Host": "mac.tail.ts.net:8443", "Origin": "https://evil.example"})
        self.assertEqual(status, 403)

    def test_tailnet_owner_needs_no_token(self):
        # tailscale serve forwards the device's Host and adds Tailscale-User-Login for the
        # tailnet user; this node's owner is let in on that alone, nobody else.
        port = self.serve(tailnet=_Tailnet())
        node = {"Host": "mac.tail.ts.net:8443", "Origin": "https://mac.tail.ts.net:8443"}
        owner = {**node, "Tailscale-User-Login": "owner@example.com"}
        self.assertEqual(self.request(port, "/api/catalog", headers=owner)[0], 200)
        status, headers, body = self.request(port, "/api/findings", "POST", {"title": "t", "state": {"session": self.sid, "unit": 1},
                                                                            "evidence": {"session_id": self.sid}}, owner)
        self.assertEqual(status, 201, body)
        self.assertNotIn("Set-Cookie", headers)
        self.assertEqual(self.request(port, "/api/catalog")[0], 200)  # this Mac's browser, as before
        refused = [node,  # no tailnet identity (a tagged device)
                   {**node, "Tailscale-User-Login": "someone@example.com"},  # another tailnet user
                   {"Host": "evil.example", "Tailscale-User-Login": "owner@example.com"},  # DNS rebinding
                   {**owner, "Origin": "https://evil.example"},
                   {"Tailscale-User-Login": "someone@example.com"}]  # loopback Host, wrong login
        for headers in refused:
            self.assertEqual(self.request(port, "/api/catalog", headers=headers)[0], 403, headers)
        unknown = self.serve(tailnet=_Tailnet(owner=None, names=()))  # tailscale CLI missing or down
        self.assertEqual(self.request(unknown, "/api/catalog", headers=owner)[0], 403)

    def test_tailnet_identity_is_not_trusted_off_loopback(self):
        # On --lan anyone on the network can send Tailscale-User-Login; only the token counts there.
        with mock.patch("electro_gui.server.ThreadingHTTPServer") as fake:
            make_server(self.app, host="0.0.0.0", port=0, token="s3cret", tailnet=_Tailnet())
        handler_class = fake.call_args.args[1]
        handler = handler_class.__new__(handler_class)
        handler.path = "/api/catalog"
        handler.headers = {"Host": "mac.tail.ts.net:8443", "Tailscale-User-Login": "owner@example.com"}
        sent = []
        handler._send = lambda body, status=200, **_: sent.append(status)
        self.assertFalse(handler._local_request())
        self.assertEqual(sent, [403])

    def test_tailnet_reads_this_nodes_name_and_owner(self):
        from electro_gui.server import Tailnet
        status = {"Self": {"DNSName": "Mac.tail.ts.net.", "UserID": 7}, "User": {"7": {"LoginName": "owner@example.com"}}}
        done = subprocess.CompletedProcess([], 0, stdout=json.dumps(status), stderr="")
        with mock.patch("electro_gui.server.shutil.which", return_value="/usr/bin/tailscale"), \
                mock.patch("electro_gui.server.subprocess.run", return_value=done) as run:
            tailnet = Tailnet()
            self.assertEqual((tailnet.owner, tailnet.names), ("owner@example.com", {"mac.tail.ts.net"}))
            self.assertEqual(Tailnet("other@example.com").owner, "other@example.com")  # --owner wins
        self.assertEqual(run.call_args.args[0], ["/usr/bin/tailscale", "status", "--json"])

    def test_cli_hands_the_owner_to_the_server(self):
        import argparse
        from electro_gui import cli
        args = cli.add_arguments(argparse.ArgumentParser()).parse_args(
            ["--data-root", self.temp.name, "--cache-dir", self.temp.name, "--findings-dir", str(Path(self.temp.name) / "f"),
             "--no-browser", "--port", "0", "--owner", "owner@example.com"])
        with mock.patch("electro_gui.server.make_server", side_effect=OSError("stop")) as fake, \
                mock.patch("electro_gui.server.Tailnet._read", return_value=None), self.assertRaises(SystemExit):
            cli.run(args)
        self.assertIsNone(fake.call_args.kwargs["token"])
        self.assertEqual(fake.call_args.kwargs["tailnet"].owner, "owner@example.com")

    def test_explicit_token_is_kept_on_a_loopback_host(self):
        import argparse
        from unittest import mock
        from electro_gui import cli
        args = cli.add_arguments(argparse.ArgumentParser()).parse_args(
            ["--data-root", self.temp.name, "--cache-dir", self.temp.name, "--findings-dir", str(Path(self.temp.name) / "f"),
             "--no-browser", "--port", "0", "--token", "fixed"])
        with mock.patch("electro_gui.server.make_server", side_effect=OSError("stop")) as fake, self.assertRaises(SystemExit):
            cli.run(args)
        self.assertEqual(fake.call_args.kwargs["token"], "fixed")
        args.token = None
        with mock.patch("electro_gui.server.make_server", side_effect=OSError("stop")) as fake, self.assertRaises(SystemExit):
            cli.run(args)
        self.assertIsNone(fake.call_args.kwargs["token"])  # plain loopback stays token-free


if __name__ == "__main__":
    unittest.main()
