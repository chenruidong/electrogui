"""Loopback server and bounded asynchronous computation queue.

Access log: ``cli.run`` attaches ``accesslog.py``, a copy of apps-dashboard's module (keep it verbatim; the
dashboard flags an old copy), once the server has bound its port and only on a registered one
(``ACCESS_LOG_APPS``: 8778 is the iMac's LaunchAgent "electrogui", 8790 the Mac mini's (com.rc.electro-gui, same
registry id), 8765 result-viewer's on-demand "electro_gui"; ``--port 0``, any other port and the tests log nothing).
One line per request under ``~/Library/Logs/tailnet-access/<app id>/`` with the route class from ``ROUTES`` (never
the path or query), the Tailscale login and device address; only on a Mac whose apps-dashboard has made that directory.
Every port in the table logs on every Mac, so a dev copy on another Mac's port (8778 on the Mac mini) would log as
the app: start it with ``TAILNET_ACCESS_LOG=off`` (the 8778 preview in ``.claude/launch.json`` does).
"""
from __future__ import annotations

from concurrent.futures import Future, ThreadPoolExecutor
from collections import OrderedDict
from functools import lru_cache
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import html
import gzip
import hmac
import json
import mimetypes
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import threading
import time
from urllib.parse import parse_qs, parse_qsl, quote, urlencode, urlsplit
from uuid import uuid4
from weakref import WeakValueDictionary

import imitation_phys
from imitation_phys.derived_cache import SourceChangedError
from imitation_phys.session_store import SessionStore

from . import __version__
from .accesslog import AccessLog, attach
from .exports import export_csv, export_json, export_membership, export_statistics, export_svg
from .annotations import annotate_result
from .configs import discover_configs
from .findings import FindingStore
from .preview import preview
from .result_viewer import ResultViewerFinder
from .unit_notes import read_unit_notes
from . import explorer
from .explorer_cache import ExplorerCache, GzipBody, digest, encoded, signature


def _validate_explorer_format(what, query):
    if "format" in query and what in ("raster", "open"):
        if what == "open" or query["format"] != ["train"]:
            raise ValueError("Only raster supports the optional format=train parameter, supplied once.")


def default_open_params(sid):
    # Same URL and parameter order as a fresh browser's first raster request.
    return {"session": sid, "alignment": "object_outcome", "policy": "verified_stable", "lo": "-3", "hi": "2.5"}


