import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBurnup } from '../src/lib/burnup.js';
import { MAX_BASELINES, addItem, normaliseBaseline, normaliseNote, removeItem, withBaseline } from '../src/lib/plan.js';

const CONFIG = { doneStatuses: ['5'], lines: [], start: '2027-01-01', end: '2027-01-31', target: '' };
const pt = (key, status, day = '2027-01-01') => ({ key, created: day, value: 1, estimated: true, timeline: [{ day, status }] });

test('baseline: normalised, limited list, removable', () => {
  const b = normaliseBaseline({ name: ' Plan A ', scope: '10.004', done: 2, target: '2027-02-01', forecast: 'bad' }, '2027-01-10');
  assert.equal(b.name, 'Plan A');
  assert.equal(b.day, '2027-01-10');
  assert.equal(b.scope, 10);
  assert.equal(b.forecast, null);
  assert.equal(normaliseBaseline({}, '2027-01-10').name, 'Baseline 2027-01-10');
  let list = [];
  for (let i = 0; i < 7; i += 1) list = addItem(list, normaliseBaseline({ id: `b${i}`, day: `2027-01-0${i + 1}` }, 'x'), MAX_BASELINES);
  assert.deepEqual(list.map((x) => x.id), ['b2', 'b3', 'b4', 'b5', 'b6']);
  assert.deepEqual(removeItem(list, 'b4').map((x) => x.id), ['b2', 'b3', 'b5', 'b6']);
});

test('baseline line from (day, done) to (planned date, scope); scope change and slip', () => {
  const points = [pt('T-1', '5'), pt('T-2', '5'), pt('T-3', '1'), pt('T-4', '1'), pt('T-5', '1', '2027-01-20')];
  const chart = buildBurnup(points, { ...CONFIG, today: '2027-01-31' });
  const b = normaliseBaseline({ id: 'b', day: '2027-01-10', scope: 4, done: 1, target: '2027-01-20' }, 'x');
  const c = withBaseline(chart, b);
  assert.deepEqual(c.lines.slice(0, 3), ['Scope', 'Done', 'Baseline']);
  assert.deepEqual(c.series.filter((p) => p.line === 'Baseline'), [
    { date: '2027-01-10', line: 'Baseline', value: 1 }, { date: '2027-01-20', line: 'Baseline', value: 4 }]);
  assert.equal(c.summary.baseline.scopeChange, 1);
  assert.equal(c.summary.baseline.scopePercent, 25);
  assert.equal(c.summary.baseline.slipDays, null);   // no progress -> no forecast -> no slip
  assert.equal(withBaseline(chart, null), chart);
  // baseline before the chart start is clipped to the start
  const early = withBaseline(chart, { ...b, day: '2026-12-01', target: '2027-01-31' });
  assert.equal(early.series.find((p) => p.line === 'Baseline').date, '2027-01-01');
});

test('notes: trimmed, empty dropped', () => {
  assert.equal(normaliseNote({ text: '   ' }, '2027-01-01'), null);
  const n = normaliseNote({ text: 'x'.repeat(300), day: '2027-01-05' }, '2027-01-01');
  assert.equal(n.text.length, 200);
  assert.equal(n.day, '2027-01-05');
});

// ---------- Monte Carlo (FRG-52) ----------
import { monteCarlo, weeklyThroughput } from '../src/lib/forecast.js';

test('weekly throughput: last weeks after start, reopened = 0', () => {
  const done = { '2027-03-01': 30, '2027-02-22': 20, '2027-02-15': 22, '2027-02-08': 10, '2027-02-01': 0 };
  const at = (d) => done[d] ?? 0;
  assert.deepEqual(weeklyThroughput(at, '2027-02-01', '2027-03-01', 12), [10, 0, 12, 10]);
  assert.deepEqual(weeklyThroughput(at, '2027-02-20', '2027-03-01', 12), [10]);
});

test('Monte Carlo: ordered percentiles, deterministic, chance by target, no history -> null', () => {
  const mc = monteCarlo([5, 10, 0, 8, 12, 6], 40, '2027-03-01', '2027-04-15');
  assert.ok(mc.p50 <= mc.p85 && mc.p85 <= mc.p95, JSON.stringify(mc));
  assert.ok(mc.p50 > '2027-03-01');
  assert.deepEqual(monteCarlo([5, 10, 0, 8, 12, 6], 40, '2027-03-01', '2027-04-15'), mc);
  assert.ok(mc.chanceByTarget > 50 && mc.chanceByTarget <= 100, String(mc.chanceByTarget));
  // constant throughput 10/week, 40 remaining -> exactly 4 weeks
  const c = monteCarlo([10, 10, 10], 40, '2027-03-01');
  assert.equal(c.p50, '2027-03-29');
  assert.equal(c.p95, '2027-03-29');
  assert.equal(monteCarlo([0, 0, 0], 40, '2027-03-01'), null);
  assert.equal(monteCarlo([5, 5], 40, '2027-03-01'), null);
  assert.equal(monteCarlo([5, 5, 5], 0, '2027-03-01'), null);
});

test('chart summary carries the Monte Carlo range', () => {
  const pts = [];
  for (let i = 0; i < 40; i += 1) {
    const created = '2027-01-01';
    const doneDay = i < 24 ? new Date(Date.parse('2027-01-04T00:00:00Z') + Math.floor(i / 3) * 7 * 86400000).toISOString().slice(0, 10) : null;
    pts.push({ key: `T-${i}`, created, value: 1, estimated: true, timeline: doneDay ? [{ day: created, status: '1' }, { day: doneDay, status: '5' }] : [{ day: created, status: '1' }] });
  }
  const c = buildBurnup(pts, { doneStatuses: ['5'], lines: [], start: '2027-01-01', end: '2027-03-05', target: '', today: '2027-03-05' });
  assert.ok(c.summary.monteCarlo, 'monte carlo present');
  assert.ok(c.summary.monteCarlo.p85 >= c.summary.monteCarlo.p50);
});
