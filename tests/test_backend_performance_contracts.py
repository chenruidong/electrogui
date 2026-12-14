"""Differential tests for the explorer's accelerated paths and restart cache."""
import gzip
import json
import os
import struct
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import numpy as np

from electro_gui import explorer, server
from electro_gui.explorer_cache import ExplorerCache
from electro_gui.spike_bins import WindowBins, smooth_counts
from imitation_phys import explorer_core as reference
from imitation_phys.session_store import SessionStore
from imitation_phys.synthetic_session import write_synthetic_session_file


def decode_unit_packet(packet):
    """Independent wire reader. Return raster metadata, float64 rows and lane tick deltas."""
    tag, size = struct.unpack_from("<4sI", packet)
    meta = json.loads(packet[8:8 + size])
    offset = 8 + (size + 7) // 8 * 8
    decimals, tick_s = meta.pop("decimals"), meta.pop("tick_s")
    scale = 10 ** decimals
    if tag == b"EGT1":
        anchors = np.frombuffer(packet, "<f8", meta["n"], offset)
        spikes = np.frombuffer(packet, "<f8", offset=offset + anchors.nbytes)
        lo, hi = meta["window"]
        rows = [np.round(spikes[(spikes >= a + lo) & (spikes < a + hi)] - a, decimals) for a in anchors]
        ticks = np.rint(spikes / tick_s).astype(np.int64)
    else:
        assert tag == b"EGT2"
        clock = meta.pop("clock")
        n, width = clock["size"], clock["width"]
        data = memoryview(packet)
        ticks = np.full(n, clock["first"], dtype=np.int64)
        for i in range(n):
            delta = int.from_bytes(data[offset + i:offset + width * n:n], "little")
            ticks[i] = (ticks[i - 1] if i else clock["first"]) + delta
        offset += n * width
        def bits(count):
            nonlocal offset
            byte_count = (count + 7) // 8
            block = data[offset:offset + byte_count]
            offset += byte_count
            return np.unpackbits(block, bitorder="little")[:count]
        ties = bits(n)
        rows = []
        for anchor, start, count, before in zip(clock["anchors"], clock["starts"], clock["lengths"], clock["before"]):
            relative = (ticks[start:start + count] - anchor + bits(count)) / scale
            relative[(relative == 0) & (np.arange(start, start + count) < before)] = -0.
            rows.append(relative)
        assert offset == len(data)
        ratio = round(tick_s * scale)
        ticks = (ticks + ratio // 2) // ratio - ties
    return meta, rows, np.diff(ticks, prepend=0).tolist()


class ComputeContracts(unittest.TestCase):
    def test_unit_wire_reconstructs_both_clocks_bit_for_bit(self):
        near = [-1., -.00015, -.00005, -.000015, -.000005, -.000001, 0., .000005, .000015, .00005,
                np.nextafter(1., -np.inf), 1., np.nan, np.inf, -np.inf]
        for tag, anchors, spikes in (
            (b"EGT2", [0., .02123, 2.], near * 2),
            (b"EGT2", [], near),
            (b"EGT2", [0., .1], []),
            (b"EGT1", [0., .02123], near + [50000.]),  # delta exceeds uint32
            (b"EGT1", [0.] * 18, near),               # overlapping windows
            (b"EGT1", [0.], [-0., 0.]),               # signs differ at the exact anchor
            (b"EGT1", [1.e11], [1.e11, 1.e11 + .25]),
        ):
            with self.subTest(tag=tag, rows=len(anchors), spikes=len(spikes)):
                rows = [dict(t=a, trial=1, row_id=i, event="align") for i, a in enumerate(anchors)]
                loaded = SimpleNamespace(session_id="wire", units=[dict(id=1)], trials=[dict(id=1, start=0.,
                                         stop=3., complete=True)], rows=rows, alignments=["align"], duration_s=3.,
                                         spikes=lambda _: np.array(spikes[::-1]), _check=lambda: None,
                                         eligibility=lambda *args: ({1}, {}))
                args = (loaded, "align", 1, "all_complete", -1., 1.)
                packet = explorer.unit_raster(*args, train=True)
                self.assertEqual(packet[:4], tag)
                metadata, packed_rows, deltas = decode_unit_packet(packet)
                raster = explorer.unit_raster(*args)
                self.assertEqual(metadata, {k: v for k, v in raster.items() if k != "spikes"})
                self.assertEqual(len(packed_rows), len(raster["spikes"]))
                for decoded, expected in zip(packed_rows, raster["spikes"]):
                    self.assertEqual(decoded.tobytes(), np.asarray(expected, dtype=float).tobytes())
                self.assertEqual(deltas, explorer.spike_train(loaded, 1)["dt"])

    def test_large_raster_reuses_only_complete_rows_within_the_cache_budget(self):
        rows = [dict(t=t) for t in (0., 1., 2.)]
        spikes = np.array([0., .1, .2, 1., 1.1, 2., 2.1])
        state = {}
        with mock.patch.object(explorer, "_RASTER_CACHE_SPIKES", 3):
            first = explorer._raster_windows(state, rows, 1, spikes, 0., .5)
            second = explorer._raster_windows(state, rows, 1, spikes, 0., .5)
        self.assertEqual(first, second)
        self.assertIs(first[0], second[0])
        self.assertIsNot(first[1], second[1])
        self.assertEqual(len(state["raster_windows"][2]), 1)
        for t, window in zip((0., 1., 2.), second):
            np.testing.assert_array_equal(window, np.round(spikes[(spikes >= t) & (spikes < t + .5)] - t, 5))

    def test_exact_event_bins_with_overlapping_unsorted_windows_and_boundary_spikes(self):
        rng = np.random.default_rng(76)
        for offset in (0., 4321., 2.**47):
            for sigma in (0., .043):
                pre, bin_s = -.31, .02
                n, radius, kernel, _ = reference.grid(pre, .47, bin_s, sigma)
                anchors = offset + np.array([.81, .07, .81, .29, -.3])
                windows = WindowBins(anchors, (pre, bin_s, n, radius))
                abs_edges = (anchors[:, None] + windows.edges).ravel()
                edge = abs_edges[::19]
                for sample in ([], [np.nan, np.inf, -np.inf], [*edge, *edge, *np.nextafter(edge, -np.inf),
                               *np.nextafter(edge, np.inf)], rng.uniform(-.8, 1.8, 4000) + offset):
                    spikes = np.sort(sample)
                    counts = windows._count(spikes).toarray()
                    expected = np.diff(np.searchsorted(spikes, abs_edges).reshape(len(anchors), -1), axis=1)
                    np.testing.assert_array_equal(counts, expected)
                    np.testing.assert_allclose(smooth_counts(counts, n, bin_s, kernel),
                                               reference.row_rates(spikes, anchors, pre, bin_s, n, radius, kernel),
                                               rtol=0, atol=1e-12)
                    weights = np.full((1, len(anchors)), 1. / len(anchors))
                    np.testing.assert_allclose(smooth_counts(weights @ counts, n, bin_s, kernel),
                                               reference.group_means(spikes, anchors, weights, pre, bin_s, n, radius, kernel),
                                               rtol=0, atol=1e-12)

    def test_eligible_spans_match_pipeline_for_irregular_trials_and_ties(self):
        rng = np.random.default_rng(12)
        trials = [dict(id=i, start=float(i - 2), stop=float(i + 1), complete=i % 6 != 0) for i in range(25)]
        trials.extend([dict(id=4, start=19., stop=22., complete=True), dict(id=78, start=None, stop=9., complete=True)])
        rng.shuffle(trials)
        loaded = SimpleNamespace(trials=trials, duration_s=17.)
        rows = [dict(t=t, trial=i) for i in range(25) for t in (i - 2., i + 1e-9, i + 1., 17., -.5)]
        for _ in range(12):
            eligible = set(rng.choice(25, 18, replace=False).tolist())
            self.assertEqual(explorer.eligible_spans(loaded, rows, eligible),
                             reference.eligible_spans(loaded, rows, eligible))

    def test_batched_roster_matches_pipeline_including_ties_and_provenance(self):
        rng = np.random.default_rng(244)
        loaded = SimpleNamespace(session_id="fixture", session=object(), cache_dir=None, _check=lambda: None,
                                 trials=[dict(id=t, complete=(t % 5 != 0)) for t in range(24)],
                                 units=[dict(id=u, quality="other" if u % 7 == 0 else "SUA") for u in range(36)])
        for p in (0., .1, .5, .9, 1.):
            choices = [np.flatnonzero(rng.uniform(size=24) < p).tolist() for _ in range(11)]
            masks = {u["id"]: choices[u["id"] % 11] for u in loaded.units}
            stability = SimpleNamespace(stable_trials=masks, cache_key="id", summary={"source_nwb": "fixture"})
            with mock.patch.object(reference, "get_session_stability", return_value=stability), \
                    mock.patch("imitation_phys.session_stability.get_session_stability", return_value=stability):
                self.assertEqual(explorer.stable_roster(loaded), reference.select_stable_population(loaded))


class CacheContracts(unittest.TestCase):
    def test_warm_default_survives_restart_for_all_first_view_requests(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = write_synthetic_session_file(root)
            sid = path.name.removesuffix("_session.nwb")
            def app():
                result = server.Application(SessionStore([], [path], root / "cache"))
                self.addCleanup(result.close)
                return result
            first = app()
            first.warm_default(sid)
            fresh = app()
            query = {k: [v] for k, v in server.default_open_params(sid).items()}
            with mock.patch.object(fresh.store, "get", side_effect=AssertionError("unexpected NWB load")):
                bundle = json.loads(gzip.decompress(fresh.explorer_response("open", query)))
                query["unit"] = [str(bundle["raster"]["unit"]["id"])]
                for endpoint in ("table", "raster", "behavior", "spiketrain", "stability"):
                    body = fresh.explorer_response(endpoint, query)
                    self.assertEqual(json.loads(gzip.decompress(body)), first.explore(endpoint, query))
                wire_query = {**query, "format": ["train"]}
                packet = gzip.decompress(fresh.explorer_response("raster", wire_query))
                self.assertEqual(packet, first.explore("raster", wire_query))

    def test_packed_raster_cache_respects_labels_nwb_and_loader_dependencies(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = write_synthetic_session_file(root)
            sid = path.name.removesuffix("_session.nwb")
            labels = root / "labels"
            labels.mkdir()
            app = server.Application(SessionStore([], [path], root / "cache", labels_dir=labels), labels_dir=labels)
            self.addCleanup(app.close)
            query = {k: [v] for k, v in server.default_open_params(sid).items()}
            query.update(unit=["1"], format=["train"])
            def packet():
                return app.explorer_response("raster", query)

            with mock.patch.object(explorer, "unit_raster", wraps=explorer.unit_raster) as compute:
                first = packet()
                with mock.patch.object(app.response_cache, "read", side_effect=AssertionError("unexpected disk read")):
                    self.assertIs(first, packet())
                    with mock.patch.object(app.response_cache, "check_code", side_effect=ValueError("code changed")):
                        with self.assertRaisesRegex(ValueError, "code changed"):
                            packet()
                self.assertEqual(compute.call_count, 1)
                replacement = path.with_suffix(".copy")
                replacement.write_bytes(path.read_bytes())
                replacement.replace(path)
                packet()
                self.assertEqual(compute.call_count, 2)
                (labels / "changed.json").write_text("{}")
                app._loaded(sid).code_paths.append(root / "external_loader.py")
                body = packet()
                self.assertFalse(body.reusable)
                packet()
                self.assertEqual(compute.call_count, 4)
                cache = app.response_cache
                key = cache.key(cache.source(app.store, sid, labels), sid, "raster", query)
                self.assertNotIn(key, app.response_bodies)
                self.assertIsNone(cache.read(key))
                with mock.patch.object(cache, "check_code", side_effect=ValueError("Explorer code changed")):
                    with self.assertRaisesRegex(ValueError, "code changed"):
                        packet()

    def test_population_response_binds_full_request_labels_and_loader_dependencies(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = write_synthetic_session_file(root)
            sid = path.name.removesuffix("_session.nwb")
            labels = root / "labels"
            labels.mkdir()
            app = server.Application(SessionStore([], [path], root / "cache", labels_dir=labels), labels_dir=labels)
            self.addCleanup(app.close)
            req = {"session_id": sid, "probe_times": [0.]}
            with mock.patch.object(explorer, "population_probe", return_value={"points": []}) as compute:
                first = app.population_response("popprobe", req)
                self.assertEqual(app.population_response("popprobe", req), first)
                self.assertEqual(compute.call_count, 1)
                app.population_response("popprobe", {**req, "probe_times": [.5]})
                self.assertEqual(compute.call_count, 2)
                (labels / "new.json").write_text("{}")
                loaded = app._loaded(sid)
                loaded.code_paths.append(root / "external_loader.py")
                app.population_response("popprobe", req)
                app.population_response("popprobe", req)
                self.assertEqual(compute.call_count, 4)

    def test_cached_source_tracks_root_precedence_and_symlink_retargets(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sid = "session"
            roots = [root / str(i) for i in range(2)]
            files = [r / sid / "analysis" / "nwb" / (sid + "_session.nwb") for r in roots]
            for p in files:
                p.parent.mkdir(parents=True)
            files[1].touch()
            store = SessionStore(roots, [], root / "cache")
            cache = ExplorerCache(store.cache_dir, server._PACKAGES.values())
            self.assertEqual(cache.source(store, sid, None)[0], str(files[1].resolve()))
            with mock.patch.object(store, "catalog", side_effect=AssertionError("unexpected full scan")):
                cache.source(store, sid, None)
            files[0].touch()
            self.assertEqual(cache.source(store, sid, None)[0], str(files[0].resolve()))
            files[0].unlink()
            wrong = root / "wrong.nwb"
            wrong.touch()
            files[0].symlink_to(wrong)
            self.assertEqual(store.catalog(), [])
            with self.assertRaises(KeyError):
                cache.source(store, sid, None)

    def test_relinked_code_follows_external_symlink_target_after_refresh(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            pkg = root / "pkg"
            pkg.mkdir()
            file = pkg / "code.py"
            file.write_text("value = 1")
            outside = root / "alias"
            target = root / "target"
            os.link(file, target)
            outside.symlink_to(target)
            cache = ExplorerCache(root / "cache", [pkg])
            # Link/unlink changes ctime, so the original cache must refuse it.
            file.unlink()
            file.symlink_to(outside)
            with self.assertRaisesRegex(ValueError, "code changed"):
                cache.check_code()
            cache = ExplorerCache(root / "cache", [pkg])
            cache.check_code()
            moved = root / "new_target"
            moved.write_text("value = 2")
            moved.replace(target)
            with self.assertRaisesRegex(ValueError, "code changed"):
                cache.check_code()

    def test_new_nested_python_file_invalidates_even_after_unrelated_directory_changes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            pkg = root / "pkg"
            pkg.mkdir()
            cache = ExplorerCache(root / "cache", [pkg])
            sub = pkg / "new"
            sub.mkdir()
            cache.check_code()
            stamp = sub.stat()
            (sub / "new.py").touch()
            os.utime(sub, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
            with self.assertRaisesRegex(ValueError, "code changed"):
                cache.check_code()

    def test_warm_all_warms_every_session_survives_errors_and_stops_on_close(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = write_synthetic_session_file(root)
            sid = path.name.removesuffix("_session.nwb")
            app = server.Application(SessionStore([], [path], root / "cache"))
            self.addCleanup(app.close)
            self.assertGreaterEqual(ExplorerCache.limit, 512 * 1024 * 1024)
            self.assertGreaterEqual(app.response_limit, 128 * 1024 * 1024)

            # An error on one session must not block warming subsequent sessions.
            app.warm_all(["missing_session_id", sid])
            query = {k: [v] for k, v in server.default_open_params(sid).items()}
            with mock.patch.object(app.store, "get", side_effect=AssertionError("unexpected NWB load")):
                body = app.explorer_response("open", query)
            self.assertTrue(len(body) > 0)

            # Closing stops warm_all before touching further sessions.
            app.close()
            with mock.patch.object(app, "warm_default", side_effect=AssertionError("should not warm after close")):
                app.warm_all([sid])

    def test_columnar_explorer_matches_materialized_rows_exactly(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = write_synthetic_session_file(root)
            sid = path.name.removesuffix("_session.nwb")
            col_loaded = SessionStore([], [path], root / "cache").get(sid)
            mat_loaded = SessionStore([], [path], root / "cache").get(sid)
            # Force materialized plain list[dict] on mat_loaded for exact comparison.
            mat_loaded.rows = [dict(r) for r in mat_loaded.rows]
            self.assertEqual(explorer.session_summary(col_loaded), explorer.session_summary(mat_loaded))
            self.assertEqual(explorer.alignment_table(col_loaded, "object_outcome"),
                             explorer.alignment_table(mat_loaded, "object_outcome"))
            self.assertEqual(explorer.behavior_timeline(col_loaded), explorer.behavior_timeline(mat_loaded))
            self.assertEqual(explorer.event_times(col_loaded, "object_outcome"),
                             explorer.event_times(mat_loaded, "object_outcome"))
            self.assertEqual(explorer.unit_raster(col_loaded, "object_outcome", 1, "all_complete", -1.0, 1.0),
                             explorer.unit_raster(mat_loaded, "object_outcome", 1, "all_complete", -1.0, 1.0))

    def test_cli_store_options_handles_old_and_new_session_store(self):
        from argparse import Namespace
        from electro_gui import cli

        class OldStore:
            def __init__(self, roots=(), session_files=(), cache_dir=None): pass

        class NewStore:
            def __init__(self, roots=(), session_files=(), cache_dir=None, labels_dir=None, *, max_loaded=16): pass

        args = Namespace(labels_dir="/tmp/labels", max_loaded_sessions=12)
        self.assertEqual(cli._store_options(OldStore, args), {})
        self.assertEqual(cli._store_options(NewStore, args), {"labels_dir": Path("/tmp/labels"), "max_loaded": 12})
        args_unlimited = Namespace(labels_dir="/tmp/labels", max_loaded_sessions=0)
        self.assertEqual(cli._store_options(NewStore, args_unlimited), {"labels_dir": Path("/tmp/labels"), "max_loaded": None})
