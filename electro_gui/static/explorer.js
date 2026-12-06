/* electro_gui explorer UI.  Computations live in core.js (EGCore). */
(() => {
  'use strict';
  const C = window.EGCore;
  const St = window.EGStats || null;   // stats.js: the window-rate bars' significance tests
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const clone = v => JSON.parse(JSON.stringify(v));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const tidy = (v, d = 3) => Number(Number(v).toFixed(d));
  const f1 = v => Math.round(v * 10) / 10;
  const VERSION = '0.2';
  const MAX_NCOMP = 50;   // explorer.MAX_COMPONENTS: the components stepper's upper bound
  const TC_SHOWN = 8;     // on screen, more component time courses than this scroll in a fixed-height box
  const SPLIT_MIN = 240;  // px either side of the draggable trajectory | time-course divider

  // Spikes are fetched with this margin beyond the window: 4 sigma (<= 0.4 s) plus one bin (<= 0.2 s).
  const PAD = 0.65;
  const DASHES = ['', '6 4', '1.6 3', '9 3 2 3', '14 4', '3 3'];
  const INK = 'ink';

  // --------------------------------------------------------------- names
  const EVENT_NAMES = {
    object_outcome: 'object outcome (any)', object_touched: 'object touched (prey captured + predator touched)',
    object_avoided: 'object avoided (prey missed + predator avoided)', prey_capture: 'prey captured', prey_miss: 'prey missed',
    predator_contact: 'predator touched', predator_avoid: 'predator avoided', object_visible_onset: 'object visible',
    object_fully_visible: 'object fully visible', object_offset: 'object offset',
    joystick_move_onset: 'joystick onset', joystick_move_offset: 'joystick offset', joystick_peak: 'joystick peak',
    joystick_reversal: 'joystick reversal', agent_move_onset: 'agent move onset', agent_move_offset: 'agent move offset',
    agent_align_object: 'agent aligned with object', trial_initiation: 'trial initiation', goal_release: 'goal release',
    reward_valve_onset: 'reward valve on', reward_valve_offset: 'reward valve off', reward_command: 'reward command',
    trial_display_start: 'trial display start', trial_display_end: 'trial display end', trial_outcome: 'trial outcome',
    mworks_trial_start: 'MWorks trial start', mworks_trial_end: 'MWorks trial end', gaze_on_object_onset: 'gaze on object',
    gaze_on_object_offset: 'gaze leaves object', saccade_onset: 'saccade onset', saccade_offset: 'saccade offset',
    blink_onset: 'blink onset', blink_offset: 'blink offset', fixation_acquired: 'fixation acquired',
    start_block_contact_onset: 'start block contact', start_block_contact_offset: 'start block release',
    goal_contact_rewarded: 'goal contact (rewarded)', goal_contact_empty: 'goal contact (empty)',
    punishment_cue_onset: 'punishment cue on', sound_onset: 'sound onset', token_change: 'token change',
  };
  const eventLabel = e => EVENT_NAMES[e] || C.humanize(e);
  const PINNED_ALIGN = ['object_outcome', 'object_touched', 'object_avoided', 'prey_capture', 'predator_contact', 'prey_miss', 'predator_avoid',
    'object_visible_onset', 'trial_initiation', 'joystick_move_onset', 'goal_release', 'reward_valve_onset'];
  function eventCategory(e) {
    if (/^(sync_|state_|preset_|block_type|stimuli_changed|predator_trial_flag|mworks_trial_duration|report$|task_start)|_(hue|image)_change$/.test(e)) return 'Technical';
    if (/^(object_|prey_|predator_(contact|avoid))/.test(e)) return 'Object & outcome';
    if (/^(joystick|agent)/.test(e)) return 'Movement';
    if (/^(reward|token|cumulative|punishment|sound)/.test(e)) return 'Reward & feedback';
    if (/^(saccade|blink|eyelink|gaze|fixation)/.test(e)) return 'Eye';
    return 'Trial';
  }
  const CATEGORY_ORDER = ['Object & outcome', 'Trial', 'Movement', 'Reward & feedback', 'Eye', 'Technical'];

  const COMMON_FIELDS = ['world', 'role', 'action', 'outcome', 'intention', 'correct', 'order', 'previous_role',
    'previous_outcome', 'next_role', 'trial_error_free', 'before_first_error', 'is_first_object', 'is_last_object', 'success'];
  const QUICK_FIELDS = ['world', 'role', 'action'];
  function fieldGroup(col) {
    if (COMMON_FIELDS.includes(col.key)) return 'Common';
    if (col.relative) return 'Timing (s from event)';
    if (/^(previous|next)_/.test(col.key) || col.key === 'trial_changed_strategy') return 'History';
    if (col.key.startsWith('object.')) return 'Object details';
    if (col.key.startsWith('trial.')) return 'Trial details';
    return 'Task & trial';
  }
  const FIELD_GROUP_ORDER = ['Common', 'History', 'Task & trial', 'Timing (s from event)', 'Object details', 'Trial details'];

  // -------------------------------------------------------------- colours
  const SEM = {
    world: {PP: '#56B4E9', PM: '#999999', MM: '#E69F00'},          // imitation_utils/plot_conventions.py BLOCK_TYPE_COLORS (2026-10-01)
    intention: {PP: '#56B4E9', PM: '#999999', MM: '#E69F00', NA: '#6f6f6f'},
    role: {prey: '#2b8a3e', predator: '#e03131'},
    action: {touch: '#1c7ed6', avoid: '#f08c00'},
    outcome: {prey_capture: '#2b8a3e', prey_miss: '#8fcf9c', predator_contact: '#e03131', predator_avoid: '#f4a3a3'},
  };
  ['previous_trial_intention', 'next_trial_intention'].forEach(k => { SEM[k] = SEM.intention; });
  ['previous_role', 'next_role'].forEach(k => { SEM[k] = SEM.role; });
  ['previous_action', 'next_action'].forEach(k => { SEM[k] = SEM.action; });
  ['previous_outcome', 'next_outcome'].forEach(k => { SEM[k] = SEM.outcome; });
  const PALETTE = ['#1c7ed6', '#f08c00', '#2b8a3e', '#e03131', '#7048e8', '#0c8599', '#d6336c', '#5c940d', '#495057', '#e8590c'];
  const RAMP = ['#74c0fc', '#339af0', '#1c7ed6', '#1864ab', '#0b3d74'];
  const MISSING_COLOR = '#adb5bd';
  const MARKER_COLORS = [INK, '#0b7285', '#e8590c', '#ae3ec9', '#1971c2', '#f59f00', '#c2255c', '#2f9e44'];
  // Which occurrences a marker may take: any in the window (no match), the row's trial, or its object.
  const MARKER_MATCHES = ['window', 'trial', 'object'];
  const MARKER_MATCH_LABEL = {window: 'in window', trial: 'same trial', object: 'same object'};
  const MARKER_OCCS = ['nearest', 'first_after', 'last_before', 'all', 'first', 'last'];

  function mix(hex, other, amount) {
    const p = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
    const a = p(hex), b = p(other);
    return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * amount).toString(16).padStart(2, '0')).join('');
  }
  const isDark = () => document.documentElement.dataset.theme === 'dark';
  let figureColors;
  function figVar(name) {
    if (!figureColors) {
      const style = getComputedStyle(document.documentElement);
      figureColors = {};
      for (const key of ['--fig-ink', '--fig-muted', '--fig-grid', '--fig-axis', '--fig-window', '--fig-bg', '--accent'])
        figureColors[key] = style.getPropertyValue(key).trim();
    }
    return figureColors[name];
  }
  function paint(hex) {
    if (hex === INK) return figVar('--fig-ink');
    return isDark() ? mix(hex, '#ffffff', 0.18) : hex;
  }
  function groupColor(g, grouping, table) {
    if (!grouping.colorField) return grouping.nStyles > 1 ? figVar('--fig-ink') : paint('#3b5bdb');
    if (g.colorKey === C.MISSING) return paint(MISSING_COLOR);
    const sem = SEM[grouping.colorField];
    if (sem && sem[g.colorKey]) return paint(sem[g.colorKey]);
    const col = table.byKey.get(grouping.colorField);
    if (col && col.kind === 'num') {
      const k = Math.max(1, grouping.nColors - (grouping.hasMissingColor ? 1 : 0));
      const idx = Math.round((k === 1 ? 0.5 : g.colorIndex / (k - 1)) * (RAMP.length - 1));
      return paint(RAMP[clamp(idx, 0, RAMP.length - 1)]);
    }
    if (col && col.kind === 'cat' && col.levels.length === 2 && col.levels[0] === false) return paint(g.colorKey === 'true' ? '#1c7ed6' : '#f08c00');
    return paint(PALETTE[g.colorIndex % PALETTE.length]);
  }

  // ---------------------------------------------------------------- state
  const RASTER_MIN = 80, RASTER_MAX = 700, RASTER_FIT_MIN = 120, PSTH_MIN = 80, PSTH_MAX = 500;
  const DEFAULTS = {
    session: null, unit: null, align: 'object_outcome', policy: 'verified_stable',
    win: [-1.5, 1], cw: [-0.5, 0], bin: 0.02, sigma: 0.04, weight: 'event', err: 'sem',
    filters: [], color: 'role', style: 'action', panel: null, qbins: 3, hidden: [],
    sort: 'session', dir: 1, grouped: true, markers: [], refs: [], medians: true,
    tick: 'line', rasterH: 260, rasterFit: true, psthH: 205, ylock: null, bars: true, rowRate: true, unitQ: ['sua', 'mua'], unitArea: [], unitNoted: false, gstyle: {},
    unitStep: 'all', fitGroups: null, fitSplit: 'all', heatCompare: null, mode: 'raster', roster: [], method: 'pca', scaling: 'zscore', ncomp: 3, tdrFactors: ['world', 'action', 'joystick_direction'], tdrWin: null, worldCoding: 'linear', dims: '2', heatNorm: 'z',
    nsort: 'loading:0', axes: [0, 1, 2], heatGroup: null, cloud: false, cloudAlpha: 0.3, cloudZero: true, cloudFit: 'traj',
    bt: true, btN: 16, pin: null, yoke: false, popSplit: 0.5,
  };
  const DISPLAY_DEFAULTS = {win: [-1.5, 1], cw: [-0.5, 0], bin: 0.02, sigma: 0.04, weight: 'event', err: 'sem', tick: 'line', rasterH: 260, rasterFit: true, psthH: 205, ylock: null, bars: true, rowRate: true, popSplit: 0.5};
  let S = clone(DEFAULTS);

  const TEMPLATES = [
    {name: 'Touch: predator vs prey', hint: 'unit 893 style · touches aligned to contact, colour = role, style = world', state: {
      align: 'object_outcome', filters: [{k: 'action', v: ['touch']}], color: 'role', style: 'world', panel: null,
      win: [-2.2, 0.6], cw: [-0.5, 0], bin: 0.02, sigma: 0.05,
      markers: [{e: 'object_visible_onset', match: 'object', occ: 'nearest', label: 'object visible', c: INK}]}},
    {name: 'Prey touch: world × previous object', hint: 'unit 315 style · PP/PM prey captures, style = previous object', state: {
      align: 'prey_capture', filters: [{k: 'world', v: ['PP', 'PM']}], color: 'world', style: 'previous_role', panel: null,
      win: [-3, 1], cw: [-1, 0], bin: 0.02, sigma: 0.06,
      markers: [{e: 'object_visible_onset', match: 'object', occ: 'nearest', label: 'prey visible', c: INK}]}},
    {name: 'World × role × action', hint: 'every object outcome, one panel per world', state: {
      align: 'object_outcome', filters: [], color: 'role', style: 'action', panel: 'world', win: [-1.5, 1], cw: [-0.5, 0]}},
    {name: 'PM touches: did the trial go wrong?', hint: 'unit 893 panel B · PM touches, style = error-free trial', state: {
      align: 'object_outcome', filters: [{k: 'world', v: ['PM']}, {k: 'action', v: ['touch']}], color: 'role',
      style: 'trial_error_free', panel: null, win: [-2.2, 0.6], cw: [-0.5, 0]}},
    {name: 'Trial initiation by world', hint: 'initiation-aligned, first object visible marked', state: {
      align: 'trial_initiation', filters: [], color: 'world', style: null, panel: null, win: [-1, 3], cw: [0, 1],
      markers: [{e: 'object_visible_onset', match: 'trial', occ: 'first_after', label: 'first object visible', c: INK}]}},
    {name: 'Prey visible, sorted by touch time', hint: 'visibility-aligned prey, rows sorted by when the touch came', state: {
      align: 'object_visible_onset', filters: [{k: 'role', v: ['prey']}], color: 'world', style: 'action', panel: null,
      win: [-0.5, 2.5], cw: [0, 0.5], sort: 'marker:m1',
      markers: [{id: 'm1', e: 'object_outcome', match: 'object', occ: 'first_after', label: 'outcome', c: INK}]}},
  ];

  const D = {
    catalog: [], summary: null, units: [], tables: new Map(), rasters: new Map(), events: new Map(),
    inflight: new Map(), sessionToken: 0, layout: null, model: null, findings: [], configs: [], fatal: null,
    unitMap: new Map(), popspans: new Map(), stab: null, fits: new Map(), fitErrors: new Map(), fitPending: null,
    heatCache: new Map(), view3d: {yaw: -0.6, pitch: 0.35}, cursor: null, playTimer: 0, popLayout: null, popFit: null, popModel: null,
    probes: new Map(), probeErrors: new Map(), probePending: null, probeShown: null, popReq: null,
    behavior: null, behaviorError: null, btC: null, btLayout: null, btDrag: null,
    trains: new Map(), trainErrors: new Map(),   // unit id -> spike times (s) for the timeline's spike lane
    rv: null,   // where Open in Result Viewer goes for this session (refreshRV)
    unitNotes: null, unitNotesError: null, unitNotesRequest: 0,
  };

  function sanitize(raw) {
    const s = {...clone(DEFAULTS), ...(raw && typeof raw === 'object' ? raw : {})};
    const pair = (v, d) => (Array.isArray(v) && v.length === 2 && v.every(Number.isFinite) && v[0] < v[1] ? v : d);
    s.win = pair(s.win, DEFAULTS.win); s.win = [clamp(s.win[0], -10, -0.05), clamp(s.win[1], 0.05, 10)];
    s.cw = pair(s.cw, DEFAULTS.cw);
    s.bin = Number.isFinite(s.bin) ? clamp(s.bin, 0.005, 0.2) : DEFAULTS.bin;
    s.sigma = Number.isFinite(s.sigma) ? clamp(s.sigma, 0, 0.1) : DEFAULTS.sigma;
    for (const [k, allowed] of Object.entries({weight: ['event', 'trial'], err: ['sem', 'ci', 'none'], policy: ['verified_stable', 'all_complete'], tick: ['line', 'dot']}))
      if (!allowed.includes(s[k])) s[k] = DEFAULTS[k];
    for (const k of ['filters', 'hidden', 'markers', 'refs', 'unitQ', 'unitArea']) if (!Array.isArray(s[k])) s[k] = clone(DEFAULTS[k]);
    // A filter is a field with a list of level keys (always strings: 'true', '1') or a [min, max] range.
    const bound = v => (Number.isFinite(v) ? v : null);
    s.filters = s.filters.map(f => !f || typeof f.k !== 'string' ? null
      : Array.isArray(f.v) ? {k: f.k, v: f.v.map(C.levelKey)}
      : Array.isArray(f.r) && f.r.length === 2 ? {k: f.k, r: [bound(f.r[0]), bound(f.r[1])]} : null).filter(Boolean);
    // A marker without a match takes every occurrence in the window; matched ones default to the nearest.
    s.markers = s.markers.filter(m => m && typeof m.e === 'string').map((m, i) => {
      const match = MARKER_MATCHES.includes(m.match) ? m.match : 'window';
      return {id: m.id || `m${i + 1}`, c: INK, ...m, match, occ: MARKER_OCCS.includes(m.occ) ? m.occ : match === 'window' ? 'all' : 'nearest'};
    });
    s.refs = s.refs.filter(Number.isFinite);
    s.rasterH = Number.isFinite(s.rasterH) ? clamp(s.rasterH, RASTER_MIN, RASTER_MAX) : DEFAULTS.rasterH;
    s.rasterFit = s.rasterFit !== false;
    s.psthH = Number.isFinite(s.psthH) ? clamp(Math.round(s.psthH), PSTH_MIN, PSTH_MAX) : DEFAULTS.psthH;
    s.qbins = [2, 3, 4, 5].includes(Number(s.qbins)) ? Number(s.qbins) : 3;
    s.dir = s.dir === -1 ? -1 : 1;
    if (!s.gstyle || typeof s.gstyle !== 'object' || Array.isArray(s.gstyle)) s.gstyle = {};
    for (const [k, allowed] of Object.entries({mode: ['raster', 'population'], method: ['pca', 'ica', 'fa', 'tdr'], scaling: ['zscore', 'center'], dims: ['2', '3'], heatNorm: ['z', 'peak'], cloudFit: ['traj', 'cloud'], unitStep: ['all', 'roster'], fitSplit: ['all', 'odd', 'even']}))
      if (!allowed.includes(String(s[k]))) s[k] = DEFAULTS[k]; else s[k] = String(s[k]);
    s.fitGroups = s.fitGroups === null ? null : Array.isArray(s.fitGroups) ? [...new Set(s.fitGroups.filter(k => typeof k === 'string'))] : null;
    s.heatCompare = typeof s.heatCompare === 'string' ? s.heatCompare : null;
    s.roster = Array.isArray(s.roster) ? [...new Set(s.roster.filter(Number.isInteger))].sort((a, b) => a - b) : [];
    s.ncomp = Number.isInteger(s.ncomp) ? clamp(s.ncomp, 2, MAX_NCOMP) : DEFAULTS.ncomp;
    s.tdrFactors = Array.isArray(s.tdrFactors) ? [...new Set(s.tdrFactors.filter(k => typeof k === 'string'))].slice(0, 10) : clone(DEFAULTS.tdrFactors);
    s.worldCoding = s.worldCoding === 'steps' ? 'steps' : 'linear';
    s.tdrWin = Array.isArray(s.tdrWin) && s.tdrWin.length === 2 && s.tdrWin.every(Number.isFinite) && s.tdrWin[0] < s.tdrWin[1] ? s.tdrWin : null;
    s.popSplit = Number.isFinite(s.popSplit) ? clamp(s.popSplit, 0.15, 0.85) : DEFAULTS.popSplit;
    s.axes = Array.isArray(s.axes) && s.axes.length === 3 && s.axes.every(Number.isInteger) ? s.axes : clone(DEFAULTS.axes);
    if (typeof s.nsort !== 'string') s.nsort = DEFAULTS.nsort;
    s.cloud = s.cloud === true; s.cloudZero = s.cloudZero !== false;
    s.cloudAlpha = Number.isFinite(s.cloudAlpha) ? clamp(s.cloudAlpha, 0.05, 1) : DEFAULTS.cloudAlpha;
    s.bt = s.bt !== false;
    s.rowRate = s.rowRate !== false;
    s.yoke = s.yoke === true;
    s.unitNoted = s.unitNoted === true;
    s.btN = Number.isInteger(s.btN) ? clamp(s.btN, 3, 5000) : DEFAULTS.btN;
    const p = s.pin;
    s.pin = p && typeof p === 'object' && Number.isInteger(p.trial)
      ? {trial: p.trial, uid: typeof p.uid === 'string' ? p.uid : null, row: Number.isInteger(p.row) ? p.row : null, t: Number.isFinite(p.t) ? p.t : null}
      : null;
    return s;
  }
  function clampCw() {
    const [pre, post] = S.win;
    let [a, b] = S.cw;
    a = clamp(a, pre, post); b = clamp(b, pre, post);
    if (b - a < 0.01) { a = clamp(Math.min(a, post - 0.05), pre, post); b = clamp(a + 0.05, pre, post); }
    S.cw = [tidy(a), tidy(b)];
  }
  let saveTimer = 0;
  function saveState() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try { history.replaceState(null, '', `${location.pathname}#s=${C.encodeState(S)}`); } catch (e) { /* hash too long */ }
      try { localStorage.setItem('eg-state', JSON.stringify(S)); } catch (e) { /* private mode */ }
    }, 250);
  }
  function loadState() {
    let parsed = null;
    const m = location.hash.match(/[#&]s=([^&]+)/);
    if (m) { try { parsed = C.decodeState(m[1]); } catch (e) { toast('Could not read the view in this link; using defaults.', true); } }
    if (!parsed) { try { parsed = JSON.parse(localStorage.getItem('eg-state') || 'null'); } catch (e) { parsed = null; } }
    S = sanitize(parsed);
  }

  // ------------------------------------------------------------- network
  let busyCount = 0;
  function busy(delta) { busyCount = Math.max(0, busyCount + delta); $('busy').hidden = busyCount === 0; }
  async function getJSON(path, options, background = false) {
    if (!background) busy(1);
    try {
      const response = await fetch(path, options);
      const body = await response.json().catch(() => ({error: `HTTP ${response.status}`}));
      if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
      return body;
    } finally { if (!background) busy(-1); }
  }
  const query = obj => Object.entries(obj).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  function once(key, factory) {
    key = D.sessionToken + '|' + key;
    if (!D.inflight.has(key)) D.inflight.set(key, factory().finally(() => D.inflight.delete(key)));
    return D.inflight.get(key);
  }
  const rasterKey = () => `${S.unit}|${S.align}|${S.policy}`;
  function fetchWindow() {
    return [clamp(Math.floor((S.win[0] - PAD) * 2) / 2 - 0.5, -11, 0), clamp(Math.ceil((S.win[1] + PAD) * 2) / 2 + 0.5, 0, 11)];
  }
  function rasterCovers(r) { return r && r.lo <= S.win[0] - PAD + 1e-9 && r.hi >= S.win[1] + PAD - 1e-9; }

  function cachePut(cache, key, value, limit) {
    cache.delete(key); cache.set(key, value);
    if (cache.size > limit) cache.delete(cache.keys().next().value);
  }
  function cacheGet(cache, key) {
    const hit = cache.get(key);
    if (hit) { cache.delete(key); cache.set(key, hit); }
    return hit;
  }

  // Foreground and speculative reads share one request per exact unit/window. A cancelled
  // response is discarded even on browsers without AbortController or after JSON parsing starts.
  const assetReads = new Map();
  let prediction = null;
  function cancelRead(map, key) {
    const read = map.get(key);
    if (read) { map.delete(key); read.controller?.abort(); }
  }
  function unitAsset(kind, unit) {
    const sid = S.session, align = S.align, policy = S.policy, [lo, hi] = fetchWindow();
    const raster = kind === 'raster', cacheKey = raster ? `${unit}|${align}|${policy}` : unit;
    const rows = D.summary?.alignments?.find(a => a.key === align)?.n || 0;
    const withTrain = raster && typeof C.decodeUnitView === 'function' &&
      ((S.bt && !D.trains.has(unit)) || (D.summary?.duration_s > 0 && rows * (hi - lo) >= D.summary.duration_s / 2));
    const queryArgs = raster
      ? {session: sid, alignment: align, unit, policy, lo, hi, ...(withTrain ? {format: 'train'} : {})}
      : {session: sid, unit};
    const path = `/api/explorer/${kind}?${query(queryArgs)}`;
    return {path, unit, raster, withTrain, token: D.sessionToken,
      cached: () => raster ? rasterCovers(cacheGet(D.rasters, cacheKey)) : !!cacheGet(D.trains, unit)};
  }
  function readAsset(asset, background = false) {
    if (asset.cached()) return Promise.resolve();
    const {path, unit, raster, withTrain, token} = asset;
    const pending = assetReads.get(path);
    if (pending) { if (!background) pending.background = false; return pending.promise; }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const read = {controller, background};
    assetReads.set(path, read);
    const fetchOne = async () => {
      if (!background) busy(1);
      try {
        const response = await fetch(path, {signal: controller?.signal, priority: background ? 'low' : 'auto'});
        if (!response.ok) {
          const body = await response.json().catch(() => ({error: `HTTP ${response.status}`}));
          throw new Error(body.error || `HTTP ${response.status}`);
        }
        if (withTrain && response.headers?.get('content-type')?.startsWith('application/octet-stream')) {
          const buffer = await response.arrayBuffer();
          if (token !== D.sessionToken || assetReads.get(path) !== read) return;
          const {raster: raw, train} = C.decodeUnitView(buffer);
          D.trainErrors.delete(unit);
          cachePut(D.trains, unit, train, 32);
          if (unit === S.unit && raw.alignment === S.align && raw.policy === S.policy &&
              !rasterCovers({lo: raw.window[0], hi: raw.window[1]})) return;
          rememberRaster(raw);
          return;
        }
        const raw = await response.json();
        if (token !== D.sessionToken || assetReads.get(path) !== read) return;
        if (raster) {
          if (unit === S.unit && raw.alignment === S.align && raw.policy === S.policy &&
              !rasterCovers({lo: raw.window[0], hi: raw.window[1]})) return;
          rememberRaster(raw);
        } else {
          D.trainErrors.delete(unit);
          cachePut(D.trains, unit, C.decodeSpikeTrain(raw), 32);
        }
      } finally { if (!background) busy(-1); }
    };
    read.promise = fetchOne().catch(error => {
      if (assetReads.get(path) === read && token === D.sessionToken) throw error;
    }).finally(() => { if (assetReads.get(path) === read) assetReads.delete(path); });
    return read.promise;
  }
  function resetPrediction() {
    prediction = null;
    for (const path of assetReads.keys()) cancelRead(assetReads, path);
  }
  function prefetchUnits() {
    const key = JSON.stringify([D.sessionToken, S.unit, S.align, S.policy, fetchWindow(), S.bt, S.unitStep,
      S.unitQ, S.unitArea, S.unitNoted, S.unitStep === 'roster' && S.roster]);
    if (prediction?.key === key && prediction.notes === D.unitNotes && prediction.order === D.navOrder) return;
    if (prediction && prediction.key !== key) {
      for (const [path, read] of assetReads) if (read.background) cancelRead(assetReads, path);
    }
    const plan = prediction = {key, notes: D.unitNotes, order: D.navOrder};
    const run = async () => {
      if (prediction !== plan || S.mode !== 'raster') return;
      const list = unitList(), pos = list.findIndex(u => u.id === S.unit);
      if (pos < 0) return;
      const targets = new Set([1, -1, 2].map(d => list[(pos + d + list.length) % list.length].id));
      targets.delete(S.unit);
      for (const unit of targets) {
        if (prediction !== plan || S.mode !== 'raster') return;
        try { await readAsset(unitAsset('raster', unit), true); } catch { /* foreground retries on demand */ }
        if (prediction !== plan || S.mode !== 'raster') return;
        if (S.bt && !D.trains.has(unit)) {
          try { await readAsset(unitAsset('spiketrain', unit), true); } catch { /* foreground retries on demand */ }
        }
      }
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, {timeout: 400});
    else setTimeout(run, 60);
  }

  function rememberRaster(raw) {
    const [lo, hi] = raw.window;
    if (!raw.spikesT) raw.spikesT = raw.spikes.map(a => Float64Array.from(a));
    delete raw.spikes;
    cachePut(D.rasters, `${raw.unit.id}|${raw.alignment}|${raw.policy}`, {lo, hi, data: raw}, 48);
  }

  async function ensureData(opening = false) {
    if (!D.summary || S.unit === null) return;
    if (S.mode !== 'population' && populationReads.size) cancelPopulationReads();
    const sid = D.summary.session_id, token = D.sessionToken;
    const jobs = [], timeline = [];
    const align = S.align;
    if (!D.tables.has(align)) {
      jobs.push(once(`t|${align}`, async () => {
        const raw = await getJSON(`/api/explorer/table?${query({session: sid, alignment: align})}`);
        if (token === D.sessionToken) D.tables.set(align, C.prepareTable(raw));
      }));
    }
    const rasterRead = unitAsset('raster', S.unit), trainRead = unitAsset('spiketrain', S.unit);
    prediction = null;
    for (const path of assetReads.keys())
      if (S.mode !== 'raster' || (path !== rasterRead.path && (!S.bt || path !== trainRead.path))) cancelRead(assetReads, path);
    let rasterPromise = null;
    if (S.mode === 'population') {
      if (!D.stab) {
        jobs.push(once('stab', async () => {
          const raw = await getJSON(`/api/explorer/stability?${query({session: sid})}`);
          if (token === D.sessionToken) D.stab = decodeStability(raw);
        }));
      }
      const pkey = popSpansKey();
      if (S.roster.length && !D.popspans.has(pkey)) {
        const units = S.roster.join(','), policy = S.policy;
        jobs.push(once(`p|${pkey}`, async () => {
          const raw = await getJSON(`/api/explorer/popspans?${query({session: sid, alignment: align, units, policy})}`);
          if (token !== D.sessionToken) return;
          D.popspans.set(pkey, raw);
          if (D.popspans.size > 8) D.popspans.delete(D.popspans.keys().next().value);
        }));
      }
    } else if (!rasterRead.cached()) {
      rasterPromise = readAsset(rasterRead);
      jobs.push(rasterPromise);
    }
    if (S.mode === 'raster' && S.bt && !D.behavior && !D.behaviorError) {
      timeline.push(once('behavior', async () => {
        try {
          const raw = await getJSON(`/api/explorer/behavior?${query({session: sid})}`);
          if (token === D.sessionToken) D.behavior = C.prepareBehavior(raw);
        } catch (e) {
          if (token === D.sessionToken) { D.behaviorError = e.message; renderBehavior(); }
          throw e;
        }
      }));
    }
    if (S.mode === 'raster' && S.bt && !trainRead.cached() && !D.trainErrors.has(S.unit)) {
      const unit = S.unit;
      timeline.push((async () => {
        if (rasterPromise && rasterRead.withTrain) {
          await rasterPromise.catch(() => {});
          if (token !== D.sessionToken || D.trains.has(unit)) return;
        }
        await readAsset(trainRead);
      })().catch(e => {
        if (token === D.sessionToken && S.unit === unit) D.trainErrors.set(unit, e.message);
      }));
    }
    for (const m of S.markers) for (const e of [m.e, m.end]) {
      if (!e || D.events.has(e)) continue;
      jobs.push(once(`e|${e}`, async () => {
        const raw = await getJSON(`/api/explorer/events?${query({session: sid, event: e})}`);
        if (token === D.sessionToken) D.events.set(e, C.indexEvents(raw));
      }));
    }
    async function ready(requests, timelineOnly = false) {
      // changed() already synchronized controls and scheduled a render for cache hits.
      if (!requests.length && (timelineOnly || !opening)) return;
      const results = await Promise.allSettled(requests);
      if (token !== D.sessionToken) return;
      const failed = results.find(r => r.status === 'rejected');
      if (failed) toast(failed.reason.message, true);
      if (timelineOnly && !yokeWanted()) {
        renderBehavior();
        fitRaster();
      } else {
        renderStructure();
        if (opening && !timelineOnly) renderNow();
        else schedule();
      }
    }
    await Promise.all([ready(jobs), ready(timeline, true)]);
  }

  async function selectSession(sid) {
    resetPrediction(); cancelPopulationReads();
    const token = ++D.sessionToken;
    if (S.session !== sid) S.pin = null;   // trial IDs belong to one session
    S.session = sid;
    refreshRV();
    D.selection = null; D.curves = null; D.unitViews = new Map(); D.rasterScreen = null; D.behaviorOverview = null;
    D.summary = null; D.tables.clear(); D.rasters.clear(); D.events.clear(); D.model = null;
    D.unitNotes = null; D.unitNotesError = null; ++D.unitNotesRequest;
    D.popspans.clear(); D.stab = null; D.fits.clear(); D.fitErrors.clear(); D.heatCache.clear(); D.popFit = null; D.popLayout = null; D.popModelKey = null; D.navOrder = null; stopPlay();
    D.probes.clear(); D.probeErrors.clear(); D.probeShown = null;
    D.behavior = null; D.behaviorError = null; D.btC = null; D.btLayout = null; D.trains.clear(); D.trainErrors.clear();
    $('sessionSelect').value = sid;
    const opening = `Opening ${shortSession(sid)}`, started = Date.now();
    showLoading(opening, '');
    const clock = setInterval(() => {
      if (token === D.sessionToken && !D.summary)
        showLoading(opening, `${Math.floor((Date.now() - started) / 1000)} s`, 'Loading and verifying the assembled session');
    }, 1000);
    try {
      const [lo, hi] = fetchWindow();
      const view = S.mode === 'raster' && (S.unit !== null || (!S.unitNoted && S.unitStep === 'all' &&
        !S.unitArea.length && S.unitQ.join(',') === 'sua,mua'));
      const args = {session: sid, alignment: S.align, policy: S.policy, lo, hi};
      if (S.unit !== null) args.unit = S.unit;
      let result;
      if (view) {
        try { result = await getJSON(`/api/explorer/open?${query(args)}`, {credentials: 'same-origin'}); }
        catch (e) {
          // The picker must still open when a particular raster is unavailable.
          if (token !== D.sessionToken) return;
        }
      }
      const summary = result ? result.summary : await getJSON(`/api/explorer/session?${query({session: sid})}`);
      if (token !== D.sessionToken) return;
      if (result) {
        D.tables.set(result.table.alignment, C.prepareTable(result.table));
        rememberRaster(result.raster);
      }
      D.summary = summary;
      D.units = summary.units.map(u => ({...u, rate: u.n_spikes / Math.max(1, summary.duration_s)}));
      D.unitMap = new Map(D.units.map(u => [u.id, u]));
      fitStateToSession(summary);
      if (S.unitNoted) refreshUnitNotes();
      D.fatal = null;
      for (const n of summary.notices || []) toast(n);
      saveState();
      await ensureData(true);
      // Match the live Result Viewer notebook after drawing the plots.
      if (!S.unitNoted) requestAnimationFrame(() => {
        if (token === D.sessionToken) refreshUnitNotes();
      });
    } catch (e) {
      if (token !== D.sessionToken) return;
      D.fatal = e.message;
      showEmpty('Could not open this session', esc(e.message));
    } finally { clearInterval(clock); }
  }

  // Make S drawable with this session: a neuron, unit, alignment or marker event it does not have is dropped or
  // replaced.  Fine for a link; a reopened finding reports every one of these (see openFinding).
  function fitStateToSession(summary) {
    S.roster = S.roster.filter(id => D.unitMap.has(id));
    if (!D.units.some(u => u.id === S.unit)) S.unit = (unitList()[0] || D.units[0]).id;
    if (!summary.alignments.some(a => a.key === S.align)) S.align = 'object_outcome';
    // A saved marker on an event this session no longer offers (e.g. the hidden object_spawn) would 404.
    S.markers = S.markers.filter(m => [m.e, m.end].every(e => !e || e === 'object_outcome' || summary.events.includes(e)));
  }

  // --------------------------------------------------------------- model
  function activeFilters(T) { return S.filters.filter(f => T.byKey.has(f.k)); }
  function validField(T, key) { return key && T.byKey.has(key) ? key : null; }

  function buildModel() {
    const T = D.tables.get(S.align);
    const R = cacheGet(D.rasters, rasterKey());
    if (!T || !rasterCovers(R) || R.data.n !== T.n) return null;
    const raster = R.data;
    if (yokeWanted() && !D.behavior && !D.behaviorError) return null;   // the yoked trials come from the timeline
    const yoke = yokeRange();
    const [pre, post] = S.win;
    clampCw();
    const markerSources = S.markers.flatMap(m => [D.events.get(m.e), D.events.get(m.end)]);
    const key = JSON.stringify([pre, post, S.filters, S.color, S.style, S.panel, S.qbins, S.markers,
      S.sort, S.dir, S.sort === 'count' && S.cw, S.hidden, S.gstyle, isDark(), yoke?.key]);
    let M = D.selection;
    if (M && M.raster !== raster) {
      // Keep the displayed summaries when stepping away. Large raw bin matrices
      // and per-row curves belong only to the actively explored unit.
      const views = D.unitViews || (D.unitViews = new Map());
      const cache = D.curves, summary = cache?.selection === M && cache.summaries.get(cache.displayed);
      if (summary && summary.grid.n * (1 + 2 * M.visible.length) <= 5e5) {
        cachePut(views, M.raster, {model: M, key: cache.displayed, summary}, 3);
      }
      const previous = views.get(raster);
      views.delete(raster);
      M = D.selection = previous?.model || null;
      D.curves = previous ? {raster, selection: M, summaries: new Map([[previous.key, previous.summary]])} : null;
    }
    if (!M || M.T !== T || M.raster !== raster || M.key !== key || markerSources.some((v, i) => v !== M.sources[i])) {
      M = D.selection = rasterSelection(T, raster, pre, post, yoke);
      M.key = key; M.sources = markerSources;
    }
    const {visible, spikes} = M;
    const curveKey = `${pre}|${post}|${S.bin}|${S.sigma}`;
    const summaryKey = curveKey + '|' + S.weight;
    // One owner for all spike-derived curves and summaries. Dropping the curve cache
    // forces a real cold PSTH computation, even when the selection and canvas survive.
    if (D.curves?.raster !== raster) D.curves = {raster};
    const cache = D.curves;
    if (cache.selection !== M) { cache.selection = M; cache.summaries = new Map(); }
    let summary = cache.summaries.get(summaryKey);
    if (!summary) {
      const grid = C.psthGrid(pre, post, S.bin, S.sigma);
      if (cache.key !== curveKey) { cache.key = curveKey; cache.rows = []; }
      const curves = cache.rows;
      const binKey = `${pre}|${post}|${S.bin}`;
      const sameBinning = cache.binKey === binKey;
      if (!sameBinning) { cache.binKey = binKey; cache.bins = []; }
      const raw = cache.bins;
      const cacheBins = sameBinning && (grid.n + 2 * Math.ceil(0.4 / grid.bin)) * spikes.length <= 4e6;
      // On a new window, bin just its actual smoothing support. A subsequent
      // sigma change at the same bin size prepares counts for all smoothing radii.
      const curveOf = i => {
        if (curves[i]) return curves[i];
        const counts = cacheBins && (raw[i] || (raw[i] = C.smoothingBins(spikes[i], grid)));
        return (curves[i] = C.curveFromBins(spikes[i], grid, counts));
      };
      summary = {grid, groups: visible.map(g => C.psthFromCurves(g.rows, curveOf, T.trial, grid.n, S.weight))};
      cache.summaries.set(summaryKey, summary);
      // Store compact group summaries for recent slider settings. Bound even very fine grids.
      const limit = Math.min(16, Math.max(1, Math.floor(2e6 / (grid.n * (1 + 2 * visible.length)))));
      while (cache.summaries.size > limit) cache.summaries.delete(cache.summaries.keys().next().value);
    }
    cache.displayed = summaryKey;
    const grid = M.grid = summary.grid;
    visible.forEach((g, i) => { g.psth = summary.groups[i]; });
    const cw = S.cw, rateKey = `${cw}|${S.weight}`;
    if (M.rateKey !== rateKey) {
      M.cw = cw.slice(); M.rateKey = rateKey;
      const counts = new Int32Array(T.n).fill(-1);
      M.ctx.count = i => counts[i] >= 0 ? counts[i] : (counts[i] = C.countIn(spikes[i], cw[0], cw[1]));
      for (const g of visible) g.rate = C.windowRates(g.rows, i => spikes[i], T.trial, cw[0], cw[1], S.weight, M.ctx.count);
    }
    const errMul = S.err === 'ci' ? 1.96 : S.err === 'sem' ? 1 : 0;
    let ymax = 0;
    for (const g of visible) for (let j = 0; j < grid.n; j++) {
      const v = g.psth.mean[j] + errMul * (g.psth.sem[j] || 0);
      if (Number.isFinite(v)) ymax = Math.max(ymax, v);
    }
    ymax = S.ylock || niceMax(Math.max(1, ymax * 1.06));
    M.ymax = ymax; M.errMul = errMul;
    return M;
  }

  function rasterSelection(T, raster, pre, post, yoke) {
    const elig = C.eligibility(raster, pre, post);
    const fmask = C.filterMask(T, activeFilters(T));
    const rows = [], excl = {1: 0, 2: 0, 3: 0};
    let filtered = 0, yoked = 0;
    for (let i = 0; i < T.n; i++) {
      if (!fmask[i]) { filtered++; continue; }
      if (yoke && !yoke.ids.has(T.trial[i])) { yoked++; continue; }
      if (elig[i]) excl[elig[i]]++; else rows.push(i);
    }
    const spec = {color: validField(T, S.color), style: validField(T, S.style), panel: validField(T, S.panel), qbins: S.qbins};
    const grouping = C.groupRows(T, rows, spec);
    grouping.hasMissingColor = grouping.groups.some(g => g.colorKey === C.MISSING);
    const hidden = new Set(S.hidden);
    const spikes = raster.spikesT;
    const markerData = {};
    for (const m of S.markers) {
      if (m.off) continue;
      const start = D.events.get(m.e), end = m.end ? D.events.get(m.end) : null;
      if (!start || (m.end && !end)) continue;
      markerData[m.id] = C.markerTimes(T, rows, start, m, end, [pre, post]);
    }
    const ctx = {markers: markerData, count: i => C.countIn(spikes[i], S.cw[0], S.cw[1])};
    for (const g of grouping.groups) {
      g.hidden = hidden.has(g.key);
      const own = S.gstyle[g.key] || {};
      g.color = own.c ? paint(own.c) : groupColor(g, grouping, T);
      g.dash = Number.isInteger(own.d) ? DASHES[own.d % DASHES.length] : DASHES[g.styleIndex % DASHES.length];
      g.sorted = C.sortRows(T, g.rows, S.sort, S.dir, ctx);
    }
    const visible = grouping.groups.filter(g => !g.hidden);
    const trials = new Set();
    for (const g of visible) for (const i of g.rows) trials.add(T.trial[i]);
    return {T, raster, rows, grouping, visible, excl, filtered, markerData, ctx, pre, post, spikes, elig, fmask,
      unit: D.unitMap.get(S.unit) || raster.unit, yoke, yoked, yokeKey: yoke ? yoke.key : null,
      trialCount: trials.size, medians: new Map()};
  }
  function niceMax(v) {
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
    return 10 * p;
  }
  function niceTicks(lo, hi, target) {
    const span = hi - lo, raw = span / Math.max(1, target);
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map(m => m * p).find(s => s >= raw) || 10 * p;
    const out = [];
    for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) out.push(tidy(v, 6));
    return out;
  }

  // -------------------------------------------------------------- figure
  function unitName(u) {
    if (!u) return 'unit —';
    return `unit ${u.id}${u.peak_channel !== null && u.peak_channel !== undefined ? ` · ch ${u.peak_channel}` : ''}`;
  }
  const shortSession = id => { const m = /^sub-([^_]+)_ses-(\d{4})_(\d{2})_(\d{2})(.*)$/.exec(id); return m ? `${m[1]} · ${m[2]}-${m[3]}-${m[4]}${m[5]}` : id; };
  const policyText = () => (S.policy === 'verified_stable' ? 'stable trials' : 'all complete trials');

  // A group's summary owns its screen paths. Revisiting a slider value can reuse
  // the geometry, while a resized plot or a different error scale replaces it.
  const psthPaths = new WeakMap();
  function groupPaths(g, times, X, Y, key, errMul) {
    const prior = psthPaths.get(g.psth);
    if (prior?.key === key) return prior;
    let mean = '', band = '';
    for (let j = 0; j < times.length; j++) {
      const to = (j ? 'L' : 'M') + f1(X(times[j])) + ' ';
      mean += to + f1(Y(g.psth.mean[j]));
      if (errMul && g.psth.n >= 2) band += to + f1(Y(g.psth.mean[j] + errMul * g.psth.sem[j]));
    }
    if (band) {
      for (let j = times.length - 1; j >= 0; j--) band += 'L' + f1(X(times[j])) + ' ' + f1(Y(Math.max(0, g.psth.mean[j] - errMul * g.psth.sem[j])));
      band += 'Z';
    }
    const paths = {key, mean, band};
    psthPaths.set(g.psth, paths);
    return paths;
  }

  // Dense line rasters snap each displayed tick to the nearest physical pixel.
  // Hover coordinates, the PSTH and vector exports retain the original spike times.
  const rasterBitmaps = new WeakMap();
  const littleEndian = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1;
  function tickBitmap(canvas, ctx, groups, x0, rTop, ratio) {
    if (!littleEndian || !ctx.createImageData || !ctx.putImageData || canvas.width * canvas.height > 4e6) return null;
    if (groups.some(g => !/^#[\da-f]{6}$/i.test(g.color))) return null;
    let buffer = rasterBitmaps.get(canvas);
    if (!buffer || buffer.img.width !== canvas.width || buffer.img.height !== canvas.height) {
      const img = ctx.createImageData(canvas.width, canvas.height);
      buffer = {img, pixels: new Uint32Array(img.data.buffer, img.data.byteOffset, img.width * img.height)};
      rasterBitmaps.set(canvas, buffer);
    } else buffer.pixels.fill(0);
    const {img, pixels} = buffer;
    const colors = new Map(groups.map(g => {
      const v = parseInt(g.color.slice(1), 16);
      return [g, 0xff000000 | (v >> 16) | (v & 0xff00) | ((v & 255) << 16)];
    }));
    const stride = canvas.width;
    return {
      row(g, top, height, width) {
        const rgb = colors.get(g), w = Math.max(1, Math.round(width * ratio)), h = Math.max(1, Math.round(height * ratio));
        const row = Math.round((top + height / 2 - rTop + 6) * ratio - h / 2) * stride;
        const shift = (2 - x0) * ratio - w / 2;
        if (w === 2 && h === 2) return x => {
          const p = row + Math.round(x * ratio + shift);
          pixels[p] = pixels[p + 1] = pixels[p + stride] = pixels[p + stride + 1] = rgb;
        };
        if (w === 1 && h === 1) return x => { pixels[row + Math.round(x * ratio + shift)] = rgb; };
        return x => {
          let start = row + Math.round(x * ratio + shift);
          for (let j = 0; j < h; j++, start += stride) for (let i = 0; i < w; i++) pixels[start + i] = rgb;
        };
      },
      paint() { ctx.putImageData(img, 0, 0); },
    };
  }

  /**
   * Build the figure SVG. Returns {svg, layout}. opts.export adds a title and legend
   * and inlines everything so the file stands alone.
   */
  function figureSVG(M, width, opts = {}) {
    const ink = figVar('--fig-ink'), muted = figVar('--fig-muted'), gridC = figVar('--fig-grid'),
      axisC = figVar('--fig-axis'), windowC = figVar('--fig-window'), bg = figVar('--fig-bg');
    const narrow = width < 560;
    const font = '-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif';
    const panels = M.grouping.panels.filter(p => M.visible.some(g => g.panel === p.key));
    if (!panels.length) panels.push({key: '', label: ''});
    const nP = panels.length;
    const cols = nP > 1 ? Math.max(1, Math.min(nP, Math.floor((width + 26) / 236))) : 1;
    const nRowsP = Math.ceil(nP / cols);
    const showN = S.grouped;
    const ml = narrow ? 42 : 52, mr = showN ? (narrow ? 30 : 38) : 10;
    const gapX = 26, gapY = 26;
    const rasterH = rasterHeight(narrow);
    const psthH = psthHeight(narrow);
    const titleH = nP > 1 ? 22 : 4;
    const markerLabelH = S.medians && Object.keys(M.markerData).length ? 14 : 0;
    const xAxisH = 40;
    const panelW = (width - (cols - 1) * gapX) / cols;
    const plotW = Math.max(60, panelW - ml - mr);
    let header = '', top = 0;
    if (opts.export) {
      const legendLines = exportLegend(M, width, font, ink, muted);
      header = `<text x="0" y="16" font-size="14" font-weight="600" fill="${ink}">${esc(opts.title)}</text>` +
        `<text x="0" y="34" font-size="11.5" fill="${muted}">${esc(opts.subtitle)}</text>` +
        `<g transform="translate(0,46)">${legendLines.svg}</g>`;
      top = 52 + legendLines.height;
    }
    const panelH = titleH + rasterH + 10 + markerLabelH + psthH + xAxisH;
    const height = top + nRowsP * panelH + (nRowsP - 1) * gapY;
    const [pre, post] = [M.pre, M.post];
    const out = [];
    const layout = {panels: [], canvases: [], pre, post, ymax: M.ymax, width, height};
    const f = v => f1(v);
    panels.forEach((p, pi) => {
      const cx = (pi % cols) * (panelW + gapX), cy = top + Math.floor(pi / cols) * (panelH + gapY);
      const x0 = cx + ml, x1 = x0 + plotW;
      const X = t => x0 + (t - pre) / (post - pre) * plotW;
      const rTop = cy + titleH, rBot = rTop + rasterH;
      const pTop = rBot + 10 + markerLabelH, pBot = pTop + psthH;
      const Y = v => pBot - clamp(v / M.ymax, 0, 1.02) * psthH;
      const gs = M.visible.filter(g => g.panel === p.key);
      const L = {key: p.key, x0, x1, plotW, rTop, rBot, pTop, pBot, blocks: [], groups: gs};
      layout.panels.push(L);
      if (nP > 1) out.push(`<text x="${f(x0)}" y="${f(cy + 14)}" font-size="12.5" font-weight="600" fill="${ink}">${esc(p.label)}</text>`);

      const cw0 = X(clamp(M.cw[0], pre, post)), cw1 = X(clamp(M.cw[1], pre, post));
      const markers = S.markers.filter(m => !m.off && M.markerData[m.id]);
      const zeroX = X(0);
      if (opts.reuseLayout) {
        L.blocks = opts.reuseLayout.panels[pi].blocks;
        L.thinned = opts.reuseLayout.panels[pi].thinned;
      } else {
        // ---- raster
        out.push(`<rect ${opts.export ? '' : `id="rasterWindow${pi}" `}x="${f(cw0)}" y="${f(rTop)}" width="${f(cw1 - cw0)}" height="${rasterH}" fill="${windowC}" opacity="${isDark() ? 0.55 : 0.5}"/>`);
        let blocks;
        if (S.grouped) blocks = gs.map(g => ({g, rows: g.sorted}));
        else {
          const all = C.sortRows(M.T, gs.flatMap(g => g.rows), S.sort, S.dir, M.ctx);
          const owner = new Map(); gs.forEach(g => g.rows.forEach(i => owner.set(i, g)));
          blocks = [{g: null, rows: all, owner}];
        }
        blocks.forEach(b => { b.full = b.rows; });
        const total = blocks.reduce((a, b) => a + b.rows.length, 0);
        const cap = Math.max(300, Math.round(rasterH * 4));
        if (total > cap) {
          blocks.forEach(b => { b.all = b.rows.length; b.rows = C.thin(b.rows, Math.max(1, Math.round(b.rows.length * cap / total))); });
          L.thinned = {shown: blocks.reduce((a, b) => a + b.rows.length, 0), total};
        }
        const nRows = blocks.reduce((a, b) => a + b.rows.length, 0);
        const gap = S.grouped ? 3 : 0;
        const rowH = (rasterH - gap * Math.max(0, blocks.length - 1)) / Math.max(1, nRows);
        let y = rTop;
        const tickH = Math.min(9, Math.max(1, rowH * 0.8));
        const bandPaths = new Map(), tickPaths = new Map(), dotPaths = new Map();
        const surfaces = D.rasterSurfaces || (D.rasterSurfaces = []);
        let canvas = null;
        if (opts.screen && document.createElement) {
          canvas = surfaces[pi] || document.createElement('canvas');
          if (pi < 4) surfaces[pi] = canvas;
        }
        const ctx = canvas?.getContext?.('2d');
        let bitmap;
        if (ctx) {
          const w = Math.ceil(plotW) + 4, h = rasterH + 12, dpr = window.devicePixelRatio || 1;
          const W = Math.ceil(w * dpr), H = Math.ceil(h * dpr);
          if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
          canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
          if (nRows >= 160 && S.tick === 'line') bitmap = tickBitmap(canvas, ctx, gs, x0, rTop, dpr);
          if (!bitmap) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, W, H); }
          ctx.setTransform(dpr, 0, 0, dpr, (2 - x0) * dpr, (6 - rTop) * dpr);
          layout.canvases.push({id: 'rasterPixels' + pi, canvas, w, h});
        }
        for (const b of blocks) {
          const blockTop = y;
          b.rows.forEach((i, k) => {
            const yc = y + (k + 0.5) * rowH;
            const g = b.g || b.owner.get(i);
            const spikes = M.spikes[i];
            let d = tickPaths.get(g) || '';
            if (ctx) {
              ctx.fillStyle = g.color;
              const dot = S.tick === 'dot', r = f(clamp(rowH * 0.42, 0.55, 1.5));
              const y = f(yc - tickH / 2), w = rowH < 1.5 ? 0.9 : 1.1;
              const stamp = bitmap && bitmap.row(g, y, f(tickH), w);
              if (dot) ctx.beginPath();
              for (let s = C.lowerBound(spikes, pre); s < spikes.length && spikes[s] < post; s++) {
                const x = f(X(spikes[s]));
                if (dot) { ctx.moveTo(x + r, f(yc)); ctx.arc(x, f(yc), r, 0, 2 * Math.PI); }
                else if (stamp) stamp(x);
                else ctx.fillRect(x - w / 2, y, w, f(tickH));
              }
              if (dot) ctx.fill();
            } else if (S.tick === 'dot') {
              const r = f(Math.min(1.5, Math.max(0.55, rowH * 0.42)));
              const dot = ` ${f(yc)}a${r} ${r} 0 1 0 ${f(2 * r)} 0a${r} ${r} 0 1 0 ${f(-2 * r)} 0`;
              for (let s = C.lowerBound(spikes, pre); s < spikes.length && spikes[s] < post; s++)
                d += `M${f(X(spikes[s]) - r)}${dot}`;
            } else {
              const tick = ` ${f(yc - tickH / 2)}v${f(tickH)}`;
              for (let s = C.lowerBound(spikes, pre); s < spikes.length && spikes[s] < post; s++)
                d += `M${f(X(spikes[s]))}${tick}`;
            }
            tickPaths.set(g, d);
            for (const m of markers) {
              const hits = M.markerData[m.id][i];
              if (!hits) continue;
              for (const h of hits) {
                if (m.end && Number.isFinite(h.t2)) {
                  const a = clamp(h.t, pre, post), z = clamp(h.t2, pre, post);
                  if (z > a) bandPaths.set(m, (bandPaths.get(m) || '') + `M${f(X(a))} ${f(yc - rowH / 2)}H${f(X(z))}v${f(Math.max(rowH, 0.6))}H${f(X(a))}Z`);
                }
                if (h.t >= pre && h.t <= post) {
                  const r = f(clamp(rowH * 0.55, 1.1, 2.6));
                  dotPaths.set(m, (dotPaths.get(m) || '') + `M${f(X(h.t) - r)} ${f(yc)}a${r} ${r} 0 1 0 ${f(2 * r)} 0a${r} ${r} 0 1 0 ${f(-2 * r)} 0`);
                }
              }
            }
          });
          const h = b.rows.length * rowH;
          L.blocks.push({g: b.g, owner: b.owner, rows: b.rows, full: b.full, top: blockTop, rowH, height: h});
          if (b.g) {
            out.push(`<rect x="${f(x0 - 7)}" y="${f(blockTop)}" width="3" height="${f(Math.max(h, 1))}" rx="1.5" fill="${b.g.color}"/>`);
            if (showN && h >= 10) out.push(`<text x="${f(x1 + 5)}" y="${f(blockTop + h / 2 + 3.5)}" font-size="10" fill="${b.g.color}">${b.all || b.rows.length}</text>`);
          }
          y += h + gap;
        }
        for (const [m, d] of bandPaths) out.push(`<path d="${d}" fill="${paint(m.c)}" opacity="0.16"/>`);
        if (ctx) {
          if (bitmap) bitmap.paint();
          const {id, w, h} = layout.canvases[layout.canvases.length - 1];
          out.push(`<foreignObject id="${id}" x="${x0 - 2}" y="${rTop - 6}" width="${w}" height="${h}" pointer-events="none"></foreignObject>`);
        }
        for (const [g, d] of tickPaths) {
          if (!d) continue;
          out.push(S.tick === 'dot' ? `<path d="${d}" fill="${g.color}"/>` : `<path d="${d}" stroke="${g.color}" stroke-width="${rowH < 1.5 ? 0.9 : 1.1}" fill="none"/>`);
        }
        for (const [m, d] of dotPaths) out.push(`<path d="${d}" fill="${paint(m.c)}" stroke="${bg}" stroke-width="0.5"/>`);
        if (!nRows) out.push(`<text x="${f((x0 + x1) / 2)}" y="${f(rTop + rasterH / 2)}" text-anchor="middle" font-size="12" fill="${muted}">no events</text>`);
        if (pre < 0 && post > 0) out.push(`<line x1="${f(zeroX)}" x2="${f(zeroX)}" y1="${f(rTop)}" y2="${f(rBot)}" stroke="${ink}" stroke-width="1" stroke-dasharray="2 3" opacity="0.7"/>`);
        for (const r of S.refs) if (r > pre && r < post) out.push(`<line x1="${f(X(r))}" x2="${f(X(r))}" y1="${f(rTop)}" y2="${f(rBot)}" stroke="${muted}" stroke-width="1" stroke-dasharray="5 3"/>`);
        out.push(`<text transform="translate(${f(x0 - 16)},${f((rTop + rBot) / 2)}) rotate(-90)" text-anchor="middle" font-size="11" fill="${muted}">${L.thinned && opts.export ? `events (${L.thinned.shown} of ${L.thinned.total} drawn)` : 'events'}</text>`);
        // On screen, thinning is a state, shown only while it happens.
        if (L.thinned && !opts.export) {
          const tx = `${L.thinned.shown} / ${L.thinned.total} rows`, bw = tx.length * 5.7 + 14;
          out.push(`<rect x="${f(x0 + 6)}" y="${f(rTop + 6)}" width="${f(bw)}" height="17" rx="8.5" fill="${bg}" stroke="${axisC}" opacity="0.94"/>`,
            `<text x="${f(x0 + 6 + bw / 2)}" y="${f(rTop + 18)}" text-anchor="middle" font-size="10.5" font-weight="600" fill="${muted}">${tx}</text>`);
        }
      }

      // ---- PSTH
      const pathKey = [x0, plotW, pre, post, pBot, psthH, M.ymax, M.errMul].join('|');
      const paths = gs.map(g => groupPaths(g, M.grid.times, X, Y, pathKey, M.errMul));
      if (opts.curvesOnly) {
        paths.forEach((path, i) => {
          $('psthCurve' + pi + '-' + i).setAttribute('d', path.mean);
          if (path.band) $('psthBand' + pi + '-' + i).setAttribute('d', path.band);
        });
        return;
      }
      const psthStart = out.length;
      if (opts.screen && !opts.reuseLayout) out.push(`<g id="psthLayer${pi}">`);
      const yt = niceTicks(0, M.ymax, psthH > 180 ? 5 : 4);
      for (const v of yt) out.push(`<line x1="${f(x0)}" x2="${f(x1)}" y1="${f(Y(v))}" y2="${f(Y(v))}" stroke="${gridC}" stroke-width="1"/>`);
      out.push(`<rect ${opts.screen ? `id="psthWindow${pi}" ` : ''}x="${f(cw0)}" y="${f(pTop)}" width="${f(cw1 - cw0)}" height="${psthH}" fill="${windowC}" opacity="${isDark() ? 0.55 : 0.6}"/>`);
      // Grips on the count window's edges: drag one to move it (bindFigure).
      if (!opts.export) for (const [edge, gx] of [cw0, cw1].entries()) out.push(`<rect id="cwGrip${pi}-${edge}" x="${f(gx - 3)}" y="${f(pTop + psthH / 2 - 14)}" width="6" height="28" rx="3" fill="${isDark() ? '#b08a3a' : '#c99a2e'}" pointer-events="none"/>`);
      if (pre < 0 && post > 0) out.push(`<line x1="${f(zeroX)}" x2="${f(zeroX)}" y1="${f(pTop)}" y2="${f(pBot)}" stroke="${ink}" stroke-width="1" stroke-dasharray="2 3" opacity="0.7"/>`);
      for (const r of S.refs) if (r > pre && r < post) out.push(`<line x1="${f(X(r))}" x2="${f(X(r))}" y1="${f(pTop)}" y2="${f(pBot)}" stroke="${muted}" stroke-width="1" stroke-dasharray="5 3"/>`);
      // marker medians
      if (S.medians) {
        let li = 0;
        for (const m of markers) {
          let panelMedians = M.medians.get(p.key);
          if (!panelMedians) M.medians.set(p.key, panelMedians = new Map());
          let values = panelMedians.get(m.id);
          if (!values) {
            const all = [], groups = new Map();
            for (const g of gs) {
              const hits = g.rows.map(i => C.markerLatency(M.markerData[m.id][i]));
              for (const latency of hits) all.push(latency);
              groups.set(g, C.median(hits));
            }
            panelMedians.set(m.id, values = {panel: C.median(all), groups});
          }
          const med = values.panel;
          if (!(med >= pre && med <= post)) continue;
          const mx = X(med), c = paint(m.c);
          out.push(`<line x1="${f(mx)}" x2="${f(mx)}" y1="${f(pTop - markerLabelH + 2)}" y2="${f(pBot)}" stroke="${c}" stroke-width="1.2" stroke-dasharray="4 3"/>`);
          const anchor = mx > x1 - 110 ? 'end' : 'start';
          out.push(`<text x="${f(mx + (anchor === 'end' ? -4 : 4))}" y="${f(pTop - markerLabelH + 10 + (li % 2) * 11)}" font-size="10.5" fill="${c}" text-anchor="${anchor}">${esc(m.label || eventLabel(m.e))} (median)</text>`);
          for (const g of gs) {
            const gm = values.groups.get(g);
            if (gm >= pre && gm <= post) out.push(`<path d="M${f(X(gm) - 3.5)} ${f(pTop)}h7l-3.5 5z" fill="${g.color}"/>`);
          }
          li++;
        }
      }
      out.push(`<g clip-path="url(#clip${pi})">`);
      out.push(`<clipPath id="clip${pi}"><rect x="${f(x0)}" y="${f(pTop - 2)}" width="${f(plotW)}" height="${f(psthH + 2)}"/></clipPath>`);
      gs.forEach((g, i) => {
        if (!paths[i].band) return;
        const id = opts.screen ? ` id="psthBand${pi}-${i}"` : '';
        out.push(`<path${id} d="${paths[i].band}" fill="${g.color}" opacity="${isDark() ? 0.22 : 0.15}"/>`);
      });
      gs.forEach((g, i) => {
        const id = opts.screen ? ` id="psthCurve${pi}-${i}"` : '';
        out.push(`<path${id} d="${paths[i].mean}" fill="none" stroke="${g.color}" stroke-width="${narrow ? 1.8 : 2}" stroke-linejoin="round" stroke-linecap="round"${g.dash ? ` stroke-dasharray="${g.dash}"` : ''}/>`);
      });
      out.push('</g>');
      // axes
      out.push(`<line x1="${f(x0)}" x2="${f(x0)}" y1="${f(pTop)}" y2="${f(pBot)}" stroke="${axisC}"/>`);
      out.push(`<line x1="${f(x0)}" x2="${f(x1)}" y1="${f(pBot)}" y2="${f(pBot)}" stroke="${axisC}"/>`);
      for (const v of yt) out.push(`<text x="${f(x0 - 6)}" y="${f(Y(v) + 3.5)}" text-anchor="end" font-size="10.5" fill="${muted}">${C.fmtNum(v)}</text>`);
      const xt = niceTicks(pre, post, Math.max(3, Math.round(plotW / 80)));
      for (const v of xt) {
        out.push(`<line x1="${f(X(v))}" x2="${f(X(v))}" y1="${f(pBot)}" y2="${f(pBot + 4)}" stroke="${axisC}"/>`);
        out.push(`<text x="${f(X(v))}" y="${f(pBot + 16)}" text-anchor="middle" font-size="10.5" fill="${muted}">${C.fmtNum(v)}</text>`);
      }
      out.push(`<text x="${f((x0 + x1) / 2)}" y="${f(pBot + 33)}" text-anchor="middle" font-size="11.5" fill="${ink}">time from ${esc(eventLabel(S.align))} (s)</text>`);
      out.push(`<text transform="translate(${f(cx + 11)},${f((pTop + pBot) / 2)}) rotate(-90)" text-anchor="middle" font-size="11.5" fill="${ink}">spikes/s</text>`);
      if (opts.reuseLayout) {
        $('psthLayer' + pi).innerHTML = out.splice(psthStart).join('');
        return;
      }
      if (opts.screen) out.push('</g>');
      if (!opts.export) {
        out.push(`<rect class="hit" data-kind="raster" data-p="${pi}" x="${f(x0)}" y="${f(rTop)}" width="${f(plotW)}" height="${rasterH}" fill="transparent"/>`);
        out.push(`<rect class="hit" data-kind="psth" data-p="${pi}" x="${f(x0)}" y="${f(pTop)}" width="${f(plotW)}" height="${psthH}" fill="transparent"/>`);
        // The raster | PSTH divider: drag to trade height between them, double-click to reset the PSTH.
        const gapH = pTop - rBot, gy = rBot + gapH / 2;
        out.push(`<rect class="hit rsplit" data-kind="rsplit" data-p="${pi}" x="${f(x0)}" y="${f(rBot)}" width="${f(plotW)}" height="${f(gapH)}" fill="transparent"/>`,
          `<rect class="rgrip" x="${f((x0 + x1) / 2 - 22)}" y="${f(gy - 2.5)}" width="44" height="5" rx="2.5" pointer-events="none"/>`);
      }
    });
    if (opts.reuseLayout) return {layout};
    const meta = opts.export ? `<metadata>${esc(JSON.stringify(provenance(M)))}</metadata>` : '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${Math.ceil(height)}" viewBox="0 0 ${width} ${Math.ceil(height)}" font-family="${font}">` +
      meta + (opts.export ? `<rect x="-20" y="-20" width="${width + 40}" height="${Math.ceil(height) + 40}" fill="${bg}"/>` : '') +
      header + out.join('') + (opts.export ? '' : '<g id="pinLayer" pointer-events="none"></g><g id="hoverLayer" pointer-events="none"></g>') + '</svg>';
    return {svg, layout};
  }

  function exportLegend(M, width, font, ink, muted) {
    let x = 0, y = 0;
    const parts = [];
    for (const g of M.visible) {
      const text = `${g.label}${g.panelLabel ? ` (${g.panelLabel})` : ''} · n=${g.psth.n}`;
      const w = 34 + text.length * 6.1 + 16;
      if (x + w > width && x > 0) { x = 0; y += 18; }
      parts.push(`<line x1="${x}" x2="${x + 26}" y1="${y + 6}" y2="${y + 6}" stroke="${g.color}" stroke-width="2.2"${g.dash ? ` stroke-dasharray="${g.dash}"` : ''}/>` +
        `<text x="${x + 32}" y="${y + 10}" font-size="11" fill="${ink}">${esc(text)}</text>`);
      x += w;
    }
    return {svg: parts.join(''), height: y + 18};
  }

  // ------------------------------------------------ significance of the bars
  // Pairwise tests of the window-rate bars (stats.js) run in a Web Worker.  A render only asks:
  // sigState() looks the bars' content up in a cache and, on a miss, queues the test and draws
  // a pending mark.  The answer fills #sigLayer in place (sigArrived), so the raster and its
  // hover layers are not redrawn.  One test runs at a time; a newer view's test replaces a
  // queued one, and a running test of a view no longer drawn is stopped after SIG_PATIENCE ms.
  const SIG_CACHE = new Map(), SIG_CACHE_MAX = 64, SIG_PATIENCE = 200;
  const SIG_NOTE = '* p<.05 ** p<.01 *** p<.001 (permutation, Holm)';
  const sig = {worker: null, busy: null, want: null, timer: 0};
  const sigGroups = M => M.visible.filter(g => g.rate && g.rate.n).map(g => ({key: g.key, panel: g.panel, values: g.rate.values}));
  function sigState(M) {
    if (!St || !S.bars) return {status: 'none'};
    if (!M.rateKey || !M.sigInput || M.sigInput.rateKey !== M.rateKey) {
      const groups = sigGroups(M), plan = St.comparisons(groups);
      M.sigInput = {rateKey: M.rateKey, groups, plan, key: plan.pairs.length ? St.contentKey(groups) : null};
    }
    const {groups, plan, key} = M.sigInput;
    if (!key) return {status: 'none', plan};
    const result = SIG_CACHE.get(key);
    if (result) return {status: result.error ? 'error' : 'done', key, plan, result};
    sigRequest(key, groups);
    return {status: 'pending', key, plan};
  }
  function sigRequest(key, groups) {
    if (sig.busy && sig.busy.key === key) { sig.want = null; clearTimeout(sig.timer); return; }   // back to the running view
    if (sig.want && sig.want.key === key) return;
    sig.want = {key, groups};
    if (!sig.busy) { sigStart(); return; }
    clearTimeout(sig.timer);
    sig.timer = setTimeout(() => { if (sig.busy && sig.want) { sigStop(); sigStart(); } }, SIG_PATIENCE);
  }
  function sigStop() {
    if (sig.worker) sig.worker.terminate();
    sig.worker = null; sig.busy = null;
  }
  function sigStart() {
    clearTimeout(sig.timer);
    const job = sig.want;
    sig.want = null;
    if (!job) return;
    sig.busy = job;
    if (typeof Worker !== 'function') {   // no workers (the test harness): compute on a later tick
      setTimeout(() => { let msg; try { msg = {id: job.key, result: St.rateTests(job.groups)}; } catch (e) { msg = {id: job.key, error: e.message}; } sigDone(msg); }, 0);
      return;
    }
    try {
      if (!sig.worker) {
        sig.worker = new Worker('/stats.js');
        sig.worker.onmessage = e => sigDone(e.data || {});
        sig.worker.onerror = e => { e.preventDefault(); const k = sig.busy && sig.busy.key; sigStop(); if (k) sigDone({id: k, error: e.message || 'the test could not run'}, k); };
      }
      sig.worker.postMessage({id: job.key, groups: job.groups});
    } catch (e) { sigStop(); sigDone({id: job.key, error: e.message}, job.key); }
  }
  function sigDone(msg, stopped = null) {
    const key = stopped || (sig.busy && sig.busy.key);
    if (!key || msg.id !== key) return;   // from a test that was stopped
    if (!stopped) sig.busy = null;
    const result = msg.error ? {error: String(msg.error)} : msg.result;
    SIG_CACHE.set(key, result);
    if (SIG_CACHE.size > SIG_CACHE_MAX) SIG_CACHE.delete(SIG_CACHE.keys().next().value);
    if (sig.want) sigStart();
    sigArrived(key, result);
  }
  function sigArrived(key, result) {
    const M = D.model;
    if (!M || !M.sig || M.sig.key !== key || S.mode !== 'raster') return;
    M.sig = {...M.sig, status: result.error ? 'error' : 'done', result};
    const layer = document.getElementById('sigLayer');
    if (layer && M.barsGeom) layer.innerHTML = sigMarkup(M.barsGeom, M.sig, {screen: true});
    publishState();
  }
  /** Exports wait for the test of the view they draw (a toast says so if that takes a moment). */
  async function sigSettled(limitMs = 60000) {
    const t0 = Date.now();
    let told = false;
    while (D.model && D.model.sig && D.model.sig.status === 'pending' && Date.now() - t0 < limitMs) {
      if (!told && Date.now() - t0 > 300) { toast('Waiting for the significance test…'); told = true; }
      await sleep(50);
    }
  }
  // Room above the bars for brackets: by how many bars can be compared, never by the answer.
  function sigRoom(s) {
    if (!s.plan || !s.plan.pairs.length) return 0;
    const k = Math.max(...s.plan.families.map(f => f.length));
    return 6 + 11 * Math.min(2, k - 1);
  }
  const sigShown = s => (s.status === 'done' && s.result && s.result.pairs ? s.result.pairs.filter(p => p.stars) : []);
  const fmtP = p => (p < 0.001 ? p.toExponential(1) : String(Number(p.toPrecision(2))));
  /**
   * The significance layer from the bars' geometry G ({bars: [{key, label, cx, top}], ink, mid, top,
   * ceil}) and the test state: pending dots (screen only), or one bracket with stars per
   * significant pair.  Brackets over fewer bars go lowest, each just above the bars it spans and
   * any bracket it overlaps; the step between levels shrinks (to 7 px) before they pass G.ceil.
   */
  function sigMarkup(G, s, {screen = false} = {}) {
    if (!G || !s) return '';
    if (s.status === 'pending') return screen ? `<g class="sig-pending" pointer-events="none"><title>significance test running</title>${[-6, 0, 6].map(dx => `<circle cx="${f1(G.mid + dx)}" cy="${f1(G.top + 3)}" r="1.7" fill="${G.ink}"/>`).join('')}</g>` : '';
    const shown = sigShown(s).filter(p => G.bars[p.i] && G.bars[p.j] && G.bars[p.i].key === p.a && G.bars[p.j].key === p.b);
    if (!shown.length) return '';
    const items = shown.map(p => ({p, lo: Math.min(p.i, p.j), hi: Math.max(p.i, p.j)})).sort((u, v) => (u.hi - u.lo) - (v.hi - v.lo) || u.lo - v.lo);
    const place = step => {
      const done = [];
      for (const it of items) {
        const x1 = G.bars[it.lo].cx + 3, x2 = G.bars[it.hi].cx - 3;
        let y = Math.min(...G.bars.slice(it.lo, it.hi + 1).map(b => b.top)) - 5;
        for (const q of done) if (q.x1 < x2 && x1 < q.x2) y = Math.min(y, q.y - step);
        done.push({...it, x1, x2, y});
      }
      return done;
    };
    let step = 12, placed = place(step);
    while (step > 7 && Math.min(...placed.map(q => q.y)) - 8 < G.ceil) placed = place(--step);
    const m = s.result.family;
    return placed.map(q => {
      const p = q.p, a = G.bars[p.i], b = G.bars[p.j];
      const title = `${a.label} vs ${b.label}\np = ${fmtP(p.p_holm)}, Holm over ${m} pair${m === 1 ? '' : 's'} (uncorrected ${fmtP(p.p)})\n` +
        `difference ${C.fmtNum(p.diff)} spikes/s · n = ${p.n_a} vs ${p.n_b} · permutation test${p.exact ? ', every split' : `, ${p.permutations} splits`}`;
      return `<g class="sig">${screen ? `<title>${esc(title)}</title><rect x="${f1(q.x1)}" y="${f1(q.y - 9)}" width="${f1(q.x2 - q.x1)}" height="12" fill="transparent"/>` : ''}` +
        `<path d="M${f1(q.x1)} ${f1(q.y + 3)}V${f1(q.y)}H${f1(q.x2)}V${f1(q.y + 3)}" fill="none" stroke="${G.ink}" stroke-width="1"/>` +
        `<text x="${f1((q.x1 + q.x2) / 2)}" y="${f1(q.y + 1)}" text-anchor="middle" font-size="11" font-weight="600" fill="${G.ink}">${p.stars}</text></g>`;
    }).join('');
  }
  /** The test as #figure-state shows it: what ran, and every pair (significant or not). */
  function sigSummary(M) {
    const s = M && M.sig;
    if (!s || s.status === 'none') return s && s.plan && s.plan.skipped ? {status: 'skipped', reason: s.plan.skipped} : null;
    const label = k => { const g = M.visible.find(x => x.key === k); return g ? g.label + (g.panelLabel ? ` · ${g.panelLabel}` : '') : k; };
    const base = {status: s.status, pairs_tested: s.plan.pairs.length, scope: s.plan.scope};
    if (s.status !== 'done') return s.result && s.result.error ? {...base, error: s.result.error} : base;
    const r = s.result;
    return {...base, method: r.method, correction: r.correction, max_permutations: r.max_permutations, star_levels: r.levels,
      pairs: r.pairs.map(p => ({a: p.a, b: p.b, a_label: label(p.a), b_label: label(p.b), n_a: p.n_a, n_b: p.n_b, diff_hz: tidy(p.diff, 4),
        p: Number(p.p.toPrecision(4)), p_holm: Number(p.p_holm.toPrecision(4)), stars: p.stars, exact: p.exact, permutations: p.permutations}))};
  }

  function barsSVG(M, width, height, {screen = false} = {}) {
    const ink = figVar('--fig-ink'), muted = figVar('--fig-muted'), gridC = figVar('--fig-grid'), axisC = figVar('--fig-axis'), windowC = figVar('--fig-window');
    const gs = M.visible.filter(g => g.rate && g.rate.n);
    if (!gs.length) return '';
    const f = f1;
    const labelOf = g => g.label + (g.panelLabel ? ` · ${g.panelLabel}` : '');
    const sig = M.sig || {status: 'none'}, room = sigRoom(sig);
    const starNote = !screen && sigShown(sig).length > 0;   // exports say what the stars mean, under the heading
    const ml = 36, mr = 6, mt = screen ? 12 : starNote ? 38 : 26;
    const slotsGuess = gs.length + (new Set(gs.map(g => g.panel)).size - 1) * 0.6;
    const longestLine = Math.max(...gs.map(g => Math.max(...labelOf(g).split(' · ').map(x => x.length))));
    const many = gs.length > 6 || longestLine * 5.3 > (width - ml - mr) / slotsGuess * 0.96;
    const longest = Math.max(...gs.map(g => labelOf(g).length));
    const mb = screen ? 10 : many ? Math.min(130, 22 + longest * 4.3) : 22 + 11 * Math.max(...gs.map(g => Math.min(3, labelOf(g).split(' · ').length)));
    const w = width - ml - mr, h = Math.max(60, height - mt - mb);
    let max = 0;
    for (const g of gs) max = Math.max(max, g.rate.mean + (M.errMul || 1) * (g.rate.sem || 0));
    max = niceMax(Math.max(1, max * 1.08));
    // The top `room` px are kept for the significance brackets whatever the test's answer, so
    // the bars do not move when it arrives.
    const Y = v => mt + h - v / max * (h - room);
    const panelsSeen = [];
    gs.forEach(g => { if (!panelsSeen.includes(g.panel)) panelsSeen.push(g.panel); });
    const slots = gs.length + (panelsSeen.length - 1) * 0.6;
    const step = w / slots, bw = Math.min(46, step * 0.72);
    const out = [];
    if (screen) out.push(`<rect x="${ml - 6}" y="${mt - 8}" width="${w + 10}" height="${h + 10}" rx="6" fill="${windowC}" opacity="${isDark() ? 0.45 : 0.5}"/>`);
    else out.push(`<text x="0" y="12" font-size="11.5" font-weight="600" fill="${ink}">rate in [${C.fmtNum(M.cw[0])}, ${C.fmtNum(M.cw[1])}) s</text>`);
    if (starNote) out.push(`<text x="0" y="25" font-size="9" fill="${muted}">${esc(SIG_NOTE)}</text>`);
    const geom = {bars: [], ink, mid: ml + w / 2, top: mt, ceil: mt - (screen ? 6 : 4)};
    for (const v of niceTicks(0, max, 4)) {
      out.push(`<line x1="${ml}" x2="${ml + w}" y1="${f(Y(v))}" y2="${f(Y(v))}" stroke="${gridC}"/>`);
      out.push(`<text x="${ml - 5}" y="${f(Y(v) + 3.5)}" text-anchor="end" font-size="10" fill="${muted}">${C.fmtNum(v)}</text>`);
    }
    let slot = 0, lastPanel = gs[0].panel;
    gs.forEach(g => {
      if (g.panel !== lastPanel) { slot += 0.6; lastPanel = g.panel; }
      const cx = ml + (slot + 0.5) * step;
      slot += 1;
      const top = Y(g.rate.mean), e = (M.errMul || 1) * (g.rate.sem || 0);
      const light = g.dash ? 0.45 : 0.88;
      out.push(`<rect x="${f(cx - bw / 2)}" y="${f(top)}" width="${f(bw)}" height="${f(mt + h - top)}" rx="2" fill="${g.color}" opacity="${light}"${g.dash ? ` stroke="${g.color}" stroke-dasharray="${g.dash}" stroke-width="1.4"` : ''}${screen ? `><title>${esc(labelOf(g))}: ${C.fmtNum(g.rate.mean, 1)} spikes/s, n = ${g.rate.n}</title></rect>` : '/>'}`);
      if (g.rate.n > 1) out.push(`<path d="M${f(cx)} ${f(Y(g.rate.mean + e))}V${f(Y(Math.max(0, g.rate.mean - e)))}M${f(cx - 4)} ${f(Y(g.rate.mean + e))}h8M${f(cx - 4)} ${f(Y(Math.max(0, g.rate.mean - e)))}h8" stroke="${ink}" stroke-width="1.2" fill="none"/>`);
      geom.bars.push({key: g.key, label: labelOf(g), cx, top: Y(g.rate.mean + (g.rate.n > 1 ? e : 0))});
      out.push(`<text x="${f(cx)}" y="${f(mt + h - 4)}" text-anchor="middle" font-size="9.5" fill="${light > 0.6 ? '#fff' : ink}">${g.rate.n}</text>`);
      const lines = labelOf(g).split(' · ');
      if (screen) return;
      if (many) out.push(`<text transform="translate(${f(cx + 3)},${f(mt + h + 10)}) rotate(-40)" text-anchor="end" font-size="9.5" fill="${muted}">${esc(lines.join(' · '))}</text>`);
      else lines.slice(0, 3).forEach((line, k) => out.push(`<text x="${f(cx)}" y="${f(mt + h + 13 + k * 11)}" text-anchor="middle" font-size="9.5" fill="${muted}">${esc(line)}</text>`));
    });
    out.push(`<line x1="${ml}" x2="${ml + w}" y1="${f(mt + h)}" y2="${f(mt + h)}" stroke="${axisC}"/>`);
    out.push(`<text transform="translate(10,${f(mt + h / 2)}) rotate(-90)" text-anchor="middle" font-size="10.5" fill="${muted}">spikes/s (mean ± ${S.err === 'ci' ? '95% CI' : 'SEM'})</text>`);
    // On screen the test's answer fills #sigLayer in place when it arrives (sigArrived).
    out.push(screen ? `<g id="sigLayer">${sigMarkup(geom, sig, {screen})}</g>` : sigMarkup(geom, sig));
    if (screen) M.barsGeom = geom;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif">${out.join('')}</svg>`;
  }

  // Rate by row, beside the raster of panel L: each row's count-window rate, smoothed with a
  // Gaussian over the same group's rows in raster order and drawn at the row's height, so it
  // reads across to the raster.  Uses every row, not only the drawn ones.
  function rowRateSeries(M, L) {
    const span = M.cw[1] - M.cw[0], series = [];
    for (const b of L.blocks) {
      const byGroup = new Map();
      b.full.forEach((i, k) => {
        const g = b.g || b.owner.get(i);
        if (!byGroup.has(g)) byGroup.set(g, {g, b, rows: [], y: []});
        const s = byGroup.get(g);
        s.rows.push(i); s.y.push(b.top + (k + 0.5) / b.full.length * b.height);
      });
      for (const s of byGroup.values()) {
        s.sigma = Math.round(clamp(s.rows.length / 60, 4, 15));
        s.v = C.smoothRows(s.rows.map(i => M.ctx.count(i) / span), s.sigma);
        series.push(s);
      }
    }
    let max = 0;
    for (const s of series) for (const v of s.v) max = Math.max(max, v);
    return {L, series, max: niceMax(Math.max(1, max * 1.1))};
  }
  function rowRatePath(s, X) {
    let d = '';
    for (let j = 0; j < s.v.length; j++) d += `${j ? 'L' : 'M'}${f1(X(s.v[j]))} ${f1(s.y[j])}`;
    return d;
  }
  /** The strip as SVG elements in the figure's y coordinates; x from 0 to width. */
  function rowRateSVG(R, width, opts = {}) {
    const muted = figVar('--fig-muted'), gridC = figVar('--fig-grid'), axisC = figVar('--fig-axis');
    const {L} = R, f = f1, x0 = 6, x1 = width - 22;
    R.x0 = x0; R.x1 = x1;
    const X = v => x0 + clamp(v / R.max, 0, 1) * (x1 - x0);
    const out = [];
    const ticks = niceTicks(0, R.max, Math.max(2, Math.round((x1 - x0) / 45)));
    for (const v of ticks) if (v > 0) out.push(`<line x1="${f(X(v))}" x2="${f(X(v))}" y1="${f(L.rTop)}" y2="${f(L.rBot)}" stroke="${gridC}"/>`);
    for (const [i, s] of R.series.entries()) {
      const id = opts.export ? '' : ` id="rowRateCurve${i}"`;
      if (s.v.length === 1) { out.push(`<circle${id} cx="${f(X(s.v[0]))}" cy="${f(s.y[0])}" r="2" fill="${s.g.color}"/>`); continue; }
      out.push(`<path${id} d="${rowRatePath(s, X)}" fill="none" stroke="${s.g.color}" stroke-width="1.5" stroke-linejoin="round"${s.g.dash ? ` stroke-dasharray="${s.g.dash}"` : ''}/>`);
    }
    out.push(`<line x1="${x0}" x2="${x0}" y1="${f(L.rTop)}" y2="${f(L.rBot)}" stroke="${axisC}"/>`,
      `<line x1="${x0}" x2="${x1}" y1="${f(L.rBot)}" y2="${f(L.rBot)}" stroke="${axisC}"/>`);
    for (const v of ticks) {
      out.push(`<line x1="${f(X(v))}" x2="${f(X(v))}" y1="${f(L.rBot)}" y2="${f(L.rBot + 3)}" stroke="${axisC}"/>`,
        `<text x="${f(X(v))}" y="${f(L.rBot + 13)}" text-anchor="middle" font-size="10" fill="${muted}">${C.fmtNum(v)}</text>`);
    }
    out.push(`<text x="${width - 1}" y="${f(L.rBot + 13)}" text-anchor="end" font-size="10" fill="${muted}">Hz</text>`);
    if (!opts.export) out.push(`<rect class="hit" data-kind="rowrate" x="0" y="${f(L.rTop)}" width="${width}" height="${f(L.rBot - L.rTop)}" fill="transparent"/>`,
      '<g id="rowRateHover" pointer-events="none"></g>');
    return out.join('');
  }
  const ROW_RATE_GAP = 20;   // strip axis labels between the strip and the bars below it

  // -------------------------------------------------------------- render
  // requestAnimationFrame coalesces slider drags; the timer covers hidden tabs, where frames never fire.
  let renderFrame = 0, renderTimer = 0;
  function renderNow() {
    cancelAnimationFrame(renderFrame);
    clearTimeout(renderTimer);
    renderFrame = 0;
    render();
  }
  function schedule() {
    if (renderFrame) return;
    renderFrame = requestAnimationFrame(renderNow);
    renderTimer = setTimeout(renderNow, 80);
  }
  function changed({data = false, structure = false} = {}) {
    saveState();
    if (structure) renderStructure();
    syncControls();
    if (data) ensureData();
    schedule();
  }

  function renderHeader() {
    const u = D.units.find(x => x.id === S.unit);
    $('unitLabel').textContent = u ? `${u.id}${u.peak_channel !== null && u.peak_channel !== undefined ? ` · ch ${u.peak_channel}` : ''}` : '—';
    $('unitBtn').title = u ? `${unitName(u)} · ${u.area || 'area ?'} · ${u.quality}` : '';
    $('rosterLabel').textContent = S.roster.length ? `${S.roster.length} neurons` : 'no neurons';
    const a = D.summary && D.summary.alignments.find(x => x.key === S.align);
    $('alignLabel').textContent = eventLabel(S.align) + (a ? ` · ${a.n}` : '');
    document.title = S.session ? `${shortSession(S.session)} · ${S.mode === 'population' ? `${S.roster.length} neurons` : `unit ${S.unit ?? '—'}`} · ${eventLabel(S.align)} — electro` : 'electro';
    renderRV();
  }

  function render() {
    renderHeader();
    if (D.fatal || !D.summary) { checkFinding(); publishState(); return; }
    if (S.mode === 'population') { D.layout = null; renderPopulation(); checkFinding(); publishState(); return; }
    renderRaster();
    if (D.layout && !$('figure').classList.contains('stale')) prefetchUnits();
    drawPin();
    renderBehavior();
    fitRaster();  // after the timeline, so a just-collapsed panel is measured as collapsed
    checkFinding();
    publishState();
  }
  // Raster height.  On a desktop window it follows the window by default ("fit"): each
  // render measures where the behavior timeline ends and resizes the rasters so it ends at
  // the window's bottom edge.  Dragging the divider above the timeline (or the slider)
  // fixes an explicit height; double-clicking the divider returns to fit.
  const fitsWindow = () => S.rasterFit && !matchMedia('(max-width: 959px)').matches;
  function rasterHeight(narrow = false) {
    if (fitsWindow() && D.fitRasterH) return D.fitRasterH;
    return Math.round(S.rasterH * (narrow ? 0.8 : 1));
  }
  // Phones draw the PSTH at 170/205 of the stored height, as they always have.
  const psthHeight = (narrow = false) => Math.round(S.psthH * (narrow ? 170 / 205 : 1));
  const panelRows = L => (L ? new Set(L.panels.map(p => p.rTop)).size : 1) || 1;
  function fitRaster() {
    // The timeline's loading message has a different height from its figure.
    if (S.bt && !D.behavior && !D.behaviorError) return;
    if (!fitsWindow() || S.mode !== 'raster' || !D.layout || $('figure').classList.contains('stale')) return;
    const bottom = $('behavior').getBoundingClientRect().bottom + scrollY;
    const current = D.layout.panels[0].rBot - D.layout.panels[0].rTop;
    // The side column fits within the figure. Stacked bars and the timeline have fixed heights.
    const next = Math.round(clamp(current + (innerHeight - 14 - bottom) / panelRows(D.layout), RASTER_FIT_MIN, RASTER_MAX));
    if (Math.abs(next - current) >= 2) { D.fitRasterH = next; schedule(); }
    syncRasterOut();
  }
  function syncRasterOut() {
    $('btSplit').title = fitsWindow() ? 'Drag to resize the rasters (fitted to the window now); double-click to fit again' : 'Drag to resize the rasters; double-click to fit them to the window';
  }

  function renderRaster() {
    const M = buildModel();
    const fig = $('figure');
    if (!M) {
      if (D.model && fig.querySelector('svg')) fig.classList.add('stale');
      else showLoading('Loading raster…', '');
      return;
    }
    fig.classList.remove('stale');
    D.model = M;
    M.sig = sigState(M);
    $('empty').hidden = true;
    const u = M.unit;
    const title = `${unitName(u)} · ${u.area || 'area ?'} · ${String(u.quality || '').toUpperCase()}`;
    const subtitle = `${eventLabel(S.align)} · ${policyText()}${M.yoke ? ` · trials ${M.yoke.from}–${M.yoke.to}` : ''} · bin ${Math.round(S.bin * 1000)} ms · σ ${Math.round(S.sigma * 1000)} ms · ${S.weight === 'trial' ? 'trial-weighted' : 'event-weighted'} mean ± ${S.err === 'none' ? '—' : S.err === 'ci' ? '95% CI' : 'SEM'}`;
    $('title').textContent = title;
    D.figMeta = {...(D.figMeta || {}), title, subtitle};
    const controlsKey = JSON.stringify([S.weight, S.medians, S.rowRate, S.bars]);
    if (!D.layout || D.rasterScreen?.model !== M || D.rasterScreen.controlsKey !== controlsKey) {
      renderSupport(M); renderLegend(M);
    } else $('ymax').placeholder = S.ylock === null ? `auto · ${tidy(M.ymax, 1)}` : 'auto';
    renderQuickFilters(M);
    if (!M.rows.length) {
      fig.innerHTML = ''; $('bars').innerHTML = ''; D.layout = null;
      renderEmptyReason(M);
      return;
    }
    const wrap = document.querySelector('.figure-wrap');
    const stageW = $('stage').clientWidth - 36;
    // The rate-by-row strip needs the raster beside it, so it shows only in the side column,
    // which the tablet and phone layout (max-width 959px in explorer.css) always stacks.
    const side = (S.bars || S.rowRate) && stageW >= 760 && M.grouping.panels.length <= 1 && !matchMedia('(max-width: 959px)').matches;
    wrap.classList.toggle('stacked', !side);
    const barsW = side ? 210 : 0;
    const width = Math.max(260, Math.floor((wrap.clientWidth || stageW) - barsW - (side ? 8 : 0)));
    const shapeKey = JSON.stringify([width, rasterHeight(width < 560), psthHeight(width < 560), S.grouped, S.tick,
      S.refs, S.medians, window.devicePixelRatio]);
    const psthKey = [S.sigma, S.bin, S.weight, S.err, M.ymax].join('|');
    const previous = D.rasterScreen;
    const reuse = D.layout && previous?.model === M && previous.shapeKey === shapeKey && $('psthLayer0');
    let layout = D.layout;
    if (!reuse) {
      const full = figureSVG(M, width, {screen: true});
      fig.innerHTML = full.svg;
      layout = full.layout;
      for (const {id, canvas} of layout.canvases) $(id).appendChild(canvas);
      layout.canvases = [];
    } else {
      if (previous.psthKey !== psthKey) {
        const curvesOnly = previous.err === S.err && previous.weight === S.weight && previous.ymax === M.ymax;
        layout = figureSVG(M, width, {screen: true, reuseLayout: layout, curvesOnly}).layout;
      }
      if (previous.rateKey !== M.rateKey) layout.panels.forEach((panel, pi) => {
        const X = t => panel.x0 + (clamp(t, M.pre, M.post) - M.pre) / (M.post - M.pre) * panel.plotW;
        const [lo, hi] = M.cw.map(X);
        for (const id of ['rasterWindow', 'psthWindow']) {
          const rect = $(id + pi);
          rect.setAttribute('x', f1(lo)); rect.setAttribute('width', f1(hi - lo));
        }
        $('cwGrip' + pi + '-0').setAttribute('x', f1(lo - 3));
        $('cwGrip' + pi + '-1').setAttribute('x', f1(hi - 3));
      });
    }
    D.layout = layout;
    D.figMeta = {title, subtitle, width, method: `rows are events; half-open count window; ${S.policy === 'verified_stable' ? 'stability from the exact NWB (v0.1 rule, 0.4 s guard)' : 'no stability filter'}`};
    const sideKey = [M.rateKey, side, S.rowRate, S.bars, M.sig?.status].join('|');
    D.rasterScreen = {model: M, shapeKey, psthKey, rateKey: M.rateKey, controlsKey, sideKey, err: S.err, weight: S.weight, ymax: M.ymax};
    if (reuse && previous.sideKey === sideKey) return;
    const oldRate = D.rowRate;
    D.rowRate = null;
    if (side) {
      // The strip is level with the raster; the bars run from below it (or, without it, from
      // just above the PSTH) to the figure's bottom edge, so the column is never taller than
      // the figure (which the fit relies on).
      const L = layout.panels[0];
      const updateSide = reuse && previous.controlsKey === controlsKey && (!S.rowRate || $('rowRateLayer')) && (!S.bars || $('rateBarsLayer'));
      let inner = '', colH = layout.height;
      if (S.rowRate) {
        const R = D.rowRate = rowRateSeries(M, L);
        if (updateSide && oldRate?.max === R.max) {
          R.x0 = oldRate.x0; R.x1 = oldRate.x1;
          const X = v => R.x0 + clamp(v / R.max, 0, 1) * (R.x1 - R.x0);
          R.series.forEach((s, i) => {
            const el = $('rowRateCurve' + i);
            if (s.v.length === 1) el.setAttribute('cx', f1(X(s.v[0])));
            else el.setAttribute('d', rowRatePath(s, X));
          });
        } else if (updateSide) $('rowRateLayer').innerHTML = rowRateSVG(R, barsW);
        else inner += `<g id="rowRateLayer">${rowRateSVG(R, barsW)}</g>`;
      }
      if (S.bars) {
        const barsTop = S.rowRate ? L.rBot + ROW_RATE_GAP : Math.max(0, L.pTop - 30);
        const h = Math.max(160, layout.height - barsTop);
        const bars = barsSVG(M, barsW, h, {screen: true}).replace(/^<svg /, `<svg x="0" y="${f1(barsTop)}" `);
        if (updateSide) $('rateBarsLayer').innerHTML = bars;
        else inner += `<g id="rateBarsLayer">${bars}</g>`;
        colH = Math.max(colH, barsTop + h);
      }
      if (updateSide) return;
      $('bars').innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${barsW}" height="${Math.ceil(colH)}" viewBox="0 0 ${barsW} ${Math.ceil(colH)}" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif">${inner}</svg>` +
        (S.rowRate ? sideHide('rowRate', L.rTop, 'rate by row') : '') + (S.bars ? sideHide('bars', (S.rowRate ? L.rBot + ROW_RATE_GAP : Math.max(0, L.pTop - 30)) + 2, 'window-rate bars') : '');
    } else if (S.bars) $('bars').innerHTML = barsSVG(M, Math.min(Math.max(260, width), 140 + 70 * M.visible.length), 260, {screen: true}) + sideHide('bars', 2, 'window-rate bars');
    else $('bars').innerHTML = '';
  }

  const sideHide = (key, top, name) => `<button type="button" class="side-x" data-hide="${key}" style="top:${f1(top)}px" aria-label="Hide ${name}" title="Hide ${name}">×</button>`;
  function renderSupport(M) {
    const shown = M.visible.reduce((a, g) => a + g.rows.length, 0);
    $('support').innerHTML = `<b>${shown}</b> events · <b>${M.trialCount}</b> trials`;
    markExclusions(M);
    $('ymax').placeholder = S.ylock === null ? `auto · ${tidy(M.ymax, 1)}` : 'auto';   // the top the PSTH has just been drawn with
  }
  // Each control that leaves events out says how many, on itself: Trials, Window, Filter and the yoke.
  // (Hidden groups show their own counts in the legend.)  The same numbers are in #figure-state.
  function markExclusions(M) {
    const set = (el, n, title) => { if (!el) return; el.textContent = n ? `−${n}` : ''; el.title = n ? title : ''; };
    const unstable = M ? M.excl[1] + M.excl[2] : 0, who = M && M.pop ? 'every neuron' : 'this unit';
    document.querySelectorAll('[data-cnt]').forEach(el => set(el, el.dataset.cnt === S.policy ? unstable : 0,
      `${unstable} events in trials not ${S.policy === 'verified_stable' ? `stable for ${who}` : 'complete'}${M && M.pop && M.common !== undefined ? ` (${M.common} shared)` : ''}`));
    set($('winCnt'), M ? M.excl[3] : 0, `${M ? M.excl[3] : 0} events whose window (plus the 0.4 s guard) leaves the ${M && M.pop ? 'shared' : 'stable'} run`);
    set($('filterCnt'), M ? M.filtered : 0, `${M ? M.filtered : 0} events filtered out`);
    set($('yokeCnt'), M && M.yoke ? M.yoked : 0, M && M.yoke ? `${M.yoked} events outside trials ${M.yoke.from}–${M.yoke.to}` : '');
  }

  function renderEmptyReason(M) {
    const e = $('empty');
    const reasons = [];
    const stab = M.excl[1] + M.excl[2];
    if (stab) reasons.push(`${stab} events are in trials that are not ${S.policy === 'verified_stable' ? 'stable for this unit' : 'complete'}.`);
    if (M.excl[3]) reasons.push(`${M.excl[3]} events have a window (plus the 0.4 s guard) that leaves the unit's stable run — try a shorter window.`);
    if (M.filtered === M.T.n) reasons.push('The filters exclude every event.');
    if (M.yoke && M.yoked) reasons.push(`The rasters are yoked to behavior trials ${M.yoke.from}–${M.yoke.to}; widen the behavior window or turn yoking off.`);
    e.innerHTML = `<h3>No events to show</h3>${reasons.map(r => `<p>${esc(r)}</p>`).join('')}` +
      (S.policy === 'verified_stable' && stab ? '<button class="primary" type="button" data-act="all-complete">Use all complete trials</button> ' : '') +
      (S.filters.length ? '<button class="small" type="button" data-act="clear-filters">Clear filters</button>' : '');
    e.hidden = false;
  }

  function renderLegend(M) {
    const groups = M.grouping.groups;
    const hiddenAny = groups.some(g => g.hidden);
    const html = groups.map(g => {
      const byTrial = S.weight === 'trial';
      const n = g.hidden ? g.rows.length : g.psth ? g.psth.n : byTrial ? new Set(g.rows.map(i => M.T.trial[i])).size : g.rows.length;
      const unitWord = byTrial ? 'trials' : 'events';
      const proj = g.sample && g.sample !== 'fit';
      return `<button class="lg${g.hidden ? ' off' : ''}${proj ? ' proj' : ''}" type="button" data-g="${esc(g.key)}" aria-pressed="${!g.hidden}" title="${proj ? `${esc(g.sample)} · ` : ''}${g.hidden ? 'Show' : 'Hide'} · double-click: only this · right-click: style">` +
        `<svg viewBox="0 0 26 10"><line x1="1" x2="25" y1="5" y2="5" stroke="${g.color}" stroke-width="2.4" stroke-linecap="round"${g.dash ? ` stroke-dasharray="${g.dash}"` : ''}/>${proj ? `<circle cx="13" cy="5" r="3.4" fill="var(--card)" stroke="${g.color}" stroke-width="1.6"/>` : ''}</svg>` +
        `${esc(g.label)}${g.panelLabel ? ` <small>· ${esc(g.panelLabel)}</small>` : ''} <small>${n} ${g.hidden ? 'events' : unitWord}</small></button>`;
    }).join('');
    const marks = S.markers.filter(m => !m.off && M.markerData && M.markerData[m.id]);
    const medians = marks.length ? `<button class="lg lg-med${S.medians ? '' : ' off'}" type="button" data-medians aria-pressed="${S.medians}" title="Marker medians on the ${S.mode === 'population' ? 'time courses' : 'PSTH'}">` +
      `<svg viewBox="0 0 26 10">${marks.slice(0, 4).map((m, i) => `<line x1="${5 + i * 5.5}" x2="${5 + i * 5.5}" y1="0.5" y2="9.5" stroke="${paint(m.c)}" stroke-width="1.6" stroke-dasharray="2.2 1.6"/>`).join('')}</svg>medians</button>` : '';
    const panels = S.mode === 'raster' ? [['rowRate', 'rate by row'], ['bars', 'rate bars']].filter(([k]) => !S[k])
      .map(([k, name]) => `<button class="lg lg-add" type="button" data-panel="${k}" aria-label="Show ${name}">+ ${name}</button>`).join('') : '';
    $('legend').innerHTML = html + medians + (hiddenAny ? '<button class="link" type="button" data-g="__all">show all</button>' : '') + panels;
  }

  function showLoading(title, text, detail = '') {
    if ($('figOverlay')) $('figOverlay').hidden = true;
    $('figure').innerHTML = `<div class="loading-card"${detail ? ` title="${esc(detail)}"` : ''}><div class="spinner"></div><div><b>${esc(title)}</b>${text ? `<p>${esc(text)}</p>` : ''}</div></div>`;
    $('figure').classList.remove('stale');
    $('bars').innerHTML = '';
    $('legend').innerHTML = '';
    D.layout = null;
  }
  function showEmpty(title, html) {
    $('figure').innerHTML = '';
    $('bars').innerHTML = '';
    $('empty').innerHTML = `<h3>${esc(title)}</h3><p>${html}</p>`;
    $('empty').hidden = false;
  }

  // ------------------------------------------------------------ controls
  function fieldOptions(T, {none = 'none', grouping = false, sortExtras = false} = {}) {
    const groups = new Map(FIELD_GROUP_ORDER.map(g => [g, []]));
    for (const col of T.columns) {
      // Too many levels to group by, unless the figure is already split by it: then the menu must still name it.
      if (grouping && col.kind === 'cat' && col.levels.length > 16 && ![S.color, S.style, S.panel].includes(col.key)) continue;
      const g = fieldGroup(col);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(col);
    }
    const common = groups.get('Common');
    common.sort((a, b) => COMMON_FIELDS.indexOf(a.key) - COMMON_FIELDS.indexOf(b.key));
    let html = none ? `<option value="">${esc(none)}</option>` : '';
    if (sortExtras) {
      html = '<optgroup label="Rows"><option value="session">session order</option><option value="count">spikes in count window</option>';
      for (const m of S.markers) html += `<option value="marker:${esc(m.id)}">marker: ${esc(m.label || eventLabel(m.e))}</option>`;
      html += '</optgroup>';
    }
    for (const [name, cols] of groups) {
      if (!cols.length) continue;
      if (name !== 'Common') cols.sort((a, b) => a.label.localeCompare(b.label));
      html += `<optgroup label="${esc(name)}">` + cols.map(c => {
        const v = sortExtras ? `field:${c.key}` : c.key;
        const extra = !sortExtras && c.kind === 'num' && !c.discrete ? ' (binned)' : '';
        return `<option value="${esc(v)}">${esc(c.label)}${extra}</option>`;
      }).join('') + '</optgroup>';
    }
    return html;
  }

  function renderStructure() {
    const T = D.tables.get(S.align);
    const key = JSON.stringify([S.color, S.style, S.panel, S.markers, S.method, Array.from({length: nComp()}, (_, k) => compName(k))]);
    if (T && (D.structureTable !== T || D.structureKey !== key)) {
      D.structureTable = T; D.structureKey = key;
      const grouping = fieldOptions(T, {none: 'none', grouping: true});
      for (const id of ['colorBy', 'styleBy', 'panelBy']) $(id).innerHTML = grouping;
      $('sortBy').innerHTML = fieldOptions(T, {none: '', sortExtras: true});
      $('heatSort').innerHTML = [...Array(nComp()).keys()].map(k => `<option value="loading:${k}">⇅ ${esc(compName(k))} loading</option>`).join('') +
        '<option value="peak">⇅ peak time</option><option value="rate">⇅ mean rate</option><option value="channel">⇅ peak channel</option><option value="area">⇅ area, then channel</option><option value="id">⇅ unit ID</option>';
    }
    renderFilterChips();
    renderMarkers();
    renderPresets();
    syncControls();
  }

  function syncControls() {
    const T = D.tables.get(S.align);
    const setSel = (id, v) => { const el = $(id); el.value = v || ''; if (el.value !== (v || '') && el.options.length) el.value = ''; };
    setSel('colorBy', S.color); setSel('styleBy', S.style); setSel('panelBy', S.panel);
    $('sortBy').value = S.sort; if ($('sortBy').value !== S.sort) $('sortBy').value = 'session';
    $('heatSort').value = S.nsort; if ($('heatSort').value !== S.nsort && ($('heatSort').options || []).length) { S.nsort = 'loading:0'; $('heatSort').value = S.nsort; }
    document.querySelectorAll('[data-method]').forEach(el => { el.hidden = el.dataset.method !== S.method; });
    document.querySelectorAll('[data-not-method]').forEach(el => { el.hidden = el.dataset.notMethod === S.method; });
    if (S.method === 'tdr') {
      renderTdrFactors();
      const w = tdrWindow();
      if (document.activeElement !== $('tdrLoN')) $('tdrLoN').value = w[0];
      if (document.activeElement !== $('tdrHiN')) $('tdrHiN').value = w[1];
    }
    if (document.activeElement !== $('ncompN')) $('ncompN').value = S.ncomp;
    $('fitSplit').value = S.fitSplit; $('fitGroupsLabel').textContent = fitGroupsText();
    $('cloudOn').checked = S.cloud; $('cloudZero').checked = S.cloudZero;
    $('cloudAlpha').value = Math.round(S.cloudAlpha * 100); $('cloudAlphaOut').textContent = `${Math.round(S.cloudAlpha * 100)}%`;
    // Cloud options exist only while the cloud is on.
    $('cloudKnob').hidden = !S.cloud; $('cloudZeroWrap').hidden = !S.cloud; $('cloudFitWrap').hidden = !S.cloud;
    applyMode();
    $('sortDir').textContent = S.dir === 1 ? '↑' : '↓';
    $('groupedSeg').querySelectorAll('[data-grouped]').forEach(b => b.classList.toggle('on', (b.dataset.grouped === '1') === S.grouped));
    const cont = T && [S.color, S.style, S.panel].some(k => { const c = k && T.byKey.get(k); return c && c.kind === 'num' && !c.discrete; });
    $('qbinsField').hidden = !cont; $('qbins').value = String(S.qbins);
    if (document.activeElement !== $('winLoN')) $('winLoN').value = S.win[0];
    if (document.activeElement !== $('winHiN')) $('winHiN').value = S.win[1];
    drawRuler();
    if (document.activeElement !== $('cwLoN')) $('cwLoN').value = S.cw[0];
    if (document.activeElement !== $('cwHiN')) $('cwHiN').value = S.cw[1];
    $('bin').value = Math.round(S.bin * 1000); $('binOut').textContent = `${Math.round(S.bin * 1000)} ms`;
    $('sigma').value = Math.round(S.sigma * 1000); $('sigmaOut').textContent = S.sigma ? `${Math.round(S.sigma * 1000)} ms` : 'off';
    syncRasterOut();
    if (document.activeElement !== $('ymax')) $('ymax').value = S.ylock !== null ? S.ylock : '';
    $('ymax').placeholder = S.ylock === null && D.model ? `auto · ${tidy(D.model.ymax, 1)}` : 'auto';
    document.querySelectorAll('.seg[data-key]').forEach(seg => seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', S[seg.dataset.key] === b.dataset.v)));
  }

  // The window ruler: the display window as a span, the count window nested in it in the PSTH's amber.
  // Drag an edge to move it or the amber band to slide the count window; the number fields stay exact.
  const rulerSpan = () => Math.max(5, Math.ceil(Math.max(-S.win[0], S.win[1])));
  function drawRuler() {
    const R = rulerSpan(), pct = v => `${(v + R) / (2 * R) * 100}%`, span = (a, b) => `${(b - a) / (2 * R) * 100}%`;
    $('rWin').style.left = pct(S.win[0]); $('rWin').style.width = span(S.win[0], S.win[1]);
    $('rCw').style.left = pct(S.cw[0]); $('rCw').style.width = span(S.cw[0], S.cw[1]);
    $('rZero').style.left = pct(0);
    $('rLo').textContent = `−${R}`; $('rHi').textContent = `${R} s`;
  }
  function renderQuickFilters(M) {
    const T = M.T;
    const host = $('quickFilters');
    const key = JSON.stringify([S.mode, M.pre, M.post, S.filters, M.yoke?.key, isDark()]);
    if (D.quickFilters?.key === key && D.quickFilters.table === T && D.quickFilters.raster === M.raster) return;
    D.quickFilters = {key, table: T, raster: M.raster};
    const parts = [];
    const elig = M.elig || C.eligibility(M.raster, M.pre, M.post);
    for (const key of QUICK_FIELDS) {
      const col = T.byKey.get(key);
      if (!col) continue;
      const levels = C.fieldLevels(col);
      if (!levels || levels.length < 2) continue;
      const others = activeFilters(T).filter(f => f.k !== key);
      const mask = C.filterMask(T, others);
      const counts = new Map();
      const yoke = M.yoke;
      if (col.kind === 'cat') {
        const codes = col.codes, totals = new Uint32Array(col.levels.length + 1);
        for (let i = 0; i < T.n; i++) if (mask[i] && !elig[i] && (!yoke || yoke.ids.has(T.trial[i]))) totals[codes[i] + 1]++;
        totals.forEach((n, j) => {
          const k = C.levelKey(j ? col.levels[j - 1] : null);
          counts.set(k, (counts.get(k) || 0) + n);
        });
      } else for (let i = 0; i < T.n; i++) if (mask[i] && !elig[i] && (!yoke || yoke.ids.has(T.trial[i]))) {
        const k = C.levelKey(C.rawValue(col, i));
        counts.set(k, (counts.get(k) || 0) + 1);
      }
      const f = S.filters.find(x => x.k === key && x.v);
      const on = new Set(f ? f.v : []);
      const sem = SEM[key] || {};
      parts.push(`<div class="qf"><span>${esc(col.label)}</span><div class="chips">` + levels.map(l => {
        const c = counts.get(l.key) || 0;
        const color = sem[l.key] ? paint(sem[l.key]) : '';
        return `<button type="button" class="chip${on.has(l.key) ? ' on' : ''}${c ? '' : ' zero'}" data-qf="${esc(key)}" data-level="${esc(l.key)}"${color ? ` style="--c:${color}"` : ''}>${esc(l.key === C.MISSING ? 'missing' : C.formatLevel(key, l.value))} <small>${c}</small></button>`;
      }).join('') + '</div></div>');
    }
    host.innerHTML = parts.join('') || '<p class="pop-note" style="padding:0">No task or object fields for this alignment.</p>';
  }

  function filterText(f, T) {
    const col = T && T.byKey.get(f.k);
    const label = col ? col.label : C.fieldLabel(f.k);
    if (f.v) {
      const names = f.v.map(k => (k === C.MISSING ? 'missing' : col ? C.formatLevel(f.k, levelValue(col, k)) : k));
      return `<b>${esc(label)}</b>: ${esc(names.length > 3 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', ') || 'none')}`;
    }
    const [lo, hi] = f.r;
    return `<b>${esc(label)}</b>: ${lo !== null && lo !== undefined ? C.fmtNum(lo) : '−∞'} to ${hi !== null && hi !== undefined ? C.fmtNum(hi) : '∞'}`;
  }
  function levelValue(col, key) {
    if (key === C.MISSING) return null;
    if (col.kind === 'cat') { const l = col.levels.find(x => C.levelKey(x) === key); return l === undefined ? key : l; }
    return Number(key);
  }
  function renderFilterChips() {
    const T = D.tables.get(S.align);
    const chips = S.filters.map((f, idx) => {
      if (QUICK_FIELDS.includes(f.k) && f.v && T && T.byKey.has(f.k)) return '';
      const stale = T && !T.byKey.has(f.k);
      return `<span class="chip fchip${stale ? ' stale' : ''}" data-f="${idx}" role="button" tabindex="0" title="${stale ? 'Not available for this alignment — ignored' : 'Edit filter'}">${filterText(f, T)}${stale ? ' (n/a)' : ''}<button class="x" type="button" data-fx="${idx}" aria-label="Remove filter">×</button></span>`;
    }).join('');
    $('otherFilters').innerHTML = chips;
  }

  function renderMarkers() {
    $('markerList').innerHTML = S.markers.map(m => {
      const where = MARKER_MATCH_LABEL[m.match] || MARKER_MATCH_LABEL.trial;
      const occ = {nearest: 'nearest', first_after: 'first after', last_before: 'last before', all: 'all', first: 'first in trial', last: 'last in trial'}[m.occ] || m.occ;
      return `<div class="marker${m.off ? ' off' : ''}" style="--c:${paint(m.c)}"><i class="${m.end ? 'band' : ''}"></i><div><b>${esc(m.label || eventLabel(m.e))}</b><small>${esc(eventLabel(m.e))}${m.end ? ` → ${esc(eventLabel(m.end))}` : ''} · ${where} · ${occ}</small></div>` +
        `<button type="button" data-medit="${esc(m.id)}" title="Edit" aria-label="Edit marker">✎</button><button type="button" data-mdel="${esc(m.id)}" title="Remove" aria-label="Remove marker">×</button></div>`;
    }).join('');
    const inWin = [...new Set(S.refs.filter(r => r >= S.win[0] && r <= S.win[1]))].sort((a, b) => a - b);
    $('refList').innerHTML = S.refs.map((r, i) => `<span class="chip fchip">${S.mode === 'population' && inWin.includes(r) ? `<i class="glyph" aria-hidden="true">${SHAPE_GLYPH[shapeFor(r, inWin)]}</i>` : ''}` +
      `${C.fmtNum(r)} s<button class="x" type="button" data-rdel="${i}" aria-label="Remove line at ${C.fmtNum(r)} s">×</button></span>`).join('');
  }

  function renderPresets() {
    const T = D.tables.get(S.align);
    const avail = new Set(D.summary ? D.summary.events : []);
    // Presets take every occurrence in the window, like any new marker; the editor narrows them to a trial or object.
    const mk = [['object_visible_onset', 'object visible'], ['joystick_move_onset', 'joystick onset'], ['trial_initiation', 'trial initiation'],
      ['goal_release', 'goal release'], ['reward_valve_onset', 'reward'], ['object_outcome', 'outcome']].map(([e, label]) => [e, 'window', 'all', label]);
    $('markerPresets').innerHTML = mk.filter(([e]) => (avail.has(e) || e === 'object_outcome') && !S.markers.some(m => m.e === e))
      .map(([e, match, occ, label]) => `<button type="button" class="preset" data-mp="${e}|${match}|${occ}|${label}">+ ${esc(label)}</button>`).join('');
    const gp = [['world', null, 'world'], ['role', 'action', 'role × action'], ['world', 'previous_role', 'world × previous object'],
      ['role', 'world', 'role × world'], ['correct', null, 'correct / error'], ['order', null, 'object #']];
    $('groupPresets').innerHTML = T ? gp.filter(([a, b]) => T.byKey.has(a) && (!b || T.byKey.has(b)))
      .map(([a, b, label]) => `<button type="button" class="preset" data-gp="${a}|${b || ''}">${esc(label)}</button>`).join('') : '';
  }

  // ------------------------------------------------------------- popovers
  let popAnchor = null;
  function openPop(anchor, html, {wide = false} = {}) {
    const pop = $('popover');
    pop.innerHTML = html;
    pop.hidden = false;
    $('scrim').hidden = false;
    $('scrim').style.background = matchMedia('(max-width: 959px)').matches ? '' : 'transparent';
    pop.style.width = wide ? 'min(460px, calc(100vw - 24px))' : '';
    popAnchor = anchor;
    placePop();
    const search = pop.querySelector('input[type=search]');
    if (search && !matchMedia('(hover: none)').matches) search.focus();
  }
  function placePop() {
    const pop = $('popover');
    if (pop.hidden || !popAnchor || matchMedia('(max-width: 959px)').matches) { pop.style.left = ''; pop.style.top = ''; return; }
    const r = popAnchor.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    // Below the anchor if it fits, else above; if neither fits, keep the whole popover
    // (and its footer actions) inside the window rather than hanging off the bottom.
    let left = clamp(r.left, 12, innerWidth - w - 12), top = r.bottom + 6;
    if (top + h > innerHeight - 12) top = r.top - h - 6 >= 12 ? r.top - h - 6 : Math.max(12, innerHeight - 12 - h);
    pop.style.left = `${left}px`; pop.style.top = `${top}px`;
  }
  function closePop() { const anchor = popAnchor; hideFieldTip(); $('popover').hidden = true; $('scrim').hidden = true; popAnchor = null; if (anchor && anchor.isConnected) anchor.focus({preventScroll: true}); }
  const popHead = title => `<div class="pop-head"><h3>${esc(title)}</h3><button class="close" type="button" data-close aria-label="Close">×</button></div>`;

  // Inputs captured by buildPopModel, plus every fit input. Sort/axes/heatmap
  // choices are drawn directly, so they can redraw a current model without refitting.
  function popModelKey() {
    return JSON.stringify([S.session, S.roster, S.align, S.policy, S.win, S.cw, S.filters, S.color, S.style, S.qbins, S.hidden, S.markers, S.gstyle,
      S.bin, S.sigma, S.weight, S.method, S.scaling, S.ncomp, S.tdrFactors, S.tdrWin, S.worldCoding, S.fitGroups, S.fitSplit]);
  }
  function popFitIsCurrent() {
    return !!(S.mode === 'population' && D.popFit && D.popModel && D.popModelKey === popModelKey() && !$('figure').classList.contains('stale'));
  }
  function navOrderKey() { return JSON.stringify([popModelKey(), S.nsort, S.heatGroup]); }
  function unitList() {
    const order = D.navOrder && D.navOrder.key === navOrderKey() ? D.navOrder.ids : null;
    const list = C.populationUnitList(D.units, S.roster, order, S.unitQ, S.unitArea, S.unitStep === 'roster');
    return S.unitNoted ? list.filter(u => D.unitNotes?.units[String(u.id)]) : list;
  }
  async function refreshUnitNotes() {
    const sid = S.session, token = D.sessionToken, request = ++D.unitNotesRequest;
    if (!sid) return;
    try {
      const notes = await getJSON(`/api/explorer/unit-notes?${query({session: sid})}`);
      if (token !== D.sessionToken || request !== D.unitNotesRequest) return;
      if (!notes.available) throw new Error(notes.notices.join(' ') || 'Result Viewer notes are unavailable.');
      D.unitNotes = notes;
      D.unitNotesError = null;
    } catch (e) {
      if (token !== D.sessionToken || request !== D.unitNotesRequest) return;
      D.unitNotesError = e.message; // keep the last successful notes for this session
    }
    if (!$('popover').hidden && $('unitSearch')) {
      fillUnitItems($('unitSearch').value);
      renderUnitNotesStatus();
    }
  }
  function renderUnitNotesStatus() {
    const status = $('unitNotesStatus');
    if (!status) return;
    const count = Object.keys(D.unitNotes?.units || {}).length;
    const n = document.getElementById('unitNotedN');
    if (n) n.textContent = D.unitNotes ? count : '';
    // Only trouble is worth a line: an unreadable notebook, or what the server noticed about it.
    const text = [D.unitNotesError ? `${D.unitNotesError}${D.unitNotes ? ' Showing previously loaded notes.' : ''}` : '', ...(D.unitNotes?.notices || [])].filter(Boolean).join(' ');
    status.textContent = text; status.hidden = !text;
  }
  function openUnitPicker() {
    const areas = [...new Set(D.units.map(u => u.area).filter(Boolean))];
    const qs = [...new Set(D.units.map(u => String(u.quality).toLowerCase()))];
    const step = S.roster.length || S.unitStep === 'roster'
      ? `<div class="seg" id="unitStepSeg" aria-label="Units the arrows step through"><button type="button" data-ustep="all" class="${S.unitStep === 'roster' ? '' : 'on'}">All units</button>` +
        `<button type="button" data-ustep="roster" class="${S.unitStep === 'roster' ? 'on' : ''}">Roster <small>${S.roster.length}</small></button></div>` : '';
    const html = popHead('Choose a unit') +
      `<div class="pop-search">${step}<input type="search" id="unitSearch" placeholder="Search" aria-label="Search units by id, channel, area, note or tag" autocomplete="off">` +
      `<div class="chips">${qs.map(q => `<button type="button" class="chip${S.unitQ.includes(q) ? ' on' : ''}" data-uq="${esc(q)}">${esc(q.toUpperCase())}</button>`).join('')}` +
      `${areas.map(a => `<button type="button" class="chip${S.unitArea.includes(a) ? ' on' : ''}" data-ua="${esc(a)}">${esc(a)}</button>`).join('')}` +
      `<button type="button" class="chip${S.unitNoted ? ' on' : ''}" data-unoted aria-pressed="${S.unitNoted}" title="Units with Result Viewer notes">✎ Noted <small id="unitNotedN"></small></button></div></div>` +
      (!unitList().some(u => u.id === S.unit) ? '<div class="pop-note">The current unit is not in this list.</div>' : '') +
      `<div class="pop-note" id="unitNotesStatus" aria-live="polite" hidden></div>` +
      `<div class="pop-body" id="unitItems"></div>`;
    openPop($('unitBtn'), html);
    fillUnitItems('');
    renderUnitNotesStatus();
    refreshUnitNotes(); // re-read edits synced from Result Viewer each time the picker opens
  }
  function fillUnitItems(text) {
    const t = text.trim().toLowerCase();
    const list = unitList().filter(u => {
      const n = D.unitNotes?.units[String(u.id)];
      return !t || `${u.id} ch${u.peak_channel} ch ${u.peak_channel} ${u.area} ${u.quality} ${n ? `noted ${n.flag ? 'flagged' : ''} ${n.note} ${n.tags.join(' ')}` : ''}`.toLowerCase().includes(t);
    });
    $('unitItems').innerHTML = list.slice(0, 600).map(u => {
      const n = D.unitNotes?.units[String(u.id)];
      const details = n ? [n.flag ? '★ flagged' : '✎ noted', ...n.tags].join(' · ') : '';
      return `<button type="button" class="item${u.id === S.unit ? ' on' : ''}" data-unit="${u.id}"><span class="main"><b>unit ${u.id}${u.peak_channel !== null && u.peak_channel !== undefined ? ` · ch ${u.peak_channel}` : ''}</b><small>${esc(u.area || 'area ?')} · ${C.fmtNum(u.rate, 1)} spikes/s</small>` +
        (n ? `<small class="unit-note" title="${esc([details, n.note].join('\n'))}">${esc(details)}${n.note.trim() ? ` · ${esc(n.note)}` : ''}</small>` +
          (n.identity_warnings.length ? `<small class="unit-note-warning" title="${esc(n.identity_warnings.join('\n'))}">⚠ Saved unit metadata differs; possible re-sort</small>` : '') : '') +
        `</span><span class="q ${esc(String(u.quality).toLowerCase())}">${esc(u.quality)}</span></button>`;
    }).join('') ||
      '<div class="pop-note">No units match.</div>';
    const on = $('unitItems').querySelector('.on');
    if (on) on.scrollIntoView({block: 'center'});
  }

  function openAlignPicker() {
    const html = popHead('Align rasters to') + `<div class="pop-search"><input type="search" id="alignSearch" placeholder="Search" aria-label="Search events" autocomplete="off"></div><div class="pop-body" id="alignItems"></div>`;
    openPop($('alignBtn'), html);
    fillAlignItems('');
  }
  function fillAlignItems(text) {
    const t = text.trim().toLowerCase();
    const items = D.summary.alignments.filter(a => a.n > 0 && (!t || `${a.key} ${eventLabel(a.key)}`.toLowerCase().includes(t)));
    const item = a => `<button type="button" class="item${a.key === S.align ? ' on' : ''}" data-align="${esc(a.key)}" title="${esc(a.key)}"><span class="main"><b>${esc(eventLabel(a.key))}</b></span><span class="n">${a.n}</span></button>`;
    let html = '';
    if (!t) {
      const pinned = PINNED_ALIGN.map(k => items.find(a => a.key === k)).filter(Boolean);
      html += `<div class="pop-group">Common</div>${pinned.map(item).join('')}`;
    }
    for (const cat of CATEGORY_ORDER) {
      const list = items.filter(a => eventCategory(a.key) === cat && (t || !PINNED_ALIGN.includes(a.key)));
      if (list.length) html += `<div class="pop-group">${esc(cat)}</div>${list.map(item).join('')}`;
    }
    $('alignItems').innerHTML = html || '<div class="pop-note">No events match.</div>';
  }

  function openFieldPicker(anchor, onPick, title = 'Filter on…') {
    const T = D.tables.get(S.align);
    if (!T) return;
    openPop(anchor, popHead(title) + `<div class="pop-search"><input type="search" id="fieldSearch" placeholder="Search" aria-label="Search fields" autocomplete="off"></div><div class="pop-body" id="fieldItems"></div>`);
    const fill = text => {
      const t = text.trim().toLowerCase();
      let html = '';
      for (const g of FIELD_GROUP_ORDER) {
        const cols = T.columns.filter(c => fieldGroup(c) === g && (!t || `${c.key} ${c.label}`.toLowerCase().includes(t)));
        if (g === 'Common') cols.sort((a, b) => COMMON_FIELDS.indexOf(a.key) - COMMON_FIELDS.indexOf(b.key)); else cols.sort((a, b) => a.label.localeCompare(b.label));
        if (!cols.length) continue;
        html += `<div class="pop-group">${esc(g)}</div>` + cols.map(c => {
          const lv = C.fieldLevels(c);
          const info = lv ? lv.slice(0, 4).map(l => l.label).join(', ') + (lv.length > 4 ? ` +${lv.length - 4}` : '') : 'number';
          return `<button type="button" class="item" data-field="${esc(c.key)}"><span class="main"><b>${esc(c.label)}</b><small>${esc(info)}</small></span></button>`;
        }).join('');
      }
      $('fieldItems').innerHTML = html || '<div class="pop-note">No fields match.</div>';
    };
    fill('');
    $('fieldSearch').addEventListener('input', e => fill(e.target.value));
    $('fieldItems').addEventListener('click', e => { const b = e.target.closest('[data-field]'); if (b) onPick(b.dataset.field); });
  }

  // The grouping and sort menus list every field, so they open as a searchable list rather than
  // the native menu.  The <select> stays the holder of the value: the list is built from its
  // own options and a pick fires its ordinary change event.
  function openSelectPicker(sel, title) {
    if (!sel.options.length) return;
    openPop(sel, popHead(title) + `<div class="pop-search"><input type="search" id="pickSearch" placeholder="Search" aria-label="Search ${esc(title.toLowerCase())} options" autocomplete="off"></div><div class="pop-body" id="pickItems"></div>`);
    const item = o => `<button type="button" class="item${o.value === sel.value ? ' on' : ''}" data-pick="${esc(o.value)}"><span class="main"><b>${esc(o.textContent)}</b></span></button>`;
    const fill = text => {
      const t = text.trim().toLowerCase();
      const hit = o => !t || `${o.textContent} ${o.value}`.toLowerCase().includes(t);
      let html = '';
      for (const el of sel.children) {
        if (el.tagName === 'OPTGROUP') {
          const list = [...el.children].filter(hit);
          if (list.length) html += `<div class="pop-group">${esc(el.label)}</div>${list.map(item).join('')}`;
        } else if (hit(el)) html += item(el);
      }
      $('pickItems').innerHTML = html || '<div class="pop-note">No fields match.</div>';
      const on = !t && $('pickItems').querySelector('.on');
      if (on) on.scrollIntoView({block: 'center'});
    };
    const pick = value => { closePop(); if (sel.value !== value) { sel.value = value; sel.dispatchEvent(new Event('change', {bubbles: true})); } };
    fill('');
    $('pickSearch').addEventListener('input', e => fill(e.target.value));
    $('pickSearch').addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      const first = $('pickItems').querySelector('[data-pick]');
      if (first) { e.preventDefault(); pick(first.dataset.pick); }
    });
    $('pickItems').addEventListener('click', e => { const b = e.target.closest('[data-pick]'); if (b) pick(b.dataset.pick); });
  }
  // What an option means, shown beside the list while the pointer or keyboard focus is on it.
  // Field text comes from the session's field registry (the pipeline's definitions).
  const OPTION_TIPS = {
    '': 'No split: every selected event stays in one group on this control.',
    session: 'Rows in the order the events happened in the session.',
    count: 'Rows ordered by the number of spikes in the count window (the shaded span).',
  };
  function optionTip(value) {
    const T = D.tables.get(S.align);
    const col = T && T.byKey.get(value.replace(/^field:/, ''));
    if (col) {
      const lv = C.fieldLevels(col);
      const values = lv ? lv.slice(0, 6).map(l => l.key === C.MISSING ? 'missing' : l.label).join(', ') + (lv.length > 6 ? `, +${lv.length - 6} more` : '') : 'a number';
      return {title: col.label, text: col.description || 'No definition is recorded for this field.', values,
        timing: col.timing ? String(col.timing).replace(/_/g, ' ') : '', key: col.key};
    }
    if (value.startsWith('marker:')) return {title: 'Marker time', text: 'Rows ordered by when this marker happened relative to the alignment event.'};
    return value in OPTION_TIPS ? {title: value ? '' : 'None', text: OPTION_TIPS[value]} : null;
  }
  function hideFieldTip() { const tip = $('fieldTip'); if (tip) tip.hidden = true; }
  function showFieldTip(item) {
    const tip = $('fieldTip'), info = optionTip(item.dataset.field ?? item.dataset.pick);
    if (!info || matchMedia('(max-width: 959px)').matches) { hideFieldTip(); return; }
    tip.innerHTML = (info.title ? `<b>${esc(info.title)}</b>` : '') + `<p>${esc(info.text)}</p>` +
      (info.values ? `<small>Values: ${esc(info.values)}</small>` : '') +
      (info.timing ? `<small>Timing: ${esc(info.timing)}</small>` : '') +
      (info.key ? `<small class="key">${esc(info.key)}</small>` : '');
    tip.hidden = false;
    const p = $('popover').getBoundingClientRect(), r = item.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    const left = p.right + 8 + w <= innerWidth - 12 ? p.right + 8 : Math.max(12, p.left - 8 - w);
    tip.style.left = `${left}px`;
    tip.style.top = `${clamp(r.top, 12, Math.max(12, innerHeight - 12 - h))}px`;
  }
  function bindFieldTips() {
    const pop = $('popover'), at = e => e.target.closest && e.target.closest('.item[data-field], .item[data-pick]');
    pop.addEventListener('mouseover', e => { const item = at(e); if (item) showFieldTip(item); else hideFieldTip(); });
    pop.addEventListener('mouseleave', hideFieldTip);
    pop.addEventListener('focusin', e => { const item = at(e); if (item) showFieldTip(item); });
    let searchFrame = null;
    function fillSearch(el) {
      if (el.id === 'unitSearch') fillUnitItems(el.value);
      if (el.id === 'rosterSearch') { RF.text = el.value; fillRosterItems(); }
    }
    pop.addEventListener('input', hideFieldTip);
    pop.addEventListener('scroll', hideFieldTip, true);
  }
  function bindSelectPicker(id, title) {
    const sel = $(id), label = sel.closest('label');
    label.classList.add('picker');
    label.addEventListener('click', e => { e.preventDefault(); openSelectPicker(sel, title); });
    sel.addEventListener('keydown', e => {
      if (![' ', 'Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
      e.preventDefault(); openSelectPicker(sel, title);
    });
  }

  function openFilterEditor(anchor, key) {
    const T = D.tables.get(S.align);
    const col = T && T.byKey.get(key);
    if (!col) return;
    let idx = S.filters.findIndex(f => f.k === key);
    const levels = C.fieldLevels(col);
    if (idx < 0) {
      S.filters.push(levels ? {k: key, v: levels.map(l => l.key)} : {k: key, r: [null, null]});
      idx = S.filters.length - 1;
    } else if (levels ? !Array.isArray(S.filters[idx].v) : !Array.isArray(S.filters[idx].r)) {
      // Saved where this field had few values (a list of levels) and opened where it is continuous, or the
      // reverse: the old filter cannot be edited in this form, so start it again in the form the field has now.
      S.filters[idx] = levels ? {k: key, v: levels.map(l => l.key)} : {k: key, r: [null, null]};
    }
    const draw = () => {
      const f = S.filters[idx];
      const M = D.model;
      const others = activeFilters(T).filter(x => x !== f);
      const mask = C.filterMask(T, others);
      const elig = M ? C.eligibility(M.raster, M.pre, M.post) : new Uint8Array(T.n);
      let body = '';
      if (levels) {
        const counts = new Map();
        const yoke = M.yoke;
      if (col.kind === 'cat') {
        const codes = col.codes, totals = new Uint32Array(col.levels.length + 1);
        for (let i = 0; i < T.n; i++) if (mask[i] && !elig[i] && (!yoke || yoke.ids.has(T.trial[i]))) totals[codes[i] + 1]++;
        totals.forEach((n, j) => {
          const k = C.levelKey(j ? col.levels[j - 1] : null);
          counts.set(k, (counts.get(k) || 0) + n);
        });
      } else for (let i = 0; i < T.n; i++) if (mask[i] && !elig[i] && (!yoke || yoke.ids.has(T.trial[i]))) {
        const k = C.levelKey(C.rawValue(col, i));
        counts.set(k, (counts.get(k) || 0) + 1);
      }
        const on = new Set(f.v);
        body = `<div class="editor"><div class="chips">${levels.map(l => `<button type="button" class="chip${on.has(l.key) ? ' on' : ''}" data-lv="${esc(l.key)}">${esc(l.key === C.MISSING ? 'missing' : l.label)} <small>${counts.get(l.key) || 0}</small></button>`).join('')}</div>` +
          `<div class="chips"><button type="button" class="preset" data-lvall>all</button><button type="button" class="preset" data-lvnone>none</button><button type="button" class="preset" data-lvinv>invert</button></div>` +
          `${fieldDefinition(col)}</div>`;
      } else {
        const vals = [];
        for (let i = 0; i < T.n; i++) if (mask[i] && !elig[i] && !Number.isNaN(col.data[i])) vals.push(col.data[i]);
        vals.sort((a, b) => a - b);
        const lo = vals[0], hi = vals[vals.length - 1];
        const nb = 24, hist = new Array(nb).fill(0);
        vals.forEach(v => { hist[Math.min(nb - 1, Math.floor((v - lo) / ((hi - lo) || 1) * nb))]++; });
        const hmax = Math.max(1, ...hist);
        const [a, b] = f.r;
        const inR = j => { const c = lo + (j + 0.5) * (hi - lo) / nb; return (a === null || c >= a) && (b === null || c <= b); };
        body = `<div class="editor"><div class="hist">${hist.map((h, j) => `<i class="${inR(j) ? 'in' : ''}" style="height:${Math.max(2, h / hmax * 100)}%"></i>`).join('')}</div>` +
          `<div class="range"><input type="number" id="rLo" step="any" placeholder="${C.fmtNum(lo)}" value="${a ?? ''}"><span>to</span><input type="number" id="rHi" step="any" placeholder="${C.fmtNum(hi)}" value="${b ?? ''}"></div>` +
          `${fieldDefinition(col)}</div>`;
      }
      $('popover').innerHTML = popHead(col.label) + `<div class="pop-body">${body}</div><div class="pop-foot"><button type="button" class="small" data-fdel>Remove filter</button><button type="button" class="primary" data-close>Done</button></div>`;
      placePop();
      const apply = () => { renderFilterChips(); changed(); };
      $('popover').querySelectorAll('[data-lv]').forEach(b => b.addEventListener('click', () => {
        const set = new Set(f.v); set.has(b.dataset.lv) ? set.delete(b.dataset.lv) : set.add(b.dataset.lv);
        f.v = levels.map(l => l.key).filter(k => set.has(k)); apply(); draw();
      }));
      const q = sel => $('popover').querySelector(sel);
      if (q('[data-lvall]')) q('[data-lvall]').addEventListener('click', () => { f.v = levels.map(l => l.key); apply(); draw(); });
      if (q('[data-lvnone]')) q('[data-lvnone]').addEventListener('click', () => { f.v = []; apply(); draw(); });
      if (q('[data-lvinv]')) q('[data-lvinv]').addEventListener('click', () => { const s = new Set(f.v); f.v = levels.map(l => l.key).filter(k => !s.has(k)); apply(); draw(); });
      const num = el => (el.value === '' ? null : Number(el.value));
      if ($('rLo')) ['rLo', 'rHi'].forEach(id => $(id).addEventListener('change', () => { f.r = [num($('rLo')), num($('rHi'))]; apply(); draw(); }));
      q('[data-fdel]').addEventListener('click', () => { S.filters = S.filters.filter(x => x !== f); closePop(); renderFilterChips(); changed(); });
    };
    openPop(anchor, '');
    draw();
    renderFilterChips(); changed();
  }

  // A field's meaning and timing are scientific content: kept, one click away.
  function fieldDefinition(col) {
    const text = `${col.description || ''}${col.timing ? ` Timing: ${String(col.timing).replace(/_/g, ' ')}.` : ''}`.trim();
    return text ? `<details class="field-def"><summary aria-label="Definition of ${esc(col.label)}">ⓘ</summary><p>${esc(text)}</p></details>` : '';
  }
  function eventOptions(selected, {none = null} = {}) {
    const evs = (D.summary ? D.summary.events : []).concat(['object_outcome']);
    let html = none ? `<option value="">${esc(none)}</option>` : '';
    for (const cat of CATEGORY_ORDER) {
      const list = [...new Set(evs.filter(e => eventCategory(e) === cat))].sort((a, b) => eventLabel(a).localeCompare(eventLabel(b)));
      if (list.length) html += `<optgroup label="${esc(cat)}">${list.map(e => `<option value="${esc(e)}"${e === selected ? ' selected' : ''}>${esc(eventLabel(e))}</option>`).join('')}</optgroup>`;
    }
    return html;
  }
  function newMarkerId() { let k = 1; while (S.markers.some(m => m.id === `m${k}`)) k++; return `m${k}`; }
  function addMarker(e, match, occ, label) {
    const m = {id: newMarkerId(), e, match: match || 'window', occ: occ || 'all',
      label: label || eventLabel(e), c: MARKER_COLORS[S.markers.length % MARKER_COLORS.length]};
    S.markers.push(m);
    renderStructure(); changed({data: true});
    return m;
  }
  function openMarkerEditor(anchor, id) {
    let m = S.markers.find(x => x.id === id);
    if (!m) m = addMarker('object_visible_onset');
    const seg = (key, opts) => `<div class="seg" data-mkey="${key}">${opts.map(([v, l]) => `<button type="button" data-v="${v}" class="${m[key] === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    const draw = () => {
      $('popover').innerHTML = popHead('Marker') + `<div class="pop-body"><div class="editor">` +
        `<label class="row"><span>Event</span><select id="mkEvent">${eventOptions(m.e)}</select></label>` +
        `<div class="row"><span>Match</span>${seg('match', MARKER_MATCHES.map(v => [v, MARKER_MATCH_LABEL[v]]))}</div>` +
        `<div class="row"><span>Occurrence</span>${seg('occ', [['nearest', 'nearest'], ['first_after', 'first after'], ['last_before', 'last before'], ['all', 'all']])}</div>` +
        `<label class="row"><span>Shade until</span><select id="mkEnd">${eventOptions(m.end || '', {none: 'none'})}</select></label>` +
        `<label class="row"><span>Label</span><input type="text" id="mkLabel" value="${esc(m.label || '')}" placeholder="${esc(eventLabel(m.e))}"></label>` +
        `<div class="row"><span>Colour</span><div class="swatches">${MARKER_COLORS.map(c => `<button type="button" class="swatch${m.c === c ? ' on' : ''}" data-sw="${c}" style="--c:${paint(c)}" aria-label="colour"></button>`).join('')}</div></div>` +
        `</div></div><div class="pop-foot"><button type="button" class="small" data-mdel="${esc(m.id)}">Remove</button><button type="button" class="small" data-mtoggle>${m.off ? 'Show' : 'Hide'}</button><button type="button" class="primary" data-close>Done</button></div>`;
      placePop();
      const pop = $('popover');
      const upd = () => { renderMarkers(); renderStructure(); changed({data: true}); };
      $('mkEvent').addEventListener('change', e => { const old = eventLabel(m.e); m.e = e.target.value; if (!m.label || m.label === old) m.label = eventLabel(m.e); upd(); draw(); });
      $('mkEnd').addEventListener('change', e => { m.end = e.target.value || undefined; upd(); });
      $('mkLabel').addEventListener('input', e => { m.label = e.target.value; renderMarkers(); changed(); });
      pop.querySelectorAll('[data-mkey] button').forEach(b => b.addEventListener('click', () => { m[b.parentElement.dataset.mkey] = b.dataset.v; upd(); draw(); }));
      pop.querySelectorAll('[data-sw]').forEach(b => b.addEventListener('click', () => { m.c = b.dataset.sw; upd(); draw(); }));
      pop.querySelector('[data-mtoggle]').addEventListener('click', () => { m.off = !m.off; upd(); draw(); });
    };
    openPop(anchor, '');
    draw();
  }

  const STYLE_COLORS = ['#2b8a3e', '#8fcf9c', '#6741d9', '#b197fc', '#e03131', '#f4a3a3', '#1c7ed6', '#f08c00', '#0c8599', '#d6336c', '#495057', INK];
  // The legend on screen belongs to the population model in that mode; its group keys carry no panel level.
  const legendModel = () => (S.mode === 'population' ? D.popModel : D.model);
  function openGroupStyle(anchor, key) {
    const M = legendModel(), g = M && M.grouping.groups.find(x => x.key === key);
    if (!g) return;
    const own = S.gstyle[key] || {};
    const dashIdx = Number.isInteger(own.d) ? own.d : g.styleIndex % DASHES.length;
    const html = popHead(g.label) + `<div class="pop-body"><div class="editor">` +
      `<div class="row"><span>Colour</span><div class="swatches">${STYLE_COLORS.map(c => `<button type="button" class="swatch${own.c === c ? ' on' : ''}" data-gsc="${c}" style="--c:${paint(c)}" aria-label="colour"></button>`).join('')}</div></div>` +
      `<div class="row"><span>Line</span><div class="chips">${DASHES.map((d, i) => `<button type="button" class="chip${i === dashIdx ? ' on' : ''}" data-gsd="${i}" style="--c:var(--accent)"><svg viewBox="0 0 34 8" width="34" height="8"><line x1="1" x2="33" y1="4" y2="4" stroke="currentColor" stroke-width="2.2"${d ? ` stroke-dasharray="${d}"` : ''}/></svg></button>`).join('')}</div></div>` +
      `</div></div><div class="pop-foot"><button type="button" class="small" data-gsreset>Reset style</button><button type="button" class="small" data-gsonly>Show only this</button><button type="button" class="primary" data-close>Done</button></div>`;
    openPop(anchor, html);
    const pop = $('popover');
    const set = patch => { S.gstyle[key] = {...(S.gstyle[key] || {}), ...patch}; changed(); openGroupStyle(anchor, key); };
    pop.querySelectorAll('[data-gsc]').forEach(b => b.addEventListener('click', () => set({c: b.dataset.gsc})));
    pop.querySelectorAll('[data-gsd]').forEach(b => b.addEventListener('click', () => set({d: Number(b.dataset.gsd)})));
    pop.querySelector('[data-gsreset]').addEventListener('click', () => { delete S.gstyle[key]; changed(); closePop(); });
    pop.querySelector('[data-gsonly]').addEventListener('click', () => { S.hidden = M.grouping.groups.map(x => x.key).filter(k => k !== key); changed(); closePop(); });
  }

  async function openViews() {
    let found = null, cfg = null;
    try { found = await getJSON('/api/findings'); } catch (e) { found = null; }
    try { cfg = await getJSON('/api/configs'); } catch (e) { cfg = null; }   // an older server has no config route: no section
    D.findings = found ? found.findings : [];
    D.configs = cfg && Array.isArray(cfg.configs) ? cfg.configs : [];
    const findingsHtml = found === null ? '<div class="pop-note">Findings are unavailable on this server.</div>'
      : D.findings.length ? D.findings.slice(0, 6).map((f, i) => `<button type="button" class="item" data-finding="${i}"><span class="main"><b>${esc(f.title)}</b>` +
          `<small>${esc(findingLine(f))}</small></span><span class="st st-${esc(f.status)}">${esc(f.status)}</span></button>`).join('') +
        (D.findings.length > 6 ? `<a class="item" href="/findings/"><span class="main"><b>All ${D.findings.length} findings…</b></span></a>` : '')
      : '<div class="pop-note">No findings yet.</div>';
    const html = popHead('Views') + `<div class="pop-body"><div class="pop-group">Templates</div>` +
      TEMPLATES.map((t, i) => `<button type="button" class="item" data-tpl="${i}" title="${esc(t.hint)}"><span class="main"><b>${esc(t.name)}</b></span></button>`).join('') +
      configsHtml(cfg) +
      `<div class="pop-group">Findings</div>${findingsHtml}</div>` +
      `<div class="pop-foot" style="flex-wrap:wrap"><button type="button" class="small" data-copylink>Copy link</button><button type="button" class="small" data-openconfig>Open config file…</button><a class="small" href="/findings/">All findings</a><button type="button" class="primary" data-savefinding${found === null ? ' disabled' : ''}>Save finding…</button></div>`;
    openPop($('viewsBtn').offsetParent ? $('viewsBtn') : $('menuBtn'), html, {wide: true});
  }
  // Config files: JSON view states kept in the repository (see electro_gui/configs.py), listed under their `group`.
  function configsHtml(cfg) {
    if (!cfg) return '';
    const grouped = D.configs.some(c => c.group);
    let last = null;
    const items = D.configs.map((c, i) => {
      const head = grouped && c.group !== last ? `<div class="pop-sub">${esc(c.group || 'Other')}</div>` : '';
      last = c.group;
      return `${head}<button type="button" class="item" data-cfg="${i}" title="${esc(c.note ? `${c.file} — ${c.note}` : c.file)}"><span class="main"><b>${esc(c.title)}</b><small>${esc(c.hint || summarizeState(c.state))}</small></span></button>`;
    }).join('');
    const bad = (cfg.errors || []).slice(0, 3).map(x => `${x.file}: ${String(x.error).slice(0, 90)}`).join(' · ');
    return `<div class="pop-group">Config files</div>` +
      (items || '<div class="pop-note">No config files found under --config-dir.</div>') +
      (bad ? `<div class="pop-note">Skipped ${(cfg.errors || []).length} unreadable file(s): ${esc(bad)}</div>` : '');
  }
  // The three shapes electro_gui/configs.py accepts: a config, a GUI settings export, a bare state.
  function readConfigObject(obj, name) {
    const stem = String(name || 'config').replace(/\.json$/i, '');
    const plain = o => o && typeof o === 'object' && !Array.isArray(o);
    if (!plain(obj)) throw new Error('the top level is not a JSON object');
    if ('electro_gui_config' in obj) {
      if (obj.electro_gui_config !== 1) throw new Error(`unsupported electro_gui_config version ${JSON.stringify(obj.electro_gui_config)}`);
      if (!plain(obj.state)) throw new Error('"state" must be an object');
      return {title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : stem, state: obj.state};
    }
    if ('state' in obj) {
      if (plain(obj.state) && typeof obj.tool === 'string') return {title: stem, state: obj.state};
      throw new Error('it has a "state" key but is neither a config ("electro_gui_config": 1) nor a GUI settings export');
    }
    if ('align' in obj || 'unit' in obj) return {title: stem, state: obj};
    throw new Error('not an electro_gui config, GUI settings export or bare view state');
  }
  // Only known state keys are taken (title, hint, ... never enter S) and the result goes through sanitize() in applyView.
  // A config that names no session or unit keeps the current ones; an unavailable session is refused before anything changes.
  async function applyConfig(title, raw) {
    const state = {};
    for (const k of Object.keys(DEFAULTS)) if (k in raw) state[k] = clone(raw[k]);
    if (typeof state.session !== 'string') state.session = S.session;
    if (!Number.isInteger(state.unit)) state.unit = S.unit;
    if (!state.session || !D.catalog.some(s => s.id === state.session)) { toast(`Config “${title}”: session ${state.session || '(none)'} is not available on this server.`, true); return false; }
    toast(`Config: ${title}`);
    // Same session: a raster or table not fetched yet can take a minute while the old figure stays up under a 2 px bar.
    // A different session shows its own opening card straight away.
    if (D.summary) showLoading(`Opening ${title}`, 'Applying the saved settings…');
    await applyView({state});
    return true;
  }
  // A config is slow to open in three places: reading the file (it may sit in a cloud folder), verifying a session's NWB,
  // fetching a raster. The first and last leave the old figure up as if nothing had happened, so say what is going on
  // from the moment a file is chosen, and put the figure back when nothing was applied.
  async function openConfigFile(file) {
    const covered = !!D.summary;   // with no session loaded there is no figure to cover, and a session still opening shows its own card
    if (covered) showLoading(`Opening ${file.name}`, 'Reading the file…');
    let applied = false;
    try {
      if (file.size > 256 * 1024) throw new Error('the file is larger than 256 KiB');
      let obj;
      try { obj = JSON.parse(await file.text()); } catch (e) { throw new Error(`invalid JSON (${e.message})`); }
      const c = readConfigObject(obj, file.name);
      applied = await applyConfig(c.title, c.state);
    } catch (e) { toast(`Could not open ${file.name}: ${e.message}`, true); }
    if (covered && !applied) schedule();
  }
  function summarizeState(s) {
    if (!s) return '';
    return [Number.isInteger(s.unit) ? `unit ${s.unit}` : '', eventLabel(s.align || ''), [s.color, s.style].filter(Boolean).map(k => C.fieldLabel(k)).join(' × ')].filter(Boolean).join(' · ');
  }
  // ------------------------------------------------------------- findings
  // A finding is this figure saved with a title, optional notes, tags and a status, its exact settings, the
  // numbers it shows and a picture of it (electro_gui/findings.py).  Reopening one redraws it and compares.
  const STATUSES = ['lead', 'checking', 'supported', 'dropped'];
  const r4 = v => (Number.isFinite(v) ? Number(v.toFixed(4)) : null);
  const unitPrint = u => (u ? {id: u.id, peak_channel: u.peak_channel ?? null, area: u.area ?? null, quality: u.quality ?? null, n_spikes: u.n_spikes ?? null} : null);
  function findingLine(f) {
    const st = f.state || {};
    const who = st.mode === 'population' ? `${(st.roster || []).length} neurons` : `unit ${st.unit}`;
    return [shortSession(st.session || ''), who, eventLabel(st.align || ''), (f.saved_at || '').slice(0, 10)].filter(Boolean).join(' · ');
  }
  // Why the figure cannot be saved as a finding right now ('' when it can).  It must be drawn, for the current
  // settings, with nothing still loading or fitting, so the picture, the settings and the numbers agree.
  function figureReady() {
    if (D.fatal || !D.summary) return 'no session is open';
    const fig = $('figure');
    if (!$('empty').hidden || !fig.querySelector('svg') || !D.figMeta) return 'there is no figure to save';
    if (fig.classList.contains('stale')) return 'the figure is still updating';
    if (S.mode === 'population') return popFitIsCurrent() ? '' : 'the fit has not finished';
    return D.model && D.model.rows.length ? '' : 'there is no figure to save';
  }
  /**
   * What a finding rests on, read off the figure as drawn: the data's identity (session, NWB checksum, the unit's
   * channel, area, quality and spike count, or every neuron's), the support line and each shown group's events,
   * trials and count-window rate (population: the fit's diagnostics).  It runs when a finding is saved and again
   * when it is reopened, and C.compareEvidence names every difference.  Nothing here is new arithmetic.
   */
  function evidence() {
    const src = D.summary.source || {}, pop = S.mode === 'population';
    const M = pop ? D.popModel : D.model;
    const trials = new Set(); M.visible.forEach(g => g.rows.forEach(i => trials.add(M.T.trial[i])));
    const support = {events: M.visible.reduce((a, g) => a + g.rows.length, 0), trials: trials.size, filtered_out: M.filtered,
      not_stable_or_complete: M.excl[1] + M.excl[2], window_leaves_stable_run: M.excl[3],
      in_hidden_groups: M.grouping.groups.filter(g => g.hidden).reduce((a, g) => a + g.rows.length, 0),
      yoked_trials: M.yoke ? {first: M.yoke.from, last: M.yoke.to} : null};
    const out = {schema: 1, mode: S.mode, session_id: D.summary.session_id, source: {sha256: src.sha256 || null, size_bytes: src.size_bytes ?? null},
      title: D.figMeta.title, subtitle: D.figMeta.subtitle, alignment: S.align, policy: S.policy, window_s: S.win.slice(),
      count_window_s: S.cw.slice(), weighting: S.weight, support};
    if (!pop) {
      out.unit = unitPrint(M.unit);
      out.groups = M.visible.map(g => ({label: g.label, panel: g.panelLabel || null, events: g.psth.events, trials: g.psth.trials,
        rate_hz: r4(g.rate.mean), rate_sem_hz: r4(g.rate.sem), n: g.rate.n}));
      return out;
    }
    const fit = D.popFit, shownKeys = new Set(M.visible.map(g => g.key));
    support.neurons = fit.active_unit_ids.length; support.common_trials = M.common; out.training = fit.training;
    out.roster = S.roster.map(id => unitPrint(D.unitMap.get(id)) || {id});
    out.groups = fit.groups.filter(g => shownKeys.has(g.key)).map(g => ({label: g.label, panel: null, events: g.events, trials: g.trials}));
    out.fit = {method: fit.method, scaling: fit.scaling, components: fit.components, rank: fit.rank, fit_rows: fit.fit_rows,
      common_trials: fit.common_trials, dropped_constant_units: fit.dropped_constant_units || [], converged: fit.converged, warnings: fit.warnings || [],
      explained_variance_ratio: Array.isArray(fit.explained_variance_ratio) ? fit.explained_variance_ratio.map(r4) : null,
      component_r2: (fit.component_r2 || []).map(r4), reconstruction_r2: r4(fit.reconstruction_r2)};
    return out;
  }
  const dataURL = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
  // The settings, the numbers and the picture, all from one drawing of the figure for the current S.
  async function captureFinding() {
    render();
    const why = figureReady();
    if (why) throw new Error(why);
    const state = clone(S), ev = evidence(), svg = S.mode === 'population' ? popExportSVG() : exportSVG();
    return {state, evidence: ev, thumbnail: await dataURL(await svgToPng(svg, 1.5))};
  }
  function suggestTitle() {
    if (S.mode === 'population') return `${$('title').textContent} · ${eventLabel(S.align)}`;
    const u = D.units.find(x => x.id === S.unit);
    return `${unitName(u)} · ${eventLabel(S.align)}${S.color ? ` · ${C.fieldLabel(S.color)}` : ''}${S.style ? ` × ${C.fieldLabel(S.style)}` : ''}`;
  }
  let findingDraft = null;   // what was typed in the save dialog: survives closing it, cleared once saved
  async function openSaveFinding() {
    closePop();
    render();
    const why = figureReady();
    if (why) { toast(`Nothing to save yet: ${why}.`, true); return; }
    const draft = {title: suggestTitle(), note: '', tags: '', status: STATUSES[0], ...(findingDraft || {})};
    if (findingDraft && !findingDraft.titleEdited) draft.title = suggestTitle();
    let used = [];
    try {
      const counts = new Map();
      for (const f of (await getJSON('/api/findings')).findings) for (const t of f.tags || []) counts.set(t, (counts.get(t) || 0) + 1);
      used = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 14).map(x => x[0]);
    } catch (e) { /* tag suggestions only */ }
    const anchor = $('saveBtn').offsetParent ? $('saveBtn') : $('menuBtn');
    openPop(anchor, popHead('Save finding') + `<form class="editor finding-form" id="findingForm">` +
      `<label class="row"><span>Title</span><input type="text" id="fTitle" maxlength="200" required value="${esc(draft.title)}"></label>` +
      `<label class="row"><span>Notes</span><textarea id="fNote" rows="5" maxlength="20000">${esc(draft.note)}</textarea></label>` +
      `<div class="row"><span>Tags</span><div class="tag-field" id="fTagField"><span id="fTagChips"></span><input type="text" id="fTagInput" autocomplete="off" aria-label="Add a tag"></div>` +
      `<input type="hidden" id="fTags" value="${esc(draft.tags)}"></div>` +
      (used.length ? `<div class="chips tag-picks">${used.map(t => `<button type="button" class="chip" data-addtag="${esc(t)}">+ ${esc(t)}</button>`).join('')}</div>` : '') +
      `<div class="row"><span>Status</span><div class="seg" id="fStatus">${STATUSES.map(st => `<button type="button" data-st="${st}" class="${st === draft.status ? 'on' : ''}">${st}</button>`).join('')}</div></div>` +
      `<div class="pop-foot" style="padding:0;border:0"><button type="button" class="small" data-close>Cancel</button><button type="submit" class="primary" id="fSave">Save finding</button></div></form>`, {wide: true});
    const form = $('findingForm');
    // Tags are chips: Enter or a comma turns what is typed into one; Backspace in an empty box takes the last one back.
    // The hidden #fTags keeps the comma list the server and the draft have always used.
    const tagList = () => $('fTags').value.split(',').map(t => t.trim()).filter(Boolean);
    const drawTags = () => {
      $('fTagChips').innerHTML = tagList().map((t, i) => `<span class="chip on">${esc(t)}<button type="button" class="x" data-tagx="${i}" aria-label="Remove tag ${esc(t)}">×</button></span>`).join('');
    };
    const addTags = text => {
      const have = tagList();
      for (const t of text.split(',').map(x => x.trim()).filter(Boolean)) if (!have.some(h => h.toLowerCase() === t.toLowerCase())) have.push(t);
      $('fTags').value = have.join(', '); drawTags();
    };
    const commitTyped = () => { const inp = $('fTagInput'); if (inp.value.trim()) { addTags(inp.value); inp.value = ''; } };
    drawTags();
    const read = () => {
      commitTyped();
      return {title: $('fTitle').value, note: $('fNote').value, tags: $('fTags').value, status: (form.querySelector('[data-st].on') || {dataset: {st: STATUSES[0]}}).dataset.st};
    };
    const keep = () => { findingDraft = {...read(), titleEdited: (findingDraft && findingDraft.titleEdited) || $('fTitle').value !== draft.title}; };
    form.addEventListener('input', e => {
      if (e.target.id !== 'fTagInput') keep();
      else if (e.target.value.includes(',')) { commitTyped(); keep(); }
    });
    $('fTagInput').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); commitTyped(); keep(); }
      else if (e.key === 'Backspace' && !e.target.value) { const have = tagList(); have.pop(); $('fTags').value = have.join(', '); drawTags(); keep(); }
    });
    $('fTagInput').addEventListener('blur', () => { commitTyped(); keep(); });
    $('fTagField').addEventListener('click', e => {
      const x = e.target.closest('[data-tagx]');
      if (x) { const have = tagList(); have.splice(Number(x.dataset.tagx), 1); $('fTags').value = have.join(', '); drawTags(); keep(); return; }
      $('fTagInput').focus();
    });
    form.querySelectorAll('[data-st]').forEach(b => b.addEventListener('click', () => { form.querySelectorAll('[data-st]').forEach(x => x.classList.toggle('on', x === b)); keep(); }));
    form.querySelectorAll('[data-addtag]').forEach(b => b.addEventListener('click', () => { addTags(b.dataset.addtag); keep(); }));
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const btn = $('fSave'), typed = read();
      btn.disabled = true; btn.textContent = 'Saving…';
      let saved;
      try {
        const snap = await captureFinding();
        saved = await getJSON('/api/findings', {method: 'POST', headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({...typed, tags: typed.tags.split(','), ...snap})});
        findingDraft = null;
      } catch (err) {
        keep();
        btn.disabled = false; btn.textContent = 'Save finding';
        toast(`Could not save the finding: ${err.message}. Your text is kept.`, true);
        return;
      }
      // Still the open dialog: say where the file is.  Closed or replaced meanwhile: a toast does.
      if ($('findingForm') === form && !$('popover').hidden) showSavedFinding(saved);
      else toast(`Saved finding “${saved.title}” in ${saved.path}.`);
    });
    if (!matchMedia('(hover: none)').matches) { $('fTitle').focus(); $('fTitle').select(); }
  }
  // Copy to the clipboard; where the browser refuses (a plain-http LAN address), select the text so ⌘C works.
  async function copyText(text, field) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* insecure origin or denied */ }
    const range = document.createRange(), sel = getSelection();
    range.selectNodeContents(field); sel.removeAllRanges(); sel.addRange(range);
    try { return document.execCommand('copy'); } catch (e) { return false; }
  }
  // The save dialog once the finding is written: where its JSON file is (the picture is beside it), to copy, or
  // to select in Finder when this page is open on the Mac that holds the file (the server says so: can_reveal).
  function showSavedFinding(saved) {
    const path = saved.path || '', id = encodeURIComponent(saved.id);
    $('popover').innerHTML = popHead('Finding saved') + `<div class="editor finding-saved">` +
      `<p>Saved “${esc(saved.title)}”.</p>` +
      `<div class="row"><span>File</span><code class="file-path" id="fPath" title="${esc(saved.id)}.png is beside it">${esc(path)}</code></div>` +
      `<div class="saved-actions"><button type="button" class="small" id="fCopy">Copy path</button>` +
      (saved.can_reveal ? `<button type="button" class="small" id="fReveal">Show in Finder</button>` : '') + `</div>` +
      `<div class="pop-foot" style="padding:0;border:0"><a class="small" href="/findings/#${id}">Notes &amp; edit</a><button type="button" class="primary" data-close>Done</button></div></div>`;
    $('fCopy').addEventListener('click', async () => {
      toast(await copyText(path, $('fPath')) ? 'Path copied.' : 'Could not copy; the path is selected, press ⌘C.');
    });
    const reveal = $('fReveal');
    if (reveal) reveal.addEventListener('click', async () => {
      reveal.disabled = true;
      try {
        await getJSON(`/api/findings/${id}/reveal`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'});
        toast('Shown in Finder.');
      } catch (err) { toast(`Could not show it in Finder: ${err.message}`, true); }
      reveal.disabled = false;
    });
    placePop();
  }

  // Reopening.  The view is restored through the page's own checks, every setting it could not restore is listed,
  // and once the figure is drawn its numbers are measured again and compared with the saved ones.
  const NOT_RESTORED = new Set(['session', 'unit', 'align', 'roster', 'mode']);
  const STATE_LABELS = {align: 'alignment', roster: 'neurons', win: 'window', cw: 'count window', bin: 'bin width', sigma: 'smoothing σ',
    weight: 'averaging', err: 'error band', policy: 'trials', filters: 'filters', color: 'colour', style: 'line style', panel: 'panels',
    hidden: 'hidden groups', sort: 'row order', nsort: 'neuron order', axes: 'trajectory axes', ncomp: 'components', method: 'method'};
  let openedFinding = null;   // the finding whose bar is shown: {finding, pending, changes, diff, failed, refused, key, diverged}
  async function openFinding(f) {
    closePop();
    if (!f || !f.state || !D.catalog.some(s => s.id === f.state.session)) {
      openedFinding = {finding: f || {}, refused: `Its session ${f && f.state ? f.state.session : '(none)'} is not on this server, so nothing was changed.`};
      renderFindingBar();
      return false;
    }
    const state = {};   // keys this version knows; any other is reported, as a config file's would be dropped
    for (const k of Object.keys(DEFAULTS)) if (k in f.state) state[k] = clone(f.state[k]);
    openedFinding = {finding: f, pending: true, changes: [], diff: null};
    renderFindingBar();
    $('empty').hidden = true;   // the previous view's empty card is not this finding's
    stopPlay(); hideTip();
    S = sanitize(state);
    if (!D.summary || D.summary.session_id !== S.session) { saveState(); await selectSession(S.session); }
    else { fitStateToSession(D.summary); afterBigChange(); }
    schedule();
    return true;
  }
  // Called after every render: completes a pending comparison, then watches for the view moving away from it.
  function checkFinding() {
    const o = openedFinding;
    if (!o || o.refused) return;
    if (o.pending) {
      const why = figureReady();
      if (why) {
        // An empty or error card once nothing is loading or fitting, not a figure still on its way.
        if (D.fatal || (D.summary && !$('empty').hidden && !D.inflight.size && !D.fitPending)) {
          o.pending = false;
          o.failed = D.fatal || ($('empty').querySelector('h3') || {}).textContent || why;
          o.changes = C.stateChanges(o.finding.state, S);
          renderFindingBar();
        }
        return;
      }
      o.pending = false;
      o.changes = C.stateChanges(o.finding.state, S);
      o.diff = C.compareEvidence(o.finding.evidence, evidence());
      o.key = C.stableJSON(S);
      renderFindingBar();
      return;
    }
    const diverged = !!o.key && C.stableJSON(S) !== o.key;
    if (diverged !== !!o.diverged) { o.diverged = diverged; renderFindingBar(); }
  }
  function stateText(c) {
    const show = v => (v === null || v === undefined ? 'none' : typeof v === 'object' ? JSON.stringify(v).slice(0, 80) : String(v));
    if (c.now === undefined) return `the setting “${c.key}” is not used by this version of electro_gui (saved as ${show(c.saved)})`;
    if (c.key === 'unit') return `unit ${c.saved} is not in this NWB; the figure shows unit ${c.now}`;
    if (c.key === 'align') return `the alignment ${eventLabel(c.saved)} is not in this session; the figure is aligned to ${eventLabel(c.now)}`;
    if (c.key === 'roster') {
      const gone = (c.saved || []).filter(id => !(c.now || []).includes(id));
      return `neuron${gone.length > 1 ? 's' : ''} ${gone.join(', ')} ${gone.length > 1 ? 'are' : 'is'} not in this NWB and left the population`;
    }
    if (c.key === 'markers') {
      const gone = (c.saved || []).filter(m => !(c.now || []).some(n => n.id === m.id)).map(m => m.label || eventLabel(m.e));
      return gone.length ? `marker${gone.length > 1 ? 's' : ''} ${gone.join(', ')} dropped: this session does not record the event` : `markers changed: ${show(c.saved)} → ${show(c.now)}`;
    }
    return `${STATE_LABELS[c.key] || c.key} was reset: saved ${show(c.saved)}, now ${show(c.now)}`;
  }
  function renderFindingBar() {
    const bar = $('findingBar'), o = openedFinding;
    if (!o) { bar.hidden = true; bar.innerHTML = ''; return; }
    const f = o.finding, pop = (f.state || {}).mode === 'population';
    const when = f.saved_at ? new Date(f.saved_at).toLocaleString([], {dateStyle: 'medium', timeStyle: 'short'}) : '';
    const status = STATUSES.includes(f.status) ? f.status : STATUSES[0];
    let tone, body;
    const lost = (o.changes || []).filter(c => NOT_RESTORED.has(c.key)), reset = (o.changes || []).filter(c => !NOT_RESTORED.has(c.key));
    const sentence = t => t.charAt(0).toUpperCase() + t.slice(1);
    const items = [...lost.map(c => `<li class="bad"><b>Not restored:</b> ${esc(stateText(c))}.</li>`),
      ...(o.diff || []).map(t => `<li>${esc(t)}</li>`), ...reset.map(c => `<li>${esc(sentence(stateText(c)))}.</li>`)];
    if (o.refused) { tone = 'bad'; body = `<p>${esc(o.refused)}</p>`; }
    else if (o.pending) { tone = 'wait'; body = '<p>Redrawing the saved figure, then comparing its numbers with the saved ones…</p>'; }
    else if (o.failed) { tone = 'bad'; body = `<p>The saved figure could not be redrawn: ${esc(o.failed)}.</p>${items.length ? `<ul>${items.join('')}</ul>` : ''}`; }
    else if (!items.length) {
      tone = 'ok';
      body = `<p>✓ Same data, same numbers: the NWB file, the ${pop ? 'neurons' : 'unit'} and every group's events, trials and ${pop ? 'fit' : 'count-window rate'} match what was saved.</p>`;
    } else {
      tone = lost.length ? 'bad' : 'warn';
      body = `<p>${items.length} difference${items.length > 1 ? 's' : ''} from when it was saved:</p><ul>${items.join('')}</ul>`;
    }
    const tags = (f.tags || []).map(t => `<span class="chip">${esc(t)}</span>`).join('');
    bar.className = `finding-bar ${tone}`;
    if (o.notesOpen === undefined && !o.pending) o.notesOpen = !matchMedia('(max-width: 959px)').matches;   // on a phone the figure comes first
    bar.innerHTML = `<div class="fb-head"><div class="fb-title"><span class="st st-${status}">${status}</span><b>${esc(f.title || 'Finding')}</b>` +
      `<small>${when ? `saved ${esc(when)}` : ''}${f.saved_on ? ` on ${esc(f.saved_on)}` : ''}</small></div>` +
      (f.id ? `<a class="link" href="/findings/#${esc(f.id)}">Notes &amp; edit</a>` : '') +
      `<button type="button" class="close" data-fbclose aria-label="Close the finding">×</button></div>` + body +
      (f.note ? `<details class="fb-note"${o.notesOpen ? ' open' : ''}><summary>Notes</summary><p>${esc(f.note)}</p></details>` : '') +
      (tags ? `<div class="chips fb-tags">${tags}</div>` : '') +
      (o.diverged ? '<p class="fb-div">The view has changed since this finding was opened. <button type="button" class="link" data-fbback>Back to the saved view</button></p>' : '');
    bar.hidden = false;
  }

  function applyTemplate(t) {
    const keep = {session: S.session, unit: S.unit, policy: S.policy, unitQ: S.unitQ, unitArea: S.unitArea, unitNoted: S.unitNoted, tick: S.tick, rasterH: S.rasterH, rasterFit: S.rasterFit, psthH: S.psthH, bars: S.bars, rowRate: S.rowRate, err: S.err,
      unitStep: S.unitStep, fitGroups: S.fitGroups, fitSplit: S.fitSplit, mode: S.mode, roster: S.roster, method: S.method, scaling: S.scaling, ncomp: S.ncomp, tdrFactors: S.tdrFactors, tdrWin: S.tdrWin, worldCoding: S.worldCoding, dims: S.dims, heatNorm: S.heatNorm, nsort: S.nsort, axes: S.axes, popSplit: S.popSplit};
    S = sanitize({...clone(DEFAULTS), ...keep, ...clone(t.state)});
    afterBigChange();
    toast(`Template: ${t.name}`);
  }
  async function applyView(v) {
    const sessionChanged = v.state.session && v.state.session !== S.session;
    S = sanitize(clone(v.state));
    if (sessionChanged) { saveState(); await selectSession(S.session); }
    else afterBigChange();
  }
  function afterBigChange() {
    if (!D.units.some(u => u.id === S.unit) && D.units.length) S.unit = D.units[0].id;
    renderStructure(); changed({data: true});
  }

  function openExport() {
    const b = (kind, label) => `<button type="button" class="small" data-exp="${kind}" data-action="export.${kind}">${label}</button>`;
    const row = (name, buttons) => `<div class="exp-row"><span>${name}</span><div>${buttons}</div></div>`;
    const data = S.mode === 'population'
      ? b('coords', 'Coordinates · CSV') + b('loadings', 'Loadings · CSV') + (D.probeShown ? b('cloud', 'Single trials · CSV') : '')
      : b('psth', 'PSTH · CSV') + b('rows', 'Rows · CSV');
    const html = popHead('Export') + `<div class="editor exp-grid">` + row('Figure', b('svg', 'SVG') + b('png', 'PNG')) + row('Data', data) +
      row('Settings', b('json', 'JSON')) + `</div>`;
    openPop($('exportBtn').offsetParent ? $('exportBtn') : $('menuBtn'), html);
  }
  /** GET /api/health, or null from a server that predates it. */
  async function serverHealth() {
    try {
      const r = await fetch('/api/health', {cache: 'no-store'});
      return r.ok ? await r.json() : null;
    } catch (e) { return null; }
  }
  /**
   * Restart the server (it re-execs itself with the code now on disk, on the same
   * port and token), wait for a process with a new boot id, then reload the page.
   */
  async function restartServer() {
    if (!confirm('Restart the electro_gui server?\n\nIt loads the code now on disk and then reloads this page. A computation already running finishes first; queued ones are dropped.')) return;
    const overlay = document.createElement('div');
    overlay.className = 'restart-overlay';
    const say = (title, text) => { overlay.innerHTML = `<div class="loading-card"><div class="spinner"></div><div><b>${esc(title)}</b><p>${esc(text)}</p></div></div>`; };
    say('Restarting the server', 'Asking electro_gui to restart…');
    document.body.appendChild(overlay);
    let before;
    try {
      before = (await getJSON('/api/restart', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'})).boot;
    } catch (e) {
      overlay.remove();
      toast(/HTTP 404|Unknown endpoint/.test(e.message) ? 'This server predates the restart button: restart it once on the Mac.' : `Restart failed: ${e.message}`, true);
      return;
    }
    const t0 = Date.now();
    for (;;) {
      await sleep(1000);
      const h = await serverHealth();
      if (h && h.boot !== before) { location.reload(); return; }
      const s = Math.round((Date.now() - t0) / 1000);
      if (s > 180) {
        overlay.innerHTML = `<div class="loading-card"><div><b>The server has not come back</b><p>Nothing answered for 3 minutes. Reload this page to try again, or restart electro_gui on the Mac.</p><p><button class="primary" type="button">Reload</button></p></div></div>`;
        overlay.querySelector('button').addEventListener('click', () => location.reload());
        return;
      }
      say('Restarting the server', `Waiting for electro_gui to come back with the code on disk (${s} s)…`);
    }
  }
  // ------------------------------------------------------- result viewer
  // GET /api/result_viewer names the result-viewer that has this session: the one on the Mac serving this
  // page, else the other Mac's (result_viewer.py).  It is asked when a session opens, so a click opens the
  // tab at once; a tab opened after waiting on the network is a blocked popup in Safari.
  function refreshRV() {
    const sid = S.session;
    if (!sid) return Promise.resolve(null);
    return once(`rv|${sid}`, async () => {
      let rv;
      try {
        const r = await fetch(`/api/result_viewer?${query({session: sid})}`, {cache: 'no-store'});
        const body = await r.json().catch(() => ({}));
        rv = r.ok ? body : {url: null, error: `electro_gui could not look for a result viewer: ${body.error || `HTTP ${r.status}`}`};
      } catch (e) { rv = {url: null, error: `electro_gui could not look for a result viewer: ${e.message}`}; }
      rv = {...rv, session: sid, at: Date.now()};
      if (sid === S.session) { D.rv = rv; renderRV(); }
      return rv;
    });
  }
  const currentRV = () => (D.rv && D.rv.session === S.session ? D.rv : null);
  /** Why the result viewer chosen is not the one on the Mac serving this page. */
  function rvElsewhere(rv) {
    const mine = (rv.tried || []).find(t => t.here);
    if (!mine) return 'this Mac runs none';
    return `${mine.host}'s ${mine.state === 'lacks' ? 'does not have this session' : 'is not answering'}`;
  }
  /** Where a click sends the unit in view: the button's title, or (short) the ⋯ menu item's hint. */
  function rvTitle(rv, short = false) {
    if (!rv) return short ? 'the unit in view' : 'Open this unit in Result Viewer';
    if (!rv.url) return rv.error;
    if (S.unit === null) return short ? 'the unit in view' : `Open this unit in Result Viewer on ${rv.host}`;
    return (short ? `unit ${S.unit} on ${rv.host}` : `Open unit ${S.unit} in Result Viewer on ${rv.host}`) +
      (rv.here ? '' : ` (${rvElsewhere(rv)})`);
  }
  function renderRV() {
    const rv = currentRV();
    $('rvBtn').classList.toggle('off', !!rv && !rv.url);
    $('rvBtn').title = rvTitle(rv);
  }
  async function openRV() {
    if (!S.session || S.unit === null) return;
    let rv = currentRV();
    if (!rv || !rv.url) rv = await refreshRV();
    else if (Date.now() - rv.at > 60000) refreshRV();   // for the next click
    if (!rv || !rv.url) { toast(rv ? rv.error : 'No result viewer found.', true); return; }
    const url = new URL(rv.url);
    url.hash = new URLSearchParams({s: S.session, u: String(S.unit)}).toString();
    // One named tab: result-viewer applies a new #s=&u= in place when the tab already shows it.
    if (!window.open(url.toString(), 'result_viewer')) { toast('The browser blocked the new tab; click Result viewer again.', true); return; }
    if (!rv.here) toast(`Opened in Result Viewer on ${rv.host}: ${rvElsewhere(rv)}.`);
  }

  // ---------------------------------------------------------------- actions
  // One table of commands.  The top bar's buttons run them, the ⋯ menu lists the ones the screen does not
  // show (so on a phone the folded top-bar buttons appear there), the shortcut sheet lists their keys, and
  // every control carries data-action="<id>" so scripts and agents can find it without matching words.
  const ACTIONS = [
    {id: 'finding.save', label: 'Save finding', button: 'saveBtn', run: () => openSaveFinding()},
    {id: 'views.open', label: 'Views', button: 'viewsBtn', run: () => openViews()},
    {id: 'export.open', label: 'Export', button: 'exportBtn', run: () => openExport()},
    {id: 'resultviewer.open', label: 'Open in Result Viewer', button: 'rvBtn', run: () => openRV(), when: () => S.mode === 'raster', status: () => rvTitle(currentRV(), true)},
    {id: 'mode.raster', label: 'Rasters', fold: '.modes', run: () => setMode('raster'), when: () => S.mode !== 'raster'},
    {id: 'mode.population', label: 'Population', fold: '.modes', run: () => setMode('population'), when: () => S.mode !== 'population'},
    {id: 'findings.page', label: 'Findings', href: '/findings/'},
    {id: 'shortcuts.show', label: 'Keyboard and mouse', keys: '?', run: () => openShortcuts()},
    {id: 'figure.about', label: 'About this figure', run: () => openAbout(), when: () => !!D.summary},
    {id: 'classic.page', label: 'Classic workspace', href: '/classic/', note: 'v0.1'},
    {id: 'server.restart', label: 'Restart server', run: () => restartServer(), status: () => '', statusId: 'restartInfo'},
  ];
  // What the keyboard and the pointer do, for the sheet (the cut on-screen hints live here now).
  const GESTURES = [
    ['← →', 'previous / next unit', 'raster'], ['← →', 'move the time cursor', 'population'], ['Space', 'play through time', 'population'],
    ['Esc', 'close · unpin the trial'], ['?', 'this sheet'],
    ['drag on the PSTH', 'draw a new count window', 'raster'], ['drag a grip', 'move a count-window edge', 'raster'],
    ['click a legend entry', 'hide or show the group'], ['double-click it', 'show only that group'], ['right-click or hold it', 'colour and line style'],
    ['click a raster row', 'pin its trial', 'raster'], ['drag a divider', 'resize the panels'], ['double-click a divider', 'fit the window'],
    ['double-click a neuron row', 'open its raster', 'population'], ['drag the trajectory', 'rotate it (3D)', 'population'],
  ];
  const actionById = id => ACTIONS.find(a => a.id === id);
  const visibleEl = el => !!(el && el.offsetParent);
  function openShortcuts() {
    const rows = GESTURES.filter(([, , mode]) => !mode || mode === S.mode);
    openPop($('menuBtn'), popHead('Keyboard and mouse') + `<div class="pop-body"><dl class="keys">${rows.map(([k, v]) => `<dt><kbd>${esc(k)}</kbd></dt><dd>${esc(v)}</dd>`).join('')}</dl></div>`, {wide: true});
  }
  // Where the footer went: the figure's source, checksum, method and caption, one click from the menu.
  function openAbout() {
    const st = figureState();
    const rows = [['Session', st.session], ['Source', st.source && st.source.path], ['SHA256', st.source && st.source.sha256], ['Figure', st.caption],
      ['Method', st.method_note], ['Version', st.tool]].filter(([, v]) => v);
    openPop($('menuBtn'), popHead('About this figure') + `<div class="pop-body"><dl class="about" id="aboutList">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></div>` +
      `<div class="pop-foot"><button type="button" class="small" id="aboutCopy">Copy as JSON</button><button type="button" class="primary" data-close>Done</button></div>`, {wide: true});
    $('aboutCopy').addEventListener('click', async () => toast(await copyText(JSON.stringify(st, null, 2), $('aboutList')) ? 'Copied.' : 'Could not copy; the text is selected, press ⌘C.'));
  }

  function openMenu() {
    const theme = localStorage.getItem('eg-theme') || 'auto';
    const items = ACTIONS.filter(a => (!a.when || a.when()) && !(a.button && visibleEl($(a.button))) && !(a.fold && visibleEl(document.querySelector(a.fold))));
    const item = a => (a.href
      ? `<a class="item" href="${a.href}" data-action="${a.id}"><span class="main"><b>${esc(a.label)}</b></span><span class="n">${a.note ? `${esc(a.note)} ` : ''}↗</span></a>`
      : `<button type="button" class="item" data-action="${a.id}"><span class="main"><b>${esc(a.label)}</b></span>` +
        (a.keys ? `<kbd>${esc(a.keys)}</kbd>` : a.status ? `<span class="n"${a.statusId ? ` id="${a.statusId}"` : ''}>${esc(a.status())}</span>` : '') + '</button>');
    // The session picker folds into the menu where the top bar hides it (tablets and phones).
    const session = visibleEl(document.querySelector('.session-pick')) ? ''
      : `<label class="row"><span>Session</span><select id="menuSession">${D.catalog.map(s => `<option value="${esc(s.id)}"${s.id === S.session ? ' selected' : ''}>${esc(shortSession(s.id))}</option>`).join('')}</select></label>`;
    const html = popHead('electro') + `<div class="pop-body">${items.map(item).join('')}<div class="editor">${session}` +
      `<div class="row"><span>Theme</span><div class="seg" id="themeSeg">${['auto', 'light', 'dark'].map(t => `<button type="button" data-theme="${t}" class="${theme === t ? 'on' : ''}">${t}</button>`).join('')}</div></div>` +
      `</div></div>`;
    openPop($('menuBtn'), html);
    if ($('menuSession')) $('menuSession').addEventListener('change', e => { closePop(); selectSession(e.target.value); });
    serverHealth().then(h => {
      const el = document.getElementById('restartInfo');
      if (!el || !h) return;
      const since = new Date(h.started * 1000), n = h.code_changed.length;
      const when = since.toDateString() === new Date().toDateString() ? since.toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}) : since.toLocaleString([], {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'});
      el.textContent = `since ${when} · ${n ? `${n} file${n > 1 ? 's' : ''} changed` : 'up to date'}`;
      el.title = n ? `Changed since the server started: ${h.code_changed.join(', ')}` : '';
      if (n) el.style.color = 'var(--accent)';
    });
    $('themeSeg').querySelectorAll('button').forEach(b => b.addEventListener('click', () => { localStorage.setItem('eg-theme', b.dataset.theme); applyTheme(); openMenu(); }));
  }

  // ============================================================ population
  // One joint basis over the condition means of the same groups the raster view
  // shows (filters x colour x line style), for an explicit neuron roster.
  const AREA_PALETTE = ['#0c8599', '#e8590c', '#7048e8', '#2b8a3e', '#c2255c', '#5c940d'];
  const popSpansKey = () => `${S.roster.join(',')}|${S.align}|${S.policy}`;
  const compName = (k, method = S.method) => {
    if (method === 'tdr') { const f = D.popFit; return (f && f.method === 'tdr' && f.axis_names && f.axis_names[k]) || tdrLabel(S.tdrFactors[k]) || `TDR${k + 1}`; }
    return `${method === 'pca' ? 'PC' : method === 'ica' ? 'IC' : 'F'}${k + 1}`;
  };
  const tdrLabel = key => { const T = D.tables.get(S.align), c = T && key && T.byKey.get(key); return c ? c.label : key; };
  /** Number of axes the fit will have: one per TDR factor, else the component knob. */
  const nComp = () => (S.method === 'tdr' ? S.tdrFactors.length + (S.worldCoding === 'steps' && S.tdrFactors.includes('world') ? 1 : 0) : S.ncomp);
  /** The TDR window actually requested: the display window unless the user narrowed it. */
  const tdrWindow = () => { const w = S.tdrWin || S.win; return [Math.max(w[0], S.win[0]), Math.min(w[1], S.win[1])]; };
  function renderTdrFactors() {
    $('tdrLabel').textContent = S.tdrFactors.length ? S.tdrFactors.map(tdrLabel).join(' · ') : 'no factors';
  }
  function openTdrPicker() {
    const T = D.tables.get(S.align);
    const cols = T ? T.columns.filter(c => c.kind === 'cat' && c.levels.length <= 6 && !S.tdrFactors.includes(c.key)) : [];
    const chip = (k, on) => `<button type="button" class="chip${on ? ' on' : ''}" data-tdr="${esc(k)}" aria-pressed="${on}">${esc(tdrLabel(k))}</button>`;
    const hasWorld = S.tdrFactors.includes('world');
    const wc = (v, main, sub) => `<button type="button" data-wc="${v}" class="${S.worldCoding === v ? 'on' : ''}" aria-pressed="${S.worldCoding === v}"><b>${main}</b><small>${sub}</small></button>`;
    const html = popHead('TDR factors') + `<div class="pop-body">` +
      `<div class="pop-group">World coding</div>` +
      `<div class="tdr-wc${hasWorld ? '' : ' off'}"><div class="seg" id="worldCoding">${wc('linear', 'Linear · 1 axis', 'PP −1, PM 0, MM +1')}${wc('steps', 'Steps · 2 axes', 'PP→PM and PM→MM')}</div>` +
      `</div><div class="pop-group">Factors · ${nComp()} axes</div>` +
      `<div class="chips tdr-chips">${S.tdrFactors.map(k => chip(k, true)).join('')}${cols.map(c => chip(c.key, false)).join('')}</div></div>` +
      `<div class="pop-foot"><button type="button" class="small" data-tdr-reset>Defaults</button><button type="button" class="primary" data-close>Done</button></div>`;
    const body = $('popover').hidden ? null : $('popover').querySelector('.pop-body');
    const scroll = body && $('popover').querySelector('#worldCoding') ? body.scrollTop : 0;
    openPop($('tdrBtn'), html, {wide: true});
    const fresh = $('popover').querySelector('.pop-body');
    if (fresh) fresh.scrollTop = scroll;
  }
  const unitShort = u => (u ? `unit ${u.id}${u.peak_channel !== null && u.peak_channel !== undefined ? ` · ch ${u.peak_channel}` : ''}` : '');
  function areaColor(area) {
    if (D.areaPalette?.units !== D.units)
      D.areaPalette = {units: D.units, areas: [...new Set(D.units.map(u => u.area).filter(Boolean))].sort()};
    const i = D.areaPalette.areas.indexOf(area);
    return paint(i < 0 ? MISSING_COLOR : AREA_PALETTE[i % AREA_PALETTE.length]);
  }

  function decodeStability(raw) {
    const masks = new Map();
    for (const [id, b64] of Object.entries(raw.units)) masks.set(Number(id), C.decodeMask(b64));
    return {trials: raw.trials, n: raw.trials.length, masks};
  }
  function sharedMask(ids) {
    let acc = C.fullMask(D.stab.n);
    for (const id of ids) acc = C.andMask(acc, D.stab.masks.get(id) || new Uint8Array(acc.length));
    return acc;
  }
  function sharedCount(ids) {
    if (S.policy === 'all_complete') return D.summary ? D.summary.counts.complete_trials : null;
    if (!D.stab) return null;
    return ids.length ? C.popcount(sharedMask(ids), D.stab.n) : 0;
  }
  /** Roster units whose removal would regain the most shared stable trials. */
  function limitingUnits(ids) {
    if (!D.stab || S.policy !== 'verified_stable' || ids.length < 2) return [];
    const N = ids.length, nt = D.stab.n;
    const masks = ids.map(id => D.stab.masks.get(id) || new Uint8Array((nt + 7) >> 3));
    const prefix = [], suffix = new Array(N);
    let acc = C.fullMask(nt);
    for (let i = 0; i < N; i++) { prefix.push(acc); acc = C.andMask(acc, masks[i]); }
    const base = C.popcount(acc, nt);
    acc = C.fullMask(nt);
    for (let i = N - 1; i >= 0; i--) { suffix[i] = acc; acc = C.andMask(acc, masks[i]); }
    return ids.map((id, i) => ({id, gain: C.popcount(C.andMask(prefix[i], suffix[i]), nt) - base}))
      .filter(x => x.gain > 0).sort((a, b) => b.gain - a.gain).slice(0, 3);
  }

  function rosterPresetList() {
    const q = u => String(u.quality || '').toLowerCase();
    const areas = [...new Set(D.units.map(u => u.area).filter(Boolean))].sort();
    const out = [{id: 'stable', label: 'Shared-stable SUA + MUA', hint: 'Greedy search for the most neurons × stable trials they all share (not a guaranteed optimum); sets Trials to stable.'}];
    out.push({id: 'sua', label: 'All SUA', ids: D.units.filter(u => q(u) === 'sua').map(u => u.id)});
    out.push({id: 'suamua', label: 'All SUA + MUA', ids: D.units.filter(u => q(u) === 'sua' || q(u) === 'mua').map(u => u.id)});
    for (const a of areas) out.push({id: `sua:${a}`, label: `${a} SUA`, ids: D.units.filter(u => q(u) === 'sua' && u.area === a).map(u => u.id)});
    return out;
  }
  async function applyRosterPreset(id) {
    if (id === 'stable') {
      try {
        const r = await getJSON(`/api/explorer/stable_roster?${query({session: S.session})}`);
        S.roster = r.unit_ids.slice().sort((a, b) => a - b);
        S.policy = 'verified_stable';
        toast(`${r.n_units} neurons sharing ${r.n_trials} stable trials (greedy heuristic).`);
      } catch (e) { toast(e.message, true); return; }
    } else {
      const p = rosterPresetList().find(x => x.id === id);
      if (!p) return;
      S.roster = p.ids.slice().sort((a, b) => a - b);
    }
    rosterChanged();
  }
  let rosterTimer = 0;
  function rosterChanged(delay = 0) {
    renderRosterSection();
    clearTimeout(rosterTimer);
    rosterTimer = setTimeout(() => changed({data: true}), delay);
  }

  function renderRosterSection() {
    if (!D.summary) return;
    const ids = S.roster;
    const areas = new Map(), quals = new Map();
    for (const id of ids) {
      const u = D.unitMap.get(id);
      const a = (u && u.area) || '?', q = u ? String(u.quality).toUpperCase() : '?';
      areas.set(a, (areas.get(a) || 0) + 1); quals.set(q, (quals.get(q) || 0) + 1);
    }
    const shared = sharedCount(ids);
    $('rosterLabel').textContent = ids.length ? `${ids.length} neurons` : 'no neurons';
    const sharedText = shared === null ? '<b>…</b> shared trials' : `<b>${shared}</b> ${S.policy === 'all_complete' ? 'complete' : 'shared stable'} trials`;
    $('rosterSummary').innerHTML = ids.length
      ? `<div class="stats">${[...areas, ...quals].map(([a, n]) => `<b>${n}</b> ${esc(a)}`).join(' · ')} · <span class="${shared === 0 ? 'warn' : ''}">${sharedText}</span></div>`
      : '';
    $('rosterPresets').innerHTML = rosterPresetList().map(p =>
      `<button type="button" class="preset" data-rp="${esc(p.id)}" title="${esc(p.hint || `${p.ids.length} neurons`)}">${esc(p.label)}${p.ids ? ` · ${p.ids.length}` : ''}</button>`).join('');
    const lim = limitingUnits(ids);
    const zero = D.stab && S.policy === 'verified_stable' ? ids.filter(id => !D.stab.masks.has(id) || C.popcount(D.stab.masks.get(id), D.stab.n) === 0) : [];
    const trimRow = D.stab && S.policy === 'verified_stable' && ids.length > 2 && shared !== null && shared < 100
      ? `<div class="limit"><span>Fewer neurons, more shared trials</span><button type="button" class="small" data-trim title="Keep the subset with the most neurons × shared stable trials (greedy)">trim</button></div>` : '';
    const zeroRow = zero.length ? `<div class="limit"><span>${zero.length} with no stable trials</span><button type="button" class="small" data-rmzero>remove</button></div>` : '';
    $('rosterLimits').innerHTML = zeroRow + trimRow +
      lim.map(x => { const u = D.unitMap.get(x.id); return `<div class="limit"><span>${esc(unitShort(u))} · ${esc((u && u.area) || '')}</span><b title="Trials regained if removed">+${x.gain} trial${x.gain === 1 ? '' : 's'}</b><button type="button" class="small" data-rmunit="${x.id}">remove</button></div>`; }).join('');
  }

  const RF = {q: ['sua', 'mua'], a: [], text: ''};
  function rosterShown() {
    const t = RF.text.trim().toLowerCase();
    return D.units.filter(u => (!RF.q.length || RF.q.includes(String(u.quality).toLowerCase())) && (!RF.a.length || RF.a.includes(u.area)) &&
      (!t || `${u.id} ch${u.peak_channel} ch ${u.peak_channel} ${u.area} ${u.quality}`.toLowerCase().includes(t)));
  }
  function openRosterPicker(anchor) {
    const areas = [...new Set(D.units.map(u => u.area).filter(Boolean))].sort();
    const qs = [...new Set(D.units.map(u => String(u.quality).toLowerCase()))];
    const html = popHead('Choose neurons') +
      `<div class="pop-search"><input type="search" id="rosterSearch" placeholder="Search" aria-label="Search units" autocomplete="off" value="${esc(RF.text)}">` +
      `<div class="chips">${qs.map(q => `<button type="button" class="chip${RF.q.includes(q) ? ' on' : ''}" data-rq="${esc(q)}">${esc(q.toUpperCase())}</button>`).join('')}` +
      `${areas.map(a => `<button type="button" class="chip${RF.a.includes(a) ? ' on' : ''}" data-ra="${esc(a)}">${esc(a)}</button>`).join('')}</div>` +
      `<div class="pop-live" id="rosterLive"></div></div><div class="pop-body" id="rosterItems"></div>` +
      `<div class="pop-foot"><button type="button" class="small" data-rall>Add all listed</button><button type="button" class="small" data-rnone>Remove listed</button><button type="button" class="primary" data-close>Done</button></div>`;
    openPop(anchor, html, {wide: true});
    fillRosterItems();
  }
  function rosterLive() {
    const shared = sharedCount(S.roster);
    const el = $('rosterLive');
    if (el) el.innerHTML = `<b>${S.roster.length}</b> selected · <b>${shared === null ? '…' : shared}</b> ${S.policy === 'all_complete' ? 'complete' : 'shared stable'} trials · ${rosterShown().length} listed`;
  }
  function fillRosterItems() {
    const set = new Set(S.roster);
    const list = rosterShown();
    $('rosterItems').innerHTML = list.slice(0, 900).map(u => {
      const stable = D.stab && D.stab.masks.has(u.id) ? C.popcount(D.stab.masks.get(u.id), D.stab.n) : null;
      return `<button type="button" class="item${set.has(u.id) ? ' on' : ''}" data-ru="${u.id}"><span class="check">✓</span><span class="main"><b>${esc(unitShort(u))}</b>` +
        `<small>${esc(u.area || 'area ?')} · ${C.fmtNum(u.rate, 1)} spikes/s${stable === null ? '' : ` · ${stable} stable trials`}</small></span><span class="q ${esc(String(u.quality).toLowerCase())}">${esc(u.quality)}</span></button>`;
    }).join('') || '<div class="pop-note">No units match.</div>';
    rosterLive();
  }

  function buildPopModel() {
    const T = D.tables.get(S.align);
    if (!T) return null;
    if (!S.roster.length) return {T, needRoster: true};
    const P = D.popspans.get(popSpansKey());
    if (!P || P.n !== T.n) return null;
    const [pre, post] = S.win;
    clampCw();
    const elig = C.eligibility(P, pre, post);
    const fmask = C.filterMask(T, activeFilters(T));
    const rows = [], excl = {1: 0, 2: 0, 3: 0};
    let filtered = 0;
    for (let i = 0; i < T.n; i++) {
      if (!fmask[i]) { filtered++; continue; }
      if (elig[i]) excl[elig[i]]++; else rows.push(i);
    }
    const grouping = C.groupRows(T, rows, {color: validField(T, S.color), style: validField(T, S.style), panel: null, qbins: S.qbins});
    grouping.hasMissingColor = grouping.groups.some(g => g.colorKey === C.MISSING);
    const hidden = new Set(S.hidden);
    for (const g of grouping.groups) {
      const own = S.gstyle[g.key] || {};
      g.hidden = hidden.has(g.key);
      g.color = own.c ? paint(own.c) : groupColor(g, grouping, T);
      g.dash = Number.isInteger(own.d) ? DASHES[own.d % DASHES.length] : DASHES[g.styleIndex % DASHES.length];
    }
    const markerData = {};
    for (const m of S.markers) {
      if (m.off) continue;
      const start = D.events.get(m.e), end = m.end ? D.events.get(m.end) : null;
      if (start && (!m.end || end)) markerData[m.id] = C.markerTimes(T, rows, start, m, end, [pre, post]);
    }
    return {T, raster: P, rows, grouping, visible: grouping.groups.filter(g => !g.hidden), excl, filtered, markerData,
      pre, post, cw: S.cw, common: P.common_trials, pop: true};
  }

  // Keep complete identities: a 32-bit hash can alias distinct training subsets.
  function populationFitKey(request) { return JSON.stringify(request); }
  function fitRequest(M) {
    if (S.fitSplit !== 'all' || S.fitGroups !== null) {
      const adaptive = [S.color, S.style].map(k => k && M.T.byKey.get(k)).find(c => c && c.kind === 'num' && !c.discrete);
      if (adaptive) throw Error('Restricted training does not support quantile-binned numeric groups: their boundaries use all selected trials. Choose categorical/discrete groups or fit all groups and trials.');
    }
    // A chosen group can be gone (a filter emptied it, a template regrouped): the server refuses a key it was
    // not sent, so fit on the chosen groups that exist, and on all of them when none or every one is left.
    const present = new Set(M.grouping.groups.map(g => g.key));
    const chosen = S.fitGroups === null ? null : S.fitGroups.filter(k => present.has(k));
    const fitKeys = chosen && chosen.length && chosen.length < present.size ? chosen : null;
    return {session_id: S.session, unit_ids: S.roster.slice(), alignment: S.align, policy: S.policy,
      pre: S.win[0], post: S.win[1], bin: S.bin, sigma: S.sigma, weight: S.weight, method: S.method,
      scaling: S.scaling, components: nComp(), fit_group_keys: fitKeys, fit_split: S.fitSplit,
      ...(S.method === 'tdr' ? {factors: S.tdrFactors.slice(), tdr_window: tdrWindow(), world_coding: S.worldCoding} : {}),
      groups: M.grouping.groups.map(g => ({key: g.key, label: g.label, row_ids: g.rows.map(i => M.T.rowId[i])}))};
  }
  function openFitGroups() {
    const M = buildPopModel(); if (!M || !M.grouping) return;
    const keys = S.fitGroups === null ? M.grouping.groups.map(g => g.key) : S.fitGroups;
    openPop($('fitGroupsBtn'), popHead('Fit on groups') + '<div class="pop-body">' +
      M.grouping.groups.map(g => `<button class="item${keys.includes(g.key) ? ' on' : ''}" type="button" data-fitgroup="${esc(g.key)}"><span class="main">${esc(g.label)}</span><span>${keys.includes(g.key) ? 'fit' : 'project'}</span></button>`).join('') +
      '</div><div class="pop-foot"><button type="button" class="small" data-fitall>All groups</button><button type="button" class="primary" data-close>Done</button></div>');
  }
  function prepareFit(fit) {
    fit.groupIndex = new Map(fit.groups.map((g, i) => [g.key, i]));
    const U = fit.active_unit_ids.length, n = fit.times.length;
    const mu = new Float64Array(U), sd = new Float64Array(U), mx = new Float64Array(U);
    let count = 0;
    for (const g of fit.groups) for (const row of g.means) { count++; for (let u = 0; u < U; u++) { mu[u] += row[u]; mx[u] = Math.max(mx[u], row[u]); } }
    for (let u = 0; u < U; u++) mu[u] /= Math.max(1, count);
    for (const g of fit.groups) for (const row of g.means) for (let u = 0; u < U; u++) sd[u] += (row[u] - mu[u]) ** 2;
    for (let u = 0; u < U; u++) sd[u] = Math.sqrt(sd[u] / Math.max(1, count)) || 1;
    fit.stats = fit.normalization ? {mu: fit.normalization.center, sd: fit.normalization.heat_sd.map(v => v || 1), mx: fit.normalization.heat_peak, n} : {mu, sd, mx, n};
  }
  const populationReads = new Map();
  function cancelPopulationReads() {
    for (const kind of populationReads.keys()) cancelRead(populationReads, kind);
    D.fitPending = null; D.probePending = null;
  }

  async function requestPopulation(kind, req, key) {
    const fit = kind === 'popfit', cache = fit ? D.fits : D.probes, errors = fit ? D.fitErrors : D.probeErrors;
    const pending = fit ? 'fitPending' : 'probePending';
    if (cache.has(key) || errors.has(key) || populationReads.get(kind)?.key === key) return;
    cancelRead(populationReads, kind);
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const read = {key, controller};
    populationReads.set(kind, read); D[pending] = key;
    try {
      const res = await getJSON('/api/explorer/' + kind, {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(req), signal: controller?.signal});
      if (populationReads.get(kind) !== read) return;
      if (fit) prepareFit(res);
      cachePut(cache, key, res, fit ? 16 : 8);
    } catch (e) {
      if (populationReads.get(kind) !== read) return;
      errors.set(key, e.message);
      if (!fit) toast(`Single trials: ${e.message}`, true);
    } finally {
      if (populationReads.get(kind) === read) { populationReads.delete(kind); D[pending] = null; schedule(); }
    }
  }
  const requestFit = (req, key) => requestPopulation('popfit', req, key);
  const requestProbe = (req, key) => requestPopulation('popprobe', req, key);

  // t = 0 is a circle; reference lines take these shapes in time order, on trajectories and in the cloud.
  const REF_SHAPES = ['square', 'tri', 'tridown', 'plus'];
  const SHAPE_GLYPH = {circle: '●', square: '■', tri: '▲', tridown: '▼', plus: '✚'};
  function shapePath(kind, x, y, r) {
    const q = v => f1(v);
    if (kind === 'square') return `M${q(x - r)} ${q(y - r)}h${q(2 * r)}v${q(2 * r)}h${q(-2 * r)}z`;
    if (kind === 'tri') return `M${q(x)} ${q(y - 1.25 * r)}l${q(1.15 * r)} ${q(2 * r)}h${q(-2.3 * r)}z`;
    if (kind === 'tridown') return `M${q(x)} ${q(y + 1.25 * r)}l${q(1.15 * r)} ${q(-2 * r)}h${q(-2.3 * r)}z`;
    if (kind === 'plus') { const a = r * 0.42; return `M${q(x - a)} ${q(y - r)}h${q(2 * a)}v${q(r - a)}h${q(r - a)}v${q(2 * a)}h${q(a - r)}v${q(r - a)}h${q(-2 * a)}v${q(a - r)}h${q(a - r)}v${q(-2 * a)}h${q(r - a)}z`; }
    return `M${q(x - r)} ${q(y)}a${q(r)} ${q(r)} 0 1 0 ${q(2 * r)} 0a${q(r)} ${q(r)} 0 1 0 ${q(-2 * r)} 0`;
  }
  const shapeFor = (t, refTimes) => (t === 0 && !refTimes.includes(0) ? 'circle' : REF_SHAPES[Math.max(0, refTimes.indexOf(t)) % REF_SHAPES.length]);

  /** Times at which single trials are projected: t = 0 (optional) and every reference line in the window. */
  function cloudTimes(fit) {
    const [pre, post] = fit.window;
    const times = S.refs.filter(r => r >= pre && r <= post);
    if (S.cloudZero && pre <= 0 && post >= 0) times.push(0);
    return [...new Set(times.map(t => tidy(t, 4)))].sort((a, b) => a - b).slice(0, 12);
  }
  function neuronOrder(fit, gi) {
    const U = fit.active_unit_ids.length, idx = [...Array(U).keys()];
    const [kind, arg] = String(S.nsort).split(':');
    const units = fit.active_unit_ids.map(id => D.unitMap.get(id) || {id});
    if (kind === 'loading') { const k = Math.min(Number(arg) || 0, fit.components - 1); idx.sort((a, b) => fit.loadings[b][k] - fit.loadings[a][k]); }
    else if (kind === 'peak') {
      const M = fit.groups[gi].means;
      const peak = idx.map(u => { let best = 0; for (let t = 1; t < M.length; t++) if (M[t][u] > M[best][u]) best = t; return best; });
      idx.sort((a, b) => peak[a] - peak[b] || a - b);
    } else if (kind === 'rate') idx.sort((a, b) => fit.stats.mu[b] - fit.stats.mu[a]);
    else if (kind === 'channel') idx.sort((a, b) => (units[a].peak_channel ?? 1e9) - (units[b].peak_channel ?? 1e9));
    else if (kind === 'area') idx.sort((a, b) => String(units[a].area).localeCompare(String(units[b].area)) || (units[a].peak_channel ?? 0) - (units[b].peak_channel ?? 0));
    else idx.sort((a, b) => fit.active_unit_ids[a] - fit.active_unit_ids[b]);
    return idx;
  }
  function heatDifference(fit, a, b) {
    const key = `${a}|${b}|${S.heatNorm}`;
    if (!fit.heatDifference || fit.heatDifference.key !== key)
      fit.heatDifference = {key, value: C.populationDifference(fit, a, b, S.heatNorm)};
    return fit.heatDifference.value;
  }
  function heatImage(fit, gi, order) {
    const bi = compareIndex(fit, gi), diff = bi === null ? null : heatDifference(fit, gi, bi);
    const key = `${D.popKey}|${gi}|${bi}|${S.heatNorm}|${S.nsort}|${isDark()}`;
    if (D.heatCache.has(key)) return D.heatCache.get(key);
    const M = fit.groups[gi].means, n = M.length, U = order.length;
    const canvas = document.createElement?.('canvas');
    if (canvas) { canvas.width = n; canvas.height = U; }
    const ctx = canvas?.getContext?.('2d'), img = ctx?.createImageData?.(n, U), dark = isDark();
    const cells = [];
    order.forEach((u, r) => {
      for (let t = 0; t < n; t++) {
        const v = S.heatNorm === 'z' ? (M[t][u] - fit.stats.mu[u]) / fit.stats.sd[u] : M[t][u] / (fit.stats.mx[u] || 1);
        const [R, G, B] = diff ? C.heatColor(2.5 * diff.values[t][u] / diff.limit, 'z', dark) : C.heatColor(v, S.heatNorm, dark);
        const o = (r * n + t) * 4;
        if (img) { img.data[o] = R; img.data[o + 1] = G; img.data[o + 2] = B; img.data[o + 3] = 255; }
        else cells.push(`<rect x="${t}" y="${r}" width="1" height="1" fill="rgb(${R},${G},${B})"/>`);
      }
    });
    if (img) ctx.putImageData(img, 0, 0);
    const url = img ? canvas.toDataURL('image/png') : 'data:image/svg+xml,' +
      encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${n}" height="${U}">${cells.join('')}</svg>`);
    D.heatCache.set(key, url);
    if (D.heatCache.size > 12) D.heatCache.delete(D.heatCache.keys().next().value);
    return url;
  }
  function compareIndex(fit, gi) {
    const bi = fit.groupIndex.get(S.heatCompare);
    const vis = D.popModel && D.popModel.visible || [];
    return vis.length >= 2 && vis.length <= 4 && vis.some(g => g.key === S.heatCompare) && bi !== undefined && bi !== gi ? bi : null;
  }
  const loadingComp = fit => (String(S.nsort).startsWith('loading:') ? Math.min(Number(S.nsort.split(':')[1]) || 0, fit.components - 1) : 0);
  function heatGroupIndex(M, fit) {
    const vis = M.visible.filter(g => fit.groupIndex.has(g.key));
    const pick = vis.find(g => g.key === S.heatGroup) || vis[0] || M.grouping.groups.find(g => fit.groupIndex.has(g.key));
    return pick ? {g: pick, gi: fit.groupIndex.get(pick.key)} : null;
  }

  function cloudGlyph(ctx, kind, x, y, r) {
    if (kind === 'circle') { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, 2 * Math.PI); }
    else if (kind === 'square') ctx.rect(x - r, y - r, 2 * r, 2 * r);
    else if (kind === 'plus') {
      const a = r * 0.42;
      ctx.rect(x - a, y - r, 2 * a, 2 * r); ctx.rect(x - r, y - a, 2 * r, 2 * a);
    } else {
      const dy = kind === 'tri' ? r : -r;
      ctx.moveTo(x, y - 1.25 * dy); ctx.lineTo(x + 1.15 * r, y + 0.75 * dy);
      ctx.lineTo(x - 1.15 * r, y + 0.75 * dy); ctx.lineTo(x, y - 1.25 * dy);
    }
  }

  /** The population figure as one SVG; opts.export adds title and legend. */
  function popFigureSVG(M, fit, width, opts = {}) {
    const ink = figVar('--fig-ink'), muted = figVar('--fig-muted'), gridC = figVar('--fig-grid'),
      axisC = figVar('--fig-axis'), windowC = figVar('--fig-window'), bg = figVar('--fig-bg');
    const font = '-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif';
    const f = f1, narrow = width < 760;
    const K = fit.components, times = fit.times, n = times.length, pre = fit.window[0], post = fit.window[1];
    const vis = M.visible.filter(g => fit.groupIndex.has(g.key)).map(g => ({g, fg: fit.groups[fit.groupIndex.get(g.key)]}));
    const pct = k => `${C.fmtNum(100 * fit.component_r2[k], 1)}%`;
    const out = [];
    let top = 0;
    if (opts.export) {
      const legend = exportLegend({visible: vis.map(({g}) => ({...g, psth: {n: S.weight === 'trial' ? new Set(g.rows.map(i => M.T.trial[i])).size : g.rows.length}}))}, width, font, ink, muted);
      out.push(`<text x="0" y="16" font-size="14" font-weight="600" fill="${ink}">${esc(opts.title)}</text>`,
        `<text x="0" y="34" font-size="11.5" fill="${muted}">${esc(opts.subtitle)}</text>`, `<g transform="translate(0,46)">${legend.svg}</g>`);
      top = 52 + legend.height;
    }
    const gap = 26;
    // Wide: the trajectory and the time courses split the row S.popSplit : 1 - S.popSplit
    // (drag the gap between them; double-click it for half each).  The trajectory box is
    // as tall as it is wide, up to 600 px, and keeps equal axis scales inside.
    const avail = width - gap;
    const trajW = narrow ? Math.min(width, 400) : Math.round(clamp(avail * S.popSplit, SPLIT_MIN, avail - SPLIT_MIN));
    const trajS = narrow ? trajW : Math.min(trajW, 600);
    // Exports draw every component; on screen, past TC_SHOWN the panels scroll under a
    // one-line header and above a fixed time axis.
    const tcShown = opts.export ? K : Math.min(K, TC_SHOWN), tcScroll = tcShown < K, tcHead = tcScroll ? 18 : 0;
    const tcPanel = clamp(Math.round((trajS - 34) / tcShown), 56, 110);
    const tcH = tcHead + tcPanel * tcShown + 34;
    const traj = {x: 0, y: top, w: trajW, h: trajS};
    const tc = narrow ? {x: 0, y: top + trajS + gap, w: width, h: tcH} : {x: trajW + gap, y: top, w: width - trajW - gap, h: tcH};
    const row1 = narrow ? trajS + gap + tcH : Math.max(trajS, tcH);
    const U = fit.active_unit_ids.length;
    const loadW = narrow ? 84 : 150;
    const heat = {x: 0, y: top + row1 + gap + 20, w: width - loadW - 14, h: clamp(U * 4, 150, 520)};
    const load = {x: width - loadW, y: heat.y, w: loadW, h: heat.h};
    const varY = heat.y + heat.h + 44 + gap;
    // Bars, then the cumulative curve to their right (below them on phones); the
    // diagnostics take what is left of the row, or go underneath.
    const vbox = {x: 0, y: varY, w: narrow ? width : Math.min(440, Math.round(width * 0.4)), h: 136};
    const cbox = narrow ? {x: 0, y: varY + vbox.h + 18, w: width, h: 136} : {x: vbox.w + 34, y: varY, w: Math.min(360, Math.round(width * 0.3)), h: 136};
    // Fit diagnostics (rows, rank, weighting, training split) go into exports; on screen only a warning shows.
    const warn = fit.warnings && fit.warnings.length ? String(fit.warnings[0]).slice(0, 110) : '';
    const diagLines = opts.export ? 6 : warn ? 1 : 0;
    const dRight = !narrow && width - (cbox.x + cbox.w + 34) >= 540;
    const dbox = dRight ? {x: cbox.x + cbox.w + 34, y: varY + 10, w: width - cbox.x - cbox.w - 34} : {x: 0, y: cbox.y + cbox.h + 18, w: width};
    const height = Math.ceil(dRight || !diagLines ? Math.max(varY + vbox.h + 8, narrow ? cbox.y + cbox.h + 8 : 0) : opts.export ? dbox.y + 96 : dbox.y + 32);
    const layout = {width, height, n, times, pre, post, vis, model: M, fit, staticKey: popStaticKey(), heatKey: popHeatKey(), cameraKey: popCameraKey(), split: narrow ? null : {avail, w: trajW}};
    let tcOverlay = '';
    // A time marks the bin that contains it: the same rule the server uses for single-trial probes.
    const idxOf = t => clamp(Math.floor((t - pre) / fit.bin + 1e-9), 0, n - 1);
    const zeroIdx = pre <= 0 && post > 0 ? idxOf(0) : -1;
    const refTimes = [...new Set(S.refs.filter(r => r >= pre && r <= post))].sort((x, y) => x - y);
    const cwIdx = times.map((t, j) => (t >= M.cw[0] && t <= M.cw[1] ? j : -1)).filter(j => j >= 0);
    const markers = S.markers.filter(m => !m.off && M.markerData[m.id]);
    const medianIdx = (m, rows) => {
      const med = C.median(rows.map(i => C.markerLatency(M.markerData[m.id][i])));
      return med >= pre && med <= post ? {t: med, j: idxOf(med)} : null;
    };

    if (!opts.heatOnly) drawUpperPanels();
    if (opts.trajectoryOnly) return {svg: out.join(''), layout};
    function drawUpperPanels() {
      if (!opts.export && !opts.trajectoryOnly) out.push('<g id="popTrajLayer">');
      // ---- trajectory
      {
        let [a, b, c3] = S.axes;
        const three = S.dims === '3' && K >= 3;
        const pad = 34, inner = Math.min(traj.w, traj.h) - 2 * pad;
        const pts = vis.map(({fg}) => fg.coords);
        const source = opts.noCloud ? null : D.probeShown;
        const scope = JSON.stringify([S.axes, S.dims, S.cloudFit, refTimes]);
        let geometry = M.cloudGeometry;
        if (!geometry || geometry.source !== source || geometry.scope !== scope || geometry.fit !== fit) {
          const cloud = [];
          if (source) {
            const byKey = new Map(vis.map(({g}) => [g.key, g]));
            for (const pr of source.probes) for (const pg of pr.groups) {
              const g = byKey.get(pg.key);
              if (!g) continue;
              const kind = shapeFor(pr.t, refTimes);
              for (const k of C.thin([...pg.points.keys()], 1500))
                cloud.push({g, t: pr.t, centre: pr.bin_centre, id: pg.ids[k], c: pg.points[k], kind});
            }
          }
          geometry = {source, scope, fit, cloud};
          if (!opts.export) M.cloudGeometry = geometry;
        }
        const cloud = geometry.cloud;
        const quantile = (v, q) => { const a = v.filter(Number.isFinite).sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(q * a.length))] : NaN; };
        let project, cx = 0, cy = 0, scale = 1;
        if (three) {
          if (!geometry.mean) {
            const mean = [0, 0, 0]; let cnt = 0;
            for (const P of pts) for (const p of P) { mean[0] += p[a]; mean[1] += p[b]; mean[2] += p[c3]; cnt++; }
            mean.forEach((v, i) => { mean[i] = v / Math.max(1, cnt); });
            let R = 1e-9;
            for (const P of pts) for (const p of P) R = Math.max(R, Math.hypot(p[a] - mean[0], p[b] - mean[1], p[c3] - mean[2]));
            if (cloud.length && S.cloudFit === 'cloud') R = Math.max(R, quantile(cloud.map(({c: p}) => Math.hypot(p[a] - mean[0], p[b] - mean[1], p[c3] - mean[2])), 0.98) || 0);
            geometry.mean = mean; geometry.radius = R;
          }
          const mean = geometry.mean, R = geometry.radius;
          scale = inner / (2.1 * R);
          const cy = Math.cos(D.view3d.yaw), sy = Math.sin(D.view3d.yaw), cp = Math.cos(D.view3d.pitch), sp = Math.sin(D.view3d.pitch);
          project = p => {
            const x = p[a] - mean[0], y = p[b] - mean[1], z = p[c3] - mean[2];
            return [traj.x + traj.w / 2 + (cy * x + sy * z) * scale, traj.y + traj.h / 2 - (cp * y - sp * (-sy * x + cy * z)) * scale];
          };
          const axisEnd = R * 0.95;
          [[1, 0, 0, a], [0, 1, 0, b], [0, 0, 1, c3]].forEach(([ux, uy, uz, k]) => {
            const q = C.project3d(ux * axisEnd, uy * axisEnd, uz * axisEnd, D.view3d.yaw, D.view3d.pitch);
            const x2 = traj.x + traj.w / 2 + q[0] * scale, y2 = traj.y + traj.h / 2 - q[1] * scale;
            out.push(`<line x1="${f(traj.x + traj.w / 2)}" y1="${f(traj.y + traj.h / 2)}" x2="${f(x2)}" y2="${f(y2)}" stroke="${axisC}" stroke-width="1" stroke-dasharray="3 3"/>`,
              `<text x="${f(x2 + (q[0] >= 0 ? 4 : -4))}" y="${f(y2 - 3)}" font-size="10.5" fill="${muted}" text-anchor="${q[0] >= 0 ? 'start' : 'end'}">${compName(k)}</text>`);
          });
        } else {
          let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
          for (const P of pts) for (const p of P) { x0 = Math.min(x0, p[a]); x1 = Math.max(x1, p[a]); y0 = Math.min(y0, p[b]); y1 = Math.max(y1, p[b]); }
          if (cloud.length && S.cloudFit === 'cloud') {
            const xs = cloud.map(({c: p}) => p[a]), ys = cloud.map(({c: p}) => p[b]);
            x0 = Math.min(x0, quantile(xs, 0.01)); x1 = Math.max(x1, quantile(xs, 0.99));
            y0 = Math.min(y0, quantile(ys, 0.01)); y1 = Math.max(y1, quantile(ys, 0.99));
          }
          cx = (x0 + x1) / 2; cy = (y0 + y1) / 2;
          scale = Math.min((traj.w - 2 * pad) / Math.max(x1 - x0, 1e-9), (traj.h - 2 * pad) / Math.max(y1 - y0, 1e-9)) / 1.08;
          project = p => [traj.x + traj.w / 2 + (p[a] - cx) * scale, traj.y + traj.h / 2 - (p[b] - cy) * scale];
          const zx = traj.x + traj.w / 2 - cx * scale, zy = traj.y + traj.h / 2 + cy * scale;
          if (zx > traj.x + pad && zx < traj.x + traj.w - pad) out.push(`<line x1="${f(zx)}" x2="${f(zx)}" y1="${f(traj.y + pad)}" y2="${f(traj.y + traj.h - pad)}" stroke="${gridC}"/>`);
          if (zy > traj.y + pad && zy < traj.y + traj.h - pad) out.push(`<line x1="${f(traj.x + pad)}" x2="${f(traj.x + traj.w - pad)}" y1="${f(zy)}" y2="${f(zy)}" stroke="${gridC}"/>`);
          if (opts.export) out.push(`<text x="${f(traj.x + traj.w / 2)}" y="${f(traj.y + traj.h - 8)}" text-anchor="middle" font-size="11.5" fill="${ink}">${compName(a)} · ${pct(a)}</text>`,
            `<text transform="translate(${f(traj.x + 12)},${f(traj.y + traj.h / 2)}) rotate(-90)" text-anchor="middle" font-size="11.5" fill="${ink}">${compName(b)} · ${pct(b)}</text>`);
        }
        out.push(`<rect x="${f(traj.x + 0.5)}" y="${f(traj.y + 0.5)}" width="${f(traj.w - 1)}" height="${f(traj.h - 1)}" rx="10" fill="none" stroke="${gridC}"/>`);
        const screen = vis.map(({fg}) => fg.coords.map(project));
        out.push(`<clipPath id="trajClip"><rect x="${f(traj.x + 1)}" y="${f(traj.y + 1)}" width="${f(traj.w - 2)}" height="${f(traj.h - 2)}" rx="10"/></clipPath><g clip-path="url(#trajClip)">`);
        const cloudScreen = [];
        if (cloud.length) {
          const r = narrow ? 1.9 : 2.4, byGroup = new Map();
          const canvas = !opts.export && document.createElement
            ? (opts.trajectoryOnly && D.popLayout?.cloudCanvas) || document.createElement('canvas') : null;
          const ctx = canvas?.getContext?.('2d');
          if (ctx) {
            const dpr = window.devicePixelRatio || 1;
            const w = Math.ceil(traj.w * dpr), h = Math.ceil(traj.h * dpr);
            if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
            else { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, w, h); }
            canvas.style.width = traj.w + 'px'; canvas.style.height = traj.h + 'px';
            ctx.setTransform(dpr, 0, 0, dpr, -traj.x * dpr, -traj.y * dpr);
            ctx.globalAlpha = S.cloudAlpha;
          }
          let outside = 0;
          for (const pt of cloud) {
            const [x, y] = project(pt.c);
            if (x < traj.x || x > traj.x + traj.w || y < traj.y || y > traj.y + traj.h) outside++;
            const hit = {g: pt.g, t: pt.t, centre: pt.centre, id: pt.id, c: pt.c, x, y, kind: pt.kind};
            cloudScreen.push(hit);
            if (!byGroup.has(pt.g)) byGroup.set(pt.g, []);
            byGroup.get(pt.g).push(hit);
          }
          layout.cloudOutside = outside;
          for (const [g, points] of byGroup) {
            if (ctx) {
              ctx.fillStyle = g.color; ctx.beginPath();
              for (const pt of points) cloudGlyph(ctx, pt.kind, pt.x, pt.y, r);
              ctx.fill();
            } else {
              let d = '';
              for (const pt of points) d += shapePath(pt.kind, pt.x, pt.y, r);
              out.push(`<path d="${d}" fill="${g.color}" fill-opacity="${S.cloudAlpha}"/>`);
            }
          }
          if (ctx) {
            out.push(`<foreignObject id="cloudPixels" x="${traj.x}" y="${traj.y}" width="${traj.w}" height="${traj.h}" pointer-events="none"></foreignObject>`);
            layout.cloudCanvas = canvas;
          }
        }
        vis.forEach(({g}, vi) => {
          const P = screen[vi];
          if (cwIdx.length > 1) out.push(`<path d="${cwIdx.map((j, k) => `${k ? 'L' : 'M'}${f(P[j][0])} ${f(P[j][1])}`).join('')}" fill="none" stroke="${g.color}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" opacity="0.28"/>`);
          out.push(`<path d="${P.map((p, j) => `${j ? 'L' : 'M'}${f(p[0])} ${f(p[1])}`).join('')}" fill="none" stroke="${g.color}" stroke-width="2" stroke-linejoin="round"${g.dash ? ` stroke-dasharray="${g.dash}"` : ''}/>`);
          out.push(`<circle cx="${f(P[0][0])}" cy="${f(P[0][1])}" r="3.6" fill="${bg}" stroke="${g.color}" stroke-width="1.6"/>`);
          if (zeroIdx >= 0) out.push(`<circle cx="${f(P[zeroIdx][0])}" cy="${f(P[zeroIdx][1])}" r="4.2" fill="${g.color}" stroke="${bg}" stroke-width="1.5"/>`);
          for (const r of refTimes) { const [x, y] = P[idxOf(r)]; out.push(`<path class="refmark" d="${shapePath(shapeFor(r, refTimes), x, y, 4.2)}" fill="${g.color}" stroke="${bg}" stroke-width="1.4"/>`); }
          for (const m of markers) {
            const mi = medianIdx(m, g.rows);
            if (mi) { const [x, y] = P[mi.j]; out.push(`<path d="M${f(x)} ${f(y - 4.5)}l4.5 4.5l-4.5 4.5l-4.5 -4.5z" fill="${paint(m.c)}" stroke="${bg}" stroke-width="1"/>`); }
          }
        });
        out.push('</g>');
        if (screen.length) {
          const lab = (t, j) => { const [x, y] = screen[0][j]; return `<text x="${f(x + 7)}" y="${f(y - 6)}" font-size="10" fill="${ink}" stroke="${bg}" stroke-width="3" paint-order="stroke" stroke-linejoin="round">${t === 0 ? 't = 0' : `${C.fmtNum(t)} s`}</text>`; };
          for (const r of refTimes) out.push(lab(r, idxOf(r)));
        }
        const unitWord = D.probeShown && D.probeShown.unit === 'event' ? 'events' : 'trials';
        out.push(`<text x="${f(traj.x + 10)}" y="${f(traj.y + 17)}" font-size="10.5" fill="${muted}" stroke="${bg}" stroke-width="3" paint-order="stroke" stroke-linejoin="round">○ start${zeroIdx >= 0 ? ' · ● t = 0' : ''}${refTimes.map(r => ` · ${SHAPE_GLYPH[shapeFor(r, refTimes)]} ${C.fmtNum(r)} s`).join('')}${markers.length ? ' · ◆ marker median' : ''}</text>`);
        if (cloud.length && (opts.export || layout.cloudOutside)) out.push(`<text x="${f(traj.x + 10)}" y="${f(traj.y + 31)}" font-size="10.5" fill="${muted}" stroke="${bg}" stroke-width="3" paint-order="stroke" stroke-linejoin="round">${opts.export ? `small shapes: single ${unitWord}, centred on the large ones${layout.cloudOutside ? ` · ${layout.cloudOutside} beyond the frame` : ''}` : `${layout.cloudOutside} ${unitWord} beyond the frame`}</text>`);
        else if (S.cloud && D.probePending) out.push(`<text x="${f(traj.x + 10)}" y="${f(traj.y + 31)}" font-size="10.5" fill="${muted}">loading single ${S.weight === 'trial' ? 'trials' : 'events'}…</text>`);
        layout.traj = {box: traj, screen, project, three, cloud: cloudScreen};
        if (!opts.export) out.push(`<rect class="hit" data-kind="traj" x="${f(traj.x)}" y="${f(traj.y)}" width="${f(traj.w)}" height="${f(traj.h)}" fill="transparent"${three ? ' style="touch-action:none;cursor:grab"' : ''}/>`);
      }

      if (opts.trajectoryOnly) return;
      if (!opts.export) out.push('</g>');
      // ---- component time courses
      {
        const ml = 46, x0 = tc.x + ml, x1 = tc.x + tc.w - (tcScroll ? 16 : 8), pw = x1 - x0, py = tc.y + tcHead;
        const X = t => x0 + (t - pre) / (post - pre) * pw;
        const panels = [], po = tcScroll ? [] : out;
        for (let k = 0; k < K; k++) {
          const y0 = py + k * tcPanel, y1 = y0 + tcPanel - 10;
          let lo = Infinity, hi = -Infinity;
          for (const {fg} of vis) for (const p of fg.coords) { lo = Math.min(lo, p[k]); hi = Math.max(hi, p[k]); }
          if (!Number.isFinite(lo)) { lo = -1; hi = 1; }
          const padY = (hi - lo) * 0.1 || 1; lo -= padY; hi += padY;
          const Y = v => y1 - (v - lo) / (hi - lo) * (y1 - y0);
          panels.push({k, y0, y1, Y});
          po.push(`<rect x="${f(X(Math.max(pre, M.cw[0])))}" y="${f(y0)}" width="${f(X(Math.min(post, M.cw[1])) - X(Math.max(pre, M.cw[0])))}" height="${f(y1 - y0)}" fill="${windowC}" opacity="${isDark() ? 0.5 : 0.55}"/>`);
          if (lo < 0 && hi > 0) po.push(`<line x1="${f(x0)}" x2="${f(x1)}" y1="${f(Y(0))}" y2="${f(Y(0))}" stroke="${gridC}" stroke-width="1.2"/>`);
          if (pre < 0 && post > 0) po.push(`<line x1="${f(X(0))}" x2="${f(X(0))}" y1="${f(y0)}" y2="${f(y1)}" stroke="${ink}" stroke-dasharray="2 3" opacity="0.6"/>`);
          for (const r of S.refs) if (r > pre && r < post) po.push(`<line x1="${f(X(r))}" x2="${f(X(r))}" y1="${f(y0)}" y2="${f(y1)}" stroke="${muted}" stroke-dasharray="5 3"/>`);
          if (S.medians) for (const m of markers) {
            const mi = medianIdx(m, vis.flatMap(({g}) => g.rows));
            if (mi) po.push(`<line x1="${f(X(mi.t))}" x2="${f(X(mi.t))}" y1="${f(y0)}" y2="${f(y1)}" stroke="${paint(m.c)}" stroke-width="1.1" stroke-dasharray="4 3"/>`);
          }
          for (const {g, fg} of vis) po.push(`<path d="${fg.coords.map((p, j) => `${j ? 'L' : 'M'}${f(X(times[j]))} ${f(Y(p[k]))}`).join('')}" fill="none" stroke="${g.color}" stroke-width="1.8" stroke-linejoin="round"${g.dash ? ` stroke-dasharray="${g.dash}"` : ''}/>`);
          po.push(`<line x1="${f(x0)}" x2="${f(x0)}" y1="${f(y0)}" y2="${f(y1)}" stroke="${axisC}"/>`);
          po.push(`<text x="${f(x0 + 6)}" y="${f(y0 + 12)}" font-size="11" font-weight="600" fill="${ink}" stroke="${bg}" stroke-width="3" paint-order="stroke" stroke-linejoin="round">${compName(k)} <tspan font-weight="400" fill="${muted}">${pct(k)}</tspan></text>`);
          for (const v of niceTicks(lo, hi, 2)) po.push(`<text x="${f(x0 - 5)}" y="${f(Y(v) + 3.5)}" text-anchor="end" font-size="9.5" fill="${muted}">${C.fmtNum(v)}</text>`);
          if (!opts.export) po.push(`<rect class="hit" data-kind="tc" data-k="${k}" x="${f(x0)}" y="${f(y0)}" width="${f(pw)}" height="${f(tcPanel)}" fill="transparent"/>`);
        }
        const yb = py + tcShown * tcPanel - 10;
        if (tcScroll) {
          // The box ends on the axis line, so scrolled to the end it shows the last panels exactly.
          const vw = tc.w - 10, fullH = K * tcPanel - 10;
          out.push(`<text id="tcRange" x="${f(x0)}" y="${f(tc.y + 11)}" font-size="10.5" fill="${muted}">${compName(0)}–${compName(tcShown - 1)} of ${K}</text>`);
          tcOverlay = `<div class="tc-scroll" style="left:${f(tc.x)}px;top:${f(py)}px;width:${f(tc.w)}px;height:${f(yb - py)}px">` +
            `<svg xmlns="http://www.w3.org/2000/svg" width="${f(vw)}" height="${f(fullH)}" viewBox="${f(tc.x)} ${f(py)} ${f(vw)} ${f(fullH)}" font-family="${font}">` +
            `${po.join('')}<g id="tcCursor" pointer-events="none"></g><g id="tcHover" pointer-events="none"></g></svg></div>`;
        }
        out.push(`<line x1="${f(x0)}" x2="${f(x1)}" y1="${f(yb)}" y2="${f(yb)}" stroke="${axisC}"/>`);
        for (const v of niceTicks(pre, post, Math.max(3, Math.round(pw / 80)))) out.push(`<text x="${f(X(v))}" y="${f(yb + 14)}" text-anchor="middle" font-size="10" fill="${muted}">${C.fmtNum(v)}</text>`);
        out.push(`<text x="${f((x0 + x1) / 2)}" y="${f(yb + 29)}" text-anchor="middle" font-size="11.5" fill="${ink}">time from ${esc(eventLabel(S.align))} (s)</text>`);
        layout.tc = {box: tc, x0, x1, X, panels, scroll: tcScroll, shown: tcShown, panelH: tcPanel};
      }
      if (!narrow && !opts.export) {
        const sx = traj.x + traj.w + gap / 2, sy = top + Math.min(trajS, tcH) / 2;
        out.push(`<rect class="hit split" data-kind="split" x="${f(traj.x + traj.w)}" y="${f(top)}" width="${gap}" height="${f(row1)}" fill="transparent"/>`,
          `<rect class="grip" x="${f(sx - 1.5)}" y="${f(sy - 20)}" width="3" height="40" rx="1.5" fill="${axisC}" pointer-events="none"/>`);
      }
    }

    // ---- heatmap + loadings
    if (!opts.export && !opts.heatOnly) out.push('<g id="popHeatLayer">');
    const hg = heatGroupIndex(M, fit);
    if (hg) {
      const order = neuronOrder(fit, hg.gi);
      if (!opts.export && popFitIsCurrent()) D.navOrder = {key: navOrderKey(), ids: order.map(u => fit.active_unit_ids[u])};
      const bi = compareIndex(fit, hg.gi), diff = bi === null ? null : heatDifference(fit, hg.gi, bi);
      const heatLabel = diff ? `A − B: ${hg.g.label} − ${fit.groups[bi].label}` : hg.g.label;
      const scaleLabel = diff ? (S.heatNorm === 'z' ? 'ΔHz / training SD' : 'ΔHz / training peak') : (S.heatNorm === 'z' ? 'z-scored with training means/SD' : 'rate / training neuron peak');
      const ml = 50, x0 = heat.x + ml, x1 = heat.x + heat.w, pw = x1 - x0, rowH = heat.h / Math.max(1, U);
      const X = t => x0 + (t - pre) / (post - pre) * pw;
      const sortName = {loading: `${compName(loadingComp(fit))} loading`, peak: 'peak time', rate: 'mean rate', id: 'unit ID', channel: 'peak channel', area: 'area'}[String(S.nsort).split(':')[0]] || 'unit ID';
      if (opts.export) out.push(`<text x="${f(heat.x)}" y="${f(heat.y - 8)}" font-size="12" font-weight="600" fill="${ink}">neurons × time · <tspan fill="${hg.g.color}">${esc(heatLabel)}</tspan><tspan font-weight="400" fill="${muted}"> · ${scaleLabel} · sorted by ${sortName}</tspan></text>`);
      out.push(`<image href="${heatImage(fit, hg.gi, order)}" x="${f(x0)}" y="${f(heat.y)}" width="${f(pw)}" height="${f(heat.h)}" preserveAspectRatio="none" style="image-rendering:pixelated"/>`);
      let runStart = 0;
      for (let r = 1; r <= U; r++) {
        const area = r < U ? (D.unitMap.get(fit.active_unit_ids[order[r]]) || {}).area : null;
        const prev = (D.unitMap.get(fit.active_unit_ids[order[runStart]]) || {}).area;
        if (r === U || area !== prev) {
          out.push(`<rect x="${f(x0 - 8)}" y="${f(heat.y + runStart * rowH)}" width="5" height="${f(Math.max(0.6, (r - runStart) * rowH))}" fill="${areaColor(prev)}"/>`);
          runStart = r;
        }
      }
      if (pre < 0 && post > 0) out.push(`<line x1="${f(X(0))}" x2="${f(X(0))}" y1="${f(heat.y)}" y2="${f(heat.y + heat.h)}" stroke="${ink}" stroke-dasharray="2 3" opacity="0.7"/>`);
      for (const t of M.cw) if (t > pre && t < post) out.push(`<line x1="${f(X(t))}" x2="${f(X(t))}" y1="${f(heat.y)}" y2="${f(heat.y + heat.h)}" stroke="${ink}" stroke-width="0.8" opacity="0.45"/>`);
      const yb = heat.y + heat.h;
      for (const v of niceTicks(pre, post, Math.max(3, Math.round(pw / 80)))) out.push(`<line x1="${f(X(v))}" x2="${f(X(v))}" y1="${f(yb)}" y2="${f(yb + 4)}" stroke="${axisC}"/><text x="${f(X(v))}" y="${f(yb + 16)}" text-anchor="middle" font-size="10" fill="${muted}">${C.fmtNum(v)}</text>`);
      out.push(`<text x="${f((x0 + x1) / 2)}" y="${f(yb + 31)}" text-anchor="middle" font-size="11.5" fill="${ink}">time from ${esc(eventLabel(S.align))} (s)</text>`);
      out.push(`<text transform="translate(${f(heat.x + 14)},${f(heat.y + heat.h / 2)}) rotate(-90)" text-anchor="middle" font-size="11" fill="${muted}">${U} neurons</text>`);
      // colour bar and area key
      const cbW = Math.min(120, pw * 0.3), cbX = x1 - cbW, cbY = yb + 22;
      const stops = [0, 0.25, 0.5, 0.75, 1].map(s => { const v = diff || S.heatNorm === 'z' ? -2.5 + 5 * s : s; const [R, G, B] = C.heatColor(v, diff ? 'z' : S.heatNorm, isDark()); return `<stop offset="${s}" stop-color="rgb(${R},${G},${B})"/>`; }).join('');
      out.push(`<defs><linearGradient id="heatbar">${stops}</linearGradient></defs><rect x="${f(cbX)}" y="${f(cbY)}" width="${f(cbW)}" height="7" rx="2" fill="url(#heatbar)"/>`,
        `<text x="${f(cbX - 4)}" y="${f(cbY + 7)}" text-anchor="end" font-size="9.5" fill="${muted}">${diff ? '−' + C.fmtNum(diff.limit, 2) : S.heatNorm === 'z' ? '−2.5 z' : '0'}</text><text x="${f(x1)}" y="${f(cbY + 18)}" text-anchor="end" font-size="9.5" fill="${muted}">${diff ? '+' + C.fmtNum(diff.limit, 2) : S.heatNorm === 'z' ? '+2.5 z' : 'peak'}</text>`);
      const areas = [...new Set(fit.active_unit_ids.map(id => (D.unitMap.get(id) || {}).area))];
      let ax = x0;
      for (const a of areas) { out.push(`<rect x="${f(ax)}" y="${f(cbY)}" width="8" height="8" rx="2" fill="${areaColor(a)}"/><text x="${f(ax + 11)}" y="${f(cbY + 7.5)}" font-size="10" fill="${muted}">${esc(a || '?')}</text>`); ax += 22 + String(a || '?').length * 6; }
      // loadings aligned to heatmap rows
      const k = loadingComp(fit);
      const lmax = Math.max(1e-9, ...fit.loadings.map(l => Math.abs(l[k])));
      const mid = load.x + load.w / 2, half = load.w / 2 - 4;
      out.push(`<text x="${f(mid)}" y="${f(load.y - 8)}" text-anchor="middle" font-size="11" font-weight="600" fill="${ink}">${compName(k)} loading</text>`);
      let pos = '', neg = '';
      order.forEach((u, r) => {
        const l = fit.loadings[u][k] / lmax * half, y = load.y + r * rowH;
        const d = `M${f(mid)} ${f(y)}h${f(l)}v${f(Math.max(0.6, rowH * 0.86))}h${f(-l)}z`;
        if (l >= 0) pos += d; else neg += d;
      });
      out.push(`<path d="${pos}" fill="${paint('#e03131')}" opacity="0.8"/><path d="${neg}" fill="${paint('#1c7ed6')}" opacity="0.8"/>`,
        `<line x1="${f(mid)}" x2="${f(mid)}" y1="${f(load.y)}" y2="${f(load.y + load.h)}" stroke="${axisC}"/>`);
      layout.heat = {box: heat, x0, x1, X, rowH, order, gi: hg.gi, bi, group: hg.g};
      layout.load = {box: load, rowH, order, k};
      if (!opts.export) out.push(`<rect class="hit" data-kind="heat" style="cursor:pointer" aria-label="Double-click neuron row to open raster" x="${f(x0)}" y="${f(heat.y)}" width="${f(pw)}" height="${f(heat.h)}" fill="transparent"/>`,
        `<rect class="hit" data-kind="load" style="cursor:pointer" aria-label="Double-click loading bar to open raster" x="${f(load.x)}" y="${f(load.y)}" width="${f(load.w)}" height="${f(load.h)}" fill="transparent"/>`);
    }

    if (opts.heatOnly) return {svg: out.join(''), layout};
    if (!opts.export) out.push('</g>');

    // ---- variance explained and diagnostics
    {
      const ml = 34, x0 = vbox.x + ml, x1 = vbox.x + vbox.w, yb = vbox.y + vbox.h - 20, h = vbox.h - 44;
      const r2 = fit.component_r2, maxv = Math.max(0.05, ...r2) * 1.15, step = (x1 - x0) / K, bw = Math.min(34, step * 0.62);
      // Past about ten components, label every nth bar and drop the per-bar percentages.
      const every = Math.max(1, Math.ceil(30 / step)), valueLabels = step >= 22;
      const nameAt = k => (k % every === 0 ? `<text x="${f(x0 + (k + 0.5) * step)}" y="${f(yb + 13)}" text-anchor="middle" font-size="10" fill="${muted}">${compName(k)}</text>` : '');
      const r2Title = S.method === 'pca' ? 'variance explained' : 'R² by each component alone';
      out.push(`<text x="${f(vbox.x)}" y="${f(vbox.y + 10)}" font-size="12" font-weight="600" fill="${ink}">${opts.export ? `training ${r2Title}` : r2Title}</text>`);
      r2.forEach((v, k) => {
        const cx = x0 + (k + 0.5) * step, y = yb - v / maxv * h;
        out.push(`<rect x="${f(cx - bw / 2)}" y="${f(y)}" width="${f(bw)}" height="${f(yb - y)}" rx="2" fill="${paint('#3b5bdb')}" opacity="${(0.9 - 0.45 * k / Math.max(9, K - 1)).toFixed(3)}"/>`,
          valueLabels ? `<text x="${f(cx)}" y="${f(y - 3)}" text-anchor="middle" font-size="9.5" fill="${muted}">${C.fmtNum(100 * v, 0)}%</text>` : '', nameAt(k));
      });
      out.push(`<line x1="${f(x0)}" x2="${f(x1)}" y1="${f(yb)}" y2="${f(yb)}" stroke="${axisC}"/>`);
      // Cumulative: components 1..k together, in the order shown (server-computed from
      // the partial reconstruction, so it is right for FA too).
      const cum = fit.cumulative_r2 || [];
      if (cum.length === K) {
        const cx0 = cbox.x + ml, cx1 = cbox.x + cbox.w, cyb = cbox.y + cbox.h - 20, ch = cbox.h - 44, cstep = (cx1 - cx0) / K;
        const cevery = Math.max(1, Math.ceil(30 / cstep));
        const CX = k => cx0 + (k + 0.5) * cstep, CY = v => cyb - clamp(v, 0, 1) * ch;
        out.push(`<text x="${f(cbox.x)}" y="${f(cbox.y + 10)}" font-size="12" font-weight="600" fill="${ink}">${opts.export ? 'cumulative training variance explained' : 'cumulative'}</text>`);
        for (const v of [0, 0.5, 1]) out.push(`<line x1="${f(cx0)}" x2="${f(cx1)}" y1="${f(CY(v))}" y2="${f(CY(v))}" stroke="${v ? gridC : axisC}"/>`,
          `<text x="${f(cx0 - 4)}" y="${f(CY(v) + 3.5)}" text-anchor="end" font-size="9.5" fill="${muted}">${v * 100}%</text>`);
        out.push(`<path d="${cum.map((v, k) => `${k ? 'L' : 'M'}${f(CX(k))} ${f(CY(v))}`).join('')}" fill="none" stroke="${paint('#3b5bdb')}" stroke-width="1.8" stroke-linejoin="round"/>`);
        cum.forEach((v, k) => {
          out.push(`<circle cx="${f(CX(k))}" cy="${f(CY(v))}" r="${cstep >= 10 ? 2.8 : 1.8}" fill="${paint('#3b5bdb')}"/>`);
          if (k % cevery === 0) out.push(`<text x="${f(CX(k))}" y="${f(cyb + 13)}" text-anchor="middle" font-size="10" fill="${muted}">${compName(k)}</text>`);
          if (cstep >= 30 || k === K - 1) out.push(`<text x="${f(CX(k))}" y="${f(CY(v) - 5)}" text-anchor="${k === K - 1 && cstep < 30 ? 'end' : 'middle'}" font-size="9.5" fill="${muted}" stroke="${bg}" stroke-width="3" paint-order="stroke" stroke-linejoin="round">${C.fmtNum(100 * v, 0)}%</text>`);
        });
      }
      const dropped = fit.dropped_constant_units.length;
      const lines = [
        `${fit.fit_rows} fit rows = ${fit.training ? fit.training.group_keys.length : fit.groups.length} training groups × ${n} bins · ${fit.active_unit_ids.length} neurons${dropped ? ` (${dropped} constant, left out)` : ''}`,
        `all ${K} components together explain ${C.fmtNum(100 * fit.reconstruction_r2, 1)}% · rank ${fit.rank}${fit.converged ? '' : ' · did not converge'}`,
        `means: ${fit.weighting}`,
        fit.training ? `fit ${fit.training.events} events / ${fit.training.trials} trials → display ${fit.training.display_events} / ${fit.training.display_trials}; shared trials ${fit.training.shared_trials}` : fit.scope,
        fit.training && fit.training.held_out_trials ? 'held-out trial IDs · exploratory; neighboring trials may be dependent' : 'selected-group fit / projections · no significance test',
      ];
      if (warn) lines.push(`warning: ${warn}`);
      if (opts.export) lines.forEach((t, i) => out.push(`<text x="${f(dbox.x)}" y="${f(dbox.y + 12 + i * 16)}" font-size="11" fill="${i === 4 ? paint('#e8590c') : i < 2 ? ink : muted}">${esc(t)}</text>`));
      else if (warn) out.push(`<text x="${f(dbox.x)}" y="${f(dbox.y + 12)}" font-size="11" fill="${paint('#e8590c')}">${esc(`warning: ${warn}`)}</text>`);
    }
    const meta = opts.export ? `<metadata>${esc(JSON.stringify(popProvenance(M, fit)))}</metadata>` : '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${font}">${meta}` +
      (opts.export ? `<rect x="-20" y="-20" width="${width + 40}" height="${height + 40}" fill="${bg}"/>` : '') + out.join('') +
      (opts.export ? '' : '<g id="cursorLayer" pointer-events="none"></g><g id="hoverLayer" pointer-events="none"></g>') + '</svg>' + tcOverlay;
    return {svg, layout};
  }

  function drawCursor() {
    const L = D.popLayout, layer = document.getElementById('cursorLayer'), tcLayer = document.getElementById('tcCursor');
    if (!L || !layer) return;
    const j = D.cursor;
    if (j === null || j === undefined || j >= L.n) {
      if (L.cursorNodes) { layer.innerHTML = ''; if (tcLayer) tcLayer.innerHTML = ''; L.cursorNodes = null; }
      $('cursorOut').textContent = 't —'; return;
    }
    const t = L.times[j];
    const line = (id, top, bottom) => `<line id="${id}" y1="${f1(top)}" y2="${f1(bottom)}" stroke="${figVar('--accent')}" stroke-width="1.4"/>`;
    if (!L.cursorNodes || L.cursorNodes.layer !== layer) {
      let html = L.vis.map(({g}, i) => `<circle id="cursorDot${i}" r="5.2" fill="${g.color}" stroke="${figVar('--fig-bg')}" stroke-width="2"/>`).join('');
      const tc = line('cursorTimeLine', L.tc.panels[0].y0, L.tc.panels[L.tc.panels.length - 1].y1);
      if (L.tc.scroll && tcLayer) tcLayer.innerHTML = tc; else html += tc;
      if (L.heat) html += line('cursorHeatLine', L.heat.box.y, L.heat.box.y + L.heat.box.h);
      layer.innerHTML = html;
      L.cursorNodes = {layer, dots: L.vis.map((_, i) => $('cursorDot' + i)), time: $('cursorTimeLine'), heat: L.heat && $('cursorHeatLine')};
    }
    const nodes = L.cursorNodes;
    nodes.dots.forEach((dot, i) => {
      const p = L.traj.screen[i][j]; dot?.setAttribute('cx', f1(p[0])); dot?.setAttribute('cy', f1(p[1]));
    });
    const moveLine = (el, x) => { const v = f1(x); el.setAttribute('x1', v); el.setAttribute('x2', v); };
    if (nodes.time) moveLine(nodes.time, L.tc.X(t));
    if (nodes.heat) moveLine(nodes.heat, L.heat.X(t));
    $('cursorOut').textContent = `t ${t >= 0 ? '+' : ''}${C.fmtNum(t, 2)} s`;
  }
  function stopPlay() { clearInterval(D.playTimer); D.playTimer = 0; const b = $('playBtn'); if (b) b.textContent = '▶'; }
  function togglePlay() {
    if (D.playTimer) { stopPlay(); return; }
    const L = D.popLayout; if (!L) return;
    if (D.cursor === null || D.cursor >= L.n - 1) D.cursor = 0;
    $('playBtn').textContent = '❚❚';
    D.playTimer = setInterval(() => {
      const L2 = D.popLayout; if (!L2) { stopPlay(); return; }
      D.cursor = D.cursor + 1;
      if (D.cursor >= L2.n) { D.cursor = L2.n - 1; stopPlay(); }
      $('cursor').value = D.cursor; drawCursor();
    }, 55);
  }

  function syncPopToolbar(fit, M) {
    const K = fit.components;
    let [a, b, c] = S.axes.map(x => clamp(Number(x) || 0, 0, K - 1));
    if (b === a) b = (a + 1) % K;
    if (c === a || c === b) c = [0, 1, 2, 3].find(x => x < K && x !== a && x !== b) ?? 0;
    S.axes = [a, b, c];
    const opt = sel => [...Array(K).keys()].map(k => `<option value="${k}"${k === sel ? ' selected' : ''}>${compName(k)} · ${C.fmtNum(100 * fit.component_r2[k], 0)}%</option>`).join('');
    $('axX').innerHTML = opt(a); $('axY').innerHTML = opt(b); $('axZ').innerHTML = opt(c);
    $('axZWrap').hidden = !(S.dims === '3' && K >= 3);
    const n = fit.times.length;
    $('cursor').max = n - 1;
    if (D.cursor !== null && D.cursor >= n) D.cursor = n - 1;
    if (D.cursor !== null) $('cursor').value = D.cursor;
    const vis = M.visible.filter(g => fit.groupIndex.has(g.key));
    const hg = heatGroupIndex(M, fit);
    $('heatGroup').disabled = !vis.length;
    $('heatGroup').innerHTML = vis.map(g => `<option value="${esc(g.key)}"${hg && hg.g.key === g.key ? ' selected' : ''}>${esc(g.label)}</option>`).join('');
    const compare = vis.length >= 2 && vis.length <= 4 ? vis.filter(g => !hg || g.key !== hg.g.key) : [];
    if (!compare.some(g => g.key === S.heatCompare)) S.heatCompare = null;
    $('heatCompare').innerHTML = '<option value="">none</option>' + compare.map(g => `<option value="${esc(g.key)}"${g.key === S.heatCompare ? ' selected' : ''}>${esc(g.label)}</option>`).join('');
    $('heatCompare').disabled = !compare.length;
    $('fitGroupsLabel').textContent = fitGroupsText();
    $('fitSplit').value = S.fitSplit;
  }
  const fitGroupsText = () => (S.fitGroups === null ? 'all groups' : `${S.fitGroups.length} group${S.fitGroups.length === 1 ? '' : 's'}`);

  function popEmpty(title, lines, buttons) {
    cancelPopulationReads();
    $('figure').innerHTML = ''; $('figure').classList.remove('stale'); $('popToolbar').hidden = true; $('figOverlay').hidden = true;
    D.popLayout = null; D.popFit = null; D.popModelKey = null; D.navOrder = null;
    for (const id of ['heatGroup', 'heatCompare']) { $(id).innerHTML = ''; $(id).disabled = true; }
    $('empty').innerHTML = `<h3>${esc(title)}</h3>${lines.map(l => `<p>${l}</p>`).join('')}<div class="chips" style="justify-content:center;margin-top:12px">${buttons}</div>`;
    $('empty').hidden = false;
  }
  function renderPopulation() {
    const fig = $('figure');
    $('bars').innerHTML = '';
    document.querySelector('.figure-wrap').classList.add('stacked');
    renderRosterSection();
    let M = buildPopModel();
    if (!D.popLayout) $('popToolbar').hidden = true;
    if (!M) {
      cancelPopulationReads();
      if (fig.querySelector('svg')) fig.classList.add('stale'); else showLoading('Loading…', '');
      return;
    }
    const presetButtons = rosterPresetList().slice(0, 5).map((p, i) => `<button type="button" class="${i ? 'small' : 'primary'}" data-act="rp:${esc(p.id)}">${esc(p.label)}${p.ids ? ` · ${p.ids.length}` : ''}</button>`).join('') +
      '<button type="button" class="small" data-act="choose">Choose neurons…</button>';
    if (M.needRoster) {
      $('title').textContent = 'Population'; $('support').innerHTML = ''; $('legend').innerHTML = '';
      renderQuickFilters({T: M.T, raster: {n: M.T.n, span: new Array(M.T.n).fill([-1e9, 1e9]), status: []}, pre: S.win[0], post: S.win[1]});
      popEmpty('Choose neurons', [], presetButtons);
      return;
    }
    D.popModel = M;
    const areas = [...new Set(S.roster.map(id => (D.unitMap.get(id) || {}).area).filter(Boolean))];
    $('title').textContent = `Population · ${S.roster.length} neurons${areas.length ? ` · ${areas.join(' + ')}` : ''}`;
    const popCaption = `${eventLabel(S.align)} · ${S.policy === 'verified_stable' ? 'trials stable for every neuron' : 'all complete trials'} · bin ${Math.round(S.bin * 1000)} ms · σ ${Math.round(S.sigma * 1000)} ms · ${S.method.toUpperCase()} (${S.scaling === 'zscore' ? 'z-scored' : 'centred'}) · ${S.method === 'tdr' ? `axes: ${S.tdrFactors.map(tdrLabel).join(', ')} · window ${tdrWindow().map(v => C.fmtNum(v)).join(' to ')} s` : `${S.ncomp} components`} · ${S.weight === 'trial' ? 'trial' : 'event'}-weighted means`;
    const shown = M.visible.reduce((acc, g) => acc + g.rows.length, 0);
    const trials = new Set(); M.visible.forEach(g => g.rows.forEach(i => trials.add(M.T.trial[i])));
    $('support').innerHTML = `<b>${shown}</b> events · <b>${trials.size}</b> trials · <b>${S.roster.length}</b> neurons`;
    markExclusions(M);
    D.figMeta = {...(D.figMeta || {}), title: $('title').textContent, subtitle: popCaption, method: ''};
    renderLegend(M);
    renderQuickFilters(M);
    if (S.roster.length < 2) { popEmpty('Add at least one more neuron', ['A population fit needs two or more neurons.'], presetButtons); return; }
    if (!M.rows.length) {
      const lines = [];
      if (M.excl[1] + M.excl[2]) lines.push(`${esc(String(M.excl[1] + M.excl[2]))} events fall outside the <b>${M.common}</b> trials that ${S.policy === 'verified_stable' ? 'are stable for all' : 'are complete for'} these ${S.roster.length} neurons.`);
      if (M.excl[3]) lines.push(`${M.excl[3]} events have a window (plus the 0.4 s guard) that leaves the shared run — try a shorter window.`);
      if (M.filtered === M.T.n) lines.push('The filters exclude every event.');
      popEmpty('No events to fit', lines, (S.policy === 'verified_stable' ? '<button type="button" class="primary" data-act="all-complete">Use all complete trials</button><button type="button" class="small" data-act="rp:stable">Shared-stable SUA + MUA</button>' : '') +
        (S.filters.length ? '<button type="button" class="small" data-act="clear-filters">Clear filters</button>' : ''));
      return;
    }
    if (S.method === 'tdr' && S.tdrFactors.length < 2) { popEmpty('Choose TDR factors', ['Targeted dimensionality reduction needs at least two factors (one axis each); pick them in Model & display.'], ''); return; }
    if (nComp() > S.roster.length) { popEmpty('Too many components', [`${nComp()} components need at least ${nComp()} neurons; this roster has ${S.roster.length}.`], ''); return; }
    let req;
    try { req = fitRequest(M); }
    catch (e) { popEmpty('Training selection is not supported', [esc(e.message)], ''); return; }
    const key = populationFitKey(req);
    if (D.fitPending && D.fitPending !== key) { cancelRead(populationReads, 'popfit'); D.fitPending = null; }
    if (D.probePending && D.popKey !== key) { cancelRead(populationReads, 'popprobe'); D.probePending = null; }
    const fit = cacheGet(D.fits, key);
    if (!fit) {
      const err = D.fitErrors.get(key);
      if (err) { popEmpty('The fit did not run', [esc(err)], '<button type="button" class="small" data-act="refit">Try again</button>'); return; }
      requestFit(req, key);
      if (fig.querySelector('svg') && D.popLayout) fig.classList.add('stale');
      else showLoading(`Fitting ${S.method.toUpperCase()} to ${S.roster.length} neurons…`, `${M.grouping.groups.length} groups · ${M.rows.length} events`);
      return;
    }
    fig.classList.remove('stale');
    $('empty').hidden = true;
    if (fit.training) {
      const rowSets = new Map(fit.groups.map(g => [g.key, new Set(g.row_ids)]));
      const samples = new Map(fit.groups.map(g => [g.key, g.sample]));
      const groups = M.grouping.groups.map(g => ({...g, sample: samples.get(g.key), rows: g.rows.filter(i => rowSets.get(g.key)?.has(M.T.rowId[i]))}));
      M = {...M, grouping: {...M.grouping, groups}, visible: groups.filter(g => !g.hidden), rows: groups.flatMap(g => g.rows)};
      D.popModel = M;
      const shownTrials = new Set(M.visible.flatMap(g => g.rows.map(i => M.T.trial[i])));
      $('support').innerHTML = `<b>${M.visible.reduce((a, g) => a + g.rows.length, 0)}</b> events · <b>${shownTrials.size}</b> trials · <b>${fit.active_unit_ids.length}</b> neurons`;
      renderLegend(M);
    }
    D.popFit = fit; D.popKey = key; D.popReq = req; D.popModelKey = popModelKey();
    D.probeShown = null;
    const neededProbe = S.cloud && `${key}|${cloudTimes(fit).join(',')}`;
    if (D.probePending && D.probePending !== neededProbe) { cancelRead(populationReads, 'popprobe'); D.probePending = null; }
    if (S.cloud) {
      const probeTimes = cloudTimes(fit);
      if (probeTimes.length) {
        const pkey = `${key}|${probeTimes.join(',')}`;
        if (D.probes.has(pkey)) D.probeShown = D.probes.get(pkey);
        else requestProbe({...req, probe_times: probeTimes}, pkey);
      }
    }
    syncPopToolbar(fit, M);
    const width = Math.max(300, Math.floor(document.querySelector('.figure-wrap').clientWidth || ($('stage').clientWidth - 36)));
    const {svg, layout} = popFigureSVG(M, fit, width);
    mountPopFigure(fig, svg, layout);
    D.figMeta = {title: $('title').textContent, subtitle: popCaption, width};
    drawCursor();
    D.figMeta.method = `${fit.scope} · condition means per group, ${S.method === 'tdr' ? `one axis per factor: regression of single-event rates on the factors (world coded ${S.worldCoding === 'steps' ? 'as PP→PM and PM→MM steps' : 'PP −1, PM 0, MM +1'}; other categories effect-coded), read at each factor's peak time, denoised in the leading PC subspace and orthogonalised by QR` : `one joint ${S.method.toUpperCase()} basis (sklearn, as the classic workspace) · component signs set so each component's largest loading is positive`}`;
  }
  function popStaticKey() {
    return JSON.stringify([S.popSplit, S.refs, S.medians, isDark()]);
  }
  function popCameraKey() {
    return JSON.stringify([D.view3d.yaw, D.view3d.pitch, S.axes, S.dims, S.cloudAlpha, S.cloudFit]);
  }
  function popHeatKey() {
    return JSON.stringify([S.heatNorm, S.nsort, S.heatGroup, S.heatCompare]);
  }
  function rerenderPopFigure() {
    const M = D.popModel, fit = D.popFit;
    if (!popFitIsCurrent()) return;
    const width = D.figMeta ? D.figMeta.width : 800;
    const L = D.popLayout, layer = $('popTrajLayer');
    if (layer && L?.fit === fit && L.model === M && L.width === width && L.staticKey === popStaticKey()) {
      if (L.heatKey !== popHeatKey() && $('popHeatLayer')) {
        const {svg, layout} = popFigureSVG(M, fit, width, {heatOnly: true});
        $('popHeatLayer').innerHTML = svg;
        L.heat = layout.heat; L.load = layout.load; L.heatKey = layout.heatKey;
      }
      if (L.cameraKey === popCameraKey()) { drawCursor(); return; }
      const {svg, layout} = popFigureSVG(M, fit, width, {trajectoryOnly: true});
      layer.innerHTML = svg;
      if (layout.cloudCanvas) $('cloudPixels').appendChild(layout.cloudCanvas);
      L.cameraKey = layout.cameraKey; L.cloudCanvas = layout.cloudCanvas; L.traj = layout.traj; L.vis = layout.vis; L.cloudOutside = layout.cloudOutside;
      drawCursor(); return;
    }
    const {svg, layout} = popFigureSVG(M, fit, width);
    mountPopFigure($('figure'), svg, layout); drawCursor();
  }
  // Redraws keep the time-course box where it was scrolled to.
  function mountPopFigure(fig, svg, layout) {
    fig.innerHTML = svg;
    if (layout.cloudCanvas) $('cloudPixels').appendChild(layout.cloudCanvas);
    D.popLayout = layout; $('popToolbar').hidden = false;
    placePopOverlay();
    const box = fig.querySelector('.tc-scroll');
    if (box) { box.scrollTop = D.tcScroll || 0; tcRangeLabel(box); }
  }
  // The overlay's controls sit on the SVG's own coordinates: the figure is drawn 1:1 at the top-left of .figure-wrap.
  function placePopOverlay() {
    const ov = $('figOverlay'), L = D.popLayout;
    if (!ov) return;
    ov.hidden = !(S.mode === 'population' && L && L.traj);
    if (ov.hidden) return;
    const at = (el, x, y) => { el.style.left = `${f1(x)}px`; el.style.top = `${f1(y)}px`; };
    const b = L.traj.box, three = L.traj.three, X = $('ovX'), Y = $('ovY'), Z = $('axZWrap');
    ov.classList.toggle('three', three);
    Y.classList.toggle('rot', !three);
    if (three) {
      // Rotating in 3D: the three pickers, lettered, along the box's bottom edge.
      at(X, b.x + 10, b.y + b.h - 34); at(Y, b.x + 16 + X.offsetWidth, b.y + b.h - 34); at(Z, b.x + 22 + X.offsetWidth + Y.offsetWidth, b.y + b.h - 34);
    } else {
      at(X, b.x + b.w / 2 - X.offsetWidth / 2, b.y + b.h - 6 - X.offsetHeight);
      at(Y, b.x + 4 + Y.offsetHeight / 2 - Y.offsetWidth / 2, b.y + b.h / 2 - Y.offsetHeight / 2);
    }
    const H = L.heat, ctl = $('heatCtl');
    ctl.hidden = !H;
    if (H) at(ctl, H.box.x, H.box.y - ctl.offsetHeight - 6);
  }
  function tcRangeLabel(box) {
    const L = D.popLayout, el = document.getElementById('tcRange');
    if (!L || !el || !L.tc.scroll) return;
    const K = L.tc.panels.length, a = clamp(Math.round(box.scrollTop / L.tc.panelH), 0, K - L.tc.shown);
    el.textContent = `${compName(a)}–${compName(a + L.tc.shown - 1)} of ${K}`;
  }

  // hover and 3D rotation in the population figure
  function popPoint(evt) {
    const svg = $('figure').querySelector('svg'), r = svg.getBoundingClientRect(), L = D.popLayout;
    return {x: (evt.clientX - r.left) * (L.width / r.width), y: (evt.clientY - r.top) * (L.height / r.height)};
  }
  function popHover(kind, hit, p, evt) {
    const L = D.popLayout, fit = D.popFit, hl = document.getElementById('hoverLayer'), tcl = document.getElementById('tcHover');
    if (!L || !fit || !hl) return;
    if (tcl) tcl.innerHTML = '';
    const names = fit.method;
    if (kind === 'traj') {
      let near = null;
      for (const pt of L.traj.cloud || []) { const d = (pt.x - p.x) ** 2 + (pt.y - p.y) ** 2; if (d < 42 && (!near || d < near.d)) near = {...pt, d}; }
      if (near) {
        hl.innerHTML = `<circle cx="${f1(near.x)}" cy="${f1(near.y)}" r="5" fill="none" stroke="${near.g.color}" stroke-width="2"/>`;
        const unit = D.probeShown && D.probeShown.unit === 'event' ? 'event row' : 'trial';
        tooltip(`<div class="tr" style="--c:${near.g.color}"><i></i><span><b>${esc(near.g.label)}</b></span></div><div class="kv"><span>${unit}</span><b>${near.id}</b><span>at</span><b>${near.t === 0 ? 't = 0' : `${C.fmtNum(near.t)} s`} (bin ${C.fmtNum(near.centre, 3)} s)</b>${S.axes.slice(0, S.dims === '3' ? 3 : 2).map(k => `<span>${compName(k, names)}</span><b>${C.fmtNum(near.c[k], 2)}</b>`).join('')}</div>`, evt.clientX, evt.clientY);
        return;
      }
      let best = null;
      L.vis.forEach(({g, fg}, vi) => L.traj.screen[vi].forEach((q, j) => { const d = (q[0] - p.x) ** 2 + (q[1] - p.y) ** 2; if (!best || d < best.d) best = {d, g, fg, j, q}; }));
      if (!best || best.d > 900) { hl.innerHTML = ''; $('tooltip').hidden = true; return; }
      hl.innerHTML = `<circle cx="${f1(best.q[0])}" cy="${f1(best.q[1])}" r="6" fill="none" stroke="${best.g.color}" stroke-width="2"/>`;
      const c = best.fg.coords[best.j];
      tooltip(`<div class="tr" style="--c:${best.g.color}"><i></i><span><b>${esc(best.g.label)}</b></span></div><div class="kv"><span>time</span><b>${C.fmtNum(fit.times[best.j], 3)} s</b>${S.axes.slice(0, S.dims === '3' ? 3 : 2).map(k => `<span>${compName(k, names)}</span><b>${C.fmtNum(c[k], 2)}</b>`).join('')}</div>`, evt.clientX, evt.clientY);
    } else if (kind === 'tc') {
      const k = Number(hit.dataset.k), t = D.popLayout.pre + (p.x - L.tc.x0) / (L.tc.x1 - L.tc.x0) * (L.post - L.pre);
      const j = clamp(Math.floor((t - L.pre) / fit.bin), 0, L.n - 1), x = L.tc.X(fit.times[j]);
      const last = L.tc.panels[L.tc.panels.length - 1];
      const line = `<line x1="${f1(x)}" x2="${f1(x)}" y1="${f1(L.tc.panels[0].y0)}" y2="${f1(last.y1)}" stroke="${figVar('--fig-muted')}"/>`;
      if (L.tc.scroll && tcl) { tcl.innerHTML = line; hl.innerHTML = ''; } else hl.innerHTML = line;
      tooltip(`<b>${compName(k, names)} · t = ${C.fmtNum(fit.times[j], 3)} s</b>${L.vis.map(({g, fg}) => `<div class="tr" style="--c:${g.color}"><i></i><span>${esc(g.label)}</span><em>${C.fmtNum(fg.coords[j][k], 2)}</em></div>`).join('')}`, evt.clientX, evt.clientY);
    } else if (kind === 'heat' || kind === 'load') {
      const box = kind === 'heat' ? L.heat : L.load, rowH = box.rowH;
      const r = clamp(Math.floor((p.y - box.box.y) / rowH), 0, box.order.length - 1), u = box.order[r];
      const id = fit.active_unit_ids[u], unit = D.unitMap.get(id) || {id};
      const kv = [['area · quality', `${unit.area || '?'} · ${String(unit.quality || '').toUpperCase()}`]];
      if (kind === 'heat') {
        const t = L.pre + (p.x - L.heat.x0) / (L.heat.x1 - L.heat.x0) * (L.post - L.pre);
        const j = clamp(Math.floor((t - L.pre) / fit.bin), 0, L.n - 1), a = fit.groups[L.heat.gi].means[j][u];
        const v = L.heat.bi === null ? a : a - fit.groups[L.heat.bi].means[j][u];
        kv.push(['quantity', L.heat.bi === null ? 'group rate' : 'A minus B rate']);
        kv.push(['time', `${C.fmtNum(fit.times[j], 3)} s`], ['rate', `${C.fmtNum(v, 1)} spikes/s`], [L.heat.bi === null ? 'z (training scale)' : 'ΔHz / training SD', C.fmtNum((v - (L.heat.bi === null ? fit.stats.mu[u] : 0)) / fit.stats.sd[u], 2)]);
      }
      for (let k = 0; k < fit.components; k++) kv.push([`${compName(k, names)} loading`, C.fmtNum(fit.loadings[u][k], 3)]);
      hl.innerHTML = `<rect x="${f1(L.heat ? L.heat.x0 : 0)}" y="${f1(box.box.y + r * rowH)}" width="${f1(L.width - (L.heat ? L.heat.x0 : 0))}" height="${f1(Math.max(rowH, 1.5))}" fill="${figVar('--accent')}" opacity="0.18"/>`;
      tooltip(`<b>${esc(unitShort(unit))}</b><div class="kv">${kv.map(([a, v]) => `<span>${esc(a)}</span><b>${esc(v)}</b>`).join('')}</div>`, evt.clientX, evt.clientY);
    }
  }
  let rotate = null, split = null, splitDown = 0;
  function bindPopFigure(fig) {
    fig.addEventListener('dblclick', evt => {
      if (!popFitIsCurrent() || !D.popLayout) return;
      const hit = evt.target.closest && evt.target.closest('.hit');
      if (!hit || !['heat', 'load'].includes(hit.dataset.kind)) return;
      const box = D.popLayout[hit.dataset.kind], p = popPoint(evt);
      const r = clamp(Math.floor((p.y - box.box.y) / box.rowH), 0, box.order.length - 1);
      const id = D.popFit.active_unit_ids[box.order[r]];
      if (!D.unitMap.has(id)) { toast('This unit is no longer available in the session.', true); return; }
      S.unit = id;
      const listed = unitList().some(u => u.id === id);
      setMode('raster');
      if (!listed) toast('Opened selected unit; it is outside the current picker filters or stepping roster.');
      evt.preventDefault();
    });
    fig.addEventListener('pointerdown', evt => {
      if (S.mode !== 'population' || !D.popLayout) return;
      const hit = evt.target.closest && evt.target.closest('.hit');
      if (hit && hit.dataset.kind === 'split' && D.popLayout.split) {
        // Two presses within 400 ms reset to half each.  Counted here because, once the first
        // press captures the pointer, the browser sends the dblclick to the figure, not the divider.
        const now = performance.now();
        if (now - splitDown < 400) { splitDown = 0; S.popSplit = 0.5; saveState(); rerenderPopFigure(); evt.preventDefault(); return; }
        splitDown = now;
        const r = fig.querySelector('svg').getBoundingClientRect();
        split = {x: evt.clientX, w0: D.popLayout.split.w, avail: D.popLayout.split.avail, k: D.popLayout.width / r.width};
        fig.setPointerCapture(evt.pointerId); fig.style.cursor = 'col-resize'; hideTip(); evt.preventDefault();
      } else if (hit && hit.dataset.kind === 'traj' && D.popLayout.traj.three) {
        rotate = {x: evt.clientX, y: evt.clientY, yaw: D.view3d.yaw, pitch: D.view3d.pitch};
        fig.setPointerCapture(evt.pointerId); hideTip(); evt.preventDefault();
      } else if (hit && evt.pointerType !== 'mouse') {
        popHover(hit.dataset.kind, hit, popPoint(evt), evt);
        clearTimeout(tipTimer); tipTimer = setTimeout(hideTip, 3500);
      }
    });
    fig.addEventListener('pointermove', evt => {
      if (S.mode !== 'population' || !D.popLayout) return;
      if (rotate) {
        D.view3d.yaw = rotate.yaw + (evt.clientX - rotate.x) * 0.01;
        D.view3d.pitch = clamp(rotate.pitch + (evt.clientY - rotate.y) * 0.01, -1.45, 1.45);
        if (!D.rotFrame) D.rotFrame = requestAnimationFrame(() => { D.rotFrame = 0; rerenderPopFigure(); });
        return;
      }
      if (split) {
        const w = clamp(split.w0 + (evt.clientX - split.x) * split.k, SPLIT_MIN, split.avail - SPLIT_MIN);
        if (Math.abs(w - D.popLayout.split.w) < 1) return;  // a still pointer must not redraw between the clicks of a double-click
        S.popSplit = w / split.avail;
        if (!D.rotFrame) D.rotFrame = requestAnimationFrame(() => { D.rotFrame = 0; rerenderPopFigure(); });
        return;
      }
      const hit = evt.target.closest && evt.target.closest('.hit');
      if (!hit || hit.dataset.kind === 'split') { if (evt.pointerType === 'mouse' || hit) hideTip(); return; }
      popHover(hit.dataset.kind, hit, popPoint(evt), evt);
    });
    const end = () => { rotate = null; if (split) { split = null; fig.style.cursor = ''; saveState(); } };
    fig.addEventListener('pointerup', end);
    fig.addEventListener('pointercancel', end);
    fig.addEventListener('scroll', evt => {  // scroll does not bubble; capture it from the time-course box
      if (!evt.target.classList || !evt.target.classList.contains('tc-scroll')) return;
      D.tcScroll = evt.target.scrollTop; tcRangeLabel(evt.target);
    }, true);
  }

  function popProvenance(M, fit) {
    const hg = heatGroupIndex(M, fit), bi = hg ? compareIndex(fit, hg.gi) : null;
    const difference = bi === null ? null : {A: hg.g.key, B: fit.groups[bi].key, sign: 'A minus B', scaling: S.heatNorm, limit: heatDifference(fit, hg.gi, bi).limit};
    return {tool: `electro_gui ${VERSION} explorer · population`, generated: new Date().toISOString(), session_id: D.summary.session_id,
      source: D.summary.source, alignment: S.align, policy: S.policy, unit_ids: S.roster.slice(),
      active_unit_ids: fit.active_unit_ids, dropped_constant_units: fit.dropped_constant_units, method: fit.method, scaling: fit.scaling,
      components: fit.components, component_r2: fit.component_r2, cumulative_r2: fit.cumulative_r2, explained_variance_ratio: fit.explained_variance_ratio,
      training: fit.training, normalization: fit.normalization, difference,
      reconstruction_r2: fit.reconstruction_r2, rank: fit.rank, fit_rows: fit.fit_rows, converged: fit.converged, warnings: fit.warnings,
      weighting: fit.weighting, window: fit.window, bin: fit.bin, sigma: fit.sigma, common_trials: fit.common_trials,
      groups: fit.groups.map(g => ({key: g.key, label: g.label, sample: g.sample, events: g.events, trials: g.trials, row_ids: g.row_ids})), scope: fit.scope, tdr: fit.tdr || null, state: S};
  }
  function popExportSVG() {
    if (!popFitIsCurrent()) throw Error('The population figure is updating; wait for the current fit before exporting.');
    const width = Math.max(900, D.figMeta.width);
    return popFigureSVG(D.popModel, D.popFit, width, {export: true, title: D.figMeta.title, subtitle: `${D.summary.session_id} · ${D.figMeta.subtitle}`}).svg;
  }
  async function popExport(kind) {
    const M = D.popModel, fit = D.popFit;
    if (!popFitIsCurrent() || !D.popLayout) throw Error('The population figure is updating; wait for the current fit before exporting.');
    const stem = `${D.summary.session_id}_population_${S.roster.length}neurons_${S.align}_${S.method}`;
    const names = [...Array(fit.components).keys()].map(k => compName(k, fit.method));
    if (kind === 'svg') download(`${stem}.svg`, new Blob([popExportSVG()], {type: 'image/svg+xml'}));
    else if (kind === 'png') await pngFromSVG(popExportSVG(), `${stem}.png`);
    else if (kind === 'coords') {
      const lines = [['group', 'time_s', ...names].join(',')];
      for (const g of fit.groups) g.coords.forEach((c, j) => lines.push([csv(g.label), tidy(fit.times[j], 4), ...c.map(v => tidy(v, 5))].join(',')));
      download(`${stem}_coordinates.csv`, new Blob([`# ${JSON.stringify(popProvenance(M, fit))}\n` + lines.join('\n')], {type: 'text/csv'}));
    } else if (kind === 'loadings') {
      const lines = [['unit_id', 'peak_channel', 'area', 'quality', ...names.map(n => `${n}_loading`)].join(',')];
      fit.active_unit_ids.forEach((id, u) => { const x = D.unitMap.get(id) || {}; lines.push([id, x.peak_channel ?? '', csv(x.area), csv(x.quality), ...fit.loadings[u].map(v => tidy(v, 6))].join(',')); });
      download(`${stem}_loadings.csv`, new Blob([`# ${JSON.stringify(popProvenance(M, fit))}\n` + lines.join('\n')], {type: 'text/csv'}));
    } else if (kind === 'cloud' && D.probeShown) {
      const lines = [['group', 'time_s', 'bin_centre_s', 'unit', 'id', ...names].join(',')];
      for (const pr of D.probeShown.probes) for (const pg of pr.groups) {
        const label = (fit.groups.find(g => g.key === pg.key) || {}).label || pg.key;
        pg.points.forEach((c, k) => lines.push([csv(label), tidy(pr.t, 4), tidy(pr.bin_centre, 4), D.probeShown.unit, pg.ids[k], ...c.map(v => tidy(v, 5))].join(',')));
      }
      download(`${stem}_single_trials.csv`, new Blob([`# ${JSON.stringify(popProvenance(M, fit))}\n# ${D.probeShown.note}\n` + lines.join('\n')], {type: 'text/csv'}));
    } else if (kind === 'json') download(`${stem}_settings.json`, new Blob([JSON.stringify(popProvenance(M, fit), null, 2)], {type: 'application/json'}));
  }
  function setMode(mode) {
    if (S.mode === mode) return;
    stopPlay(); hideTip();
    resetPrediction(); cancelPopulationReads();
    S.mode = mode;
    applyMode(); closeSheet();
    $('empty').hidden = true;
    $('figure').innerHTML = '';
    renderStructure();
    changed({data: true});
  }
  function applyMode() {
    document.documentElement.dataset.mode = S.mode;
    document.querySelectorAll('#modes button').forEach(b => b.classList.toggle('on', b.dataset.mode === S.mode));
  }

  // --------------------------------------------------------------- export
  function provenance(M) {
    return {tool: `electro_gui ${VERSION} explorer`, generated: new Date().toISOString(), session_id: D.summary.session_id,
      source: D.summary.source, unit: M.unit, alignment: S.align, policy: S.policy, guard_s: C.GUARD_S,
      yoked_trials: M.yoke ? {first: M.yoke.from, last: M.yoke.to, n: M.yoke.last - M.yoke.first + 1} : null,
      events_shown: M.visible.reduce((a, g) => a + g.rows.length, 0), state: S};
  }
  // What the figure shows, for scripts and agents: one JSON node instead of a footer and a subtitle to scrape.
  // Same source identity as the exports; refreshed on every render.
  function figureState() {
    if (!D.summary) return {tool: `electro_gui ${VERSION}`, session: S.session, ready: false, error: D.fatal || null};
    const pop = S.mode === 'population', M = pop ? D.popModel : D.model;
    const groups = M && M.visible ? M.visible.map(g => ({key: g.key, label: g.label, events: g.rows.length, ...(g.sample ? {sample: g.sample} : {})})) : [];
    let trialCount = M?.trialCount;
    if (trialCount === undefined && M?.visible) {
      const trials = new Set();
      for (const g of M.visible) for (const i of g.rows) trials.add(M.T.trial[i]);
      trialCount = trials.size;
    }
    const excl = M && M.excl ? {filtered: M.filtered || 0, yoked: M.yoked || 0, outside_trials: M.excl[1] + M.excl[2], window: M.excl[3],
      hidden: M.grouping ? M.grouping.groups.filter(g => g.hidden).reduce((a, g) => a + g.rows.length, 0) : 0} : null;
    const u = !pop && M ? M.unit : null;
    return {
      tool: `electro_gui ${VERSION}`, ready: !!(M && M.visible), mode: pop ? 'population' : 'raster',
      session: D.summary.session_id, source: {path: D.summary.source.path || null, sha256: D.summary.source.sha256 || null},
      alignment: {key: S.align, label: eventLabel(S.align)},
      ...(pop ? {neurons: S.roster.length, method: S.method} : {unit: u ? {id: u.id, peak_channel: u.peak_channel ?? null, area: u.area || null, quality: u.quality || null} : {id: S.unit}}),
      counts: M && M.visible ? {events: groups.reduce((a, g) => a + g.events, 0), trials: trialCount, excluded: excl} : null,
      groups, title: $('title').textContent, caption: D.figMeta ? D.figMeta.subtitle || '' : '', method_note: D.figMeta ? D.figMeta.method || '' : '',
      settings: {policy: S.policy, window_s: S.win, count_window_s: S.cw, bin_ms: Math.round(S.bin * 1000), sigma_ms: Math.round(S.sigma * 1000),
        weight: S.weight, error: S.err, color: S.color, style: S.style, panel: S.panel, filters: S.filters, sort: pop ? S.nsort : S.sort},
      ...(!pop && M && M.sig ? {rate_tests: sigSummary(M)} : {}),
      ...(pop && D.popFit && popFitIsCurrent() ? {fit: {components: D.popFit.components, component_r2: D.popFit.component_r2, training: D.popFit.training || null,
        scope: D.popFit.scope || null, warnings: D.popFit.warnings || []}} : {}),
    };
  }
  function publishState() {
    const node = document.getElementById('figure-state');
    if (!node) return;
    try { node.textContent = JSON.stringify(figureState()); } catch (e) { node.textContent = JSON.stringify({error: e.message}); }
  }
  function download(name, blob) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  function fileStem() {
    const u = D.model && D.model.unit;
    return `${D.summary.session_id}_unit${String(S.unit).padStart(4, '0')}${u && u.peak_channel !== null && u.peak_channel !== undefined ? `_ch${u.peak_channel}` : ''}_${S.align}`;
  }
  function exportSVG() {
    const M = D.model;
    const width = Math.max(720, D.figMeta.width);
    const {svg, layout} = figureSVG(M, width, {export: true, title: D.figMeta.title, subtitle: `${D.summary.session_id} · ${D.figMeta.subtitle}`});
    const L = layout.panels[0], strip = S.rowRate && layout.panels.length === 1;
    if (!S.bars && !strip) return svg;
    const bw = 230;
    let side = strip ? rowRateSVG(rowRateSeries(M, L), bw, {export: true}) : '', H = layout.height;
    if (S.bars) {
      const top = strip ? L.rBot + ROW_RATE_GAP : Math.max(0, L.pTop - 40);
      const bh = strip ? Math.max(240, layout.height - top) : Math.min(360, Math.max(240, layout.height * 0.5));
      side += `<g transform="translate(0,${f1(top)})">${barsSVG(M, bw, bh).replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '')}</g>`;
      H = Math.max(H, top + bh);
    }
    const W = width + bw + 16;
    return svg.replace(/^<svg[^>]*>/, `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${Math.ceil(H)}" viewBox="0 0 ${W} ${Math.ceil(H)}" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif"><rect x="-20" y="-20" width="${W + 40}" height="${Math.ceil(H) + 40}" fill="${figVar('--fig-bg')}"/>`)
      .replace(/<\/svg>$/, `<g transform="translate(${width + 16},0)">${side}</g></svg>`);
  }
  async function doExport(kind) {
    if (!D.model || !D.model.rows.length) { toast('Nothing to export yet.', true); return; }
    if (kind === 'svg' || kind === 'png') await sigSettled();
    const M = D.model, stem = fileStem();
    if (kind === 'svg') download(`${stem}.svg`, new Blob([exportSVG()], {type: 'image/svg+xml'}));
    else if (kind === 'png') await pngFromSVG(exportSVG(), `${stem}.png`);
    else if (kind === 'psth') {
      const lines = [['group', 'panel', 'time_s', 'mean_hz', `${S.err === 'ci' ? 'sem' : 'sem'}_hz`, 'n_units', 'weighting', 'n_events', 'n_trials'].join(',')];
      for (const g of M.visible) M.grid.times.forEach((t, j) => lines.push([csv(g.label), csv(g.panelLabel), tidy(t, 4), tidy(g.psth.mean[j], 4), tidy(g.psth.sem[j], 4), g.psth.n, S.weight, g.psth.events, g.psth.trials].join(',')));
      download(`${stem}_psth.csv`, new Blob([`# ${JSON.stringify(provenance(M))}\n` + lines.join('\n')], {type: 'text/csv'}));
    } else if (kind === 'rows') {
      const fields = [...new Set(['world', 'role', 'action', 'outcome', 'order', 'previous_role', S.color, S.style, S.panel, ...S.filters.map(f => f.k)].filter(k => k && M.T.byKey.has(k)))];
      const markers = S.markers.filter(m => M.markerData[m.id]);
      const head = ['row_id', 'trial', 't_session_s', 'event', 'group', 'panel', 'count_window_spikes', 'count_window_rate_hz', ...markers.map(m => `marker_${m.label || m.e}_s`), ...fields];
      const lines = [head.map(csv).join(',')];
      for (const g of M.visible) for (const i of g.sorted) {
        const n = C.countIn(M.spikes[i], M.cw[0], M.cw[1]);
        lines.push([M.T.rowId[i], M.T.trial[i], tidy(M.T.t[i], 6), csv(M.T.event ? M.T.event[i] : S.align), csv(g.label), csv(g.panelLabel), n, tidy(n / (M.cw[1] - M.cw[0]), 4),
          ...markers.map(m => { const v = C.markerLatency(M.markerData[m.id][i]); return Number.isFinite(v) ? tidy(v, 5) : ''; }),
          ...fields.map(k => csv(C.rawValue(M.T.byKey.get(k), i)))].join(','));
      }
      download(`${stem}_rows.csv`, new Blob([`# ${JSON.stringify(provenance(M))}\n` + lines.join('\n')], {type: 'text/csv'}));
    } else if (kind === 'json') download(`${stem}_settings.json`, new Blob([JSON.stringify(provenance(M), null, 2)], {type: 'application/json'}));
  }
  async function svgToPng(svg, scale) {
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svg], {type: 'image/svg+xml'}));
    try {
      await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('the figure could not be drawn as a picture')); img.src = url; });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext('2d'); ctx.scale(scale, scale); ctx.drawImage(img, 0, 0);
      return await new Promise((res, rej) => canvas.toBlob(b => (b ? res(b) : rej(new Error('the browser could not encode the picture'))), 'image/png'));
    } finally { URL.revokeObjectURL(url); }
  }
  async function pngFromSVG(svg, name) { download(name, await svgToPng(svg, 2)); }
  const csv = v => { if (v === null || v === undefined) return ''; const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

  // ---------------------------------------------------------- interaction
  function tooltip(html, x, y) {
    const tip = $('tooltip');
    tip.innerHTML = html; tip.hidden = false;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let left = x + 14, top = y + 14;
    if (left + w > innerWidth - 8) left = x - w - 14;
    if (top + h > innerHeight - 8) top = y - h - 14;
    tip.style.left = `${Math.max(8, left)}px`; tip.style.top = `${Math.max(8, top)}px`;
  }
  const hideTip = () => {
    $('tooltip').hidden = true;
    for (const id of ['hoverLayer', 'btHover', 'tcHover', 'rowRateHover']) { const h = document.getElementById(id); if (h) h.innerHTML = ''; }
  };
  function svgPoint(evt) {
    const svg = $('figure').querySelector('svg');
    const r = svg.getBoundingClientRect();
    return {x: (evt.clientX - r.left) * (D.layout.width / r.width), y: (evt.clientY - r.top) * (D.layout.height / r.height)};
  }
  function timeAt(L, x) { return D.layout.pre + (x - L.x0) / L.plotW * (D.layout.post - D.layout.pre); }
  function hoverPsth(L, p, evt) {
    const M = D.model, t = timeAt(L, p.x);
    const j = clamp(Math.floor((t - M.grid.pre) / M.grid.bin), 0, M.grid.n - 1);
    const x = L.x0 + (M.grid.times[j] - D.layout.pre) / (D.layout.post - D.layout.pre) * L.plotW;
    const hl = document.getElementById('hoverLayer');
    if (hl) hl.innerHTML = `<line x1="${f1(x)}" x2="${f1(x)}" y1="${f1(L.rTop)}" y2="${f1(L.pBot)}" stroke="${figVar('--fig-muted')}" stroke-width="1"/>` +
      L.groups.map(g => { const v = g.psth.mean[j]; const y = L.pBot - clamp(v / M.ymax, 0, 1.02) * (L.pBot - L.pTop); return `<circle cx="${f1(x)}" cy="${f1(y)}" r="3.5" fill="${g.color}" stroke="${figVar('--fig-bg')}" stroke-width="1.5"/>`; }).join('');
    const rows = L.groups.map(g => `<div class="tr" style="--c:${g.color}"><i></i><span>${esc(g.label)}</span><em>${C.fmtNum(g.psth.mean[j], 1)}${M.errMul ? ` ± ${C.fmtNum(M.errMul * g.psth.sem[j], 1)}` : ''}</em></div>`).join('');
    tooltip(`<b>t = ${C.fmtNum(M.grid.times[j], 3)} s</b> <span style="opacity:.7">spikes/s</span>${rows}`, evt.clientX, evt.clientY);
  }
  /** The drawn raster row under a point of panel L: {b, k, i} or null. */
  function rowAt(L, p) {
    const b = L.blocks.find(x => p.y >= x.top && p.y < x.top + x.height);
    if (!b || !b.rows.length) return null;
    const k = clamp(Math.floor((p.y - b.top) / b.rowH), 0, b.rows.length - 1);
    return {b, k, i: b.rows[k]};
  }
  function hoverRaster(L, p, evt) {
    const r = rowAt(L, p);
    if (!r) { hideTip(); return; }
    highlightRow(L, r);
    tooltip(rowTip(D.model.T, r.i), evt.clientX, evt.clientY);
  }
  function highlightRow(L, {b, k, i}) {
    const g = b.g || b.owner.get(i);
    const hl = document.getElementById('hoverLayer');
    const yc = b.top + (k + 0.5) * b.rowH;
    if (hl) hl.innerHTML = `<rect x="${f1(L.x0)}" y="${f1(yc - Math.max(b.rowH, 2) / 2)}" width="${f1(L.plotW)}" height="${f1(Math.max(b.rowH, 2))}" fill="${g.color}" opacity="0.18"/>`;
  }

  let brush = null, tipTimer = 0, cwEdge = null;
  /** The count-window edge (0 or 1) within reach of an SVG x on panel L, or -1. */
  function cwEdgeAt(L, x, reach) {
    const X = t => L.x0 + (t - D.layout.pre) / (D.layout.post - D.layout.pre) * L.plotW;
    const d = [0, 1].map(k => Math.abs(x - X(S.cw[k]))), k = d[0] <= d[1] ? 0 : 1;
    return d[k] <= reach ? k : -1;
  }
  // Raster | PSTH divider.  Height moves between the two and their sum stays put, so a
  // fitted page still fits; in fit mode the raster share lives in D.fitRasterH.
  let psplit = null, psplitDown = 0;
  // Drawn heights, with the figure's own narrow (< 560 px) scaling.
  const narrowFig = () => !!(D.layout && D.layout.width < 560);
  const psthScale = () => (narrowFig() ? 170 / 205 : 1);
  function setRasterPx(h) {
    if (fitsWindow()) D.fitRasterH = h;
    else S.rasterH = clamp(Math.round(h / (narrowFig() ? 0.8 : 1)), RASTER_MIN, RASTER_MAX);
  }
  function dragPsthSplit(evt) {
    const dy = (evt.clientY - psplit.y) * psplit.k;
    const r = clamp(Math.round(psplit.r0 + dy), fitsWindow() ? RASTER_FIT_MIN : RASTER_MIN, RASTER_MAX);
    const p = clamp(psplit.p0 - (r - psplit.r0), PSTH_MIN * psthScale(), PSTH_MAX * psthScale());
    const r2 = psplit.r0 + (psplit.p0 - p);  // the PSTH may have hit its limit first
    if (Math.abs(p - psthHeight(narrowFig())) < 1) return;  // a still pointer must not redraw between the clicks of a double-click
    S.psthH = clamp(Math.round(p / psthScale()), PSTH_MIN, PSTH_MAX);
    setRasterPx(r2);
    syncRasterOut(); schedule();
  }
  function resetPsthSplit() {
    const before = psthHeight(narrowFig());
    S.psthH = DEFAULTS.psthH;
    if (!fitsWindow()) setRasterPx(rasterHeight(narrowFig()) + before - psthHeight(narrowFig()));
    changed();
  }

  function bindFigure() {
    const fig = $('figure');
    fig.addEventListener('pointermove', evt => {
      if (!D.layout || !D.model) return;
      if (psplit) { dragPsthSplit(evt); return; }
      const p = svgPoint(evt);
      if (cwEdge) {
        const L = D.layout.panels[cwEdge.p], t = tidy(Math.round(timeAt(L, clamp(p.x, L.x0, L.x1)) / 0.01) * 0.01);
        if (cwEdge.k === 0) S.cw[0] = Math.min(t, S.cw[1] - 0.01); else S.cw[1] = Math.max(t, S.cw[0] + 0.01);
        changed(); return;
      }
      if (brush) {
        const L = D.layout.panels[brush.p];
        const a = clamp(Math.min(brush.x, p.x), L.x0, L.x1), z = clamp(Math.max(brush.x, p.x), L.x0, L.x1);
        const hl = document.getElementById('hoverLayer');
        if (hl) hl.innerHTML = `<rect x="${f1(a)}" y="${f1(L.rTop)}" width="${f1(z - a)}" height="${f1(L.pBot - L.rTop)}" fill="${figVar('--accent')}" opacity="0.15"/>`;
        return;
      }
      const hit = evt.target.closest && evt.target.closest('.hit');
      if (!hit || hit.dataset.kind === 'rsplit') { if (evt.pointerType === 'mouse' || hit) hideTip(); return; }
      const L = D.layout.panels[Number(hit.dataset.p)];
      fig.style.cursor = hit.dataset.kind === 'psth' && evt.pointerType === 'mouse' && cwEdgeAt(L, p.x, 6) >= 0 ? 'ew-resize' : '';
      hit.dataset.kind === 'psth' ? hoverPsth(L, p, evt) : hoverRaster(L, p, evt);
    });
    fig.addEventListener('pointerleave', evt => { if (evt.pointerType === 'mouse' && !brush) hideTip(); });
    fig.addEventListener('pointerdown', evt => {
      const hit = evt.target.closest && evt.target.closest('.hit');
      if (!hit || !D.layout) return;
      if (hit.dataset.kind === 'rsplit') {
        // Two presses within 400 ms reset the PSTH height (the pointer is captured, so the
        // browser's dblclick would go to the figure rather than the divider).
        const now = performance.now();
        if (now - psplitDown < 400) { psplitDown = 0; resetPsthSplit(); evt.preventDefault(); return; }
        psplitDown = now;
        const r = fig.querySelector('svg').getBoundingClientRect();
        psplit = {y: evt.clientY, r0: rasterHeight(narrowFig()), p0: psthHeight(narrowFig()), k: D.layout.height / r.height};
        fig.setPointerCapture(evt.pointerId); fig.style.cursor = 'row-resize'; hideTip(); evt.preventDefault();
        return;
      }
      if (hit.dataset.kind === 'psth' && (evt.pointerType !== 'mouse' || evt.button === 0)) {
        const pi = Number(hit.dataset.p), k = cwEdgeAt(D.layout.panels[pi], svgPoint(evt).x, evt.pointerType === 'mouse' ? 6 : 14);
        if (k >= 0) { cwEdge = {p: pi, k}; fig.setPointerCapture(evt.pointerId); hideTip(); evt.preventDefault(); return; }
      }
      if (evt.pointerType === 'mouse' && evt.button === 0 && hit.dataset.kind === 'psth') {
        brush = {p: Number(hit.dataset.p), x: svgPoint(evt).x, moved: false};
        fig.setPointerCapture(evt.pointerId);
        hideTip();
      } else if (evt.pointerType !== 'mouse') {
        const L = D.layout.panels[Number(hit.dataset.p)], p = svgPoint(evt);
        hit.dataset.kind === 'psth' ? hoverPsth(L, p, evt) : hoverRaster(L, p, evt);
        clearTimeout(tipTimer); tipTimer = setTimeout(hideTip, 3500);
      }
    });
    fig.addEventListener('pointerup', evt => {
      if (psplit) { psplit = null; fig.style.cursor = ''; saveState(); return; }
      if (cwEdge) { cwEdge = null; fig.style.cursor = ''; return; }
      if (!brush) return;
      const L = D.layout.panels[brush.p], x = svgPoint(evt).x;
      if (Math.abs(x - brush.x) > 4) {
        const snap = v => Math.round(v / 0.01) * 0.01;
        const a = snap(timeAt(L, clamp(Math.min(brush.x, x), L.x0, L.x1))), z = snap(timeAt(L, clamp(Math.max(brush.x, x), L.x0, L.x1)));
        if (z - a >= 0.01) { S.cw = [tidy(a), tidy(z)]; changed(); toast(`Count window [${C.fmtNum(S.cw[0])}, ${C.fmtNum(S.cw[1])}) s`); }
      }
      brush = null; hideTip();
    });
    fig.addEventListener('pointercancel', () => { brush = null; cwEdge = null; if (psplit) { psplit = null; fig.style.cursor = ''; saveState(); } hideTip(); });
    fig.addEventListener('click', evt => {
      const hit = evt.target.closest && evt.target.closest('.hit');
      if (!hit || hit.dataset.kind !== 'raster' || !D.layout || !D.model) return;
      const r = rowAt(D.layout.panels[Number(hit.dataset.p)], svgPoint(evt));
      if (r) setPin(pinFromRow(D.model.T, r.i));
    });
    bindPopFigure(fig);
    bindRowRate();
  }

  // Hovering the rate-by-row strip at a height shows every group's smoothed rate there (as
  // the PSTH hover does at a time) and lights up the raster row at that height, whose trial
  // a click pins.
  function rowRateRow(evt) {
    const R = D.rowRate, svg = $('bars').querySelector('svg');
    const hit = evt.target.closest && evt.target.closest('.hit');
    if (!R || !D.model || !svg || !hit || hit.dataset.kind !== 'rowrate') return null;
    const box = svg.getBoundingClientRect(), y = (evt.clientY - box.top) * svg.viewBox.baseVal.height / box.height;
    const r = rowAt(R.L, {x: 0, y});
    return r ? {r, y} : null;
  }
  function hoverRowRate(evt) {
    const R = D.rowRate, h = rowRateRow(evt);
    if (!h) { hideTip(); return; }
    const {r, y} = h, yc = r.b.top + (r.k + 0.5) * r.b.rowH;
    const X = v => R.x0 + clamp(v / R.max, 0, 1) * (R.x1 - R.x0);
    const here = [];
    for (const s of R.series) {
      if (s.b !== r.b || y < s.y[0] - 3 || y > s.y[s.y.length - 1] + 3) continue;
      const j = clamp(C.lowerBound(s.y, y), 0, s.y.length - 1), jj = j > 0 && y - s.y[j - 1] < s.y[j] - y ? j - 1 : j;
      here.push({s, v: s.v[jj], y: s.y[jj]});
    }
    highlightRow(R.L, r);
    const trial = D.model.T.trial[r.i];
    tooltip(`<b>rate by row</b> <span style="opacity:.7">spikes/s · trial ${esc(trial)}</span>` +
      here.map(({s, v}) => `<div class="tr" style="--c:${s.g.color}"><i></i><span>${esc(s.g.label)} <small>· σ ${s.sigma} rows</small></span><em>${C.fmtNum(v, 2)}</em></div>`).join('') +
      `<div class="hint">count-window rate [${C.fmtNum(D.model.cw[0])}, ${C.fmtNum(D.model.cw[1])}) s, Gaussian over each group's rows · click to pin trial ${esc(trial)}</div>`, evt.clientX, evt.clientY);
    const layer = document.getElementById('rowRateHover');
    if (layer) layer.innerHTML = `<line x1="${R.x0}" x2="${R.x1}" y1="${f1(yc)}" y2="${f1(yc)}" stroke="${figVar('--fig-muted')}" stroke-width="1" opacity="0.6"/>` +
      here.map(({s, v, y: yv}) => `<circle cx="${f1(X(v))}" cy="${f1(yv)}" r="3.5" fill="${s.g.color}" stroke="${figVar('--fig-bg')}" stroke-width="1.5"/>`).join('');
  }
  function bindRowRate() {
    const side = $('bars');
    side.addEventListener('pointermove', evt => { if (evt.pointerType === 'mouse') hoverRowRate(evt); });
    side.addEventListener('pointerdown', evt => { if (evt.pointerType !== 'mouse') hoverRowRate(evt); });
    side.addEventListener('pointerleave', evt => { if (evt.pointerType === 'mouse') hideTip(); });
    side.addEventListener('click', evt => { const h = rowRateRow(evt); if (h) setPin(pinFromRow(D.model.T, h.r.i)); });
  }

  // ---------------------------------------------------- behavior timeline
  // Session time on x; predator (−) and prey (+) rows; filled = touched, empty =
  // avoided, red × = incorrect, outline = the object's displayed colour.  A click
  // on a raster row, an object, an event tick or a trial pins that trial: it stays
  // highlighted in every raster panel and the timeline centres on it.
  const ERROR_COLOR = '#d62728';
  let btPending = false;
  function scheduleBehavior() {
    if (btPending) return;
    btPending = true;
    const run = () => { if (!btPending) return; btPending = false; renderBehavior(); };
    requestAnimationFrame(run);
    setTimeout(run, 80);
  }
  function btCentre(B) {
    if (D.btC === null) {
      const p = S.pin ? B.trials.pos.get(S.pin.trial) : undefined;
      D.btC = p !== undefined ? p + 0.5 : S.btN / 2;
    }
    return D.btC;
  }
  /** Index of each table row's visible group in the current model (-1: not in the raster). */
  function rowOwners(M) {
    if (!M) return null;
    if (!M.owner) {
      M.owner = new Int16Array(M.T.n).fill(-1);
      M.visible.forEach((g, gi) => g.rows.forEach(i => { M.owner[i] = gi; }));
    }
    return M.owner;
  }
  const tableFor = () => (D.model && D.model.T && D.model.T.alignment === S.align ? D.model.T : D.tables.get(S.align));

  // Yoked, the rasters keep only the timeline's trials: at least YOKE_MIN of them (or every
  // trial there is), centred on the pinned trial as far as covering the whole view allows.
  const YOKE_MIN = 20;
  const yokeWanted = () => S.yoke && S.bt && S.mode === 'raster';
  function yokeRange() {
    const B = D.behavior;
    if (!yokeWanted() || !B || !B.trials.n) return null;
    const V = C.behaviorView(B, btCentre(B), S.btN);
    const pinPos = S.pin ? B.trials.pos.get(S.pin.trial) : undefined;
    const {first, last} = C.yokedTrials(B, V, pinPos !== undefined ? pinPos : Math.floor((V.a + V.b) / 2), YOKE_MIN);
    const ids = new Set();
    for (let p = first; p <= last; p++) ids.add(B.trials.id[p]);
    return {first, last, ids, key: `${first}|${last}`, from: B.trials.id[first], to: B.trials.id[last]};
  }
  /** True when the rasters were drawn for a different yoked range than the timeline now implies. */
  function yokeStale() {
    const y = yokeRange();
    return (y ? y.key : null) !== (D.model && D.model.yokeKey ? D.model.yokeKey : null);
  }
  /** The timeline moved: redraw it, and the rasters too when their yoked trials changed. */
  function behaviorMoved() {
    if (yokeStale()) schedule(); else scheduleBehavior();
  }

  function renderBehavior() {
    const host = $('behavior');
    if (!host || S.mode !== 'raster') return;
    host.classList.toggle('collapsed', !S.bt);
    $('btToggle').setAttribute('aria-expanded', String(S.bt));
    renderPinInfo();
    if (!S.bt) { D.btLayout = null; return; }
    const fig = $('btFig'), B = D.behavior;
    if (!B) {
      fig.innerHTML = D.behaviorError
        ? `<p class="bt-note">Behavior timeline unavailable: ${esc(D.behaviorError)}. A server started before this feature needs a restart.</p>`
        : '<p class="bt-note">Loading behavior…</p>';
      D.btLayout = null; return;
    }
    if (!B.trials.n) { fig.innerHTML = '<p class="bt-note">No trials with recorded times in this session.</p>'; D.btLayout = null; return; }
    const width = Math.max(260, Math.floor(fig.clientWidth || $('stage').clientWidth - 36));
    const key = JSON.stringify([S.unit, S.align, btCentre(B), S.btN, width, S.yoke, yokeRange()?.key, isDark(), D.trainErrors.get(S.unit)]);
    const tab = tableFor(), train = D.trains.get(S.unit);
    const previous = D.btLayout;
    if (previous && previous.key === key && previous.behavior === B && previous.T === tab && previous.train === train) {
      const model = D.model?.T === tab ? D.model : null;
      const owner = rowOwners(model);
      if (previous.model === D.model || previous.ticks.every(t => t.color === (model?.visible[owner[t.i]]?.color || null))) {
        previous.model = D.model; drawBehaviorPin(); return;
      }
    }
    const {svg, layout} = behaviorSVG(B, width);
    Object.assign(layout, {key, behavior: B, train, model: D.model});
    const view = $('btViewport'), selection = $('btOverviewView');
    if (D.btLayout && D.btLayout.overview === D.behaviorOverview && view && selection) {
      view.innerHTML = layout.viewport; selection.innerHTML = layout.selection;
    } else fig.innerHTML = svg;
    layout.overview = D.behaviorOverview;
    delete layout.viewport; delete layout.selection;
    D.btLayout = layout;
    const n = B.trials.n;
    $('btN').max = String(n);
    $('btN').value = String(Math.min(S.btN, n));
    const {first, last} = C.viewTrials(B, layout.view);
    $('btNOut').textContent = S.btN >= n ? `all ${n} trials` : `${last - first + 1} trials · ${B.trials.id[first]}–${B.trials.id[last]}`;
    $('btYoke').setAttribute('aria-pressed', String(S.yoke)); $('btYoke').classList.toggle('on', S.yoke);
    drawBehaviorPin();
  }

  function behaviorSVG(B, width) {
    const ink = figVar('--fig-ink'), muted = figVar('--fig-muted'), gridC = figVar('--fig-grid'), axisC = figVar('--fig-axis'), bg = figVar('--fig-bg');
    const narrow = width < 560, f = f1;
    const ml = narrow ? 52 : 88, mr = 10, x0 = ml, x1 = width - mr, plotW = x1 - x0;
    const labH = 16, rowH = 36, evH = 18, spH = 22, axH = 26, ovGap = 6, ovH = 14;
    const yPred = labH + rowH / 2, yPrey = labH + rowH * 1.5, eTop = labH + 2 * rowH + 4, eBot = eTop + evH;
    const sTop = eBot + 3, sBot = sTop + spH;   // the unit's spike train
    const axY = sBot + 2, ovTop = axY + axH + ovGap, height = ovTop + ovH + 5;
    const T = B.trials, O = B.objects;
    const V = C.behaviorView(B, btCentre(B), S.btN);
    D.btC = (V.a + V.b) / 2;
    const span = Math.max(1e-6, V.t1 - V.t0);
    const X = t => x0 + (t - V.t0) / span * plotW;
    const s0 = T.start[0], s1 = Math.max(T.stop[T.n - 1], s0 + 1e-6);
    const XO = t => x0 + (t - s0) / (s1 - s0) * plotW;
    const worldC = w => (SEM.world[w] ? paint(SEM.world[w]) : muted);
    const out = [];
    const firstP = clamp(Math.floor(V.a) - 1, 0, T.n - 1), lastP = clamp(Math.ceil(V.b), 0, T.n - 1);
    out.push(`<clipPath id="btClip"><rect x="${f(x0)}" y="0" width="${f(plotW)}" height="${f(axY)}"/></clipPath><g clip-path="url(#btClip)">`);
    // trial bands, world transitions, trial IDs.  A trial the animal never
    // initiated showed no object and has no world: no band, like the ITI, and
    // a world change is read across it from the last labelled trial.
    let lastLabel = -Infinity, prevW = null;
    for (let q = firstP - 1; q >= 0 && !prevW; q--) prevW = T.world[q];
    for (let p = firstP; p <= lastP; p++) {
      const a = X(T.start[p]), z = X(T.stop[p]);
      const w = T.world[p], change = prevW && w && prevW !== w;
      if (w) prevW = w;
      if (z < x0 - 2 || a > x1 + 2) continue;
      const done = T.complete[p] === true;
      if (T.initiated[p] !== false) out.push(`<rect x="${f(a)}" y="${labH}" width="${f(Math.max(0.5, z - a))}" height="${f(sBot - labH)}" fill="${done ? worldC(w) : muted}" opacity="${done ? (isDark() ? 0.16 : 0.09) : 0.05}"/>`);
      if (change) out.push(`<line x1="${f(a)}" x2="${f(a)}" y1="${labH - 2}" y2="${f(sBot)}" stroke="${ink}" stroke-width="1" stroke-dasharray="4 3" opacity="0.7"/>`);
      const cx = Math.max(a, x0) + 2;
      if (change) { out.push(`<text x="${f(cx)}" y="11" font-size="10.5" font-weight="650" fill="${worldC(w)}">${esc(w)} ${T.id[p]}</text>`); lastLabel = cx + 40; }
      else if (cx > lastLabel + 4 && z - a > 16) { out.push(`<text x="${f(cx)}" y="11" font-size="10" fill="${muted}">${T.id[p]}${done ? '' : ' ✕'}</text>`); lastLabel = cx + 6 * String(T.id[p]).length + 8; }
    }
    // row guides
    out.push(`<line x1="${f(x0)}" x2="${f(x1)}" y1="${f(labH + rowH)}" y2="${f(labH + rowH)}" stroke="${gridC}"/>`);
    const yoke = yokeRange();
    if (yoke) {   // the rasters' trials
      const a = X(T.start[yoke.first]), z = X(T.stop[yoke.last]);
      out.push(`<rect x="${f(a)}" y="${labH - 3}" width="${f(Math.max(1, z - a))}" height="2.5" rx="1" fill="${figVar('--accent')}"/>`);
    }
    // objects: on-screen span, then the glyph at the outcome
    const k0 = C.lowerBound(O.t, V.t0 - 4), k1 = C.lowerBound(O.t, V.t1 + 0.5);
    const sq = narrow ? 7.5 : 8.5, lane = narrow ? 5 : 5.5;
    const glyphs = [];
    let life = '';
    for (let k = k0; k < k1; k++) {
      const yc = (O.role[k] === 'predator' ? yPred : yPrey) + (O.lane[k] - (O.lanes[k] - 1) / 2) * lane;
      const x = X(O.t[k]);
      glyphs.push({k, x, y: yc});
      if (Number.isFinite(O.onset[k])) {
        const c = O.color[k] || muted;
        life += `<line x1="${f(X(O.onset[k]))}" x2="${f(x)}" y1="${f(yc)}" y2="${f(yc)}" stroke="${c}"/>`;
      }
    }
    if (life) out.push(`<g stroke-width="1.3" opacity="${isDark() ? 0.5 : 0.42}">${life}</g>`);
    const touchFill = isDark() ? '#9aa1ad' : '#777777', errC = isDark() ? '#ff6b6b' : ERROR_COLOR;
    for (const g of glyphs) {
      const k = g.k, bar = O.bar[k] === true;
      const w = bar ? sq * 2.1 : sq, h = bar ? sq * 0.7 : sq;
      const stroke = O.color[k] || muted;
      out.push(`<rect x="${f(g.x - w / 2)}" y="${f(g.y - h / 2)}" width="${f(w)}" height="${f(h)}" fill="${O.action[k] === 'touch' ? touchFill : bg}" stroke="${stroke}" stroke-width="1.6"/>`);
      if (O.correct[k] === false) {
        const r = Math.min(w, h) * 0.34;
        out.push(`<path d="M${f(g.x - r)} ${f(g.y - r)}l${f(2 * r)} ${f(2 * r)}M${f(g.x - r)} ${f(g.y + r)}l${f(2 * r)} ${f(-2 * r)}" stroke="${errC}" stroke-width="1.4" stroke-linecap="round"/>`);
      }
    }
    // this alignment's rows: ticks coloured by raster group, faint when not in the raster
    const Tab = tableFor(), owner = rowOwners(D.model && D.model.T === Tab ? D.model : null);
    const ticks = [];
    if (Tab) {
      const i0 = C.lowerBound(Tab.t, V.t0), i1 = C.lowerBound(Tab.t, V.t1);
      const stride = Math.max(1, Math.ceil((i1 - i0) / (plotW * 1.5)));
      const paths = new Map();
      for (let i = i0; i < i1; i += stride) {
        const gi = owner ? owner[i] : -1, x = X(Tab.t[i]);
        const c = gi >= 0 ? D.model.visible[gi].color : null;
        ticks.push({i, x, color: c});
        paths.set(c, (paths.get(c) || '') + (c ? `M${f(x)} ${f(eTop + 1)}v${evH - 2}` : `M${f(x)} ${f(eTop + 5)}v${evH - 10}`));
      }
      for (const [c, d] of paths) out.push(c ? `<path d="${d}" stroke="${c}" stroke-width="1.2"/>` : `<path d="${d}" stroke="${muted}" stroke-width="1" opacity="0.45"/>`);
    }
    // the unit's spike train, every spike (no eligibility rule), one tick per pixel
    // column shaded by its count: single spikes while they are sparser than a pixel,
    // a density strip when zoomed out
    const train = D.trains.get(S.unit);
    let spikeRate = null;
    if (train) {
      const W = Math.max(1, Math.round(plotW)), SHADES = 5;
      const {counts, ref, n} = C.spikeColumns(train, V.t0, V.t1, W);
      spikeRate = n / span;
      if (D.spikeGlyphs?.width !== width) D.spikeGlyphs = {width, paths: Array.from({length: W}, (_, c) =>
        `M${f(x0 + (c + 0.5) * plotW / W)} ${f(sTop + 1)}v${spH - 2}`)};
      const shade = Array(SHADES + 1).fill('');
      for (let c = 0; c < W; c++) {
        if (!counts[c]) continue;
        const k = Math.min(SHADES, Math.ceil(counts[c] / ref * SHADES));
        shade[k] += D.spikeGlyphs.paths[c];
      }
      for (let k = 1; k <= SHADES; k++) if (shade[k]) out.push(`<path d="${shade[k]}" stroke="${ink}" stroke-width="1" opacity="${(0.25 + 0.75 * k / SHADES).toFixed(2)}"/>`);
    } else {
      const note = D.trainErrors.has(S.unit) ? `spike train unavailable: ${D.trainErrors.get(S.unit)}` : 'loading spikes…';
      out.push(`<text x="${f(x0 + 6)}" y="${f(sTop + spH / 2 + 3.5)}" font-size="10" fill="${muted}">${esc(note)}</text>`);
    }
    out.push('</g>');
    // labels and axis
    const lab = (y, text, sub) => out.push(`<text x="${f(x0 - 8)}" y="${f(y + 3.5)}" text-anchor="end" font-size="${narrow ? 10.5 : 11.5}" fill="${ink}">${esc(text)}${sub ? `<tspan fill="${muted}" font-size="10"> ${esc(sub)}</tspan>` : ''}</text>`);
    lab(yPred, narrow ? 'pred −' : 'Predator', narrow ? '' : '(−)');
    lab(yPrey, narrow ? 'prey +' : 'Prey', narrow ? '' : '(+)');
    out.push(`<text x="${f(x0 - 8)}" y="${f((eTop + eBot) / 2 + 3.5)}" text-anchor="end" font-size="10" fill="${muted}">events</text>`);
    out.push(`<text x="${f(x0 - 8)}" y="${f(sTop + (spikeRate === null ? spH / 2 + 3.5 : 9))}" text-anchor="end" font-size="10" fill="${muted}">spikes</text>`);
    if (spikeRate !== null) out.push(`<text x="${f(x0 - 8)}" y="${f(sTop + 19)}" text-anchor="end" font-size="9.5" fill="${muted}">${C.fmtNum(spikeRate, 1)}/s</text>`);
    out.push(`<line x1="${f(x0)}" x2="${f(x1)}" y1="${f(axY)}" y2="${f(axY)}" stroke="${axisC}"/>`);
    for (const v of niceTicks(V.t0, V.t1, Math.max(3, Math.round(plotW / 90)))) {
      if (v < V.t0 || v > V.t1) continue;
      out.push(`<line x1="${f(X(v))}" x2="${f(X(v))}" y1="${f(axY)}" y2="${f(axY + 4)}" stroke="${axisC}"/>`);
      out.push(`<text x="${f(X(v))}" y="${f(axY + 15)}" text-anchor="middle" font-size="10" fill="${muted}">${C.fmtNum(v)}</text>`);
    }
    out.push(`<text x="${f(x0 - 8)}" y="${f(axY + 15)}" text-anchor="end" font-size="10" fill="${muted}">time (s)</text>`);
    const viewport = out.join(''); out.length = 0;
    // whole-session overview with the visible window
    const prior = D.behaviorOverview;
    let ov = prior?.trials === T && prior.width === width && prior.dark === isDark() ? prior.svg : null;
    if (ov === null) {
      ov = '';
      for (let p = 0; p < T.n; p++) {
        if (T.initiated[p] === false) continue;
        const a = XO(T.start[p]), z = XO(T.stop[p]);
        ov += `<rect x="${f(a)}" y="${f(ovTop)}" width="${f(Math.max(0.6, z - a))}" height="${ovH}" fill="${T.complete[p] === true ? worldC(T.world[p]) : muted}"/>`;
      }
      D.behaviorOverview = {trials: T, width, dark: isDark(), svg: ov};
    }
    const overview = `<g opacity="${isDark() ? 0.55 : 0.4}">${ov}</g>`;
    if (yoke) {
      const a = XO(T.start[yoke.first]), z = XO(T.stop[yoke.last]);
      out.push(`<rect x="${f(a)}" y="${f(ovTop + ovH + 2)}" width="${f(Math.max(2, z - a))}" height="2.5" rx="1" fill="${figVar('--accent')}"/>`);
    }
    const va = XO(V.t0), vz = XO(V.t1);
    out.push(`<rect x="${f(va)}" y="${f(ovTop - 2)}" width="${f(Math.max(3, vz - va))}" height="${ovH + 4}" rx="2" fill="${figVar('--accent')}" fill-opacity="0.12" stroke="${figVar('--accent')}" stroke-width="1.5"/>`);
    out.push(`<text x="${f(x0 - 8)}" y="${f(ovTop + ovH / 2 + 3.5)}" text-anchor="end" font-size="10" fill="${muted}">session</text>`);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${Math.ceil(height)}" viewBox="0 0 ${width} ${Math.ceil(height)}" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif">` +
      `<g id="btViewport">${viewport}</g>${overview}<g id="btOverviewView">${out.join('')}</g>` + '<g id="btPinLayer" pointer-events="none"></g><g id="btHover" pointer-events="none"></g></svg>';
    return {svg, layout: {viewport, selection: out.join(''), width, height, x0, x1, plotW, labH, rowH, eTop, eBot, sTop, sBot, axY, ovTop, ovH, yPred, yPrey, sq, view: V, X, XO, s0, s1, glyphs, ticks, T: Tab}};
  }

  /** What is under a point of the timeline. */
  function behaviorHit(p) {
    const L = D.btLayout, B = D.behavior;
    if (!L || !B) return null;
    if (p.y >= L.ovTop - 4 && p.y <= L.ovTop + L.ovH + 4) return p.x >= L.x0 - 4 && p.x <= L.x1 + 4 ? {kind: 'overview'} : null;
    if (p.x < L.x0 || p.x > L.x1 || p.y > L.axY) return null;
    if (p.y < L.eTop - 2) {
      let best = null, bd = 9;
      for (const g of L.glyphs) { const d = Math.max(Math.abs(g.x - p.x), Math.abs(g.y - p.y)); if (d < bd) { bd = d; best = g; } }
      if (best) return {kind: 'object', k: best.k, x: best.x, y: best.y};
    } else if (p.y <= L.eBot + 2 && L.ticks.length) {
      let best = null, bd = 4;
      for (const tk of L.ticks) { const d = Math.abs(tk.x - p.x); if (d < bd) { bd = d; best = tk; } }
      if (best) return {kind: 'row', i: best.i, x: best.x};
    }
    const t = L.view.t0 + (p.x - L.x0) / L.plotW * (L.view.t1 - L.view.t0);
    const q = C.upperBound(B.trials.start, t) - 1;
    if (q >= 0 && t <= B.trials.stop[q]) return {kind: 'trial', p: q};
    return null;
  }
  function btPoint(evt) {
    const svg = $('btFig').querySelector('svg');
    const r = svg.getBoundingClientRect();
    return {x: (evt.clientX - r.left) * (D.btLayout.width / r.width), y: (evt.clientY - r.top) * (D.btLayout.height / r.height)};
  }
  const yesNo = v => (v === true ? 'yes' : v === false ? 'no' : '—');
  function objectTip(k) {
    const B = D.behavior, O = B.objects, p = O.tpos[k];
    const kv = [['trial', O.trial[k]], ['world', p >= 0 ? B.trials.world[p] || '—' : '—'], ['outcome', eventLabel(O.outcome[k])],
      ['correct', yesNo(O.correct[k])], ['object #', O.order[k] ?? '—'], ['bar object', yesNo(O.bar[k])],
      ['outcome at', `${C.fmtNum(O.t[k], 2)} s`]];
    if (Number.isFinite(O.onset[k])) kv.push(['visible at', `${C.fmtNum(O.onset[k], 2)} s (${C.fmtNum(O.t[k] - O.onset[k], 2)} s before)`]);
    if (O.image[k]) kv.push(['image', O.image[k]]);
    const c = O.color[k] || figVar('--fig-muted');
    return `<div class="tr" style="--c:${c}"><i></i><span><b>${esc(O.role[k] || 'object')} · ${esc(O.action[k] ? C.formatLevel('action', O.action[k]) : '—')}</b></span></div>` +
      `<div class="kv">${kv.map(([a, v]) => `<span>${esc(a)}</span><b>${esc(v)}</b>`).join('')}</div><div class="hint">click to pin this trial</div>`;
  }
  function trialTip(p) {
    const B = D.behavior, T = B.trials, objs = B.byTrial[p], O = B.objects;
    const errors = objs.filter(k => O.correct[k] === false).length;
    const kv = [['world', T.world[p] || '—'], ['strategy', T.intention[p] || '—'], ['success', yesNo(T.success[p])], ['complete', yesNo(T.complete[p])],
      ['time', `${C.fmtNum(T.start[p], 1)}–${C.fmtNum(T.stop[p], 1)} s (${C.fmtNum(T.stop[p] - T.start[p], 1)} s)`],
      ['objects', `${objs.length}${errors ? ` · ${errors} incorrect` : ''}`]];
    if (T.initiated[p] === false) kv.push(['initiated', 'no · no object appeared']);
    return `<b>trial ${T.id[p]}</b><div class="kv">${kv.map(([a, v]) => `<span>${esc(a)}</span><b>${esc(v)}</b>`).join('')}</div><div class="hint">click to pin this trial</div>`;
  }
  function btHover(hit, evt) {
    const L = D.btLayout, layer = document.getElementById('btHover');
    if (!layer) return;
    const muted = figVar('--fig-muted');
    if (!hit || hit.kind === 'overview') { layer.innerHTML = ''; $('tooltip').hidden = true; return; }
    if (hit.kind === 'object') {
      const s = L.sq + 6;
      layer.innerHTML = `<rect x="${f1(hit.x - s / 2 - (D.behavior.objects.bar[hit.k] ? L.sq * 0.55 : 0))}" y="${f1(hit.y - s / 2)}" width="${f1(s + (D.behavior.objects.bar[hit.k] ? L.sq * 1.1 : 0))}" height="${f1(s)}" rx="2.5" fill="none" stroke="${muted}" stroke-width="1.4"/>`;
      tooltip(objectTip(hit.k), evt.clientX, evt.clientY);
    } else if (hit.kind === 'row') {
      layer.innerHTML = `<line x1="${f1(hit.x)}" x2="${f1(hit.x)}" y1="${f1(L.labH)}" y2="${f1(L.sBot)}" stroke="${muted}" stroke-width="1"/>`;
      tooltip(rowTip(L.T, hit.i), evt.clientX, evt.clientY);
    } else {
      const T = D.behavior.trials, a = L.X(T.start[hit.p]), z = L.X(T.stop[hit.p]);
      layer.innerHTML = `<rect x="${f1(a)}" y="${f1(L.labH)}" width="${f1(Math.max(1, z - a))}" height="${f1(L.sBot - L.labH)}" fill="none" stroke="${muted}" stroke-width="1.2"/>`;
      tooltip(trialTip(hit.p), evt.clientX, evt.clientY);
    }
  }
  /** Row tooltip body shared by the raster and the timeline's event ticks. */
  function rowTip(T, i) {
    const M = D.model && D.model.T === T ? D.model : null;
    const owner = rowOwners(M), g = M && owner[i] >= 0 ? M.visible[owner[i]] : null;
    const kv = [['trial', T.trial[i]], ['event time', `${C.fmtNum(T.t[i], 2)} s`]];
    if (T.event) kv.push(['event', eventLabel(T.event[i])]);
    for (const key of ['world', 'role', 'action', 'order', 'previous_role', 'correct', S.color, S.style, S.panel]) {
      const col = key && T.byKey.get(key);
      if (!col || kv.some(([a]) => a === col.label)) continue;
      const v = C.rawValue(col, i);
      kv.push([col.label, typeof v === 'number' ? C.fmtNum(v) : C.formatLevel(key, v)]);
    }
    if (M) {
      kv.push(['spikes in count window', g ? C.countIn(M.spikes[i], M.cw[0], M.cw[1]) : '—']);
      for (const m of S.markers) { const h = M.markerData[m.id] && M.markerData[m.id][i]; if (h && h.length) kv.push([m.label || eventLabel(m.e), `${h.map(x => C.fmtNum(x.t, 3)).join(', ')} s`]); }
    }
    const head = g ? `<div class="tr" style="--c:${g.color}"><i></i><span><b>${esc(g.label)}</b></span></div>` : `<b>${esc(eventLabel(S.align))}</b> <span style="opacity:.7">not in the raster</span>`;
    return `${head}<div class="kv">${kv.map(([a, v]) => `<span>${esc(a)}</span><b>${esc(v)}</b>`).join('')}</div><div class="hint">click to pin this trial</div>`;
  }

  /** Pin a trial (and optionally one of its objects / rows), or clear with null. */
  function setPin(pin) {
    S.pin = pin;
    const B = D.behavior;
    if (pin && B && B.trials.pos.has(pin.trial)) D.btC = B.trials.pos.get(pin.trial) + 0.5;
    saveState();
    if (yokeStale()) { render(); return; }
    drawPin();
    renderBehavior();
  }
  function pinFromRow(T, i) {
    const code = T.objectCodes[i];
    return {trial: T.trial[i], uid: code >= 0 ? T.objectLevels[code] : null, row: T.rowId[i], t: T.t[i]};
  }
  function pinFromObject(k) {
    const O = D.behavior.objects, T = tableFor();
    let row = null;
    if (T) {
      // the row of this object in the current alignment, preferring the one nearest its outcome
      let best = Infinity;
      for (let i = 0; i < T.n; i++) {
        if (T.trial[i] !== O.trial[k] || T.objectCodes[i] < 0 || T.objectLevels[T.objectCodes[i]] !== O.uid[k]) continue;
        const d = Math.abs(T.t[i] - O.t[k]);
        if (d < best) { best = d; row = T.rowId[i]; }
      }
    }
    return {trial: O.trial[k], uid: O.uid[k], row, t: O.t[k]};
  }

  /** The pinned trial in every raster panel; the pinned row outlined. */
  function drawPin() {
    const layer = document.getElementById('pinLayer');
    if (!layer) return;
    const L = D.layout, M = D.model, pin = S.pin;
    if (!pin || !L || !M) { layer.innerHTML = ''; return; }
    const accent = figVar('--accent'), T = M.T, out = [];
    for (const P of L.panels) for (const b of P.blocks) {
      b.rows.forEach((i, k) => {
        if (T.trial[i] !== pin.trial) return;
        const h = Math.max(b.rowH, 3), y = b.top + (k + 0.5) * b.rowH - h / 2;
        const exact = pin.row !== null && T.rowId[i] === pin.row;
        out.push(`<rect x="${f1(P.x0)}" y="${f1(y)}" width="${f1(P.plotW)}" height="${f1(h)}" fill="${accent}" fill-opacity="${exact ? 0.42 : 0.28}"${exact ? ` stroke="${accent}" stroke-width="1.2"` : ''}/>`);
        const tx = S.grouped ? P.x1 + 28 : P.x1 + 1;   // clear of the group counts
        out.push(`<path d="M${f1(tx)} ${f1(y + h / 2)}l6 -4v8z" fill="${accent}"/>`);
      });
    }
    layer.innerHTML = out.join('');
  }
  function drawBehaviorPin() {
    const layer = document.getElementById('btPinLayer'), L = D.btLayout, B = D.behavior, pin = S.pin;
    if (!layer || !L || !B) return;
    if (!pin || !B.trials.pos.has(pin.trial)) { layer.innerHTML = ''; return; }
    const accent = figVar('--accent'), p = B.trials.pos.get(pin.trial), out = [];
    const a = clamp(L.X(B.trials.start[p]), L.x0, L.x1), z = clamp(L.X(B.trials.stop[p]), L.x0, L.x1);
    if (z > a) out.push(`<rect x="${f1(a)}" y="${f1(L.labH - 1)}" width="${f1(Math.max(1.5, z - a))}" height="${f1(L.sBot - L.labH + 1)}" fill="${accent}" fill-opacity="0.08" stroke="${accent}" stroke-width="1.6" rx="2"/>`);
    if (pin.t !== null && pin.t >= L.view.t0 && pin.t <= L.view.t1) {
      const x = L.X(pin.t);
      out.push(`<line x1="${f1(x)}" x2="${f1(x)}" y1="${f1(L.labH)}" y2="${f1(L.axY)}" stroke="${accent}" stroke-width="1.2" stroke-dasharray="3 2"/>`);
    }
    const k = pin.uid !== null ? B.key.get(`${pin.trial}|${pin.uid}`) : undefined;
    const g = k !== undefined && L.glyphs.find(x => x.k === k);
    if (g) {
      const bar = B.objects.bar[k] === true, w = (bar ? L.sq * 2.1 : L.sq) + 8, h = (bar ? L.sq * 0.7 : L.sq) + 8;
      out.push(`<rect x="${f1(g.x - w / 2)}" y="${f1(g.y - h / 2)}" width="${f1(w)}" height="${f1(h)}" rx="3" fill="none" stroke="${accent}" stroke-width="2.2"/>`);
    }
    const xo = L.XO((B.trials.start[p] + B.trials.stop[p]) / 2);
    out.push(`<path d="M${f1(xo)} ${f1(L.ovTop - 3)}l-4 -5h8z" fill="${accent}"/>`);
    layer.innerHTML = out.join('');
  }
  function renderPinInfo() {
    const el = $('btPin');
    if (!el) return;
    const pin = S.pin;
    if (!pin) { el.innerHTML = ''; return; }
    const B = D.behavior, M = D.model;
    const bits = [`<b>trial ${pin.trial}</b>`];
    const p = B ? B.trials.pos.get(pin.trial) : undefined;
    if (p !== undefined && B.trials.world[p]) bits.push(esc(B.trials.world[p]));
    const k = B && pin.uid !== null ? B.key.get(`${pin.trial}|${pin.uid}`) : undefined;
    if (k !== undefined) bits.push(esc(eventLabel(B.objects.outcome[k])));
    if (p !== undefined && B.trials.initiated[p] === false) bits.push('never initiated · in no raster');
    else if (M) {
      const T = M.T, owner = rowOwners(M), why = {filtered: 0, yoked: 0, unstable: 0, window: 0, hidden: 0};
      let all = 0, shown = 0;
      for (let i = 0; i < T.n; i++) {
        if (T.trial[i] !== pin.trial) continue;
        all++;
        if (owner[i] >= 0) shown++;
        else if (!M.fmask[i]) why.filtered++;
        else if (M.yoke && !M.yoke.ids.has(T.trial[i])) why.yoked++;
        else if (M.elig[i] === 1 || M.elig[i] === 2) why.unstable++;
        else if (M.elig[i] === 3) why.window++;
        else why.hidden++;
      }
      const reason = why.unstable ? (S.policy === 'verified_stable' ? 'trial not stable for this unit' : 'trial not complete')
        : why.window ? 'window leaves the stable run' : why.filtered ? 'filtered out' : why.yoked ? 'outside the yoked trials' : why.hidden ? 'in hidden groups' : '';
      bits.push(!all ? `no ${esc(eventLabel(S.align))} rows` : shown === all ? `${all} row${all > 1 ? 's' : ''} in raster`
        : `${shown} of ${all} rows in raster${reason ? ` <span class="why">(${esc(reason)})</span>` : ''}`);
    }
    el.innerHTML = `<span class="pin-chip" title="Show the pinned trial"><i></i><span class="pin-text">${bits.join(' · ')}</span><button type="button" class="x" id="btUnpin" aria-label="Unpin trial" title="Unpin (Esc)">×</button></span>`;
  }

  function bindBehavior() {
    const fig = $('btFig');
    const act = (hit, evt) => {
      if (!hit) return;
      if (hit.kind === 'object') setPin(pinFromObject(hit.k));
      else if (hit.kind === 'row') setPin(pinFromRow(D.btLayout.T, hit.i));
      else if (hit.kind === 'trial') setPin({trial: D.behavior.trials.id[hit.p], uid: null, row: null, t: null});
      if (evt.pointerType !== 'mouse') btHover(behaviorHit(btPoint(evt)), evt);
    };
    const overviewTo = evt => {
      const L = D.btLayout, x = clamp(btPoint(evt).x, L.x0, L.x1);
      D.btC = C.posAtTime(D.behavior, L.s0 + (x - L.x0) / L.plotW * (L.s1 - L.s0));
      behaviorMoved();
    };
    fig.addEventListener('pointerdown', evt => {
      if (!D.btLayout || (evt.pointerType === 'mouse' && evt.button !== 0)) return;
      const p = btPoint(evt), hit = behaviorHit(p);
      if (hit && hit.kind === 'overview') { D.btDrag = {overview: true}; fig.setPointerCapture(evt.pointerId); overviewTo(evt); return; }
      D.btDrag = {x: p.x, c: D.btC, moved: false, hit, id: evt.pointerId};
    });
    fig.addEventListener('pointermove', evt => {
      if (!D.btLayout) return;
      const drag = D.btDrag;
      if (drag && drag.overview) { overviewTo(evt); return; }
      const p = btPoint(evt);
      if (drag && (drag.moved || Math.abs(p.x - drag.x) > 5)) {
        if (!drag.moved) { drag.moved = true; try { fig.setPointerCapture(drag.id); } catch (e) { /* released */ } btHover(null); }
        const V = D.btLayout.view;
        D.btC = drag.c - (p.x - drag.x) / D.btLayout.plotW * (V.b - V.a);
        behaviorMoved();
        return;
      }
      if (evt.pointerType === 'mouse') btHover(behaviorHit(p), evt);
    });
    const end = evt => {
      const drag = D.btDrag;
      D.btDrag = null;
      if (!drag || drag.overview || drag.moved || evt.type === 'pointercancel') return;
      act(drag.hit, evt);
    };
    fig.addEventListener('pointerup', end);
    fig.addEventListener('pointercancel', end);
    fig.addEventListener('pointerleave', evt => { if (evt.pointerType === 'mouse' && !D.btDrag) btHover(null); });
    // Trackpad: horizontal swipe pans, pinch (ctrl + wheel) zooms; a vertical wheel still scrolls the page.
    fig.addEventListener('wheel', evt => {
      const L = D.btLayout, B = D.behavior;
      if (!L || !B) return;
      const V = L.view, count = V.b - V.a;
      if (evt.ctrlKey) {
        evt.preventDefault();
        const x = clamp(btPoint(evt).x, L.x0, L.x1), anchor = V.a + (x - L.x0) / L.plotW * count;
        const n = clamp(Math.round(count * Math.exp(evt.deltaY * 0.01)), 3, B.trials.n);
        S.btN = n;
        D.btC = anchor - (anchor - V.a) * n / count + n / 2;
        saveState(); behaviorMoved();
      } else if (Math.abs(evt.deltaX) > Math.abs(evt.deltaY)) {
        evt.preventDefault();
        D.btC += evt.deltaX / L.plotW * count;
        behaviorMoved();
      }
    }, {passive: false});
    $('btToggle').addEventListener('click', () => { S.bt = !S.bt; changed({data: S.bt}); });
    $('btYoke').addEventListener('click', () => { S.yoke = !S.yoke; changed({data: S.yoke}); });
    $('btN').addEventListener('input', e => { S.btN = Number(e.target.value); saveState(); behaviorMoved(); });
    const pan = dir => { if (!D.btLayout) return; const V = D.btLayout.view; D.btC += dir * Math.max(1, (V.b - V.a) / 2); behaviorMoved(); };
    $('btPrev').addEventListener('click', () => pan(-1));
    $('btNext').addEventListener('click', () => pan(1));
    $('btPin').addEventListener('click', e => {
      if (e.target.closest('#btUnpin')) { setPin(null); return; }
      if (e.target.closest('.pin-chip') && S.pin && D.behavior && D.behavior.trials.pos.has(S.pin.trial)) { D.btC = D.behavior.trials.pos.get(S.pin.trial) + 0.5; behaviorMoved(); }
    });
  }

  function stepUnit(delta) {
    const list = unitList();
    if (!list.length) return;
    let idx = list.findIndex(u => u.id === S.unit);
    if (idx < 0) idx = delta > 0 ? -1 : 0;
    S.unit = list[(idx + delta + list.length) % list.length].id;
    changed({data: true});
  }

  function bindControls() {
    $('sessionSelect').addEventListener('change', e => selectSession(e.target.value));
    $('prevUnit').addEventListener('click', () => stepUnit(-1));
    $('nextUnit').addEventListener('click', () => stepUnit(1));
    $('unitBtn').addEventListener('click', () => D.units.length && openUnitPicker());
    $('alignBtn').addEventListener('click', () => D.summary && openAlignPicker());
    for (const a of ACTIONS) if (a.button) $(a.button).addEventListener('click', () => a.run());
    $('findingBar').addEventListener('toggle', e => { if (openedFinding && e.target.matches('.fb-note')) openedFinding.notesOpen = e.target.open; }, true);
    $('findingBar').addEventListener('click', e => {
      if (e.target.closest('[data-fbclose]')) { openedFinding = null; renderFindingBar(); }
      else if (e.target.closest('[data-fbback]') && openedFinding) openFinding(openedFinding.finding);
    });
    $('cfgFile').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) openConfigFile(f); });
    // Back from another tab: a result viewer may have started or stopped meanwhile.
    addEventListener('focus', () => { if (S.session && (!currentRV() || Date.now() - D.rv.at > 30000)) refreshRV(); });
    $('menuBtn').addEventListener('click', openMenu);
    $('scrim').addEventListener('click', closePop);
    addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        const quiet = $('popover').hidden && !$('controls').classList.contains('open');
        closePop(); hideTip(); closeSheet();
        if (quiet && S.pin && S.mode === 'raster') setPin(null);
      }
      const tag = (e.target.tagName || '').toLowerCase();
      if (['input', 'select', 'textarea'].includes(tag) || e.metaKey || e.ctrlKey || e.altKey || !$('popover').hidden) return;
      const keyed = ACTIONS.find(a => a.keys === e.key && (!a.when || a.when()));
      if (keyed) { e.preventDefault(); keyed.run(); return; }
      if (S.mode === 'population') {
        if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && D.popLayout) {
          e.preventDefault(); stopPlay();
          D.cursor = clamp((D.cursor ?? -1) + (e.key === 'ArrowRight' ? 1 : -1), 0, D.popLayout.n - 1);
          $('cursor').value = D.cursor; drawCursor();
        }
        if (e.key === ' ' && D.popLayout) { e.preventDefault(); togglePlay(); }
        return;
      }
      if (e.key === 'ArrowLeft') { e.preventDefault(); stepUnit(-1); }
      if (e.key === 'ArrowRight') { e.preventDefault(); stepUnit(1); }
    });

    // popover delegation
    const pop = $('popover');
    pop.addEventListener('click', e => {
      const t = e.target.closest('button, [data-close]');
      if (!t) return;
      if (t.hasAttribute('data-close')) { closePop(); return; }
      const act = t.dataset.action && actionById(t.dataset.action);
      if (act && act.run) { closePop(); act.run(); return; }
      if (t.dataset.ru) {
        const id = Number(t.dataset.ru), set = new Set(S.roster);
        set.has(id) ? set.delete(id) : set.add(id);
        S.roster = [...set].sort((a, b) => a - b);
        t.classList.toggle('on', set.has(id)); rosterLive(); rosterChanged(120); return;
      }
      if (t.dataset.rq) { const q = t.dataset.rq; RF.q = RF.q.includes(q) ? RF.q.filter(x => x !== q) : [...RF.q, q]; t.classList.toggle('on'); fillRosterItems(); return; }
      if (t.dataset.ra) { const a = t.dataset.ra; RF.a = RF.a.includes(a) ? RF.a.filter(x => x !== a) : [...RF.a, a]; t.classList.toggle('on'); fillRosterItems(); return; }
      if (t.hasAttribute('data-rall')) { S.roster = [...new Set([...S.roster, ...rosterShown().map(u => u.id)])].sort((a, b) => a - b); fillRosterItems(); rosterChanged(120); return; }
      if (t.hasAttribute('data-rnone')) { const drop = new Set(rosterShown().map(u => u.id)); S.roster = S.roster.filter(id => !drop.has(id)); fillRosterItems(); rosterChanged(120); return; }
      if (t.hasAttribute('data-fitall')) { S.fitGroups = null; openFitGroups(); changed(); return; }
      if (t.hasAttribute('data-fitgroup')) {
        const all = buildPopModel().grouping.groups.map(g => g.key);
        const keys = S.fitGroups === null ? all : S.fitGroups.filter(k => all.includes(k));   // drop groups that no longer exist
        const next = keys.includes(t.dataset.fitgroup) ? keys.filter(k => k !== t.dataset.fitgroup) : [...keys, t.dataset.fitgroup];
        S.fitGroups = next.length && next.length < all.length ? next : null;   // none left, or every one: fit on all groups
        openFitGroups(); changed(); return;
      }
      if (t.dataset.unit) { S.unit = Number(t.dataset.unit); closePop(); changed({data: true}); return; }
      if (t.dataset.align) {
        const old = S.align; S.align = t.dataset.align; closePop();
        if (old !== S.align) { S.hidden = []; if (S.sort.startsWith('field:')) S.sort = 'session'; }
        renderHeader(); changed({data: true, structure: true}); ensureData().then(renderStructure); return;
      }
      if (t.dataset.uq) { const q = t.dataset.uq; S.unitQ = S.unitQ.includes(q) ? S.unitQ.filter(x => x !== q) : [...S.unitQ, q]; t.classList.toggle('on'); fillUnitItems($('unitSearch').value); saveState(); return; }
      if (t.dataset.ua) { const a = t.dataset.ua; S.unitArea = S.unitArea.includes(a) ? S.unitArea.filter(x => x !== a) : [...S.unitArea, a]; t.classList.toggle('on'); fillUnitItems($('unitSearch').value); saveState(); return; }
      if (t.dataset.ustep) { S.unitStep = t.dataset.ustep; saveState(); openUnitPicker(); return; }
      if (t.hasAttribute('data-unoted')) { S.unitNoted = !S.unitNoted; t.classList.toggle('on', S.unitNoted); t.setAttribute('aria-pressed', String(S.unitNoted)); fillUnitItems($('unitSearch').value); saveState(); return; }
      if (t.dataset.tpl) { closePop(); applyTemplate(TEMPLATES[Number(t.dataset.tpl)]); return; }
      if (t.dataset.finding) { const f = D.findings[Number(t.dataset.finding)]; if (f) openFinding(f); return; }
      if (t.dataset.cfg) { closePop(); const c = D.configs[Number(t.dataset.cfg)]; if (c) applyConfig(c.title, c.state); return; }
      if (t.hasAttribute('data-openconfig')) { closePop(); $('cfgFile').click(); return; }
      if (t.hasAttribute('data-savefinding')) { openSaveFinding(); return; }
      if (t.hasAttribute('data-copylink')) { saveState(); setTimeout(() => navigator.clipboard.writeText(location.href).then(() => toast('Link copied — it restores this exact view.'), () => toast(location.href)), 300); return; }
      if (t.dataset.exp) { closePop(); (S.mode === 'population' ? popExport : doExport)(t.dataset.exp).catch(err => toast(err.message, true)); return; }
      if (t.dataset.mdel) { S.markers = S.markers.filter(m => m.id !== t.dataset.mdel); if (S.sort === `marker:${t.dataset.mdel}`) S.sort = 'session'; closePop(); renderStructure(); changed(); return; }
    });
    pop.addEventListener('input', e => {
      if (['unitSearch', 'rosterSearch'].includes(e.target.id)) {
        if (searchFrame !== null) cancelAnimationFrame(searchFrame);
        const el = e.target;
        searchFrame = requestAnimationFrame(() => { searchFrame = null; if (el.isConnected) fillSearch(el); });
      }
      if (e.target.id === 'alignSearch') fillAlignItems(e.target.value);
    });
    pop.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || !['unitSearch', 'alignSearch'].includes(e.target.id)) return;
      if (e.target.id === 'unitSearch' && searchFrame !== null) { cancelAnimationFrame(searchFrame); searchFrame = null; fillSearch(e.target); }
      const first = pop.querySelector(e.target.id === 'unitSearch' ? '[data-unit]' : '[data-align]');
      if (first) first.click();
    });
    addEventListener('resize', () => { placePop(); schedule(); });
    // Pickers fill their lists after opening; re-place whenever the popover changes size.
    if (window.ResizeObserver) new ResizeObserver(() => placePop()).observe(pop);

    // filters
    $('quickFilters').addEventListener('click', e => {
      const b = e.target.closest('[data-qf]');
      if (!b) return;
      const key = b.dataset.qf, level = b.dataset.level;
      let f = S.filters.find(x => x.k === key && x.v);
      if (!f) { f = {k: key, v: []}; S.filters.push(f); }
      f.v = f.v.includes(level) ? f.v.filter(x => x !== level) : [...f.v, level];
      if (!f.v.length) S.filters = S.filters.filter(x => x !== f);
      changed();
    });
    $('otherFilters').addEventListener('click', e => {
      const x = e.target.closest('[data-fx]');
      if (x) { S.filters.splice(Number(x.dataset.fx), 1); renderFilterChips(); changed(); return; }
      const chip = e.target.closest('[data-f]');
      if (chip) { const f = S.filters[Number(chip.dataset.f)]; if (D.tables.get(S.align)?.byKey.has(f.k)) openFilterEditor(chip, f.k); }
    });
    $('addFilter').addEventListener('click', e => openFieldPicker(e.currentTarget, key => openFilterEditor($('addFilter'), key)));
    $('clearFilters').addEventListener('click', () => { S.filters = []; renderFilterChips(); changed(); });

    // grouping
    // Group keys are level keys alone ('true', 'bin0'), so a colour or dash set on one field's group would
    // land on another field's: per-group styles go with the grouping they were made for.
    const regroup = () => { S.hidden = []; S.gstyle = {}; S.fitGroups = null; changed({structure: false}); syncControls(); };
    bindFieldTips();
    [['colorBy', 'Colour by'], ['styleBy', 'Line style by'], ['panelBy', 'Panels by'], ['sortBy', 'Sort rows by']].forEach(([id, title]) => bindSelectPicker(id, title));
    $('colorBy').addEventListener('change', e => { S.color = e.target.value || null; regroup(); });
    $('styleBy').addEventListener('change', e => { S.style = e.target.value || null; regroup(); });
    $('panelBy').addEventListener('change', e => { S.panel = e.target.value || null; regroup(); });
    $('qbins').addEventListener('change', e => { S.qbins = Number(e.target.value); regroup(); });
    $('groupPresets').addEventListener('click', e => { const b = e.target.closest('[data-gp]'); if (!b) return; const [a, c] = b.dataset.gp.split('|'); S.color = a; S.style = c || null; regroup(); });
    $('sortBy').addEventListener('change', e => { S.sort = e.target.value; changed(); });
    function heatDisplayChanged() {
      if (!popFitIsCurrent()) { changed(); return; }
      saveState(); rerenderPopFigure(); checkFinding(); publishState();
    }
    $('heatSort').addEventListener('change', e => { S.nsort = e.target.value; heatDisplayChanged(); });
    $('modes').addEventListener('click', e => { const b = e.target.closest('[data-mode]'); if (b) setMode(b.dataset.mode); });
    $('rosterBtn').addEventListener('click', e => D.units.length && openRosterPicker(e.currentTarget));
    $('chooseNeurons').addEventListener('click', e => D.units.length && openRosterPicker(e.currentTarget));
    $('clearRoster').addEventListener('click', () => { S.roster = []; rosterChanged(); });
    $('rosterPresets').addEventListener('click', e => { const b = e.target.closest('[data-rp]'); if (b) applyRosterPreset(b.dataset.rp); });
    $('rosterLimits').addEventListener('click', e => {
      const b = e.target.closest('[data-rmunit]');
      if (b) { S.roster = S.roster.filter(id => id !== Number(b.dataset.rmunit)); rosterChanged(); return; }
      if (e.target.closest('[data-trim]') && D.stab) {
        const masks = S.roster.map(id => D.stab.masks.get(id) || new Uint8Array((D.stab.n + 7) >> 3));
        const best = C.bestSubset(masks, D.stab.n);
        if (!best.indices.length) { toast('None of these neurons has stable trials.', true); return; }
        const before = S.roster.length;
        S.roster = best.indices.map(i => S.roster[i]);
        toast(`Kept ${S.roster.length} of ${before} neurons, sharing ${best.trials} stable trials (greedy heuristic).`);
        rosterChanged(); return;
      }
      if (e.target.closest('[data-rmzero]') && D.stab) { S.roster = S.roster.filter(id => D.stab.masks.has(id) && C.popcount(D.stab.masks.get(id), D.stab.n) > 0); rosterChanged(); }
    });
    $('tdrBtn').addEventListener('click', openTdrPicker);
    $('popover').addEventListener('click', e => {
      const t = e.target.closest('[data-tdr],[data-wc],[data-tdr-reset]'); if (!t) return;
      if (t.dataset.tdr) S.tdrFactors = S.tdrFactors.includes(t.dataset.tdr) ? S.tdrFactors.filter(x => x !== t.dataset.tdr) : [...S.tdrFactors, t.dataset.tdr].slice(0, 10);
      else if (t.dataset.wc) S.worldCoding = t.dataset.wc;
      else { S.tdrFactors = clone(DEFAULTS.tdrFactors); S.worldCoding = 'linear'; }
      openTdrPicker(); renderStructure(); changed();
    });
    const tdrWinChange = () => {
      const lo = Number($('tdrLoN').value), hi = Number($('tdrHiN').value);
      const full = lo <= S.win[0] && hi >= S.win[1];
      S.tdrWin = $('tdrLoN').value !== '' && $('tdrHiN').value !== '' && lo < hi && !full ? [lo, hi] : null;
      changed();
    };
    $('tdrLoN').addEventListener('change', tdrWinChange); $('tdrHiN').addEventListener('change', tdrWinChange);
    const setNcomp = v => {
      if (!Number.isInteger(v) || v < 2) { syncControls(); return; }
      if (v > MAX_NCOMP) toast(`At most ${MAX_NCOMP} components.`, true);
      S.ncomp = Math.min(v, MAX_NCOMP); $('ncompN').value = S.ncomp; renderStructure(); changed();
    };
    $('ncompN').addEventListener('change', e => setNcomp(Number(e.target.value)));
    $('ncompDown').addEventListener('click', () => setNcomp(Math.max(2, S.ncomp - 1)));
    $('ncompUp').addEventListener('click', () => setNcomp(Math.min(MAX_NCOMP, S.ncomp + 1)));
    for (const [id, i] of [['axX', 0], ['axY', 1], ['axZ', 2]]) $(id).addEventListener('change', e => { S.axes[i] = Number(e.target.value); saveState(); rerenderPopFigure(); });
    $('fitGroupsBtn').addEventListener('click', openFitGroups);
    $('fitSplit').addEventListener('change', e => { S.fitSplit = e.target.value; changed(); });
    $('heatGroup').addEventListener('change', e => { S.heatGroup = e.target.value; if (popFitIsCurrent()) syncPopToolbar(D.popFit, D.popModel); saveState(); rerenderPopFigure(); });
    $('heatCompare').addEventListener('change', e => { S.heatCompare = e.target.value || null; saveState(); rerenderPopFigure(); });
    $('cursor').addEventListener('input', e => { stopPlay(); D.cursor = Number(e.target.value); drawCursor(); });
    $('playBtn').addEventListener('click', togglePlay);
    $('cloudOn').addEventListener('change', e => { S.cloud = e.target.checked; changed(); });
    $('cloudZero').addEventListener('change', e => { S.cloudZero = e.target.checked; changed(); });
    $('cloudAlpha').addEventListener('input', e => { S.cloudAlpha = Number(e.target.value) / 100; $('cloudAlphaOut').textContent = `${Math.round(S.cloudAlpha * 100)}%`; saveState(); rerenderPopFigure(); });
    $('sortDir').addEventListener('click', () => { S.dir = -S.dir; changed(); });
    $('groupedSeg').addEventListener('click', e => { const b = e.target.closest('[data-grouped]'); if (b) { S.grouped = b.dataset.grouped === '1'; changed(); } });
    $('legend').addEventListener('click', e => {
      if (e.target.closest('[data-medians]')) { S.medians = !S.medians; changed(); return; }
      const add = e.target.closest('[data-panel]');
      if (add) { S[add.dataset.panel] = true; changed(); return; }
      const b = e.target.closest('[data-g]');
      if (!b) return;
      if (b.dataset.g === '__all') S.hidden = [];
      else S.hidden = S.hidden.includes(b.dataset.g) ? S.hidden.filter(k => k !== b.dataset.g) : [...S.hidden, b.dataset.g];
      changed();
    });
    $('legend').addEventListener('contextmenu', e => {
      const b = e.target.closest('[data-g]');
      if (!b || b.dataset.g === '__all') return;
      e.preventDefault(); openGroupStyle(b, b.dataset.g);
    });
    let press = null;
    $('legend').addEventListener('pointerdown', e => {
      const b = e.target.closest('[data-g]');
      if (!b || e.pointerType === 'mouse' || b.dataset.g === '__all') return;
      press = setTimeout(() => { press = 'fired'; openGroupStyle(b, b.dataset.g); }, 520);
    });
    const cancelPress = () => { if (press && press !== 'fired') clearTimeout(press); };
    $('legend').addEventListener('pointerup', cancelPress);
    $('legend').addEventListener('pointercancel', cancelPress);
    $('legend').addEventListener('click', e => { if (press === 'fired') { press = null; e.stopImmediatePropagation(); } }, true);
    $('legend').addEventListener('dblclick', e => {
      const b = e.target.closest('[data-g]');
      const M = legendModel();
      if (!b || !M || b.dataset.g === '__all') return;
      S.hidden = M.grouping.groups.map(g => g.key).filter(k => k !== b.dataset.g);
      changed();
    });

    // markers
    $('addMarker').addEventListener('click', e => openMarkerEditor(e.currentTarget, null));
    $('markerPresets').addEventListener('click', e => { const b = e.target.closest('[data-mp]'); if (!b) return; const [ev, match, occ, label] = b.dataset.mp.split('|'); addMarker(ev, match, occ, label); });
    $('markerList').addEventListener('click', e => {
      const ed = e.target.closest('[data-medit]'); if (ed) { openMarkerEditor(ed, ed.dataset.medit); return; }
      const del = e.target.closest('[data-mdel]');
      if (del) { S.markers = S.markers.filter(m => m.id !== del.dataset.mdel); if (S.sort === `marker:${del.dataset.mdel}`) S.sort = 'session'; renderStructure(); changed(); }
    });
    $('refForm').addEventListener('submit', e => { e.preventDefault(); const v = Number($('refInput').value); if ($('refInput').value !== '' && Number.isFinite(v)) { S.refs.push(v); $('refInput').value = ''; renderMarkers(); changed(); } });
    $('refList').addEventListener('click', e => { const b = e.target.closest('[data-rdel]'); if (b) { S.refs.splice(Number(b.dataset.rdel), 1); renderMarkers(); changed(); } });
    $('bars').addEventListener('click', e => { const b = e.target.closest('[data-hide]'); if (b) { S[b.dataset.hide] = false; changed(); } });

    // display knobs
    const winChanged = () => { clampCw(); changed({data: !rasterCovers(D.rasters.get(rasterKey()))}); };
    const ruler = $('ruler');
    let rdrag = null;
    const rulerT = evt => { const r = ruler.getBoundingClientRect(), R = rulerSpan(); return -R + clamp((evt.clientX - r.left) / Math.max(1, r.width), 0, 1) * 2 * R; };
    const rulerMove = evt => {
      if (!rdrag) return;
      const t = rulerT(evt), cwStep = v => tidy(Math.round(v * 20) / 20), winStep = v => tidy(Math.round(v * 10) / 10, 2);
      if (rdrag.kind === 'w0') S.win[0] = clamp(winStep(t), -10, -0.1);
      else if (rdrag.kind === 'w1') S.win[1] = clamp(winStep(t), 0.1, 10);
      else if (rdrag.kind === 'c0') S.cw[0] = Math.min(cwStep(t), S.cw[1] - 0.05);
      else if (rdrag.kind === 'c1') S.cw[1] = Math.max(cwStep(t), S.cw[0] + 0.05);
      else { const w = rdrag.cw0[1] - rdrag.cw0[0], a = clamp(rdrag.cw0[0] + cwStep(t - rdrag.t0), S.win[0], S.win[1] - w); S.cw = [tidy(a), tidy(a + w)]; }
      if (rdrag.kind[0] === 'w') winChanged(); else changed();
    };
    ruler.addEventListener('pointerdown', evt => {
      const r = ruler.getBoundingClientRect(), R = rulerSpan(), px = v => r.left + (v + R) / (2 * R) * r.width, t = rulerT(evt);
      // The nearest edge within reach (count-window edges first when they coincide), else the band, else the nearer side.
      // A narrow band keeps its middle third for sliding.
      const cwReach = Math.min(8, (px(S.cw[1]) - px(S.cw[0])) / 3);
      const near = [['c0', S.cw[0], cwReach], ['c1', S.cw[1], cwReach], ['w0', S.win[0], 8], ['w1', S.win[1], 8]]
        .map(([k, v, reach]) => [k, Math.abs(evt.clientX - px(v)), reach]).filter(([, d, reach]) => d <= reach).sort((a, b) => a[1] - b[1])[0];
      const kind = near ? near[0] : t > S.cw[0] && t < S.cw[1] ? 'band' : t < S.win[0] ? 'w0' : t > S.win[1] ? 'w1' : Math.abs(t - S.cw[0]) < Math.abs(t - S.cw[1]) ? 'c0' : 'c1';
      rdrag = {kind, t0: t, cw0: S.cw.slice()};
      ruler.setPointerCapture(evt.pointerId); evt.preventDefault();
      if (kind !== 'band') rulerMove(evt);
    });
    ruler.addEventListener('pointermove', rulerMove);
    const rulerEnd = () => { rdrag = null; };
    ruler.addEventListener('pointerup', rulerEnd); ruler.addEventListener('pointercancel', rulerEnd);
    const typed = e => (e.target.value.trim() === '' ? NaN : Number(e.target.value));   // an emptied box is not 0
    $('winLoN').addEventListener('change', e => { const v = typed(e); if (Number.isFinite(v) && v < S.win[1] && v >= -10) { S.win[0] = v; winChanged(); } else syncControls(); });
    $('winHiN').addEventListener('change', e => { const v = typed(e); if (Number.isFinite(v) && v > S.win[0] && v <= 10) { S.win[1] = v; winChanged(); } else syncControls(); });
    $('cwLoN').addEventListener('change', e => { const v = typed(e); if (Number.isFinite(v) && v < S.cw[1]) S.cw[0] = v; changed(); });
    $('cwHiN').addEventListener('change', e => { const v = typed(e); if (Number.isFinite(v) && v > S.cw[0]) S.cw[1] = v; changed(); });
    $('bin').addEventListener('input', e => {
      S.bin = Number(e.target.value) / 1000; $('binOut').textContent = `${e.target.value} ms`; saveState(); schedule();
    });
    $('sigma').addEventListener('input', e => {
      S.sigma = Number(e.target.value) / 1000; $('sigmaOut').textContent = S.sigma ? `${e.target.value} ms` : 'off'; saveState(); schedule();
    });
    // The divider above the behavior timeline: drag to set the raster height, double-click
    // (two presses within 400 ms, as the population divider) to fit the window again.
    let rsplit = null, rsplitDown = 0;
    const bs = $('btSplit');
    const setFit = () => { S.rasterFit = true; D.fitRasterH = null; changed(); };
    bs.addEventListener('pointerdown', evt => {
      const now = performance.now();
      if (now - rsplitDown < 400) { rsplitDown = 0; rsplit = null; setFit(); evt.preventDefault(); return; }
      rsplitDown = now;
      rsplit = {y: evt.clientY, h0: rasterHeight(), rows: panelRows(D.layout)};
      bs.setPointerCapture(evt.pointerId); bs.classList.add('dragging'); hideTip(); evt.preventDefault();
    });
    bs.addEventListener('pointermove', evt => {
      if (!rsplit) return;
      const h = Math.round(clamp(rsplit.h0 + (evt.clientY - rsplit.y) / rsplit.rows, RASTER_MIN, RASTER_MAX));
      if (Math.abs(h - rasterHeight()) < 1) return;  // a still pointer must not leave fit between the clicks of a double-click
      S.rasterFit = false; S.rasterH = h; syncRasterOut(); schedule();
    });
    const rsplitEnd = () => { if (!rsplit) return; rsplit = null; bs.classList.remove('dragging'); saveState(); };
    bs.addEventListener('pointerup', rsplitEnd); bs.addEventListener('pointercancel', rsplitEnd);
    bs.addEventListener('keydown', evt => {
      if (evt.key === 'Enter') { setFit(); evt.preventDefault(); return; }
      if (evt.key !== 'ArrowUp' && evt.key !== 'ArrowDown') return;
      evt.preventDefault();
      S.rasterH = clamp(rasterHeight() + (evt.key === 'ArrowDown' ? 10 : -10), RASTER_MIN, RASTER_MAX); S.rasterFit = false; changed();
    });
    // Collapsing the timeline or a wrapping header changes what has to fit.
    if (window.ResizeObserver) new ResizeObserver(() => { if (!renderFrame && fitsWindow() && S.mode === 'raster') fitRaster(); }).observe($('behavior'));
    // Empty is auto; a positive number fixes the PSTH's top (S.ylock has always been null or that number).
    $('ymax').addEventListener('change', e => {
      const raw = e.target.value.trim(), v = Number(raw);
      if (raw === '') S.ylock = null; else if (v > 0) S.ylock = v; else { syncControls(); return; }
      changed();
    });
    document.querySelectorAll('.seg[data-key]').forEach(seg => seg.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      const key = seg.dataset.key;
      S[key] = b.dataset.v;
      if (key === 'heatNorm') {
        seg.querySelectorAll('button').forEach(option => option.classList.toggle('on', option === b));
        heatDisplayChanged();
      } else changed({data: key === 'policy', structure: key === 'method'});
    }));
    $('resetDisplay').addEventListener('click', () => { Object.assign(S, clone(DISPLAY_DEFAULTS)); changed({data: true}); });
    $('empty').addEventListener('click', e => {
      const b = e.target.closest('[data-act]'); if (!b) return;
      if (b.dataset.act === 'all-complete') { S.policy = 'all_complete'; changed({data: true}); }
      if (b.dataset.act === 'clear-filters') { S.filters = []; renderFilterChips(); changed(); }
      if (b.dataset.act.startsWith('rp:')) applyRosterPreset(b.dataset.act.slice(3));
      if (b.dataset.act === 'choose') openRosterPicker(b);
      if (b.dataset.act === 'refit') { D.fitErrors.clear(); schedule(); }
    });

    // bottom sheet (tablet / phone)
    $('bottomTabs').addEventListener('click', e => {
      const b = e.target.closest('[data-tab]'); if (!b) return;
      const ctl = $('controls');
      if (ctl.classList.contains('open') && ctl.dataset.tab === b.dataset.tab) closeSheet();
      else { ctl.dataset.tab = b.dataset.tab; ctl.classList.add('open'); ctl.scrollTop = 0; document.querySelectorAll('#bottomTabs button').forEach(x => x.classList.toggle('on', x === b)); }
    });
    $('sheetHandle').addEventListener('click', closeSheet);
    let sheetY = null;
    $('sheetHandle').addEventListener('touchstart', e => { sheetY = e.touches[0].clientY; }, {passive: true});
    $('sheetHandle').addEventListener('touchend', e => { if (sheetY !== null && e.changedTouches[0].clientY - sheetY > 30) closeSheet(); sheetY = null; });
    bindFigure();
    bindBehavior();
    let stageWidth;
    if (typeof ResizeObserver === 'function') new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      if (stageWidth !== undefined && width !== stageWidth) schedule();
      stageWidth = width;
    }).observe($('stage'));
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  }
  function closeSheet() { $('controls').classList.remove('open'); document.querySelectorAll('#bottomTabs button').forEach(x => x.classList.remove('on')); }

  function applyTheme() {
    const pref = localStorage.getItem('eg-theme') || 'auto';
    const dark = pref === 'dark' || (pref === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    figureColors = null;
    if (D.model) { renderQuickFilters(D.model); renderMarkers(); }
    if (D.summary) schedule();
  }

  let toastTimer = 0;
  function toast(message, error = false) {
    const t = $('toast');
    t.textContent = message; t.hidden = false; t.classList.toggle('error', error);
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, error ? 6000 : 2600);
  }

  // #f=<id> (the Findings page's Open) opens that finding once; the address bar then holds the view as usual.
  async function openFindingLink() {
    const m = location.hash.match(/[#&]f=([\w-]+)/);
    if (!m) return false;
    history.replaceState(null, '', location.pathname);
    try { return await openFinding(await getJSON(`/api/findings/${encodeURIComponent(m[1])}`)); }
    catch (e) { toast(`Could not open finding ${m[1]}: ${e.message}`, true); return false; }
  }
  async function start() {
    // Drop a one-time ?token= from the address bar once the cookie is set.
    if (location.search.includes('token=')) history.replaceState(null, '', location.pathname + location.hash);
    applyTheme();
    loadState();
    const inline = $('catalog-data');
    const catalog = inline ? JSON.parse(inline.textContent) : getJSON('/api/catalog');
    bindControls();
    syncControls();
    try {
      const cat = await catalog;
      D.catalog = cat.sessions;
      $('sessionSelect').innerHTML = D.catalog.map(s => `<option value="${esc(s.id)}" title="${esc(s.id)}">${esc(shortSession(s.id))}</option>`).join('') || '<option>No sessions</option>';
      if (await openFindingLink()) return;
      const sid = D.catalog.some(s => s.id === S.session) ? S.session : cat.default_session;
      if (!sid) { showEmpty('No assembled sessions found', 'Mount the results drive (for example /Volumes/T7) or start electro_gui with --session-file.'); return; }
      await selectSession(sid);
    } catch (e) {
      showEmpty('Cannot reach electro_gui', esc(e.message));
    }
  }
  // Read-only hooks for QA scripts and the browser console.
  window.EGDebug = {state: () => clone(S), model: () => D.model, exportSVG: () => exportSVG(), layout: () => D.layout,
    popExportSVG: () => popExportSVG(), popFit: () => D.popFit, popLayout: () => D.popLayout,
    behavior: () => D.behavior, btLayout: () => D.btLayout, pin: p => (p === undefined ? S.pin : setPin(p)),
    evidence: () => evidence(), figureReady: () => figureReady(), finding: () => openedFinding};
  addEventListener('hashchange', () => {
    if (/[#&]f=/.test(location.hash)) { openFindingLink(); return; }
    const m = location.hash.match(/[#&]s=([^&]+)/);
    if (!m) return;
    try {
      const next = sanitize(C.decodeState(m[1]));
      if (JSON.stringify(next) === JSON.stringify(S)) return;
      const sessionChanged = next.session !== S.session;
      S = next;
      if (sessionChanged) selectSession(S.session); else afterBigChange();
    } catch (e) { /* ignore foreign hashes */ }
  });
  start();
})();