class Application:
    def __init__(self, store: SessionStore, findings_dir: str | Path | None = None, config_dirs=(),
                 result_viewer=None, unit_notes_dir=None, labels_dir=None):
        self.store = store
        self.labels_dir = getattr(store, "labels_dir", labels_dir)
        self.response_cache = ExplorerCache(store.cache_dir, _PACKAGES.values())
        self.loaded_sources = {}
        self.findings = FindingStore(findings_dir) if findings_dir is not None else None
        self.config_dirs = [Path(d).expanduser().absolute() for d in config_dirs or ()]
        self.result_viewer = result_viewer if result_viewer is not None else ResultViewerFinder()
        self.unit_notes_dir = unit_notes_dir
        self.jobs = OrderedDict()
        self.preview_jobs = OrderedDict()
        self.lock = threading.RLock()
        self.store_lock = threading.RLock()
        self.session_locks = WeakValueDictionary()
        self.open_requests = {}
        self.recent_opens = OrderedDict()
        self.recent_rosters = OrderedDict()
        self.response_bodies = OrderedDict()
        self.response_bytes = 0
        self.response_limit = 128 * 1024 * 1024
        self._closing = threading.Event()
        self.writer = ThreadPoolExecutor(max_workers=1, thread_name_prefix="explorer-cache")
        self.cache_slots = threading.BoundedSemaphore(2)
        self.warm_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="electro-warm")
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="electro-compute")
        self.preview_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="electro-preview")

    def submit(self, request):
        action = request.get("action")
        if action not in ("load", "unit", "population", "preview", "annotate", "stable_selection"):
            raise ValueError("Action must be load, unit, population, preview, annotate, or stable_selection.")
        if action == "annotate":
            base_id = request.get("completed_job_id", request.get("job_id"))
            with self.lock:
                base = self.jobs.get(base_id)
            if not base or base.get("status") != "done" or base.get("result", {}).get("kind") not in ("unit", "population"):
                raise ValueError("Annotate requires a completed unit or population job.")
            # Retain the completed snapshot while the annotation job is queued;
            # preview eviction must never make an exportable result disappear.
            base_session = base["result"].get("session_id")
            if request.get("session_id") is not None and request.get("session_id") != base_session:
                raise ValueError("Annotation session_id must match the completed result session.")
            request = dict(request, session_id=base_session, _base_result=base["result"])
        if not isinstance(request.get("session_id"), str):
            raise ValueError("Select a session before computing.")
        target = self.preview_jobs if action == "preview" else self.jobs
        with self.lock:
            if sum(j["status"] in ("queued", "running") for j in target.values()) >= (2 if action == "preview" else 4):
                raise ValueError("Four computations are already pending; wait for them to finish.")
            # Preview entries have their own bounded store and never evict exportable results.
            while len(target) >= (8 if action == "preview" else 12):
                # Keep each workspace's most recent completed result even if
                # the other workspace performs many display-only updates.
                latest = {}
                if target is self.jobs:
                    for key, completed in target.items():
                        kind = completed.get("result", {}).get("kind")
                        if completed["status"] == "done" and kind in ("unit", "population"):
                            latest[kind] = key
                protected = set(latest.values())
                oldest = next((k for k, j in target.items() if j["status"] in ("done", "error") and k not in protected), None)
                if oldest is None:
                    break
                del target[oldest]
            job_id = uuid4().hex
            target[job_id] = {"id": job_id, "status": "queued", "message": "Waiting for the local computation worker."}
        if action == "preview":
            self.preview_executor.submit(self._run_preview, job_id, request)
        else:
            self.executor.submit(self._run, job_id, request)
        return {"id": job_id}

    def _run(self, job_id, request):
        start = time.monotonic()
        with self.lock:
            job = self.jobs[job_id]
            job.update(status="running", message="Loading and verifying the assembled NWB; the first load reads its complete fingerprint.")
        guard = self._session_lock(request["session_id"])
        guard.acquire()
        try:
            loaded = self._loaded(request["session_id"])
            if request["action"] == "load":
                result = loaded.metadata()
            elif request["action"] == "stable_selection":
                with self.lock:
                    job["message"] = "Selecting SUA/MUA units for shared stable neuron × trial coverage."
                result = explorer.stable_roster(loaded)
            elif request["action"] == "annotate":
                base_result = request.get("_base_result")
                if not isinstance(base_result, dict) or base_result.get("session_id") != loaded.session_id:
                    raise ValueError("Annotation source session does not match the completed result.")
                base_sha = base_result.get("provenance", {}).get("computation_identity", {}).get("source_nwb", {}).get("sha256")
                current_sha = loaded.session.source_identity().get("sha256")
                if base_sha and current_sha and base_sha != current_sha:
                    raise ValueError("Annotation source NWB changed since the completed result; recompute before annotating.")
                from imitation_phys.derived_cache import computation_identity, cache_key
                package = Path(__file__).resolve().parent
                annotation_parameters = {"layers": request.get("layers", []),
                                         "base_computation_key": base_result.get("provenance", {}).get("computation_key")}
                annotation_code = [package / name for name in ("annotations.py", "exports.py", "server.py")]
                identity = computation_identity(kind="electro_gui_annotations", schema=1,
                                                source=loaded.session.source_identity(), parameters=annotation_parameters,
                                                code_paths=annotation_code, dependencies=_label_keys(loaded))
                result = annotate_result(base_result, loaded, request.get("layers", []))
                after = computation_identity(kind="electro_gui_annotations", schema=1,
                                             source=loaded.session.source_identity(), parameters=annotation_parameters,
                                             code_paths=annotation_code, dependencies=_label_keys(loaded))
                if identity != after:
                    raise RuntimeError("Annotation source or code changed while running; retry the annotation update.")
                result.setdefault("provenance", {}).update(annotation_job=job_id, source_path=str(loaded.session.path),
                                                          annotation_identity=identity, annotation_key=cache_key(identity))
            else:
                from imitation_phys.derived_cache import computation_identity, cache_key
                from .analysis import compute_unit
                from .population import compute_population
                code = [path for root in _PACKAGES.values() for path in root.rglob("*.py")]
                code += list(getattr(loaded, "code_paths", []))
                identity = computation_identity(kind=f"electro_gui_{request['action']}", schema=1,
                                                source=loaded.session.source_identity(), parameters=request, code_paths=code,
                                                dependencies=_label_keys(loaded))
                with self.lock:
                    job["message"] = "Computing eligibility, event selection and numerical results from the selected session."
                result = (compute_unit if request["action"] == "unit" else compute_population)(loaded, request)
                after = computation_identity(kind=f"electro_gui_{request['action']}", schema=1,
                                             source=loaded.session.source_identity(), parameters=request, code_paths=code,
                                             dependencies=_label_keys(loaded))
                if identity != after:
                    raise RuntimeError("Computation code changed while running; retry using the current code.")
                provenance = result.setdefault("provenance", {})
                provenance.update(version=__version__, source_path=str(loaded.session.path),
                                  computation_identity=identity, computation_key=cache_key(identity),
                                  upstream_freshness="not audited; exact assembled NWB is the empirical source",
                                  repository=_git_identity(_REPO),
                                  imitation_phys_repository=_git_identity(_PACKAGES["imitation_phys"].parent))
            # Reject nonfinite / unserializable payloads before claiming completion.
            json.dumps(result, allow_nan=False)
            with self.lock:
                job.update(status="done", message=f"Completed in {time.monotonic() - start:.1f} s.", result=result)
        except Exception as exc:
            with self.lock:
                job.update(status="error", message="Computation stopped.", error=f"{type(exc).__name__}: {exc}")
        finally:
            guard.release()

    def _run_preview(self, job_id, request):
        start = time.monotonic()
        with self.lock:
            job = self.preview_jobs[job_id]
            job.update(status="running", message="Preparing selection support; no spikes, counts, fits, or tests are computed.")
        guard = self._session_lock(request["session_id"])
        guard.acquire()
        try:
            loaded = self._loaded(request["session_id"])
            result = preview(loaded, request)
            result.setdefault("provenance", {}).update(source_identity=loaded.session.source_identity(), source_path=str(loaded.session.path))
            with self.lock:
                job.update(status="done", message=f"Preview ready in {time.monotonic() - start:.1f} s.", result=result)
        except Exception as exc:
            with self.lock:
                job.update(status="error", message="Preview stopped.", error=f"{type(exc).__name__}: {exc}")
        finally:
            guard.release()

    def _session_lock(self, sid):
        # A LoadedSession owns mutable spike/stability/analysis memo tables.
        # Independent sessions need only share the lock for SessionStore's LRU.
        if not isinstance(sid, str):
            raise ValueError("Select a session before computing.")
        with self.lock:
            guard = self.session_locks.get(sid)
            if guard is None:
                self.session_locks[sid] = guard = threading.RLock()
            return guard

    def _loaded(self, sid, source=None):
        """Get the mutable pipeline session and bind it to the catalog and labels."""
        source = source or self.response_cache.source(self.store, sid, self.labels_dir)
        with self._session_lock(sid):
            if hasattr(self.store, "_lock"):
                with self.store_lock:
                    if self.loaded_sources.get(sid) != source:
                        with self.store._lock:
                            self.store._loaded.pop(sid, None)
                loaded = self.store.get(sid)
                with self.store_lock:
                    if self.response_cache.source(self.store, sid, self.labels_dir) != source:
                        with self.store._lock:
                            self.store._loaded.pop(sid, None)
                        raise ValueError("Session source or labels changed during load. Reopen the session.")
                    self.loaded_sources[sid] = source
                    return loaded
            with self.store_lock:
                if self.loaded_sources.get(sid) != source:
                    self.store._loaded.pop(sid, None)
                loaded = self.store.get(sid)
                if self.response_cache.source(self.store, sid, self.labels_dir) != source:
                    self.store._loaded.pop(sid, None)
                    raise ValueError("Session source or labels changed during load. Reopen the session.")
                self.loaded_sources[sid] = source
                return loaded

    def warm_default(self, sid, *, train=True, stop_event=None):
        def stopped():
            return self._closing.is_set() or (stop_event is not None and stop_event.is_set())
        if stopped():
            return
        query = {k: [v] for k, v in default_open_params(sid).items()}
        self.explorer_response("open", query)
        if stopped():
            return
        # Only the small summary is needed to resolve the browser's default unit.
        summary = json.loads(gzip.decompress(self.explorer_response("session", query)))
        resolved = self._open_query(summary, query)
        for endpoint in ("table", "raster", "behavior", "spiketrain", "stability"):
            if stopped():
                return
            self.explorer_response(endpoint, resolved)
        static = _PACKAGES["electro_gui"] / "static"
        for name in ("explorer.css", "core.js", "stats.js", "explorer.js"):
            if stopped():
                return
            path = static / name
            static_body(path, signature(path), True)
        if train and not stopped():
            self.explorer_response("raster", {**resolved, "format": ["train"]})

    def warm_all(self, sids, *, train=True):
        """Warm every session's default first-view responses in order, stopping on close."""
        for sid in sids:
            if self._closing.is_set():
                return
            try:
                self.warm_default(sid, train=train, stop_event=self._closing)
            except Exception as exc:
                if self._closing.is_set():
                    return
                print(f"electro_gui: session warm-up failed for {sid}: {exc}", file=sys.stderr, flush=True)

    def explorer_response(self, what, query, *, defer_write=False):
        """Cached HTTP representation. Hits never acquire the mutable session-store lock."""
        _validate_explorer_format(what, query)
        cache = self.response_cache
        if what not in cache.parameters and what != "unit-notes":
            return self.explore(what, query)
        sid = query.get("session", [None])[0]
        if sid is None:
            raise ValueError("Missing query parameter 'session'.")
        source = cache.source(self.store, sid, self.labels_dir)

        def validate():
            cache.check_code()
            if source != cache.source(self.store, sid, self.labels_dir):
                raise ValueError("Session source or labels changed. Reopen the session.")

        if what != "open":
            return self._explorer_body(what, query, sid, source, validate, defer_write)
        # Share the actual result of an in-flight open, even on a read-only
        # cache or when the compressed view exceeds the disk budget.
        key = cache.key(source, sid, what, query)
        with self.lock:
            body = self.recent_opens.get(key)
            if body is not None:
                self.recent_opens.move_to_end(key)
            else:
                pending = self.open_requests.get(key)
                if pending is None:
                    self.open_requests[key] = future = Future()
        if body is not None:
            validate()
            return body
        if pending is not None:
            body = pending.result()
            validate()
            return body
        try:
            body = self._explorer_body(what, query, sid, source, validate, defer_write)
            if body.reusable and len(body) <= 8 * 1024 * 1024:
                with self.lock:
                    self.recent_opens[key] = body
                    while len(self.recent_opens) > 16:
                        self.recent_opens.popitem(last=False)
            future.set_result(body)
            return body
        except BaseException as exc:
            future.set_exception(exc)
            raise
        finally:
            with self.lock:
                self.open_requests.pop(key, None)

    def _memory_body(self, key):
        with self.lock:
            body = self.response_bodies.get(key)
            if body is not None:
                self.response_bodies.move_to_end(key)
            return body

    def _remember_body(self, key, body):
        if len(body) > self.response_limit:
            return
        with self.lock:
            previous = self.response_bodies.pop(key, None)
            self.response_bytes += len(body) - (len(previous) if previous is not None else 0)
            self.response_bodies[key] = body
            while self.response_bytes > self.response_limit or len(self.response_bodies) > 1024:
                self.response_bytes -= len(self.response_bodies.popitem(last=False)[1])

    def _read_body(self, key):
        body = self._memory_body(key)
        if body is None:
            body = self.response_cache.read(key)
            if body is not None:
                self._remember_body(key, body)
        return body

    def _background_cache(self, operation, *args):
        if not self.cache_slots.acquire(blocking=False):
            return False
        try:
            future = self.writer.submit(operation, *args)
        except RuntimeError:  # Server is shutting down.
            self.cache_slots.release()
            return False
        future.add_done_callback(lambda _: self.cache_slots.release())
        return True

    def _persist(self, key, sha256, body, defer):
        cache = self.response_cache
        self._remember_body(key, body)
        if not cache.enabled or len(body) + 64 > cache.limit:
            return
        if defer and self._background_cache(cache.write, key, sha256, body):
            return
        cache.write(key, sha256, body)

    def prefetch_open(self, body):
        # Invoked after sending a cached bundle. While the browser decodes it,
        # promote its first-view disk entries without loading an NWB on a miss.
        with self.lock:
            view = vars(body).pop("followups", None)
        if view is not None:
            self._background_cache(self._read_followups, *view)

    def _read_followups(self, source, sid, query):
        for endpoint in ("behavior", "spiketrain", "table", "raster"):
            args = {**query, "format": ["train"]} if endpoint == "raster" else query
            self._read_body(self.response_cache.key(source, sid, endpoint, args))

    def _reusable(self, loaded):
        return all(Path(p).resolve() in self.response_cache.code for p in getattr(loaded, "code_paths", ()))

    def _explorer_body(self, what, query, sid, source, validate, defer_write):
        cache = self.response_cache
        summary_key = cache.key(source, sid, "session", {})
        if what == "unit-notes":
            # The notebook can change independently of the NWB. Only its
            # verified roster is reusable, including on a read-only cache.
            with self.lock:
                roster = self.recent_rosters.get(summary_key)
            if roster is None:
                summary = self._read_body(summary_key)
                if summary is None:
                    return self.explore(what, query)
                roster = json.loads(gzip.decompress(summary))["units"]
                self._remember_roster(summary_key, roster)
            notes = read_unit_notes(self.unit_notes_dir, sid, roster)
            validate()
            return notes
        if what == "open":
            # A fresh tab and a saved URL containing its resolved unit share
            # one large bundle. Only the small session summary is read twice.
            summary = self._read_body(summary_key)
            if summary is not None:
                summary = json.loads(gzip.decompress(summary))
                query = self._open_query(summary, query)
                self._remember_roster(summary_key, summary["units"])
        key = cache.key(source, sid, what, query)
        body = self._read_body(key)
        if body is not None:
            validate()
            if what == "open" and defer_write:
                body.followups = (source, sid, {k: query[k] for k in cache.raster_parameters if k in query})
            return body

        with self._session_lock(sid):
            cache.check_code()
            loaded = self._loaded(sid, source)
            if what == "open":
                query = self._open_query(explorer.session_summary(loaded), query)
                key = cache.key(source, sid, what, query)
            # Another client may have finished the same request while we waited.
            body = self._read_body(key)
            if body is not None:
                validate()
                return body
            result = self._explore_loaded(loaded, what, query)
            sha256 = loaded.session.source_identity()["sha256"]
            reusable = self._reusable(loaded)

        # Explorer results are complete snapshots. Encoding and cache I/O
        # do not need the mutable session lock.
        parts = {}
        if reusable and what == "open":
            # The bundle and standalone parts use exactly the same JSON. Encode
            # the large raster only once, keeping each gzip stream independent.
            parts = {part: encoded(value) for part, value in result.items()}
            chunks = [b"{"]
            for name, data in parts.items():
                chunks.extend((encoded(name), b":", data, b","))
            chunks[-1] = b"}"
            body = GzipBody.from_bytes(b"".join(chunks))
            del chunks
        elif isinstance(result, bytes):
            body = GzipBody.from_bytes(result)
        else:
            body = GzipBody.from_json(result)
        validate()
        if not reusable:
            body.reusable = False
            return body
        if what in ("open", "session"):
            summary = result["summary"] if what == "open" else result
            self._remember_roster(summary_key, summary["units"])
        if what == "open":
            for part, endpoint in (("summary", "session"), ("table", "table"), ("raster", "raster")):
                part_key = cache.key(source, sid, endpoint, query)
                if self._read_body(part_key) is None:
                    self._persist(part_key, sha256, GzipBody.from_bytes(parts.pop(part)), False)
        self._persist(key, sha256, body, defer_write and what != "open")
        return body

    def _remember_roster(self, key, units):
        with self.lock:
            self.recent_rosters[key] = units
            self.recent_rosters.move_to_end(key)
            while len(self.recent_rosters) > 16:
                self.recent_rosters.popitem(last=False)

    @staticmethod
    def _open_query(summary, query):
        alignment = query.get("alignment", ["object_outcome"])[0]
        if alignment not in {a["key"] for a in summary["alignments"]}:
            alignment = "object_outcome"
        unit = query.get("unit", [None])[0]
        if unit not in {str(u["id"]) for u in summary["units"]}:
            # A hint only. The browser still applies its saved unit filters.
            first = next((u for u in summary["units"] if str(u["quality"]).lower() in ("sua", "mua")),
                         summary["units"][0])
            unit = str(first["id"])
        return {**query, "alignment": [alignment], "unit": [unit]}

    def explore(self, what, query):
        _validate_explorer_format(what, query)
        sid = query.get("session", [None])[0]
        if sid is None:
            raise ValueError("Missing query parameter 'session'.")
        with self._session_lock(sid):
            return self._explore_loaded(self._loaded(sid), what, query)

    def _explore_loaded(self, loaded, what, query):
        def one(name, default=None):
            value = query.get(name, [default])[0]
            if value is None:
                raise ValueError(f"Missing query parameter {name!r}.")
            return value
        if what == "open":
            summary = explorer.session_summary(loaded)
            return {"summary": summary, "table": explorer.alignment_table(loaded, one("alignment")),
                    "raster": self._explore_loaded(loaded, "raster", query)}
        if what == "session":
            return explorer.session_summary(loaded)
        if what == "unit-notes":
            return read_unit_notes(self.unit_notes_dir, loaded.session_id, loaded.units)
        if what == "table":
            return explorer.alignment_table(loaded, one("alignment"))
        if what == "raster":
            try:
                unit = int(one("unit"))
            except ValueError:
                raise ValueError("unit must be an integer ID") from None
            policy = one("policy", "verified_stable")
            if policy not in ("verified_stable", "all_complete"):
                raise ValueError("policy must be verified_stable or all_complete")
            return explorer.unit_raster(loaded, one("alignment"), unit, policy, one("lo"), one("hi"),
                                        train=query.get("format") == ["train"])
        if what == "spiketrain":
            try:
                unit = int(one("unit"))
            except ValueError:
                raise ValueError("unit must be an integer ID") from None
            return explorer.spike_train(loaded, unit)
        if what == "events":
            return explorer.event_times(loaded, one("event"))
        if what == "behavior":
            return explorer.behavior_timeline(loaded)
        if what == "popspans":
            try:
                ids = [int(x) for x in one("units").split(",") if x.strip()]
            except ValueError:
                raise ValueError("units must be comma-separated integer IDs") from None
            policy = one("policy", "verified_stable")
            if policy not in ("verified_stable", "all_complete"):
                raise ValueError("policy must be verified_stable or all_complete")
            return explorer.population_spans(loaded, one("alignment"), ids, policy)
        if what == "stability":
            return explorer.stability_masks(loaded)
        if what == "stable_roster":
            return explorer.stable_roster(loaded)
        raise KeyError("Unknown explorer endpoint")

    def population_fit(self, request):
        with self._session_lock(request.get("session_id")):
            loaded = self._loaded(request.get("session_id"))
            return explorer.population_fit(loaded, request)

    def population_probe(self, request):
        with self._session_lock(request.get("session_id")):
            loaded = self._loaded(request.get("session_id"))
            return explorer.population_probe(loaded, request)

    def population_response(self, what, request):
        sid = request.get("session_id")
        guard = self._session_lock(sid)
        cache = self.response_cache
        source = cache.source(self.store, sid, self.labels_dir)
        key = digest(encoded([cache.schema, source, sid, what, request]))
        cache.check_code()
        body = self._memory_body(key)
        if body is None:
            with guard:
                loaded = self._loaded(sid, source)
                compute = explorer.population_fit if what == "popfit" else explorer.population_probe
                result = compute(loaded, request)
                reusable = self._reusable(loaded)
            body = GzipBody.from_json(result)
            cache.check_code()
            if reusable:
                self._remember_body(key, body)
        if source != cache.source(self.store, sid, self.labels_dir):
            raise ValueError("Session source or labels changed. Reopen the session.")
        return body

    def _findings(self):
        if self.findings is None:
            raise ValueError("Findings are disabled on this server (no --findings-dir).")
        return self.findings

    def list_findings(self):
        return self._findings().list()

    def finding(self, finding_id):
        return self._findings().get(finding_id)

    def finding_thumbnail(self, finding_id):
        return self._findings().thumbnail(finding_id)

    def save_finding(self, payload):
        """A finding as the page measured it, stamped with this machine and the code that drew it.

        The reply adds ``path``, where the JSON file now is, which the page shows (the record
        itself never holds it, so it cannot end up inside the file).
        """
        code = {"electro_gui": __version__, **_git_identity(_REPO),
                "imitation_phys": {"version": imitation_phys.__version__, **_git_identity(_PACKAGES["imitation_phys"].parent)}}
        saved = self._findings().create(payload, saved_on=_HOST, code=code)
        return {**saved, "path": str(self._findings().file(saved["id"]))}

    def reveal_finding(self, finding_id):
        """Select the finding's file in a Finder window on this Mac."""
        path = self._findings().file(finding_id)
        if not REVEALS:
            raise ValueError("Show in Finder works only where electro_gui runs on a Mac.")
        _reveal_in_finder(path)
        return {"revealed": str(path)}

    def change_finding(self, finding_id, request):
        if request.get("delete") is True:
            return self._findings().delete(finding_id)
        return self._findings().update(finding_id, request, updated_on=_HOST)

    def configs(self):
        """JSON config files under ``--config-dir`` (see ``configs.py``); re-scanned on every call."""
        return discover_configs(self.config_dirs)

    def find_result_viewer(self, session, local_page, own_port=None):
        """Where the page opens ``session`` in result-viewer (``result_viewer.py``)."""
        if not isinstance(session, str) or not session:
            raise ValueError("Missing query parameter 'session'.")
        return self.result_viewer.find(session, local_page=local_page, own_port=own_port)

    def snapshot(self, job_id):
        with self.lock:
            if job_id in self.jobs:
                return dict(self.jobs[job_id])
            if job_id in self.preview_jobs:
                return dict(self.preview_jobs[job_id])
            raise KeyError(job_id)

    def close(self):
        self._closing.set()
        self.warm_executor.shutdown(wait=True, cancel_futures=True)
        self.writer.shutdown(wait=True)
        self.executor.shutdown(wait=True, cancel_futures=True)
        self.preview_executor.shutdown(wait=True, cancel_futures=True)


