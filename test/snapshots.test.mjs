import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBurnup, inScope, valueAt } from '../src/lib/burnup.js';
import { PART_CHARS, RETENTION_DAYS, joinLedger, mergePoints, prune, splitLedger, updateLedger } from '../src/lib/snapshots.js';
import { addDays } from '../src/lib/burnup.js';

const pt = (key, created, value = 1, timeline = [{ day: created, status: '1' }]) => ({ key, created, value, estimated: true, timeline });

test('first snapshot backfills from creation; later additions count from the day they joined', () => {
  let l = updateLedger(null, '2027-01-10', [pt('A-1', '2027-01-01'), pt('A-2', '2027-01-05', 3)]);
  assert.equal(l.started, '2027-01-10');
  assert.deepEqual(l.issues['A-1'].p, [['2027-01-01', null]]);
  assert.deepEqual(l.issues['A-2'].v, [['2027-01-10', 3]]);
  // A-3 existed before (created 2026) and was moved into scope; A-4 was created in scope after the last snapshot
  l = updateLedger(l, '2027-01-12', [pt('A-1', '2027-01-01'), pt('A-2', '2027-01-05', 3), pt('A-3', '2026-11-01'), pt('A-4', '2027-01-11')]);
  assert.deepEqual(l.issues['A-3'].p, [['2027-01-12', null]]);
  assert.deepEqual(l.issues['A-4'].p, [['2027-01-11', null]]);
});

test('leaving, coming back, re-estimates; same day twice gives the same ledger', () => {
  let l = updateLedger(null, '2027-01-10', [pt('A-1', '2027-01-01', 2), pt('A-2', '2027-01-02')]);
  l = updateLedger(l, '2027-01-11', [pt('A-1', '2027-01-01', 5)]);            // A-2 left, A-1 re-estimated
  assert.deepEqual(l.issues['A-2'].p, [['2027-01-02', '2027-01-11']]);
  assert.deepEqual(l.issues['A-1'].v, [['2027-01-10', 2], ['2027-01-11', 5]]);
  assert.deepEqual(updateLedger(l, '2027-01-11', [pt('A-1', '2027-01-01', 5)]), l);   // idempotent
  l = updateLedger(l, '2027-01-14', [pt('A-1', '2027-01-01', 5), pt('A-2', '2027-01-02')]);   // A-2 back
  assert.deepEqual(l.issues['A-2'].p, [['2027-01-02', '2027-01-11'], ['2027-01-14', null]]);
  // value changed and changed back on the same day -> no extra entry
  const a = updateLedger(l, '2027-01-15', [pt('A-1', '2027-01-01', 8), pt('A-2', '2027-01-02')]);
  const b = updateLedger(a, '2027-01-15', [pt('A-1', '2027-01-01', 5), pt('A-2', '2027-01-02')]);
  assert.deepEqual(b.issues['A-1'].v, [['2027-01-10', 2], ['2027-01-11', 5]]);
  // joined and left the same day -> gone
  const c = updateLedger(updateLedger(l, '2027-01-16', [pt('A-9', '2026-01-01')]), '2027-01-16', []);
  assert.equal(c.issues['A-9'], undefined);
});

test('retention: issues out of scope longer than 2 years dropped, old value history trimmed', () => {
  const today = '2027-06-01';
  const old = addDays(today, -RETENTION_DAYS - 10);
  const l = prune({ started: '2024-01-01', updated: today, issues: {
    gone: { c: '2024-01-01', p: [['2024-01-01', old]], v: [['2024-01-01', 1]], t: [] },
    kept: { c: '2024-01-01', p: [['2024-01-01', null]], v: [['2024-01-01', 1], [old, 2], ['2027-01-01', 3]], t: [] },
  } }, today);
  assert.equal(l.issues.gone, undefined);
  assert.deepEqual(l.issues.kept.v, [[old, 2], ['2027-01-01', 3]]);
});

