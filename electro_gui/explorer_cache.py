"""Disposable gzip representations of verified explorer reads.

A hit checks the catalogued NWB's full stat signature and dependencies without
opening an HDF5 session. A miss follows the normal verified SessionStore path.
"""
from __future__ import annotations

from functools import lru_cache
import fcntl
import gzip
import hashlib
import json
import os
import re
import sys
from pathlib import Path
from tempfile import NamedTemporaryFile

from imitation_phys.derived_cache import runtime_versions
from imitation_phys.events import resolve_imitation_repo
from imitation_phys.session_store import SessionStore


def signature(path):
    stat = path.stat()
    return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns


@lru_cache(maxsize=64)
def label_digest(path, stamp):
    with path.open("rb") as stream:
        hasher = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            hasher.update(chunk)
    if signature(path) != stamp:
        raise ValueError("Labels changed while opening the session.")
    return hasher.hexdigest()


def digest(data):
    return hashlib.sha256(data).digest()


def encoded(value):
    return json.dumps(value, separators=(",", ":"), allow_nan=False).encode()


def task_code():
    """The task repository's files this process runs.

    The explorer runs only the trial-strategy classifier from `imitation_utils`, so
    this imports it as `LoadedSession` does and takes every module then loaded from
    that package: the classifier and its own imports, not unrelated task scripts.
    A module imported from there later joins the set, so a new caller cannot run
    task code missing from the fingerprint.  If the classifier does not import,
    the whole package is watched.
    """
    try:
        root = (resolve_imitation_repo() / "imitation_utils").resolve()
    except FileNotFoundError:
        return set()  # The loader records a notice when the classifier is unavailable.
    try:
        from imitation_phys.decoding import load_trial_intention_classifier
        load_trial_intention_classifier()
    except Exception:
        return set(root.rglob("*.py"))
    files = (getattr(module, "__file__", None) for module in list(sys.modules.values()))
    return {path for path in (_within(f, root) for f in files if isinstance(f, str)) if path is not None}


@lru_cache(maxsize=None)
def _within(file, root):
    """`file` resolved if it lies under `root`, else None; remembered, since every request asks."""
    path = Path(file).resolve()
    return path if path.is_relative_to(root) else None


def code_files(packages):
    files = {p for root in packages for p in Path(root).rglob("*.py")} | task_code()
    return {p: signature(p) for p in files}


