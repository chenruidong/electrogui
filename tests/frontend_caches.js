'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const dir = path.join(__dirname, '../electro_gui/static');
const C = require(path.join(dir, 'core')), St = require(path.join(dir, 'stats'));

// Rebin the same row at several radii, with duplicates directly on either side
// of each half-open edge and the independently rounded first padded bin.
for (const [pre, post, bin] of [[-1.7, .93, .017], [-10, .05, .005], [-.05, 10, .2]]) {
  const spikes = [];
  for (let j = -81; pre + j * bin <= post + .6; j++) {
    const t = pre + j * bin;
    for (const delta of [-1.01e-9 * bin, -1e-9 * bin, -1e-12, -1e-14, 0, 0, 1e-14, .31 * bin]) spikes.push(t + delta);
  }
  spikes.sort((a, b) => a - b);
  const raw = C.smoothingBins(spikes, C.psthGrid(pre, post, bin, .04));
  for (const sigma of [0, .001, .025, .074, .099, .1]) {
    const grid = C.psthGrid(pre, post, bin, sigma);
    assert.deepEqual(C.curveFromBins(spikes, grid, raw), C.rowCurve(spikes, grid));
  }
}

// Wide-kernel sparse accumulation must match a dense reference bit-for-bit.
{
  const spikes = [-1.5, -1.399, -1.399, -.99, -.1, 0, 0, .081, .095, .096, .551, .99];
  const g = C.psthGrid(-1.5, 1, .005, .1);
  const counts = new Float64Array(g.n + 2 * g.radius);
  for (const t of spikes) counts[Math.floor((t - g.padLo) / g.bin + 1e-9)]++;
  const ref = Float64Array.from({length: g.n}, (_, j) => {
    let sum = 0;
    for (let k = 0; k < g.kernel.length; k++) sum += counts[j + k] * g.kernel[k];
    return sum / g.bin;
  });
  assert.deepEqual(C.rowCurve(spikes, g), ref);
}

// Reordering or editing a previously trimmed roster must change its answer.
{
  const masks = [Uint8Array.of(3), Uint8Array.of(3), Uint8Array.of(4)];
  const first = C.bestSubset(masks, 3);
  assert.deepEqual(first, {indices: [0, 1], trials: 2});
  first.indices.pop();
  assert.deepEqual(C.bestSubset(masks, 3).indices, [0, 1]);
  masks.reverse();
  assert.deepEqual(C.bestSubset(masks, 3).indices, [1, 2]);
  masks[0][0] = 3;
  assert.deepEqual(C.bestSubset(masks, 3), {indices: [0, 1, 2], trials: 2});
}

// Membership is ordered, and consumers own their group's styling and rows.
const table = C.prepareTable({n: 4, columns: [{key: 'role', kind: 'cat', levels: ['prey', 'predator'], codes: [0, 1, -1, 0]}],
  t: [1, 2, 3, 4], trial: [1, 1, 2, 2], row_id: [0, 1, 2, 3], object: {codes: [-1,-1,-1,-1], levels: []}});
const spec = {color: 'role'};
const first = C.groupRows(table, [0, 1, 3], spec);
first.groups[0].rows.length = 0; first.groups[0].hidden = true;
assert.deepEqual(C.groupRows(table, [0, 1, 3], spec).groups.find(g => g.colorKey === 'prey').rows, [0, 3]);
assert.deepEqual(C.groupRows(table, [3, 0], spec).groups[0].rows, [3, 0]);
const mask = C.filterMask(table, [{k: 'role', v: ['prey']}]);
mask.fill(0);
assert.deepEqual([...C.filterMask(table, [{k: 'role', v: ['prey']}])], [1, 0, 0, 1]);

