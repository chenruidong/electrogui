/* electro_gui explorer core: pure computations, no DOM.
 *
 * Loaded by the browser as window.EGCore and by node (tests) via require().
 * Everything the figure shows is computed here from three server payloads:
 * the alignment table (joined fields per row), the unit raster (spike times
 * around each row plus each row's eligible span) and marker event times.
 *
 * PSTH semantics follow electro_gui.analysis.compute_unit: bins are half-open
 * [a, b) from `pre` in steps of `bin`; rates are counts / bin; the optional
 * Gaussian kernel is sampled at bin spacing out to ceil(4 sigma / bin) bins,
 * normalised, and applied to bins that extend past the window ('valid'
 * convolution).  Weighting 'trial' averages rows within a trial before
 * averaging trials (v0.1's rule); 'event' treats every row as one unit.
 * SEM is the sample standard deviation (ddof 1) / sqrt(n units).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.EGCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const GUARD_S = 0.4;
  const MISSING = '∅';           // level key for a missing value
  const SEP = '␟';               // group-key separator

  // ---------------------------------------------------------------- labels
  const FIELD_LABELS = {
    world: 'world', intention: 'trial strategy', role: 'role', action: 'action', outcome: 'outcome',
    order: 'object #', image_id: 'image', bar: 'bar object', correct: 'correct', success: 'trial success',
    reward_tokens: 'reward tokens', block_id: 'block', trial: 'trial', since_trial_start: 'time in trial (s)',
    previous_role: 'previous object', previous_action: 'previous action', previous_outcome: 'previous outcome',
    previous_correct: 'previous correct', next_role: 'next object', next_action: 'next action',
    next_outcome: 'next outcome', is_first_object: 'first object', is_last_object: 'last object',
    before_first_error: 'before first error', trial_error_free: 'error-free trial',
    trial_has_predator_touch: 'trial has predator touch', trial_has_prey_miss: 'trial has prey miss',
    trial_changed_strategy: 'strategy changed', previous_trial_intention: 'previous-trial strategy',
    next_trial_intention: 'next-trial strategy', next_trial_changes_strategy: 'strategy changes next trial',
    first_trial_of_rule_block: 'first trial of rule block', first_trial_of_color_block: 'first trial of colour block',
    block_change: 'block change',
    goal_release_t: 'goal release (s from event)',
    next_outcome_t: 'next outcome (s from event)', trial_end_t: 'trial end (s from event)',
    object_outcome_t: 'object outcome (s from event)',
  };
  const LEVEL_ORDER = {
    world: ['PP', 'PM', 'MM'], intention: ['PP', 'PM', 'MM', 'NA'], role: ['prey', 'predator'],
    action: ['touch', 'avoid'], outcome: ['prey_capture', 'prey_miss', 'predator_contact', 'predator_avoid'],
  };
  ['previous_trial_intention', 'next_trial_intention'].forEach(k => { LEVEL_ORDER[k] = LEVEL_ORDER.intention; });
  ['previous_role', 'next_role'].forEach(k => { LEVEL_ORDER[k] = LEVEL_ORDER.role; });
  ['previous_action', 'next_action'].forEach(k => { LEVEL_ORDER[k] = LEVEL_ORDER.action; });
  ['previous_outcome', 'next_outcome'].forEach(k => { LEVEL_ORDER[k] = LEVEL_ORDER.outcome; });

  const humanize = s => String(s).replace(/^trial\./, '').replace(/^object\./, 'object ').replace(/_/g, ' ');
  function fieldLabel(key, col) {
    if (FIELD_LABELS[key]) return FIELD_LABELS[key];
    const base = humanize(key);
    return col && col.relative ? base.replace(/ t$/, '') + ' (s from event)' : base;
  }

  const ACTION_WORD = {touch: 'touched', avoid: 'passed'};
  const OUTCOME_WORD = {prey_capture: 'prey captured', prey_miss: 'prey missed', predator_contact: 'predator touched', predator_avoid: 'predator avoided'};
  /** Legend-ready text for one level of one field. */
  function formatLevel(key, value) {
    const missing = value === null || value === undefined;
    if (key === 'previous_role' || key === 'previous_action' || key === 'previous_outcome' || key === 'previous_correct')
      return missing ? 'first object' : key === 'previous_role' ? `after ${value}` : key === 'previous_action' ? `after ${ACTION_WORD[value] || value}`
        : key === 'previous_outcome' ? `after ${OUTCOME_WORD[value] || humanize(value)}` : `previous ${value ? 'correct' : 'error'}`;
    if (key === 'next_role' || key === 'next_action' || key === 'next_outcome')
      return missing ? 'no next object' : key === 'next_role' ? `before ${value}` : key === 'next_action' ? `next ${ACTION_WORD[value] || value}` : `next ${OUTCOME_WORD[value] || humanize(value)}`;
    if (missing) return `${fieldLabel(key)} missing`;
    if (key === 'action') return ACTION_WORD[value] || String(value);
    if (key === 'outcome') return OUTCOME_WORD[value] || humanize(value);
    if (key === 'intention') return `strategy ${value}`;
    if (key === 'previous_trial_intention') return `after ${value} trial`;
    if (key === 'next_trial_intention') return `before ${value} trial`;
    if (key === 'world' || key === 'role') return String(value);
    if (key === 'correct') return value ? 'correct' : 'error';
    if (key === 'trial_error_free') return value ? 'error-free trial' : 'trial has an error';
    if (key === 'before_first_error') return value ? 'before first error' : 'after first error';
    if (key === 'success') return value ? 'trial success' : 'trial failure';
    if (key === 'first_trial_of_rule_block') return value ? 'first trial of rule block' : 'later in rule block';
    if (key === 'first_trial_of_color_block') return value ? 'first trial of colour block' : 'later in colour block';
    if (key === 'block_change') return {rule: 'rule block starts', color: 'colour changes within rule', none: 'no block change'}[value] || humanize(value);
    if (typeof value === 'boolean') return `${fieldLabel(key)}: ${value ? 'yes' : 'no'}`;
    if (typeof value === 'number') return `${fieldLabel(key)} ${fmtNum(value)}`;
    // A quantile bin ({bin, label}); bin 0 is the first one, so test the type, not the truth, of bin.
    if (value && typeof value === 'object' && Number.isInteger(value.bin)) return `${fieldLabel(key)} ${value.label}`;
    return humanize(value);
  }
  function fmtNum(v, digits) {
    if (!Number.isFinite(v)) return '—';
    if (digits !== undefined) return v.toFixed(digits);
    if (Number.isInteger(v)) return String(v);
    const a = Math.abs(v);
    return v.toFixed(a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : 3).replace(/\.?0+$/, '');
  }

  // ----------------------------------------------------------------- table
  const levelKey = v => (v === null || v === undefined ? MISSING : String(v));

  // Server tables are session snapshots. Decode optional columns and indexes only
  // when a filter, group, marker or picker actually uses them.
  function lazy(object, name, build) {
    Object.defineProperty(object, name, {enumerable: true, configurable: true, get() {
      const value = build();
      Object.defineProperty(object, name, {value, enumerable: true, writable: true, configurable: true});
      return value;
    }});
  }

  /** Decode the server's columnar table into typed arrays plus lookup maps. */
  function prepareTable(json) {
    const n = json.n;
    const columns = json.columns.map(c => {
      const col = {key: c.key, kind: c.kind, label: fieldLabel(c.key, c), rawLabel: c.label, category: c.category,
        timing: c.timing, description: c.description, relative: !!c.relative};
      if (c.kind === 'cat') {
        col.levels = c.levels;
        lazy(col, 'codes', () => new Int32Array(c.codes));
        const order = LEVEL_ORDER[c.key];
        col.levelOrder = c.levels.map((_, i) => i);
        if (order) col.levelOrder.sort((a, b) => rank(order, c.levels[a]) - rank(order, c.levels[b]));
        else if (c.levels.length === 2 && c.levels[0] === false) col.levelOrder = [1, 0];   // yes before no
      } else {
        lazy(col, 'data', () => {
          const data = new Float64Array(n);
          for (let i = 0; i < n; i++) data[i] = c.data[i] === null ? NaN : c.data[i];
          return data;
        });
        lazy(col, 'values', () => {
          const distinct = new Set();
          for (const v of c.data) {
            if (v === null || Number.isNaN(v)) continue;
            if (!Number.isInteger(v)) return undefined;
            distinct.add(v);
            if (distinct.size > 12) return undefined;
          }
          return [...distinct].sort((a, b) => a - b);
        });
        lazy(col, 'discrete', () => !!col.values);
      }
      lazy(col, 'counts', () => countLevels(col, n));
      return col;
    });
    const byKey = new Map(columns.map(c => [c.key, c]));
    return {n, alignment: json.alignment, sessionId: json.session_id, rowId: Int32Array.from(json.row_id),
      t: Float64Array.from(json.t), trial: Int32Array.from(json.trial), event: json.event,
      objectCodes: Int32Array.from(json.object.codes), objectLevels: json.object.levels, columns, byKey};
  }
  function rank(order, v) { const i = order.indexOf(String(v)); return i < 0 ? order.length : i; }

  function countLevels(col, n) {
    const counts = new Map();
    if (col.kind === 'cat') {
      const bins = new Uint32Array(col.levels.length + 1), codes = col.codes;
      for (let i = 0; i < codes.length; i++) bins[codes[i] + 1]++;
      bins.forEach((count, j) => {
        if (!count) return;
        const key = levelKey(j ? col.levels[j - 1] : null);
        counts.set(key, (counts.get(key) || 0) + count);
      });
      return counts;
    }
    for (let i = 0; i < n; i++) {
      const k = levelKey(rawValue(col, i));
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    return counts;
  }

  /** The row's value: level for categories, number for numbers, null when missing. */
  function rawValue(col, i) {
    if (col.kind === 'cat') { const c = col.codes[i]; return c < 0 ? null : col.levels[c]; }
    const v = col.data[i];
    return Number.isNaN(v) ? null : v;
  }

  /** Ordered distinct level keys of a field, with display labels. */
  function fieldLevels(col) {
    if (col.kind === 'cat') {
      const out = col.levelOrder.map(i => ({key: levelKey(col.levels[i]), value: col.levels[i]}));
      if (col.counts.has(MISSING)) out.push({key: MISSING, value: null});
      return out.map(l => ({...l, label: formatLevel(col.key, l.value), count: col.counts.get(l.key) || 0}));
    }
    if (col.discrete) {
      const out = col.values.map(v => ({key: levelKey(v), value: v}));
      if (col.counts.has(MISSING)) out.push({key: MISSING, value: null});
      return out.map(l => ({...l, label: formatLevel(col.key, l.value), count: col.counts.get(l.key) || 0}));
    }
    return null;
  }

  // --------------------------------------------------------------- filters
  /** filters: [{k, v:[levelKeys]}] (include) or [{k, r:[min|null, max|null]}] (inclusive range). */
  const predicateMasks = new WeakMap();
  function filterMask(table, filters) {
    let mask;
    for (const f of filters || []) {
      const col = table.byKey.get(f.k);
      if (!col || (!f.v && !f.r)) continue;
      // Quick filters need the same individual predicates in several different intersections.
      let cache = predicateMasks.get(col);
      if (!cache) predicateMasks.set(col, cache = new Map());
      const key = f.v ? JSON.stringify(f.v) : `range|${f.r[0]}|${f.r[1]}`;
      let hit = cache.get(key);
      if (!hit) {
        hit = new Uint8Array(table.n);
        if (f.v) {
          const allowed = new Set(f.v);
          if (col.kind === 'cat') {
            const keep = new Uint8Array(col.levels.length + 1), codes = col.codes;
            keep[0] = allowed.has(MISSING);
            col.levels.forEach((v, j) => { keep[j + 1] = allowed.has(levelKey(v)); });
            for (let i = 0; i < hit.length; i++) hit[i] = keep[codes[i] + 1];
          } else for (let i = 0; i < hit.length; i++) hit[i] = allowed.has(levelKey(rawValue(col, i)));
        } else {
          const [lo, hi] = f.r;
          for (let i = 0; i < hit.length; i++) {
            const v = rawValue(col, i);
            hit[i] = v !== null && !(lo != null && v < lo) && !(hi != null && v > hi);
          }
        }
        cache.set(key, hit);
        if (cache.size > 4) cache.delete(cache.keys().next().value);
      }
      if (!mask) mask = hit.slice();
      else for (let i = 0; i < mask.length; i++) mask[i] &= hit[i];
    }
    if (!mask) mask = new Uint8Array(table.n).fill(1);
    return mask;
  }

  /** Row eligibility for a display window: returns 0 ok, 1/2 server status, 3 window crosses the eligible run. */
  function eligibility(raster, pre, post) {
    const out = new Uint8Array(raster.n);
    for (let i = 0; i < raster.n; i++) {
      const span = raster.span[i];
      if (!span) { out[i] = raster.status[i] || 1; continue; }
      out[i] = (pre - GUARD_S >= span[0] - 1e-9 && post + GUARD_S <= span[1] + 1e-9) ? 0 : 3;
    }
    return out;
  }

  // -------------------------------------------------------------- grouping
  /** Equal-count bin edges over finite values (k groups). */
  function quantileEdges(values, k) {
    const v = values.filter(Number.isFinite).sort((a, b) => a - b);
    if (!v.length) return [];
    // Bins are [e0, e1), [e1, e2), ..., with the last bin closed at the maximum.
    const edges = [v[0]];
    for (let j = 1; j < k; j++) {
      const q = v[Math.min(v.length - 1, Math.floor(j * v.length / k))];
      if (q > edges[edges.length - 1]) edges.push(q);
    }
    edges.push(v[v.length - 1] > edges[edges.length - 1] ? v[v.length - 1] : Infinity);
    return edges;
  }

  function binner(col, rows, k) {
    // Categories and small integer sets group by value; other numbers by quantile bins.
    const missing = {key: MISSING, value: null};
    if (col.kind === 'cat') {
      const levels = col.levels.map(value => ({value, key: levelKey(value)}));
      return i => levels[col.codes[i]] || missing;
    }
    if (col.discrete) {
      const levels = new Map();
      return i => {
        const value = col.data[i];
        if (Number.isNaN(value)) return missing;
        let level = levels.get(value);
        if (!level) levels.set(value, level = {value, key: levelKey(value)});
        return level;
      };
    }
    const edges = quantileEdges(rows.map(i => col.data[i]), k);
    // A bin holds [edge j, edge j+1); only the last one includes its upper edge.  Whole-number
    // fields name the last value inside the bin (17–21, 22–28) so no value reads as in two bins;
    // other fields say "to <" for the open end.
    const whole = rows.every(i => Number.isNaN(col.data[i]) || Number.isInteger(col.data[i]));
    const labels = [];
    for (let j = 0; j + 1 < edges.length; j++) {
      const last = j + 2 === edges.length, lo = edges[j], hi = edges[j + 1];
      let range;
      if (last) range = hi === Infinity ? (whole ? fmtNum(lo) : '≥ ' + fmtNum(lo)) : `${fmtNum(lo)}–${fmtNum(hi)}`;
      else if (whole) range = hi - 1 === lo ? fmtNum(lo) : `${fmtNum(lo)}–${fmtNum(hi - 1)}`;
      else range = `${fmtNum(lo)} to <${fmtNum(hi)}`;
      labels.push({key: `bin${j}`, value: {bin: j, label: `${j + 1}/${edges.length - 1}: ${range}`}, order: j});
    }
    return i => {
      const v = col.data[i];
      if (Number.isNaN(v)) return missing;
      let j = 0;
      while (j + 2 < edges.length && v >= edges[j + 1]) j++;
      return labels[j];
    };
  }

  function levelRank(col, key) {
    if (key === MISSING) return 1e9;
    if (col.kind === 'cat') {
      const idx = col.levels.findIndex(l => levelKey(l) === key);
      return col.levelOrder.indexOf(idx);
    }
    if (col.discrete) return Number(key);
    return Number(key.slice(3));
  }

  const partitions = new WeakMap();
  function sameRows(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  function copyGrouping(result, spec) {
    return {...result, colorField: spec.color, styleField: spec.style, panelField: spec.panel,
      groups: result.groups.map(g => ({...g, rows: g.rows.slice(), colorValue: g.colorValue && typeof g.colorValue === 'object'
        ? {...g.colorValue} : g.colorValue})), panels: result.panels.map(p => ({...p}))};
  }
  /**
   * Split rows into groups by up to three fields.
   * spec: {color, style, panel} field keys or null; qbins: quantile bins for continuous numbers.
   * Returns {panels:[{key,label,value}], groups:[{key,panel,color,style,label,colorKey,styleIndex,rows}]}.
   */
  function groupRows(table, rows, spec) {
    // Roster and unit changes often select the same events. Compare actual ordered
    // membership, then give each consumer its own mutable group and row arrays.
    const key = JSON.stringify([spec.color, spec.style, spec.panel, spec.qbins]);
    const last = partitions.get(table);
    if (last && last.key === key && sameRows(last.rows, rows))
      return copyGrouping(last.grouping, spec);
    const dims = ['color', 'style', 'panel'].map(d => {
      const col = spec[d] ? table.byKey.get(spec[d]) : null;
      return {d, col, bin: col ? binner(col, rows, spec.qbins || 3) : null};
    });
    const map = new Map(), none = {key: '', value: undefined}, absent = () => none;
    const [color, style, panel] = dims.map(x => x.bin || absent);
    // Most rows revisit the same few triples. Intern their keys once per group.
    const lookup = new Map();
    for (const i of rows) {
      const c = color(i), s = style(i), p = panel(i);
      let styles = lookup.get(c);
      if (!styles) lookup.set(c, styles = new Map());
      let panels = styles.get(s);
      if (!panels) styles.set(s, panels = new Map());
      let g = panels.get(p);
      if (!g) {
        const key = c.key + SEP + s.key + SEP + p.key;
        g = map.get(key);
        if (!g) map.set(key, g = {key, rows: [], parts: [c, s, p]});
        panels.set(p, g);
      }
      g.rows.push(i);
    }
    const groups = [...map.values()];
    const rankOf = (g, di) => (dims[di].col ? levelRank(dims[di].col, g.parts[di].key) : 0);
    groups.sort((a, b) => rankOf(a, 2) - rankOf(b, 2) || rankOf(a, 0) - rankOf(b, 0) || rankOf(a, 1) - rankOf(b, 1));
    const styleKeys = [...new Set(groups.slice().sort((a, b) => rankOf(a, 1) - rankOf(b, 1)).map(g => g.parts[1].key))];
    const colorKeys = [...new Set(groups.slice().sort((a, b) => rankOf(a, 0) - rankOf(b, 0)).map(g => g.parts[0].key))];
    const panels = [];
    for (const g of groups) {
      const [c, s, p] = g.parts;
      g.colorKey = c.key; g.colorIndex = colorKeys.indexOf(c.key); g.colorValue = c.value;
      g.styleKey = s.key; g.styleIndex = dims[1].col ? styleKeys.indexOf(s.key) : 0;
      g.panel = p.key;
      const bits = [];
      if (dims[0].col) bits.push(formatLevel(dims[0].col.key, c.value));
      if (dims[1].col) bits.push(formatLevel(dims[1].col.key, s.value));
      g.label = bits.length ? bits.join(' · ') : 'all events';
      g.panelLabel = dims[2].col ? formatLevel(dims[2].col.key, p.value) : '';
      if (!panels.some(x => x.key === p.key)) panels.push({key: p.key, label: g.panelLabel});
      delete g.parts;
    }
    const result = {groups, panels, colorField: spec.color, styleField: spec.style, panelField: spec.panel,
      nColors: colorKeys.length, nStyles: styleKeys.length};
    partitions.set(table, {key, rows: rows.slice(), grouping: result});
    return copyGrouping(result, spec);
  }

  // --------------------------------------------------------------- markers
  /**
   * Index one event's occurrences by trial: Map(trial -> [{t, obj}] sorted by t).
   * The map's `all` property lists every occurrence sorted by t, for markers
   * that take whatever falls in the window regardless of trial or object.
   */
  function indexEvents(json) {
    const byTrial = new Map(), all = [];
    for (let j = 0; j < json.n; j++) {
      const trial = json.trial[j], e = {t: json.t[j], obj: json.object[j]};
      if (!byTrial.has(trial)) byTrial.set(trial, []);
      byTrial.get(trial).push(e);
      all.push(e);
    }
    for (const list of byTrial.values()) list.sort((a, b) => a.t - b.t);
    byTrial.all = all.sort((a, b) => a.t - b.t);
    return byTrial;
  }
  /** Index of the first occurrence with t >= x in a t-sorted list. */
  function firstIndexAtOrAfter(list, x) {
    let a = 0, b = list.length;
    while (a < b) { const mid = (a + b) >> 1; if (list[mid].t < x - 1e-9) a = mid + 1; else b = mid; }
    return a;
  }
  /** Occurrences with lo <= t <= hi in a t-sorted list (both ends inclusive). */
  function eventsBetween(list, lo, hi) {
    const out = [];
    for (let j = firstIndexAtOrAfter(list, lo); j < list.length && list[j].t <= hi + 1e-9; j++) out.push(list[j]);
    return out;
  }

  function pick(list, anchor, occ) {
    if (!list.length) return [];
    if (occ === 'all') return list;
    if (occ === 'first') return [list[0]];
    if (occ === 'last') return [list[list.length - 1]];
    if (occ === 'first_after') { const x = list.find(e => e.t >= anchor - 1e-9); return x ? [x] : []; }
    if (occ === 'last_before') { let x = null; for (const e of list) if (e.t <= anchor + 1e-9) x = e; return x ? [x] : []; }
    let best = list[0];                                  // nearest
    for (const e of list) if (Math.abs(e.t - anchor) < Math.abs(best.t - anchor)) best = e;
    return [best];
  }

  // A marker's occurrences belong to the indexed events and alignment, independent of
  // unit stability, display grouping and filters. Cache only rows actually requested.
  const markerIndexes = new WeakMap(), markerOwners = new WeakMap();
  function markerView(index) {
    const view = index.result.slice();
    markerOwners.set(view, index);
    return view;
  }
  /**
   * Per-row marker times relative to each row's event.
   * spec: {match:'window'|'trial'|'object', occ, end?}; start/end: indexEvents() maps;
   * win: [pre, post] relative to each row's event (needed for 'window').
   * 'window' takes the occurrences inside [anchor + pre, anchor + post] whatever
   * their trial or object, and its band ends at the next end event anywhere;
   * 'trial' and 'object' take the row's own trial (and object), unlimited by the window.
   * Returns read-only [{t, t2?}] per row (t2 = band end); empty array when unmatched.
   */
  function markerTimes(table, rows, start, spec, end, win) {
    const out = new Array(table.n);
    const inWindow = spec.match === 'window';
    if (inWindow && !(Array.isArray(win) && win.length === 2 && win.every(Number.isFinite))) throw new Error('A window marker needs the window.');
    let indexes = markerIndexes.get(table);
    if (!indexes) markerIndexes.set(table, indexes = []);
    const key = JSON.stringify([spec.match, spec.occ, inWindow ? win : null]);
    let index = indexes.find(x => x.start === start && x.end === end && x.key === key);
    if (!index) {
      index = {start, end, key, hits: new Array(table.n)};
      indexes.unshift(index);
      if (indexes.length > 6) indexes.pop();
    }
    if (index.rows && sameRows(index.rows, rows)) return markerView(index);
    const allStarts = start.all || [], allEnds = end ? end.all || [] : null;
    for (const i of rows) {
      if (index.hits[i]) { out[i] = index.hits[i]; continue; }
      const anchor = table.t[i], trial = table.trial[i];
      let hits, stopAt = null;
      if (inWindow) {
        hits = pick(eventsBetween(allStarts, anchor + win[0], anchor + win[1]), anchor, spec.occ || 'all');
        if (allEnds) stopAt = t => allEnds[firstIndexAtOrAfter(allEnds, t)];
      } else {
        const obj = table.objectCodes[i] >= 0 ? table.objectLevels[table.objectCodes[i]] : null;
        const sameObject = e => spec.match !== 'object' || (obj !== null && e.obj === obj);
        hits = pick((start.get(trial) || []).filter(sameObject), anchor, spec.occ || 'nearest');
        const ends = end ? (end.get(trial) || []).filter(sameObject) : null;
        if (ends) stopAt = t => ends.find(e => e.t >= t - 1e-9);
      }
      out[i] = index.hits[i] = Object.freeze(hits.map(h => {
        const m = {t: h.t - anchor};
        if (stopAt) {
          const stop = stopAt(h.t);
          m.t2 = stop ? stop.t - anchor : NaN;
        }
        return Object.freeze(m);
      }));
    }
    index.rows = rows.slice(); index.result = out.slice();
    markerOwners.set(out, index); return out;
  }
  /**
   * The one time that stands for a row's marker in medians, sorting and the CSV:
   * its only occurrence, or (several in the window or trial) the one nearest the
   * row's event, the earlier on a tie.  NaN when the row has none.
   */
  function markerLatency(hits) {
    if (!hits || !hits.length) return NaN;
    let best = hits[0];
    for (const h of hits) if (Math.abs(h.t) < Math.abs(best.t)) best = h;
    return best.t;
  }

  function median(values) {
    const v = values.filter(Number.isFinite).sort((a, b) => a - b);
    if (!v.length) return NaN;
    const m = v.length >> 1;
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
  }

  // ---------------------------------------------------------------- counts
  function lowerBound(arr, x) {
    let lo = 0, hi = arr.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < x) lo = mid + 1; else hi = mid; }
    return lo;
  }
  /** Spikes with lo <= s < hi in one row's sorted relative spike list. */
  const windowEdges = new WeakMap();
  function edgeAt(spikes, t, i) {
    // A stationary handle or a small drag often has the same insertion index.
    // Checking both neighbours preserves the half-open rule even after an edit.
    if ((i === 0 || spikes[i - 1] < t) && (i === spikes.length || spikes[i] >= t)) return i;
    return lowerBound(spikes, t);
  }
  function countIn(spikes, lo, hi) {
    let edges = windowEdges.get(spikes);
    if (!edges) { edges = {lo: 0, hi: 0}; windowEdges.set(spikes, edges); }
    edges.lo = edgeAt(spikes, lo, edges.lo);
    edges.hi = edgeAt(spikes, hi, edges.hi);
    return edges.hi - edges.lo;
  }

  // ------------------------------------------------------------------ PSTH
  function psthGrid(pre, post, bin, sigma) {
    let n = Math.round((post - pre) / bin);
    if (Math.abs(n * bin - (post - pre)) > 1e-9) n = Math.ceil((post - pre) / bin - 1e-9);
    n = Math.max(1, n);
    const radius = sigma > 0 ? Math.ceil(4 * sigma / bin - 1e-9) : 0;
    const kernel = new Float64Array(2 * radius + 1);
    let sum = 0;
    for (let k = 0; k <= 2 * radius; k++) {
      kernel[k] = radius ? Math.exp(-0.5 * Math.pow((k - radius) * bin / sigma, 2)) : 1;
      sum += kernel[k];
    }
    for (let k = 0; k < kernel.length; k++) kernel[k] /= sum;
    const times = new Float64Array(n);
    for (let j = 0; j < n; j++) times[j] = pre + (j + 0.5) * bin;
    return {n, pre, post, bin, sigma, radius, kernel, times, padLo: pre - radius * bin, padHi: pre + (n + radius) * bin};
  }

  /** Padded half-open spike counts, using the grid's exact origin. */
  const binScratch = new WeakMap();
  function binSpikes(spikes, grid) {
    const {n, radius, bin, padLo} = grid;
    const m = n + 2 * radius;
    let counts = binScratch.get(grid);
    if (counts?.length === m) counts.fill(0);
    else { counts = new Float64Array(m); binScratch.set(grid, counts); }
    const first = lowerBound(spikes, padLo - 1e-12);
    for (let s = first; s < spikes.length; s++) {
      const j = Math.floor((spikes[s] - padLo) / bin + 1e-9);
      if (j >= m) break;
      if (j >= 0) counts[j] += 1;
    }
    return counts;
  }

  /** Raw bins for the explorer's whole sigma range. Keep edge spikes separately, since
   * the original floor uses the rounded, radius-dependent padLo and a lower-bound guard.
   * Within the supported ±10 s window and bin >= .005 s, shifting the origin introduces
   * < 1e-11 bin of roundoff. The 1e-8 boundary region also covers both explicit epsilons.
   * Other grids use the unrestricted reference binning path. */
  function smoothingBins(spikes, grid) {
    const {n, pre, post, bin} = grid;
    if (pre < -10 || post > 10 || bin < 0.005 || bin > 0.2) return null;
    const radius = Math.ceil(0.4 / bin - 1e-9), counts = new Uint32Array(n + 2 * radius), edges = [];
    for (let k = lowerBound(spikes, pre - (radius + 1) * bin); k < spikes.length; k++) {
      const t = spikes[k], q = (t - pre) / bin;
      if (q >= n + radius + 1) break;
      if (Math.abs(q - Math.round(q)) <= 1e-8) { edges.push(t); continue; }
      const i = Math.floor(q) + radius;
      if (i >= 0 && i < counts.length) counts[i]++;
    }
    return {pre, n, bin, radius, counts, edges};
  }

  function curveFromBins(spikes, grid, raw) {
    if (!raw || raw.pre !== grid.pre || raw.n !== grid.n || raw.bin !== grid.bin || raw.radius < grid.radius)
      return rowCurve(spikes, grid);
    const offset = raw.radius - grid.radius, length = grid.n + 2 * grid.radius;
    let counts = raw.counts.subarray(offset, offset + length);
    if (raw.edges.length) {
      counts = counts.slice();
      for (const t of raw.edges) {
        if (t < grid.padLo - 1e-12) continue;
        const i = Math.floor((t - grid.padLo) / grid.bin + 1e-9);
        if (i >= 0 && i < length) counts[i]++;
      }
    }
    return convolveCounts(counts, grid);
  }

  function convolveCounts(counts, grid) {
    const {n, kernel, bin} = grid, out = new Float64Array(n);
    // With fine bins a wide Gaussian mostly encounters empty bins. Accumulate
    // nonzero bins in increasing input order, exactly the original order per output.
    if (kernel.length >= 65) {
      for (let i = 0; i < counts.length; i++) {
        const c = counts[i];
        if (!c) continue;
        const start = Math.max(0, i - kernel.length + 1), end = Math.min(i, n - 1);
        if (c === 1) for (let j = start; j <= end; j++) out[j] += kernel[i - j];
        else for (let j = start; j <= end; j++) out[j] += c * kernel[i - j];
      }
      for (let j = 0; j < n; j++) out[j] /= bin;
      return out;
    }
    let j = 0;
    for (; j + 3 < n; j += 4) {
      let a = 0, b = 0, c = 0, d = 0;
      for (let k = 0; k < kernel.length; k++) {
        const w = kernel[k], i = j + k;
        a += counts[i] * w; b += counts[i + 1] * w;
        c += counts[i + 2] * w; d += counts[i + 3] * w;
      }
      out[j] = a / bin; out[j + 1] = b / bin; out[j + 2] = c / bin; out[j + 3] = d / bin;
    }
    for (; j < n; j++) {
      let acc = 0;
      for (let k = 0; k < kernel.length; k++) acc += counts[j + k] * kernel[k];
      out[j] = acc / bin;
    }
    return out;
  }

  function rowCurve(spikes, grid) { return convolveCounts(binSpikes(spikes, grid), grid); }

  function meanSem(units, n) {
    const mean = new Float64Array(n), sem = new Float64Array(n);
    const N = units.length;
    if (!N) return {mean: mean.fill(NaN), sem: sem.fill(NaN)};
    for (const u of units) for (let j = 0; j < n; j++) mean[j] += u[j];
    for (let j = 0; j < n; j++) mean[j] /= N;
    if (N > 1) {
      for (const u of units) for (let j = 0; j < n; j++) sem[j] += (u[j] - mean[j]) ** 2;
      for (let j = 0; j < n; j++) sem[j] = Math.sqrt(sem[j] / (N - 1)) / Math.sqrt(N);
    }
    return {mean, sem};
  }

  /** Collapse per-row vectors into weighting units (rows, or trial means). */
  function unitsOf(rows, perRow, trialOf, weight) {
    if (weight !== 'trial') return rows.map(i => perRow(i));
    const byTrial = new Map();
    for (const i of rows) {
      const t = trialOf[i];
      if (!byTrial.has(t)) byTrial.set(t, []);
      byTrial.get(t).push(perRow(i));
    }
    return [...byTrial.values()].map(list => {
      if (list.length === 1) return list[0];
      const acc = new Float64Array(list[0].length);
      for (const v of list) for (let j = 0; j < acc.length; j++) acc[j] += v[j];
      for (let j = 0; j < acc.length; j++) acc[j] /= list.length;
      return acc;
    });
  }

  /** Group PSTH from per-row curves (e.g. cached rowCurve results): {mean, sem, n (units), events, trials}. */
  function psthFromCurves(rows, curveOf, trialOf, n, weight) {
    const units = unitsOf(rows, curveOf, trialOf, weight);
    const {mean, sem} = meanSem(units, n);
    return {mean, sem, n: units.length, events: rows.length, trials: new Set(rows.map(i => trialOf[i])).size};
  }
  function psth(rows, spikesOf, trialOf, grid, weight) {
    return psthFromCurves(rows, i => rowCurve(spikesOf(i), grid), trialOf, grid.n, weight);
  }

  /** Evenly spaced subset of at most k items, keeping order (display thinning only). */
  function thin(items, k) {
    if (items.length <= k) return items;
    const out = [];
    for (let j = 0; j < k; j++) out.push(items[Math.floor((j + 0.5) * items.length / k)]);
    return out;
  }

  /** Count-window rate per row, and the group mean ± SEM under the weighting. */
  function windowRates(rows, spikesOf, trialOf, lo, hi, weight, countOf) {
    const count = countOf || (i => countIn(spikesOf(i), lo, hi));
    const values = [];
    const span = hi - lo;
    if (weight === 'trial') {
      const sums = new Map();
      for (const i of rows) {
        const t = trialOf[i], rate = count(i) / span;
        const acc = sums.get(t);
        if (acc) { acc.sum += rate; acc.n++; }
        else sums.set(t, {sum: rate, n: 1});
      }
      for (const acc of sums.values()) values.push(acc.sum / acc.n);
    } else {
      for (const i of rows) values.push(count(i) / span);
    }
    const n = values.length;
    let sum = 0, ss = 0;
    for (const v of values) sum += v;
    const mean = sum / n;
    for (const v of values) ss += (v - mean) ** 2;
    return {mean, sem: n > 1 ? Math.sqrt(ss / (n - 1)) / Math.sqrt(n) : n ? 0 : NaN, n, values};
  }
  /**
   * Gaussian-weighted mean of each value and its neighbours, sigma in positions (rows); the
   * kernel stops at 3 sigma and is renormalised where the ends cut it short.  sigma 0 copies.
   */
  function smoothRows(values, sigma) {
    const n = values.length, out = new Float64Array(n);
    const reach = Math.ceil(3 * sigma), w = new Float64Array(reach + 1);
    for (let d = 0; d <= reach; d++) w[d] = sigma > 0 ? Math.exp(-0.5 * (d / sigma) ** 2) : 1;
    for (let j = 0; j < n; j++) {
      let num = 0, den = 0;
      for (let q = Math.max(0, j - reach); q <= Math.min(n - 1, j + reach); q++) { const k = w[Math.abs(q - j)]; num += k * values[q]; den += k; }
      out[j] = num / den;
    }
    return out;
  }

  // --------------------------------------------------------------- sorting
  /** Sort keys: 'session' | 'count' | 'marker:<id>' | 'field:<key>'. Missing values last; ties by time. */
  const sortOrders = new WeakMap();
  function sortRows(table, rows, key, dir, ctx) {
    let value, marker;
    if (key === 'count') value = i => ctx.count(i);
    else if (key && key.startsWith('marker:')) {
      const times = ctx.markers && ctx.markers[key.slice(7)];
      marker = times;
      value = i => markerLatency(times && times[i]);
    } else if (key && key.startsWith('field:')) {
      const col = table.byKey.get(key.slice(6));
      if (col && col.kind === 'cat') value = i => (col.codes[i] < 0 ? NaN : col.levelOrder.indexOf(col.codes[i]));
      else if (col) value = i => col.data[i];
    }
    if (!value) value = i => table.t[i];
    let orders = sortOrders.get(table);
    if (!orders) sortOrders.set(table, orders = []);
    const prior = orders.find(o => o.key === key && o.dir === dir && sameRows(o.rows, rows));
    if (prior) {
      let same = true;
      const owner = marker && markerOwners.get(marker);
      if (owner && prior.owner === owner) {
        // Cached hits are immutable; a caller may replace a row in its private outer array.
        for (const i of rows) if (marker[i] !== owner.hits[i] || prior.marker[i] !== marker[i]) { same = false; break; }
      } else {
        for (const i of rows) if (!Object.is(prior.v[i], value(i))) { same = false; break; }
      }
      if (same) return prior.sorted.slice();
    }
    const v = new Float64Array(table.t.length);
    for (const i of rows) v[i] = value(i);
    const sorted = rows.slice().sort((a, b) => {
      const x = v[a], y = v[b];
      const xm = !Number.isFinite(x), ym = !Number.isFinite(y);
      if (xm || ym) return xm && ym ? table.t[a] - table.t[b] : xm ? 1 : -1;
      return (x - y) * dir || table.t[a] - table.t[b];
    });
    if (prior) orders.splice(orders.indexOf(prior), 1);
    const owner = marker && markerOwners.get(marker);
    orders.unshift({key, dir, rows: rows.slice(), v, sorted: sorted.slice(), owner, marker: owner && marker.slice()});
    if (orders.length > 6) orders.pop();
    return sorted;
  }

  // ------------------------------------------------------------ population
  /** Base64 bitmask (bit i&7 of byte i>>3) to bytes. */
  function decodeMask(b64) {
    const bin = atob(b64);
    return Uint8Array.from(bin, c => c.charCodeAt(0));
  }
  function andMask(a, b) {
    const out = new Uint8Array(a.length);
    for (let i = 0; i < a.length; i++) out[i] = a[i] & (b[i] || 0);
    return out;
  }
  const POP8 = Uint8Array.from({length: 256}, (_, b) => { let n = 0; for (let x = b; x; x >>= 1) n += x & 1; return n; });
  /** Set bits among the first nbits. */
  function popcount(bytes, nbits) {
    const whole = nbits >> 3;
    let n = 0;
    for (let i = 0; i < whole; i++) n += POP8[bytes[i]];
    const rest = nbits & 7;
    if (rest) n += POP8[bytes[whole] & ((1 << rest) - 1)];
    return n;
  }
  /** popcount(a & b) over the first nbits, without allocating. */
  function andCount(a, b, nbits) {
    const whole = nbits >> 3;
    let n = 0;
    for (let i = 0; i < whole; i++) n += POP8[a[i] & b[i]];
    const rest = nbits & 7;
    if (rest) n += POP8[a[whole] & b[whole] & ((1 << rest) - 1)];
    return n;
  }
  /**
   * Subset of `masks` maximising (members x shared trials): multistart greedy growth,
   * as imitation_phys.explorer_core.select_stable_population, over at most 60 seeds.
   * Returns indices into masks and the shared-trial count.
   */
  let lastRoster = null;
  function bestSubset(masks, nbits, maxSeeds = 60) {
    // The same candidate pool can be selected again after a manual edit. Validate
    // the actual bits: callers may reorder neurons, copy masks, or edit them.
    if (lastRoster?.nbits === nbits && lastRoster.maxSeeds === maxSeeds &&
        masks.length === lastRoster.masks.length && masks.every((m, i) => sameRows(m, lastRoster.masks[i])))
      return {indices: lastRoster.indices.slice(), trials: lastRoster.trials};
    const seeds = [], distinct = new Map(), candidates = [];
    masks.forEach((m, i) => {
      let hash = 2166136261;
      for (let j = 0; j < m.length; j++) hash = Math.imul(hash ^ m[j], 16777619);
      const bucket = distinct.get(hash);
      let candidate = bucket?.find(item => sameRows(item.mask, m));
      if (!candidate) {
        const w = new Uint32Array(Math.ceil(nbits / 32));
        for (let j = 0; j < Math.ceil(nbits / 8); j++) w[j >>> 2] |= m[j] << (8 * (j & 3));
        if (nbits % 32) w[w.length - 1] &= 0xffffffff >>> (32 - nbits % 32);
        candidate = {w, mask: m, ids: []};
        if (bucket) bucket.push(candidate); else distinct.set(hash, [candidate]);
        candidates.push(candidate);
        const c = popcount(m, nbits);
        if (c) seeds.push({candidate, i, c});
      }
      candidate.ids.push(i);
    });
    seeds.sort((a, b) => b.c - a.c || a.i - b.i);
    let best = null;
    for (const {candidate, c} of seeds.slice(0, maxSeeds)) {
      // An intersection can only shrink from its seed, even if every remaining neuron joins.
      if (best && (masks.length * c < best.score || (masks.length * c === best.score && c <= best.count))) continue;
      const shared = candidate.w.slice(), chosen = [];
      const remaining = candidates.slice();
      let count = c;
      while (remaining.length) {
        let pick = null, pickCount = -1, len = 0;
        for (const item of remaining) {
          let overlap = 0;
          const w = item.w;
          for (let k = 0; k < w.length; k++) {
            let v = shared[k] & w[k];
            v -= (v >>> 1) & 0x55555555;
            v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
            overlap += Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
          }
          if (overlap === count) { for (const id of item.ids) chosen.push(id); }
          else {
            remaining[len++] = item;
            if (overlap > pickCount) { pickCount = overlap; pick = item; }
          }
        }
        remaining.length = len;
        if (!pick || (chosen.length + 1) * pickCount < chosen.length * count) break;
        for (let k = 0; k < shared.length; k++) shared[k] &= pick.w[k];
        count = pickCount;
      }
      const score = chosen.length * count;
      if (!best || score > best.score || (score === best.score && count > best.count)) best = {score, count, chosen};
    }
    const result = best ? {indices: best.chosen.sort((a, b) => a - b), trials: best.count} : {indices: [], trials: 0};
    if (masks.reduce((n, m) => n + m.length, 0) <= 1e6) {
      lastRoster = {nbits, maxSeeds, masks: masks.map(m => Uint8Array.from(m)), indices: result.indices.slice(), trials: result.trials};
    }
    return result;
  }
  /** All-ones mask over nbits (bits beyond nbits stay clear). */
  function fullMask(nbits) {
    const out = new Uint8Array((nbits + 7) >> 3);
    for (let i = 0; i < nbits; i++) out[i >> 3] |= 1 << (i & 7);
    return out;
  }

  /** One list for the picker, buttons and keyboard; never widen quality/area filters. */
  function populationUnitList(units, roster, order, quality, areas, useRoster) {
    const byId = new Map(units.map(u => [u.id, u])), selected = new Set(roster);
    const ids = useRoster ? [...new Set([...(order || []), ...roster])].filter(id => selected.has(id)) : units.map(u => u.id);
    return ids.map(id => byId.get(id)).filter(u => u && (!quality.length || quality.includes(String(u.quality).toLowerCase())) &&
      (!areas.length || areas.includes(u.area)));
  }
  /** Raw A minus B before a common training-derived scale; both axes come from one fit. */
  function populationDifference(fit, a, b, norm) {
    const A = fit.groups[a], B = fit.groups[b], U = fit.active_unit_ids.length, n = fit.times.length;
    if (!A || !B || a === b || !fit.normalization) throw Error('Choose two distinct groups from one population fit.');
    const scale = norm === 'z' ? fit.normalization.heat_sd : fit.normalization.heat_peak;
    if (!Array.isArray(scale) || scale.length !== U || scale.some(v => !Number.isFinite(v) || v < 0)) throw Error('Invalid shared heatmap scale.');
    if ([A, B].some(g => g.means.length !== n || g.means.some(row => row.length !== U || row.some(v => !Number.isFinite(v)))))
      throw Error('Difference heatmaps require identical finite unit/time axes.');
    let limit = 0;
    const values = A.means.map((row, t) => row.map((v, u) => {
      const d = (v - B.means[t][u]) / (scale[u] || 1); limit = Math.max(limit, Math.abs(d)); return d;
    }));
    return {values, limit: limit || 1};
  }

  const VIRIDIS = [[68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]];
  /** Heatmap colour: 'z' is diverging blue-neutral-red over [-2.5, 2.5]; 'peak' is viridis over [0, 1]. */
  function heatColor(v, norm, dark) {
    if (!Number.isFinite(v)) return dark ? [40, 44, 52] : [235, 236, 240];
    const lerp = (a, b, t) => a.map((x, i) => Math.round(x + (b[i] - x) * t));
    if (norm === 'z') {
      const t = Math.max(-1, Math.min(1, v / 2.5));
      const mid = dark ? [30, 34, 42] : [247, 247, 247];
      return t < 0 ? lerp(mid, [33, 102, 172], -t) : lerp(mid, [178, 24, 43], t);
    }
    const t = Math.max(0, Math.min(1, v)) * (VIRIDIS.length - 1);
    const i = Math.min(VIRIDIS.length - 2, Math.floor(t));
    return lerp(VIRIDIS[i], VIRIDIS[i + 1], t - i);
  }

  /** Rotate a 3D point by yaw (about y) then pitch (about x); returns [x, y, depth]. */
  function project3d(x, y, z, yaw, pitch) {
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const x1 = cy * x + sy * z, z1 = -sy * x + cy * z;
    return [x1, cp * y - sp * z1, sp * y + cp * z1];
  }

  /** 32-bit FNV-1a hash of a string, as hex (cache keys). */
  function hash(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16);
  }

  // ----------------------------------------------------------------- state
  function encodeState(state) {
    const json = JSON.stringify(state);
    const bytes = new TextEncoder().encode(json);
    let bin = '';
    bytes.forEach(b => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function decodeState(text) {
    const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))));
  }

  // ------------------------------------------------------ behavior timeline
  /**
   * Displayed colour of an equal-luminance stimulus, from its image ID.  The
   * MWorks generator (mworks/imitation/generate_equal_luminosity_stimuli.py)
   * names image <shape>equalum_<i>_<size>_<texture> after colour i, whose hue
   * is 0.99 i on its 0-100 scale, drawn at the most saturated HSV colour that
   * reaches luma 0.5 (0.299 R + 0.587 G + 0.114 B).  This ports that search
   * exactly.  Returns '#rrggbb', or null for an ID outside that convention.
   */
  // Generator output for its discrete hue indices (0..99), in index order.
  const stimulusColors = [
    '#fe4848', '#fe4b3f', '#fe4d35', '#fe4f28', '#fe511c', '#fe540c', '#fb5900', '#eb6100', '#dc6800', '#d06f00',
    '#c57500', '#ba7a00', '#b17e00', '#a98200', '#a18600', '#9b8a00', '#948d00', '#8f9000', '#899300', '#839600',
    '#7c9900', '#769c00', '#6fa000', '#68a400', '#60a800', '#58ac00', '#50b000', '#47b400', '#3eb900', '#34be00',
    '#2ac300', '#1fc900', '#14ce00', '#08d500', '#00d804', '#00d610', '#00d31d', '#00d129', '#00cf35', '#00cc40',
    '#00ca4c', '#00c857', '#00c662', '#00c46c', '#00c277', '#00c081', '#00be8b', '#00bc95', '#00ba9e', '#00b8a7',
    '#00b6b1', '#00b4ba', '#00b2c4', '#00b0cf', '#00aedc', '#00abea', '#00a8fa', '#0ca1fe', '#1c99fe', '#2892fe',
    '#348cfe', '#3f87fe', '#4882fe', '#517efe', '#597afe', '#6176fe', '#6773fe', '#6c6ffe', '#726cfe', '#786afe',
    '#7f67fe', '#8563fe', '#8b60fe', '#935dfe', '#9a59fe', '#a255fe', '#aa50fe', '#b24cfe', '#bb47fe', '#c443fe',
    '#ce3efe', '#d839fe', '#e433fe', '#f02cfe', '#fb27fe', '#fe27f4', '#fe2ae7', '#fe2cdb', '#fe2fcf', '#fe31c3',
    '#fe33b8', '#fe35ad', '#fe38a2', '#fe3997', '#fe3c8d', '#fe3e82', '#fe3f78', '#fe426f', '#fe4365', '#fe455b',
  ];
  function stimulusColor(imageId) {
    const m = /^(?:squar|bars)equalum_(\d+)_/.exec(imageId);
    return m ? stimulusColors[Number(m[1])] || null : null;
  }

  /**
   * Index the behavior payload: trials in session order, each object's trial
   * position and its lane (its rank among same-role objects of that trial, by
   * ordinal, as in imitation's plot_trial_object_actions).
   */
  function prepareBehavior(json) {
    const tr = json.trials, ob = json.objects;
    const nT = tr.id.length, nO = ob.t.length;
    const pos = new Map();
    for (let i = 0; i < nT; i++) pos.set(tr.id[i], i);
    const trials = {n: nT, id: new Int32Array(tr.id), start: new Float64Array(tr.start), stop: new Float64Array(tr.stop),
      complete: tr.complete, initiated: tr.initiated || tr.id.map(() => null), world: tr.world, intention: tr.intention,
      success: tr.success, pos};
    const colors = new Map();
    const objects = {n: nO, trial: new Int32Array(ob.trial), uid: ob.uid, rowId: new Int32Array(ob.row_id),
      t: new Float64Array(ob.t), onset: Float64Array.from(ob.onset, v => (v === null ? NaN : v)),
      role: ob.role, action: ob.action, outcome: ob.outcome, correct: ob.correct, bar: ob.bar, image: ob.image_id, order: ob.order,
      tpos: new Int32Array(nO), lane: new Int8Array(nO), lanes: new Int8Array(nO), color: ob.image_id.map(id => {
        if (!colors.has(id)) colors.set(id, stimulusColor(id));
        return colors.get(id);
      })};
    const unordered = new Set(), previous = new Int32Array(nT).fill(-1);
    const preyCount = new Uint32Array(nT), predatorCount = new Uint32Array(nT);
    const byOrder = (a, b) => (ob.order[a] ?? 1e9) - (ob.order[b] ?? 1e9) || ob.t[a] - ob.t[b];
    for (let k = 0; k < nO; k++) {
      const p = pos.get(ob.trial[k]) ?? -1;
      objects.tpos[k] = p;
      if (p < 0) continue;
      if (previous[p] >= 0 && byOrder(previous[p], k) > 0) unordered.add(p);
      previous[p] = k;
      if (ob.role[k] === 'prey') objects.lane[k] = preyCount[p]++;
      else if (ob.role[k] === 'predator') objects.lane[k] = predatorCount[p]++;
    }
    const behavior = {sessionId: json.session_id, trials, objects};
    // The timeline draws objects from its time slice. Build per-trial lists
    // only for the trial inspector, or when an out-of-order trial needs sorting.
    lazy(behavior, 'byTrial', () => {
      const lists = Array.from({length: nT}, () => []);
      for (let k = 0; k < nO; k++) if (objects.tpos[k] >= 0) lists[objects.tpos[k]].push(k);
      for (const p of unordered) lists[p].sort(byOrder);
      return lists;
    });
    for (const p of unordered) {
      let prey = 0, predator = 0;
      for (const k of behavior.byTrial[p]) {
        if (ob.role[k] === 'prey') objects.lane[k] = prey++;
        else if (ob.role[k] === 'predator') objects.lane[k] = predator++;
      }
    }
    for (let k = 0; k < nO; k++) {
      const p = objects.tpos[k];
      objects.lanes[k] = ob.role[k] === 'prey' ? preyCount[p] : ob.role[k] === 'predator' ? predatorCount[p] : 0;
    }
    lazy(behavior, 'key', () => {
      const key = new Map();
      for (let k = 0; k < nO; k++) key.set(`${ob.trial[k]}|${ob.uid[k]}`, k);
      return key;
    });
    return behavior;
  }

  /** A /api/explorer/spiketrain payload as sorted session times (s): t[i] = tick_s * (dt[0] + … + dt[i]). */
  function decodeSpikeTrain(json) {
    const t = new Float64Array(json.dt.length);
    let tick = 0;
    for (let i = 0; i < t.length; i++) { tick += json.dt[i]; t[i] = tick * json.tick_s; }
    return t;
  }

  // Match NumPy rint, including exact half-tick boundaries.
  function roundEven(x) {
    const nearest = Math.round(x);
    return nearest - x === 0.5 && nearest % 2 ? nearest - 1 : nearest;
  }

  /** Decode a /api/explorer/raster?format=train binary packet (EGT1 or EGT2) into {raster, train}. */
  function decodeUnitView(buffer) {
    const view = new DataView(buffer);
    const format = view.getUint32(0);
    if (format !== 0x45475431 && format !== 0x45475432) throw Error('Invalid spike train format.');
    const size = view.getUint32(4, true);
    const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, size)));
    const offset = 8 + Math.ceil(size / 8) * 8;
    const scale = 10 ** meta.decimals;
    if (format === 0x45475432) {
      const {clock} = meta;
      delete meta.clock;
      const bytes = new Uint8Array(buffer, offset), train = new Float64Array(clock.size);
      for (let plane = 0; plane < clock.width; plane++) {
        const base = plane * train.length, place = 256 ** plane;
        for (let i = 0; i < train.length; i++) train[i] += place * bytes[base + i];
      }
      let tick = clock.first;
      for (let i = 0; i < train.length; i++) { tick += train[i]; train[i] = tick; }
      const lane = clock.width * train.length, ratio = Math.round(meta.tick_s * scale);
      let pos = lane + Math.ceil(train.length / 8);
      meta.spikesT = clock.lengths.map((n, row) => {
        const relative = new Float64Array(n), start = clock.starts[row], origin = clock.anchors[row];
        for (let j = 0; j < n; j++) {
          const carry = (bytes[pos + (j >> 3)] >> (j & 7)) & 1;
          const value = train[start + j] - origin + carry;
          relative[j] = value === 0 && start + j < clock.before[row] ? -0 : value / scale;
        }
        pos += Math.ceil(n / 8);
        return relative;
      });
      for (let i = 0; i < train.length; i++) {
        const tie = (bytes[lane + (i >> 3)] >> (i & 7)) & 1;
        train[i] = (Math.floor((train[i] + ratio / 2) / ratio) - tie) * meta.tick_s;
      }
      return {raster: meta, train};
    }
    const anchors = new Float64Array(buffer, offset, meta.n);
    const train = new Float64Array(buffer, offset + 8 * meta.n);
    const [lo, hi] = meta.window;
    meta.spikesT = Array.from(anchors, t => {
      const start = lowerBound(train, t + lo), end = lowerBound(train, t + hi);
      const relative = new Float64Array(end - start);
      for (let i = start; i < end; i++) relative[i - start] = roundEven((train[i] - t) * scale) / scale;
      return relative;
    });
    for (let i = 0; i < train.length; i++) train[i] = (roundEven(train[i] / meta.tick_s) || 0) * meta.tick_s;
    return {raster: meta, train};
  }

  const lastSpikeView = new WeakMap();
  /**
   * Spikes of sorted times `t` in [t0, t1) counted into `width` equal columns
   * (the timeline's pixels).  `ref` is the 95th percentile of the non-empty
   * columns' counts, at least 1, so shading a column by min(1, count / ref)
   * gives plain ticks while spikes are sparser than a pixel and a density strip
   * once they are not.  `n` is the number of spikes in the range.
   */
  function spikeColumns(t, t0, t1, width) {
    const i0 = lowerBound(t, t0), i1 = lowerBound(t, t1);
    const prior = lastSpikeView.get(t);
    const nCols = Math.trunc(Math.max(1, width)), scale = nCols / Math.max(1e-12, t1 - t0);
    const sameView = prior && prior.t0 === t0 && prior.t1 === t1 && prior.width === width && prior.n === i1 - i0;
    if (sameView && prior.edges) {
      // In a sorted train, the first and last spikes bound every spike in a column.
      let j = 0;
      while (j < prior.edges.length && t[i0 + prior.edges[j]] === prior.times[j]) j++;
      if (j === prior.edges.length) return {counts: prior.counts.slice(), ref: prior.ref, n: prior.n};
    }
    const counts = new Uint32Array(nCols);
    for (let i = i0; i < i1; i++) counts[Math.min(counts.length - 1, Math.floor((t[i] - t0) * scale))]++;
    const ordered = counts.slice().sort();
    let empty = 0;
    while (empty < ordered.length && !ordered[empty]) empty++;
    const ref = ordered[empty + Math.floor(0.95 * (ordered.length - empty))] || 1;
    const view = {t0, t1, width, n: i1 - i0};
    if (sameView) {
      // Only index a revisited viewport. Panning through new viewports needs no snapshots.
      const edges = [];
      let start = 0;
      for (const count of counts) if (count) {
        edges.push(start);
        start += count;
        if (count > 1) edges.push(start - 1);
      }
      view.edges = Int32Array.from(edges);
      view.times = Float64Array.from(edges, index => t[i0 + index]);
      view.counts = counts.slice();
      view.ref = ref;
    }
    lastSpikeView.set(t, view);
    return {counts, ref, n: i1 - i0};
  }

  /** Session time at a fractional trial position: linear between consecutive trial starts. */
  function timeAtPos(B, p) {
    const T = B.trials, n = T.n;
    if (!n) return 0;
    if (p <= 0) return T.start[0] + p * (n > 1 ? T.start[1] - T.start[0] : T.stop[0] - T.start[0]);
    if (p >= n) return T.stop[n - 1] + (p - n) * (T.stop[n - 1] - T.start[n - 1]);
    const i = Math.floor(p), f = p - i;
    const next = i + 1 < n ? T.start[i + 1] : T.stop[n - 1];
    return T.start[i] + f * (next - T.start[i]);
  }
  /** Inverse of timeAtPos. */
  function posAtTime(B, t) {
    const T = B.trials, n = T.n;
    if (!n) return 0;
    if (t <= T.start[0]) return (t - T.start[0]) / Math.max(1e-9, n > 1 ? T.start[1] - T.start[0] : T.stop[0] - T.start[0]);
    const i = Math.min(n - 1, upperBound(T.start, t) - 1);
    const next = i + 1 < n ? T.start[i + 1] : T.stop[n - 1];
    if (t >= next && i === n - 1) return n + (t - T.stop[n - 1]) / Math.max(1e-9, T.stop[n - 1] - T.start[n - 1]);
    return i + (t - T.start[i]) / Math.max(1e-9, next - T.start[i]);
  }
  function upperBound(arr, x) {
    let lo = 0, hi = arr.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] <= x) lo = mid + 1; else hi = mid; }
    return lo;
  }
  /**
   * The visible span of the timeline: `count` trials centred on trial position
   * `centre`, clamped to the session (or the whole session when it is shorter).
   */
  function behaviorView(B, centre, count) {
    const n = B.trials.n, c = Math.max(1, Math.min(count, n));
    let a = centre - c / 2;
    a = Math.max(0, Math.min(a, n - c));
    return {a, b: a + c, t0: timeAtPos(B, a), t1: timeAtPos(B, a + c)};
  }

  /** Trial positions first..last (inclusive) whose centre p + 0.5 lies in the view's [a, b). */
  function viewTrials(B, V) {
    const n = B.trials.n;
    const first = Math.min(n - 1, Math.max(0, Math.ceil(V.a - 0.5 - 1e-6)));
    const last = Math.min(n - 1, Math.max(first, Math.ceil(V.b - 0.5 - 1e-6) - 1));
    return {first, last};
  }
  /**
   * The trials a raster yoked to the timeline keeps: the view's trials, widened to
   * at least `min` (or every trial there is) and placed as close to centred on
   * trial position `centre` as covering the whole view allows.
   */
  function yokedTrials(B, V, centre, min) {
    const n = B.trials.n;
    let {first, last} = viewTrials(B, V);
    const m = Math.min(min, n);
    if (last - first + 1 < m) {
      let s = Math.round(centre) - Math.floor((m - 1) / 2);
      s = Math.min(first, Math.max(last - m + 1, s));
      s = Math.min(n - m, Math.max(0, s));
      first = s; last = s + m - 1;
    }
    return {first, last};
  }

  // -------------------------------------------------------------- findings
  /** JSON with object keys sorted, so two equal values always compare equal. */
  function stableJSON(v) {
    if (Array.isArray(v)) return `[${v.map(stableJSON).join(',')}]`;
    if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stableJSON(v[k])}`).join(',')}}`;
    return JSON.stringify(v === undefined ? null : v);
  }
  /** The keys of a saved view state that came back different once the page applied it: [{key, saved, now}]. */
  function stateChanges(saved, applied) {
    return Object.keys(saved || {}).filter(k => stableJSON(saved[k]) !== stableJSON((applied || {})[k]))
      .map(k => ({key: k, saved: saved[k], now: (applied || {})[k]}));
  }
  const RATE_TOL = 1e-3;   // spikes/s; the saved rates are rounded to 4 decimals
  const FRACTION_TOL = 1e-3;
  const listed = (items, k = 5) => items.slice(0, k).join(', ') + (items.length > k ? ` and ${items.length - k} more` : '');
  /** What differs between two {id, peak_channel, area, quality, n_spikes} records of one unit ID, as phrases. */
  function unitDrift(a, b) {
    const out = [];
    if (a.peak_channel !== b.peak_channel) out.push(`peak channel ${a.peak_channel ?? '?'} → ${b.peak_channel ?? '?'}`);
    if (a.area !== b.area) out.push(`area ${a.area ?? '?'} → ${b.area ?? '?'}`);
    if (String(a.quality ?? '').toLowerCase() !== String(b.quality ?? '').toLowerCase()) out.push(`quality ${a.quality ?? '?'} → ${b.quality ?? '?'}`);
    if (a.n_spikes !== b.n_spikes) out.push(`${a.n_spikes ?? '?'} → ${b.n_spikes ?? '?'} spikes`);
    return out;
  }
  /**
   * A finding's saved evidence against the same measurement of the redrawn figure
   * (explorer.js evidence()): one sentence per difference in the data or the numbers,
   * the identity of the data first.  An empty list means the same data gave the same
   * numbers.  Settings the page could not restore are reported by stateChanges().
   */
  function compareEvidence(saved, now) {
    if (!saved || !now) return ['The finding has no saved evidence to compare with.'];
    const out = [];
    if (saved.session_id !== now.session_id) out.push(`It was saved from session ${saved.session_id}; the figure shows ${now.session_id}.`);
    const a = (saved.source || {}).sha256, b = (now.source || {}).sha256;
    if (a && b && a !== b) out.push(`The session NWB is not the file it was saved from (SHA256 ${a.slice(0, 12)}… then, ${b.slice(0, 12)}… now): unit IDs may name other neurons.`);
    else if (a && !b) out.push('The server did not report the NWB checksum, so the file cannot be matched.');
    if (saved.unit && now.unit) {
      if (saved.unit.id !== now.unit.id) out.push(`It was saved for unit ${saved.unit.id}; the figure shows unit ${now.unit.id}.`);
      else {
        const drift = unitDrift(saved.unit, now.unit);
        if (drift.length) out.push(`Unit ${saved.unit.id} is not the neuron it was saved for: ${drift.join(', ')}.`);
      }
    }
    if (saved.roster && now.roster) {
      const was = new Map(saved.roster.map(u => [u.id, u])), is = new Map(now.roster.map(u => [u.id, u]));
      const gone = [...was.keys()].filter(id => !is.has(id)), added = [...is.keys()].filter(id => !was.has(id));
      const moved = [...was.keys()].filter(id => is.has(id) && unitDrift(was.get(id), is.get(id)).length)
        .map(id => `${id} (${unitDrift(was.get(id), is.get(id)).join(', ')})`);
      if (gone.length) out.push(`Neurons in the saved population but not now: ${listed(gone)}.`);
      if (added.length) out.push(`Neurons in the population now but not when saved: ${listed(added)}.`);
      if (moved.length) out.push(`Neurons that are not the ones saved: ${listed(moved, 3)}.`);
    }
    const sv = saved.support || {}, nv = now.support || {};
    const tot = [['events', 'events'], ['trials', 'trials'], ['common_trials', 'trials shared by every neuron']]
      .filter(([k]) => sv[k] !== undefined && sv[k] !== nv[k]).map(([k, label]) => `${label} ${sv[k]} → ${nv[k] ?? '?'}`);
    if (tot.length) out.push(`Support changed: ${tot.join('; ')}.`);
    const key = g => `${g.label}${g.panel ? ` · ${g.panel}` : ''}`;
    const was = new Map((saved.groups || []).map(g => [key(g), g])), is = new Map((now.groups || []).map(g => [key(g), g]));
    for (const [k, g] of was) {
      const h = is.get(k);
      if (!h) { out.push(`Group “${k}” is not in the redrawn figure.`); continue; }
      const bits = [];
      if (g.events !== h.events) bits.push(`${g.events} → ${h.events} events`);
      if (g.trials !== h.trials) bits.push(`${g.trials} → ${h.trials} trials`);
      if (Number.isFinite(g.rate_hz) && !(Math.abs(g.rate_hz - h.rate_hz) <= RATE_TOL)) bits.push(`${fmtNum(g.rate_hz, 2)} → ${fmtNum(h.rate_hz, 2)} spikes/s in the count window`);
      if (bits.length) out.push(`“${k}”: ${bits.join(', ')}.`);
    }
    const fresh = [...is.keys()].filter(k => !was.has(k));
    if (fresh.length) out.push(`Groups that were not in the saved figure: ${listed(fresh.map(k => `“${k}”`))}.`);
    const sf = saved.fit, nf = now.fit;
    if (sf && nf) {
      if (stableJSON(sf.dropped_constant_units || []) !== stableJSON(nf.dropped_constant_units || []))
        out.push(`Neurons left out of the fit as constant: ${listed(sf.dropped_constant_units || []) || 'none'} → ${listed(nf.dropped_constant_units || []) || 'none'}.`);
      if (sf.rank !== nf.rank) out.push(`Fit rank ${sf.rank} → ${nf.rank}.`);
      if (sf.converged !== false && nf.converged === false) out.push('The fit no longer converges.');
      const newWarnings = (nf.warnings || []).filter(w => !(sf.warnings || []).includes(w));
      if (newWarnings.length) out.push(`New fit warnings: ${listed(newWarnings, 3)}.`);
      for (const [k, label] of [['explained_variance_ratio', 'variance explained'], ['component_r2', 'R²']]) {
        const x = sf[k], y = nf[k];
        if (!Array.isArray(x) || !Array.isArray(y)) continue;
        const diff = x.map((v, i) => (Math.abs(v - y[i]) > FRACTION_TOL || !Number.isFinite(y[i]) ? `component ${i + 1} ${fmtNum(100 * v, 1)}% → ${Number.isFinite(y[i]) ? fmtNum(100 * y[i], 1) : '?'}%` : null)).filter(Boolean);
        if (diff.length) out.push(`${label[0].toUpperCase()}${label.slice(1)} changed: ${listed(diff, 3)}.`);
      }
    }
    return out;
  }
  /** Does a finding match every word of a search?  Title, note, tags, status, session, unit, channel, alignment, host. */
  function findingMatches(f, text) {
    const words = String(text || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const st = f.state || {}, ev = f.evidence || {}, u = ev.unit || {};
    const hay = [f.title, f.note, ...(f.tags || []), f.status, st.session, `unit ${st.unit}`, u.peak_channel !== undefined && u.peak_channel !== null ? `ch ${u.peak_channel}` : '',
      u.area, st.align, humanize(st.align || ''), st.mode, ev.title, f.saved_on, f.saved_at].filter(Boolean).join(' \n ').toLowerCase();
    return words.every(w => hay.includes(w));
  }

  return {GUARD_S, MISSING, SEP, FIELD_LABELS, LEVEL_ORDER, fieldLabel, formatLevel, fmtNum, humanize, levelKey,
    stimulusColor, prepareBehavior, decodeSpikeTrain, decodeUnitView, spikeColumns, timeAtPos, posAtTime, behaviorView, viewTrials, yokedTrials, upperBound,
    prepareTable, rawValue, fieldLevels, filterMask, eligibility, quantileEdges, groupRows, indexEvents, eventsBetween,
    markerTimes, markerLatency, median, countIn, lowerBound, psthGrid, rowCurve, smoothingBins, curveFromBins, psth, psthFromCurves, thin, windowRates, smoothRows, sortRows, encodeState, decodeState,
    populationUnitList, populationDifference, decodeMask, andMask, andCount, popcount, fullMask, bestSubset, heatColor, project3d, hash,
    stableJSON, stateChanges, compareEvidence, findingMatches};
});