class ExplorerCache:
    limit = 512 * 1024 * 1024
    max_entries = 2048
    raster_parameters = ("alignment", "unit", "policy", "lo", "hi")
    parameters = {
        "open": raster_parameters, "raster": (*raster_parameters, "format"), "session": (),
        "stability": (), "stable_roster": (), "popspans": ("alignment", "units", "policy"),
        "table": ("alignment",), "events": ("event",), "behavior": (), "spiketrain": ("unit",),
    }

    def __init__(self, cache_dir, packages):
        self.packages = tuple(packages)
        self.directories = self._directories()
        self.package_files = {p for root in self.packages for p in Path(root).rglob("*.py")}
        self.code = {p: signature(p) for p in self.package_files | task_code()}
        fingerprint = [(str(p), hashlib.sha256(p.read_bytes()).hexdigest()) for p in sorted(self.code)]
        if self.code != code_files(self.packages):
            raise ValueError("Explorer code changed during startup. Restart the server.")
        self.catalog_paths = {}
        self.schema = digest(encoded([1, fingerprint, runtime_versions()])).hex()
        parent = Path(cache_dir).resolve()
        self.root = parent / "explorer_cache"
        self.enabled = not self.root.is_relative_to(self.packages[0].parent) and not self.root.is_symlink()

    def _directories(self):
        directories = (Path(directory) for root in self.packages for directory, _, _ in os.walk(root))
        return {path: signature(path) for path in directories}

    def check_code(self):
        # A file edit changes its signature. An addition/removal changes the
        # containing directory, including when a whole new subtree appears.
        directories = self.directories
        try:
            if any(signature(p) != stamp for p, stamp in directories.items()):
                # Snapshot directories before discovery so a concurrent addition
                # is either seen by the walk or detected by the next check.
                directories = self._directories()
                package_files = {p for root in self.packages for p in Path(root).rglob("*.py")}
            else:
                package_files = self.package_files
            current = {p: signature(p) for p in package_files | task_code()}
        except FileNotFoundError:
            current = code_files(self.packages)
        if current != self.code:
            changed = sorted(p for p in current.keys() | self.code.keys() if current.get(p) != self.code.get(p))
            names = ", ".join("/".join(p.parts[-2:]) for p in changed[:3]) + (f" and {len(changed) - 3} more" if len(changed) > 3 else "")
            raise ValueError(f"Explorer code changed ({names}). Restart the server (⋯ menu, Restart server) "
                             "before loading results.")
        self.directories = directories

    def source(self, store, sid, labels_dir):
        path = None
        # Use the catalog to admit a session. On later hits inspect just the
        # candidates for that ID, preserving explicit-file and root priority
        # and following symlink retargets. Custom catalogs remain authoritative.
        admitted = self.catalog_paths.get(sid) if type(store) is SessionStore else None
        if admitted is not None:
            explicit = store.session_files.get(sid)
            candidates = ([explicit] if explicit is not None else
                          [root / sid / "analysis" / "nwb" / (sid + "_session.nwb") for root in store.roots])
            for candidate in candidates:
                if os.path.lexists(candidate):
                    # Any precedence or target change goes back through the full
                    # catalog (including its filename and hidden-file guards).
                    if (candidate.name == sid + "_session.nwb" and candidate.is_file()
                            and candidate.resolve() == admitted):
                        path = admitted
                    break
        if path is None:
            path = next((Path(x["path"]) for x in store.catalog() if x["id"] == sid), None)
            if path is not None and type(store) is SessionStore and Path(sid).name == sid and not sid.startswith("."):
                self.catalog_paths[sid] = path
        if path is None:
            raise KeyError(f"unknown session {sid}")
        labels = []
        if labels_dir is not None:
            directory = Path(labels_dir).resolve()
            labels.append(str(directory))
            if directory.is_dir():
                labels.append(signature(directory))
                for p in sorted(directory.iterdir()):
                    if p.suffix == ".json" and p.is_file():
                        stamp = signature(p)
                        labels.append((p.name, stamp, label_digest(p, stamp)))
        return str(path), signature(path), labels

    def key(self, source, sid, name, query):
        args = [query.get(k, [None])[0] for k in self.parameters[name]]
        return digest(encoded([self.schema, source, sid, name, args]))

    def read(self, key):
        if not self.enabled or self.root.is_symlink():
            return None
        path = self.root / key.hex()
        try:
            if path.is_symlink() or path.stat().st_size > self.limit:
                return None
            record = path.read_bytes()
            # Check the body, its verified source SHA and its binding to this
            # request together, including when a file is copied to a wrong key.
            data = memoryview(record)
            hasher = hashlib.sha256(key)
            hasher.update(data[32:])
            if len(record) < 65 or hasher.digest() != data[:32]:
                return None
            os.utime(path, None)
            return GzipBody(data[64:])
        except OSError:
            return None

    def write(self, key, sha256, body):
        if not self.enabled or self.root.is_symlink() or len(body) + 64 > self.limit:
            return
        source = bytes.fromhex(sha256)
        if len(source) != 32:
            raise ValueError("Missing verified NWB SHA256")
        hasher = hashlib.sha256(key)
        hasher.update(source)
        hasher.update(body)
        record_size = 64 + len(body)
        try:
            self.root.mkdir(parents=True, exist_ok=True)
            with (self.root / ".lock").open("a+b") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                destination = self.root / key.hex()
                entries = sorted(((p.stat(), p) for p in self.root.iterdir() if re.fullmatch(r"[0-9a-f]{64}|\.writing-[\w-]+", p.name)),
                                 key=lambda item: item[0].st_mtime_ns)
                # Reserve space for the temporary file as well as existing files.
                # Small files consume at least one filesystem allocation unit.
                block = os.statvfs(self.root).f_frsize or 4096
                reserve = (record_size + block - 1) // block * block
                if reserve > self.limit:
                    return
                size = sum(max(st.st_blocks * 512, st.st_size) for st, _ in entries)
                for i, (st, path) in enumerate(entries):
                    if size + reserve <= self.limit and len(entries) - i < self.max_entries:
                        break
                    path.unlink()
                    size -= max(st.st_blocks * 512, st.st_size)
                with NamedTemporaryFile(dir=self.root, prefix=".writing-", delete=False) as tmp:
                    try:
                        tmp.write(hasher.digest() + source)
                        tmp.write(body)
                        tmp.flush()
                        os.replace(tmp.name, destination)
                    finally:
                        Path(tmp.name).unlink(missing_ok=True)
        except OSError:
            pass  # Read-only, full or disconnected cache: the computed response is still valid.


class GzipBody(bytes):
    """A complete, already compressed HTTP representation."""
    reusable = True

    @classmethod
    def from_json(cls, value):
        return cls.from_bytes(encoded(value))

    @classmethod
    def from_bytes(cls, data):
        return cls(gzip.compress(data, compresslevel=2, mtime=0))