def _label_keys(loaded):
    """Labels files joined onto the session, as part of a computation's identity; None when there are none."""
    labels = getattr(loaded, "labels", None)
    return {"session_labels": {item["name"]: item["sha256"] for item in labels}} if labels else None


def _git_identity(repo):
    def run(*args):
        try:
            return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, timeout=3, check=True).stdout.strip()
        except (OSError, subprocess.SubprocessError):
            return None
    return {"commit": run("rev-parse", "HEAD"), "dirty": bool(run("status", "--porcelain", "--untracked-files=no"))}


REVEALS = sys.platform == "darwin"   # Finder is a Mac thing


def _reveal_in_finder(path):
    """``open -R``: a Finder window with ``path`` selected, on the Mac this server runs on."""
    try:
        subprocess.run(["open", "-R", str(path)], capture_output=True, timeout=10, check=True, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError) as exc:
        raise ValueError(f"Could not show the file in Finder: {exc}") from exc


LOOPBACK = ("127.0.0.1", "localhost", "::1")
_HOST = socket.gethostname().split(".")[0] or None
TAILSCALE_CANDIDATES = ("tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale",
                        "/Applications/Tailscale.app/Contents/MacOS/Tailscale")


class Tailnet:
    """This node's MagicDNS name and owner login, from ``tailscale status --json``.

    ``tailscale serve --https=<p> http://127.0.0.1:<p>`` forwards a tailnet
    device's request with its ``Host`` (``<node>.ts.net:<p>``) and adds
    ``Tailscale-User-Login``; the owner of this node is let in on that alone,
    as in result-viewer and the apps dashboard.  Read lazily and retried every
    30 s until found, so a server started at boot before Tailscale is up still
    learns them.  An ``owner`` given on the command line wins.
    """

    def __init__(self, owner=None):
        self._fixed_owner = owner
        self._owner = owner
        self._dns = None
        self._checked = None  # time.monotonic() may start near 0 at process start, so no 0.0 sentinel
        self._lock = threading.Lock()

    def _read(self):
        exe = next(filter(None, (shutil.which(c) for c in TAILSCALE_CANDIDATES)), None)
        if not exe:
            print("tailnet: no tailscale CLI found; tailnet requests are refused", file=sys.stderr, flush=True)
            return None
        try:
            done = subprocess.run([exe, "status", "--json"], capture_output=True, text=True, timeout=5,
                                  stdin=subprocess.DEVNULL)
            data = json.loads(done.stdout)
            me = data["Self"]
            return me.get("DNSName", "").rstrip(".").lower() or None, data["User"][str(me["UserID"])]["LoginName"]
        except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as exc:
            print(f"tailnet: `{exe} status --json` failed: {exc!r}", file=sys.stderr, flush=True)
            return None

    def refresh(self):
        with self._lock:
            if self._dns and self._owner:
                return
            if self._checked is not None and time.monotonic() - self._checked < 30:
                return
            self._checked = time.monotonic()
            found = self._read()
            if found:
                self._dns = found[0]
                self._owner = self._fixed_owner or found[1]

    @property
    def owner(self):
        self.refresh()
        return self._owner

    @property
    def names(self):
        self.refresh()
        return {self._dns} if self._dns else set()
