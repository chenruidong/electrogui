"""Reusable event-bin counts for population fits and probes on one verified session."""
from collections import OrderedDict
from types import MethodType

import numpy as np
from scipy.sparse import csr_matrix

from imitation_phys.explorer_core import explorer_cache
from imitation_phys.session_store import LoadedSession


def spike_cache(loaded):
    """A per-session cache bound to the actual spike provider (including overrides)."""
    cache = explorer_cache(loaded)
    provider = loaded.spikes
    identity = (provider.__func__, id(provider.__self__)) if isinstance(provider, MethodType) else provider
    state = cache.get("spike_data")
    if state is None or state["provider"] != identity:
        # Do not retain a bound method (it would keep an evicted session alive).
        state = cache["spike_data"] = {"provider": identity, "sorted": {}}
        if type(loaded) is LoadedSession and identity == (LoadedSession.spikes, id(loaded)):
            # The public NWB unit table is one verified snapshot. The entry
            # points have already checked the session via eligibility or _check.
            units = loaded.session.units()
            state["trains"] = {}
            for uid, times in zip(units.unit_ids, units.spike_times_s):
                state["trains"].setdefault(int(uid), times)
    return state


def sorted_spikes(loaded, state, uid):
    arrays = state["sorted"]
    if uid not in arrays:
        source = state["trains"][uid] if "trains" in state else loaded.spikes(uid)
        spikes = np.asarray(source, dtype=float)
        # NWB spike trains are normally sorted already. NaNs sort last.
        if not np.all(spikes[:-1] <= spikes[1:]):
            spikes = np.sort(spikes)
        arrays[uid] = spikes
    return arrays[uid]


def window_bins(state, anchors, pre, bin_s, n, radius):
    """Retain the current grid across changes of fit method, factors and probe times."""
    grid = state.get("grid")
    params = (pre, bin_s, n, radius)
    if grid is None or params != grid.params or not np.array_equal(anchors, grid.anchors):
        state["grid"] = grid = WindowBins(anchors, params)
    return grid


class WindowBins:
    limit = 64 * 1024 * 1024

    def __init__(self, anchors, params):
        self.anchors = anchors
        self.params = params
        pre, bin_s, n, radius = params
        self.edges = pre + np.arange(-radius, n + radius + 1) * bin_s
        self.units = OrderedDict()
        self.size = 0

    def counts(self, uid, spikes):
        if uid in self.units:
            self.units.move_to_end(uid)
            return self.units[uid][0]
        counts = self._count(spikes)
        size = counts.data.nbytes + counts.indices.nbytes + counts.indptr.nbytes
        if size <= self.limit:
            while self.size + size > self.limit:
                self.size -= self.units.popitem(last=False)[1][1]
            self.units[uid] = counts, size
            self.size += size
        return counts

    def _count(self, spikes):
        anchors, edges = self.anchors, self.edges
        width = len(edges) - 1
        starts = np.searchsorted(spikes, anchors + edges[0])
        stops = np.searchsorted(spikes, anchors + edges[-1])
        lengths = stops - starts
        offsets = np.empty(len(starts) + 1, dtype=np.int64)
        offsets[0] = 0
        np.cumsum(lengths, out=offsets[1:])
        # Dense activity or extremely large timestamps: search the exact edges
        # in bounded row blocks. This also handles coincident floating edges.
        if offsets[-1] > min(2_000_000, len(anchors) * width) or (
                len(anchors) and np.spacing(np.max(np.abs(anchors)) + np.max(np.abs(edges))) >= self.params[1] / 4):
            from scipy.sparse import vstack
            chunk = max(1, 250_000 // width)
            return vstack([csr_matrix(np.diff(np.searchsorted(spikes, anchors[i:i + chunk, None] + edges), axis=1))
                           for i in range(0, len(anchors), chunk)], format="csr")

        rows = np.repeat(np.arange(len(anchors)), lengths)
        values = spikes[np.arange(offsets[-1]) + np.repeat(starts - offsets[:-1], lengths)]
        # Arithmetic gives a candidate bin. Compare against the exact same
        # absolute float64 edges as searchsorted(side="left") on the spike train.
        bins = np.floor(((values - anchors[rows]) - edges[0]) / self.params[1]).astype(np.intp)
        np.clip(bins, 0, width - 1, out=bins)
        bins += (values >= anchors[rows] + edges[bins + 1]).astype(np.intp) - (values < anchors[rows] + edges[bins])
        counts = csr_matrix((np.ones(len(bins), dtype=np.int32), bins, offsets), shape=(len(anchors), width))
        counts.sum_duplicates()
        return counts


def smooth_counts(counts, n, bin_s, kernel):
    rates = counts / bin_s
    if len(kernel) == 1:
        return rates
    out = np.zeros((len(rates), n))
    for k, weight in enumerate(kernel):
        out += weight * rates[:, k:k + n]
    return out