test('merge + chart: issue that left stays in past Scope, re-estimate keeps old value, late join counts from join day', () => {
  let l = updateLedger(null, '2027-01-10', [pt('A-1', '2027-01-01', 2), pt('A-2', '2027-01-02', 1)]);
  l = updateLedger(l, '2027-01-12', [pt('A-1', '2027-01-01', 5), pt('A-3', '2026-12-01', 4)]);   // A-2 left, A-3 joined
  const live = [pt('A-1', '2027-01-01', 5), pt('A-3', '2026-12-01', 4)];
  const points = mergePoints(live, l, '2027-01-14');
  const a2 = points.find((p) => p.key === 'A-2');
  assert.equal(a2.departed, true);
  assert.ok(inScope(a2, '2027-01-11') && !inScope(a2, '2027-01-12'));
  const a1 = points.find((p) => p.key === 'A-1');
  assert.equal(valueAt(a1, '2027-01-05'), 2);
  assert.equal(valueAt(a1, '2027-01-13'), 5);
  const chart = buildBurnup(points, { doneStatuses: ['9'], lines: [], start: '2027-01-01', end: '2027-01-14', today: '2027-01-14' });
  const scope = Object.fromEntries(chart.series.filter((s) => s.line === 'Scope').map((s) => [s.date, s.value]));
  assert.equal(scope['2027-01-05'], 3);    // A-1 (2) + A-2 (1); A-3 not yet (it joined on 01-12)
  assert.equal(scope['2027-01-11'], 3);
  assert.equal(scope['2027-01-12'], 9);    // A-1 re-estimated to 5, A-2 gone, A-3 (4) joined
  assert.equal(chart.summary.issues, 2);
  // without a ledger: unchanged behaviour (Scope from creation, current values)
  const plain = buildBurnup(live, { doneStatuses: ['9'], lines: [], start: '2027-01-01', end: '2027-01-14', today: '2027-01-14' });
  assert.equal(plain.series.find((s) => s.line === 'Scope' && s.date === '2027-01-05').value, 9);
});

test('merge: changes since the last snapshot (new live issue, gone issue, new value) already count today', () => {
  const l = updateLedger(null, '2027-01-10', [pt('A-1', '2027-01-01', 2), pt('A-2', '2027-01-02')]);
  const points = mergePoints([pt('A-1', '2027-01-01', 3), pt('A-5', '2027-01-12')], l, '2027-01-13');
  assert.deepEqual(points.find((p) => p.key === 'A-5').periods, [['2027-01-12', null]]);
  assert.deepEqual(points.find((p) => p.key === 'A-2').periods, [['2027-01-02', '2027-01-13']]);
  assert.deepEqual(points.find((p) => p.key === 'A-1').values, [['2027-01-10', 2], ['2027-01-13', 3]]);
  assert.equal(mergePoints([pt('A-1', '2027-01-01')], null, '2027-01-13')[0].periods, undefined);
});

test('storage: ledger split into parts under the KVS limit and joined back', () => {
  const issues = {};
  for (let i = 0; i < 5000; i += 1) {
    issues[`PROJ-${i}`] = { c: '2026-01-01', p: [['2026-01-01', null]], v: [['2026-01-01', 3], ['2026-06-01', 5]], t: [['2026-01-01', '10000'], ['2026-03-01', '10001'], ['2026-05-01', '10002']] };
  }
  const ledger = { started: '2026-01-01', updated: '2027-01-01', issues };
  const { meta, parts } = splitLedger(ledger);
  assert.ok(parts.length > 1);
  assert.equal(meta.parts, parts.length);
  assert.ok(parts.every((p) => JSON.stringify(p).length <= PART_CHARS));
  assert.deepEqual(joinLedger(meta, parts), ledger);
  assert.deepEqual(splitLedger({ started: 'x', updated: 'x', issues: {} }).parts, [{}]);
  assert.equal(joinLedger(null, []), null);
});