# This process's identity: a restart (POST /api/restart, then cli.run re-execs
# itself) gets a new BOOT_ID, which is how a page knows the new code is up.
BOOT_ID = uuid4().hex[:12]
STARTED = time.time()
# The two packages the explorer runs, wherever each is installed: its own and
# the pipeline's (imitation_phys lives in the analysis_imitation repository).
_PACKAGES = {"electro_gui": Path(__file__).resolve().parent,
             "imitation_phys": Path(imitation_phys.__file__).resolve().parent}
_REPO = _PACKAGES["electro_gui"].parent


def code_changed_since(started=None):
    """Python files of electro_gui and imitation_phys modified after this server started, as ``package/path``.

    Those are what a restart picks up; static files are read from disk on every
    request, so a page reload already gets them.
    """
    started = STARTED if started is None else started
    changed = []
    for name, root in _PACKAGES.items():
        for path in sorted(root.rglob("*.py")):
            try:
                if path.stat().st_mtime > started:
                    changed.append(f"{name}/{path.relative_to(root).as_posix()}")
            except OSError:
                pass
    return changed
_COMPRESSIBLE = ("application/json", "text/", "application/javascript", "image/svg+xml")
# The access log's app id for each registered port (the dashboard's registry ids); any other port logs nothing.
# 8778 is the iMac's LaunchAgent, 8790 the Mac mini's (com.rc.electro-gui; registry id electrogui; on the iMac 8790 is
# the dashboard's own port), 8765 result-viewer's on-demand electro_gui.
ACCESS_LOG_APPS = {8778: "electrogui", 8790: "electrogui", 8765: "electro_gui"}
# Route classes of the access log (exact paths, or prefixes ending in *; first match wins), never the path itself.
# /api/jobs/<id> is what the page polls while a job runs (every 0.7 s); its /export is told apart in _AccessLog.
ROUTES = [("/", "page"), ("/index.html", "page"), ("/classic/", "page.classic"), ("/classic/index.html", "page.classic"),
          ("/findings/", "page.findings"), ("/findings/index.html", "page.findings"), ("/core.js", "static"),
          ("/stats.js", "static"), ("/explorer.js", "static"), ("/explorer.css", "static"), ("/site.webmanifest", "static"),
          ("/classic/*", "static"), ("/findings/*", "static"), ("/icons/*", "icon"), ("/api/health", "health"),
          ("/api/catalog", "api.catalog"), ("/api/configs", "api.configs"), ("/api/explorer/popfit", "api.explorer.popfit"),
          ("/api/explorer/popprobe", "api.explorer.popprobe"), ("/api/explorer/*", "api.explorer"),
          ("/api/findings*", "api.findings"), ("/api/result_viewer", "api.result_viewer"), ("/api/jobs", "api.jobs"),
          ("/api/jobs/*", "api.jobs.poll"), ("/api/restart", "api.restart"), ("/api/*", "api")]


