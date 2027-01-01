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