const times = Float64Array.of(-1, -.5, 0, 0, .5, 1);
assert.equal(C.countIn(times, -.5, .5), 3);
times[1] = -.7;
assert.equal(C.countIn(times, -.5, .5), 2);
const lane = C.spikeColumns(times, -1, 1, 4);
lane.counts.fill(0);
assert.deepEqual([...C.spikeColumns(times, -1, 1, 4).counts], [2, 0, 2, 1]);
times[1] = -.1;
assert.deepEqual([...C.spikeColumns(times, -1, 1, 4).counts], [1, 1, 2, 1]);

// Identical keys with changed samples must recompute; changing the number of
// comparisons must still use that family's budget and Holm ordering.
const bars = [{key: 'a', panel: '', values: [1, 2, 3]}, {key: 'b', panel: '', values: [9, 10, 11]}];
const oldP = St.rateTests(bars).pairs[0].p;
bars[1].values = [1, 2, 3];
assert.notEqual(oldP, St.rateTests(bars).pairs[0].p);
assert.equal(St.rateTests(bars).pairs[0].p, 1);

async function cancellations(withController) {
  const requests = [], context = {window: {EGCore: C, EGStats: St},
    document: {getElementById: () => ({}), documentElement: {dataset: {}}},
    addEventListener() {}, setTimeout, clearTimeout,
    fetch: (url, options) => new Promise(resolve => requests.push({url, options, resolve})),
    AbortController: withController ? AbortController : undefined};
  const src = fs.readFileSync(path.join(dir, 'explorer.js'), 'utf8').replace('  start();',
    '  window.qa = {S, D, unitAsset, readAsset, resetPrediction, requestPopulation, cancelPopulationReads, tickBitmap}; schedule = () => {};');
  vm.runInNewContext(src, context);
  const {S, D, unitAsset, readAsset, resetPrediction, requestPopulation, cancelPopulationReads} = context.window.qa;
  // A tick's centre stays on the correct device pixels at both zoom factors.
  // A cleared surface must not carry a pixel from the preceding window.
  const canvas = {width: 64, height: 64}, g = {color: '#ab122f'};
  let painted;
  const ctx = {createImageData: (w, h) => ({width: w, height: h, data: new Uint8ClampedArray(w * h * 4)}),
    putImageData: img => { painted = img; }};
  for (const ratio of [1, 2]) {
    const raster = context.window.qa.tickBitmap(canvas, ctx, [g], 5, 1, ratio);
    raster.row(g, 3, 1, 1)(12);
    raster.paint();
    const x = Math.round((12 - 5 + 2) * ratio - ratio / 2);
    const y = (3 - 1 + 6) * ratio;
    const offset = 4 * (64 * y + x);
    assert.deepEqual([...painted.data.slice(offset, offset + 4)], [171, 18, 47, 255]);
    assert.equal(painted.data.filter((alpha, i) => i % 4 === 3 && alpha > 0).length, ratio * ratio);
  }
  S.session = 'synthetic';
  const reply = (i, body) => requests[i].resolve({ok: true, json: async () => body});
  const obsolete = readAsset(unitAsset('spiketrain', 2), true);
  assert.equal(readAsset(unitAsset('spiketrain', 2)), obsolete);
  resetPrediction();
  const fresh = readAsset(unitAsset('spiketrain', 2));
  if (withController) assert.ok(requests[0].options.signal.aborted);
  reply(1, {dt: [20], tick_s: 1}); await fresh;
  reply(0, {dt: [10], tick_s: 1}); await obsolete;
  assert.deepEqual([...D.trains.get(2)], [20]);

  const a = requestPopulation('popprobe', {}, 'old'), b = requestPopulation('popprobe', {}, 'current');
  reply(3, {tag: 'current'}); await b;
  reply(2, {tag: 'old'}); await a;
  assert.deepEqual([...D.probes.keys()], ['current']);
  const late = requestPopulation('popfit', {}, 'departed-session');
  cancelPopulationReads(); reply(4, {}); await late;
  assert.equal(D.fitErrors.size + D.fits.size, 0);
}
Promise.all([cancellations(false), cancellations(true)]).catch(e => {console.error(e); process.exitCode = 1;});