class _AccessLog(AccessLog):
    """``ROUTES``, and the one class a prefix cannot name: a job's export download, apart from its polling."""

    def route_class(self, path):
        name = super().route_class(path)
        return "api.jobs.export" if name == "api.jobs.poll" and urlsplit(path).path.endswith("/export") else name


@lru_cache(maxsize=32)
def static_body(path, source_stat, compress):
    data = path.read_bytes()
    if signature(path) != source_stat:
        raise ValueError("Static asset changed during read; reload the page.")
    if compress and len(data) > 1400:
        return GzipBody(gzip.compress(data, compresslevel=2, mtime=0))
    return data


def make_server(application, host="127.0.0.1", port=8765, token=None, tailnet=None, tailnet_origin=None):
    """Serve on ``host``.  Any non-loopback host requires ``token``.

    On loopback the Host header must be local (DNS-rebinding guard).  With a
    token, a request is served only when it carries ``?token=`` (which also
    sets a same-site cookie) or that cookie, so a phone or tablet on the LAN
    can open the printed URL once and then browse normally.  With ``tailnet``
    (a :class:`Tailnet`), a request through ``tailscale serve`` from this
    node's owner needs no token: its Host must be this node's MagicDNS name
    and its ``Tailscale-User-Login`` the owner.  That header is trusted only
    on loopback, which nothing but this Mac and ``tailscale serve`` can reach.

    Explicit ``tailnet_origin`` instead uses the private Serve route's network
    permissions, including shared users and tagged devices. It requires an exact
    HTTPS Host/Origin and a loopback listener, and does not use the browser token.
    """
    if host not in LOOPBACK and not token:
        raise ValueError("A non-loopback --host requires an access token.")
    if host not in LOOPBACK:
        tailnet = None  # anyone on the network could send Tailscale-User-Login
    if tailnet_origin:
        origin = urlsplit(tailnet_origin)
        if (host not in LOOPBACK or origin.scheme != "https" or not origin.hostname
                or not origin.hostname.endswith(".ts.net") or origin.username or origin.password
                or origin.path or origin.query or origin.fragment
                or origin.netloc != origin.hostname + (":" + str(origin.port) if origin.port else "")
                or tailnet_origin != "https://" + origin.netloc):
            raise ValueError("--tailnet-origin requires an exact HTTPS .ts.net origin and a loopback listener.")
        tailnet_host = origin.netloc
    static = Path(__file__).resolve().parent / "static"

    def catalog():
        sessions = application.store.catalog()
        return {"version": __version__, "sessions": sessions,
                "default_session": sessions[0]["id"] if sessions else None}

    def index_page(path):
        cat = catalog()
        target = cat["default_session"]
        preload = ""
        if target:
            params = urlencode(default_open_params(target), quote_via=quote, safe="!'()*")
            href = html.escape("/api/explorer/open?" + params)
            preload = f'<link rel="preload" as="fetch" crossorigin href="{href}">'
        data = json.dumps(cat, separators=(",", ":")).replace("<", r"\u003c")
        # Insert JSON last. Data containing a template marker remains inert.
        return (path.read_text(encoding="utf-8").replace("<!--preload-view-->", preload)
                .replace("<!--catalog-->", f'<script type="application/json" id="catalog-data">{data}</script>').encode())

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        disable_nagle_algorithm = True
        timeout = 30

        def handle_one_request(self):
            self._set_cookie = False
            super().handle_one_request()

        def _send(self, body, status=200, content_type="application/json; charset=utf-8", filename=None):
            if isinstance(body, (dict, list)):
                body = json.dumps(body, allow_nan=False, separators=(",", ":")).encode()
            if isinstance(body, GzipBody):
                gzipped = "gzip" in self.headers.get("Accept-Encoding", "")
                if not gzipped:
                    body = gzip.decompress(body)
            else:
                gzipped = (len(body) > 1400 and content_type.startswith(_COMPRESSIBLE)
                           and "gzip" in self.headers.get("Accept-Encoding", ""))
                if gzipped:
                    body = gzip.compress(body, compresslevel=5)
            self.send_response(status)
            if self.close_connection:
                self.send_header("Connection", "close")
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            if gzipped:
                self.send_header("Content-Encoding", "gzip")
                self.send_header("Vary", "Accept-Encoding")
            if self._set_cookie:
                self.send_header("Set-Cookie", f"electro_token={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'")
            if filename:
                self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def _local_request(self):
            # A local tool must not be callable by arbitrary websites/DNS rebinding.
            if tailnet_origin:
                # Private Serve reaches this loopback listener under the tailnet's
                # existing permissions; shared/tagged devices need no browser secret.
                hosts = self.headers.get_all("Host", [])
                local_hosts = {f"127.0.0.1:{self.server.server_port}",
                               f"localhost:{self.server.server_port}",
                               f"[::1]:{self.server.server_port}"}
                if hosts == [tailnet_host]:
                    expected_origin = tailnet_origin
                elif (len(hosts) == 1 and hosts[0] in local_hosts
                      and not any(k.lower().startswith(("tailscale-", "x-forwarded-")) for k in self.headers)):
                    expected_origin = "http://" + hosts[0]
                else:
                    self._send({"error": "Private Host required."}, 403)
                    return False
                origins = self.headers.get_all("Origin", [])
                if origins and origins != [expected_origin]:
                    self._send({"error": "Same-origin requests required."}, 403)
                    return False
                return True
            login = self.headers.get("Tailscale-User-Login") if tailnet else None
            if login is not None:
                authority = (urlsplit("http://" + self.headers.get("Host", "")).hostname or "").lower()
                if authority not in LOOPBACK and authority not in tailnet.names:
                    self._send({"error": "Unknown Host header."}, 403)
                    return False
                owner = tailnet.owner
                if not owner or not hmac.compare_digest(login.encode(), owner.encode()):
                    self._send({"error": "Only this tailnet node's owner may use electro_gui."}, 403)
                    return False
            elif token:
                offered = parse_qs(urlsplit(self.path).query).get("token", [None])[0]
                cookie = SimpleCookie(self.headers.get("Cookie", "")).get("electro_token")
                if offered and hmac.compare_digest(offered, token):
                    self._set_cookie = True
                elif not (cookie and hmac.compare_digest(cookie.value, token)):
                    self._send({"error": "Open the URL with ?token=... printed by the launcher."}, 403)
                    return False
            else:
                authority = urlsplit("http://" + self.headers.get("Host", "")).hostname
                if authority not in LOOPBACK:
                    self._send({"error": "Local Host header required."}, 403)
                    return False
            origin = self.headers.get("Origin")
            if origin and urlsplit(origin).netloc != self.headers.get("Host"):  # scheme-agnostic: https via a proxy
                self._send({"error": "Same-origin requests required."}, 403)
                return False
            return True

        def _page_is_at_localhost(self):
            # Finder opens on this Mac's screen, so only a page loaded at localhost (not through
            # tailscale serve or a LAN address, whose browser may be on another device) may ask for it.
            return (urlsplit("http://" + self.headers.get("Host", "")).hostname or "").lower() in LOOPBACK

        def do_GET(self):
            if self.headers.get_all("Transfer-Encoding") or self.headers.get_all("Content-Length", []) not in ([], ["0"]):
                self.close_connection = True
                self._send({"error": "GET requests cannot include a body."}, 400)
                return
            if not self._local_request():
                return
            url = urlsplit(self.path)
            try:
                if url.path == "/api/catalog":
                    self._send(catalog())
                elif url.path == "/api/health":
                    self._send({"version": __version__, "boot": BOOT_ID, "started": STARTED, "pid": os.getpid(),
                                "code_changed": code_changed_since()})
                elif url.path.startswith("/api/explorer/"):
                    name = url.path.rsplit("/", 1)[1]
                    query = {}
                    for key, value in parse_qsl(url.query, keep_blank_values=True):
                        if value or key == "format":
                            query.setdefault(key, []).append(value)
                    body = application.explorer_response(name, query, defer_write=True)
                    if name == "raster" and query.get("format") == ["train"]:
                        self._send(body, content_type="application/octet-stream")
                    else:
                        self._send(body)
                        if name == "open" and getattr(body, "followups", None) is not None:
                            application.prefetch_open(body)
                elif url.path == "/api/findings":
                    self._send(application.list_findings())
                elif url.path.startswith("/api/findings/"):
                    parts = url.path.strip("/").split("/")
                    if len(parts) == 3:
                        self._send(application.finding(parts[2]))
                    elif len(parts) == 4 and parts[3] == "thumbnail":
                        self._send(application.finding_thumbnail(parts[2]), content_type="image/png")
                    else:
                        raise KeyError("Unknown findings endpoint")
                elif url.path == "/api/configs":
                    self._send(application.configs())
                elif url.path == "/api/result_viewer":
                    # A page at localhost can open this Mac's loopback result-viewer; any other needs a tailnet address.
                    self._send(application.find_result_viewer(parse_qs(url.query).get("session", [None])[0],
                                                              self._page_is_at_localhost(), self.server.server_port))
                elif url.path.startswith("/api/jobs/"):
                    parts = url.path.strip("/").split("/")
                    if len(parts) not in (3, 4):
                        raise KeyError("Unknown job endpoint")
                    job = application.snapshot(parts[2])
                    if len(parts) == 3:
                        self._send(job)
                    elif parts[3] == "export":
                        if job["status"] != "done" or job["result"].get("kind") not in ("unit", "population"):
                            raise ValueError("An analysis must complete before export.")
                        query = parse_qs(url.query)
                        fmt = query.get("format", ["json"])[0]
                        if fmt not in ("json", "csv", "svg", "membership", "stats"):
                            raise ValueError("Export format must be json, csv, svg, membership, or stats.")
                        result = job["result"]
                        if fmt == "svg":
                            axes = tuple(int(query.get(a, [str(i)])[0]) for i, a in enumerate(("x", "y")))
                            payload = export_svg(result, axes)
                        else:
                            payload = {"json": export_json, "csv": export_csv, "membership": export_membership, "stats": export_statistics}[fmt](result)
                        ext = "csv" if fmt in ("membership", "stats") else fmt
                        mime = {"json": "application/json", "csv": "text/csv", "svg": "image/svg+xml"}[ext]
                        self._send(payload, content_type=mime, filename=f"electro_gui_{result['kind']}_{parts[2][:8]}_{fmt}.{ext}")
                    else:
                        raise KeyError("Unknown job endpoint")
                elif url.path.startswith("/api/"):
                    raise KeyError("Unknown API endpoint")
                else:
                    relative = url.path.lstrip("/")
                    if relative == "" or relative.endswith("/"):
                        relative += "index.html"
                    path = (static / relative).resolve()
                    if not path.is_relative_to(static.resolve()) or not path.is_file():
                        raise KeyError("Unknown file")
                    if path == static / "index.html":
                        self._send(index_page(path), content_type="text/html; charset=utf-8")
                        return
                    mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
                    compress = mime.startswith(_COMPRESSIBLE) and "gzip" in self.headers.get("Accept-Encoding", "")
                    self._send(static_body(path, signature(path), compress), content_type=mime)
            except KeyError as exc:
                self._send({"error": str(exc)}, 404)
            except (ValueError, OSError, SourceChangedError) as exc:
                self._send({"error": str(exc)}, 400)

        def do_POST(self):
            # POST can be rejected before its body is read. Only GETs reuse
            # a connection, so unread bytes never become the next request.
            self.close_connection = True
            if not self._local_request():
                return
            try:
                route = urlsplit(self.path).path
                finding = route.startswith("/api/findings/") and route.count("/") == 3
                reveal = route.startswith("/api/findings/") and route.endswith("/reveal") and route.count("/") == 4
                if route not in ("/api/jobs", "/api/findings", "/api/explorer/popfit", "/api/explorer/popprobe", "/api/restart") \
                        and not finding and not reveal:
                    self._send({"error": "Unknown endpoint"}, 404)
                    return
                if self.headers.get("Content-Type", "").split(";")[0] != "application/json":
                    raise ValueError("JSON request required.")
                lengths = self.headers.get_all("Content-Length", [])
                if self.headers.get_all("Transfer-Encoding") or len(lengths) != 1:
                    raise ValueError("A single Content-Length is required.")
                length = int(lengths[0])
                # Population fits carry row IDs; a new finding carries its figure as a PNG.
                limit = 12 * 1048576 if route == "/api/findings" else 8 * 1048576 if route.startswith("/api/explorer/pop") else 262144
                if not 0 < length <= limit:
                    raise ValueError(f"Request must be between 1 byte and {limit // 1024} KiB.")
                request = json.loads(self.rfile.read(length))
                if not isinstance(request, dict):
                    raise ValueError("Request must be a JSON object.")
                if route == "/api/findings":
                    # can_reveal: whether this page may also ask for the file to be shown in Finder.
                    self._send({**application.save_finding(request), "can_reveal": REVEALS and self._page_is_at_localhost()}, 201)
                    return
                if reveal:
                    if not self._page_is_at_localhost():
                        raise ValueError("Show in Finder works only from a page opened at localhost on the Mac that runs electro_gui.")
                    self._send(application.reveal_finding(route.split("/")[3]))
                    return
                if finding:
                    self._send(application.change_finding(route.rsplit("/", 1)[1], request))
                    return
                if route == "/api/restart":
                    # Stop serving; cli.run then waits for a running computation,
                    # closes, and replaces the process with a fresh copy of itself
                    # (same command line, port and token).  A server run some
                    # other way (tests, an embedding) just stops.
                    self._send({"restarting": True, "boot": BOOT_ID}, 202)
                    self.server.restart_requested = True
                    threading.Thread(target=self.server.shutdown, name="electro-restart", daemon=True).start()
                    return
                if route == "/api/explorer/popfit":
                    self._send(application.population_response("popfit", request))
                    return
                if route == "/api/explorer/popprobe":
                    self._send(application.population_response("popprobe", request))
                    return
                self._send(application.submit(request), 202)
            except KeyError as exc:
                self._send({"error": str(exc).strip("'\"")}, 404)
            except (ValueError, TypeError) as exc:
                self._send({"error": str(exc)}, 400)
            except OSError as exc:
                if not urlsplit(self.path).path.startswith("/api/findings"):
                    raise
                # A findings folder that cannot be written: say so rather than drop the connection.
                self._send({"error": f"Could not write to the findings folder: {exc.strerror or exc}"
                                     f"{f' ({exc.filename})' if exc.filename else ''}"}, 500)

        def log_message(self, fmt, *args):
            # Polling is intentionally quiet. The UI reports progress and errors.
            pass

    server = ThreadingHTTPServer((host, port), Handler)
    server.restart_requested = False
    return server


def attach_access_log(server):
    """Log every request ``server`` answers when the port it bound is a registered one; returns the app id or None."""
    app_id = ACCESS_LOG_APPS.get(server.server_address[1])
    if app_id:
        attach(server.RequestHandlerClass, _AccessLog(app_id, routes=ROUTES))
    return app_id
