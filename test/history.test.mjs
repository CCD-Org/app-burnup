import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBurnup } from '../src/lib/burnup.js';
import {
  CHANGE_MONTHS, DAILY_DAYS, addChanges, changeRows, monthsBack, applyHistory, chartFromHistory, decodeMembers, diffMembers, encodeMembers, histValue, historyKey, newHistory,
  packHist, projectsOf, prune, recordDay, totalsOn, unpackHist,
} from '../src/lib/history.js';
import { snapshotJob } from '../src/lib/job.js';
import { addDays } from '../src/lib/burnup.js';

const CONFIG = { scope: { type: 'jql', jql: 'project = T', issueKey: '', includeSubtasks: true, filterJql: '' }, measure: { type: 'count', fieldId: '' },
  unestimated: 0, doneStatuses: ['5'], lines: [{ name: 'Doing', statuses: ['3'] }], start: '', end: '', target: '' };
const pt = (key, created, status, value = 1) => ({ key, created, value, estimated: true, timeline: [{ day: created, status }] });

test('totals on a day: scope, status lines, done', () => {
  assert.deepEqual(totalsOn([pt('T-1', '2027-01-01', '5', 2), pt('T-2', '2027-01-02', '3'), pt('T-3', '2027-01-09', '1')], CONFIG, '2027-01-05'), [3, 1, 2]);
});

test('history: reconstructed past + daily rows as steps; same day replaced; identical days not stored', () => {
  const points = [pt('T-1', '2026-12-20', '5'), pt('T-2', '2026-12-28', '3')];
  const chart = buildBurnup(points, { ...CONFIG, today: '2027-01-05' });
  let h = newHistory(CONFIG, chart, '2027-01-05', '2027-01-05T08:00:00Z', 'Issue count');
  assert.equal(h.key, historyKey(CONFIG));
  assert.deepEqual(h.lines, ['Scope', 'Doing', 'Done']);
  assert.ok(h.pts.every((r) => r[0] < '2027-01-05'));
  h = recordDay(h, '2027-01-05', [2, 1, 1], '2027-01-05T08:00:00Z');
  h = recordDay(h, '2027-01-06', [2, 1, 1], '2027-01-06T08:00:00Z');   // unchanged -> no row
  h = recordDay(h, '2027-01-07', [3, 1, 1], '2027-01-07T08:00:00Z');
  h = recordDay(h, '2027-01-07', [4, 2, 1], '2027-01-07T12:00:00Z');   // same day -> replaced
  assert.deepEqual(h.pts.slice(-1), [['2027-01-07', 4, 2, 1]]);
  assert.equal(histValue(h, 0, '2027-01-06'), 2);
  assert.equal(h.day, '2027-01-07');
  assert.equal(h.at, '2027-01-07T12:00:00Z');
});

test('prune: older than 62 days one row per week, older than 2 years dropped (last kept as start value)', () => {
  const today = '2027-06-30';
  const pts = [];
  for (let i = 900; i >= 0; i -= 1) pts.push([addDays(today, -i), i]);
  const h = prune({ pts }, today);
  const recent = h.pts.filter((r) => r[0] >= addDays(today, -DAILY_DAYS));
  assert.equal(recent.length, DAILY_DAYS + 1);
  const old = h.pts.filter((r) => r[0] < addDays(today, -DAILY_DAYS));
  assert.ok(old.length < 110 && old.length > 95, String(old.length));
  assert.ok(h.pts[0][0] < addDays(today, -730));
  assert.ok(h.pts[1][0] >= addDays(today, -730));
  assert.ok(JSON.stringify(h).length < 8000, String(JSON.stringify(h).length));   // small enough to read on every view
});

test('live chart + history: days since the first snapshot use stored totals; today stays live', () => {
  const points = [pt('T-1', '2027-01-01', '5'), pt('T-2', '2027-01-01', '1')];
  const chart = buildBurnup(points, { ...CONFIG, start: '2027-01-01', end: '2027-01-10', today: '2027-01-10' });
  const hist = { key: historyKey(CONFIG), since: '2027-01-05', lines: ['Scope', 'Doing', 'Done'], pts: [['2027-01-05', 5, 0, 1], ['2027-01-08', 4, 0, 2]] };
  const merged = applyHistory(chart, hist);
  const v = (line, d) => merged.series.find((p) => p.line === line && p.date === d).value;
  assert.equal(v('Scope', '2027-01-04'), 2);    // before `since`: reconstructed
  assert.equal(v('Scope', '2027-01-06'), 5);    // stored (issue that later left the scope still counted)
  assert.equal(v('Done', '2027-01-09'), 2);
  assert.equal(v('Scope', '2027-01-10'), 2);    // today: live
  assert.equal(applyHistory(chart, null), chart);
});

test('chart from stored totals (widget) has the same shape: lines, summary, forecast', () => {
  const hist = { key: 'k', since: '2027-01-01', day: '2027-01-20', issues: 10, unestimated: 0, lines: ['Scope', 'Doing', 'Done'],
    pts: [['2027-01-01', 10, 0, 0], ['2027-01-10', 10, 2, 4], ['2027-01-20', 10, 1, 8]] };
  const c = chartFromHistory(hist, { start: '', end: '', target: '2027-02-01' });
  assert.deepEqual(c.lines.slice(0, 3), ['Scope', 'Doing', 'Done']);
  assert.equal(c.summary.scope, 10);
  assert.equal(c.summary.done, 8);
  assert.equal(c.summary.issues, 10);
  assert.ok(c.lines.includes('Ideal'));
});

test('membership: compact encoding, diff of added / removed / re-estimated, change log capped', () => {
  const enc = encodeMembers([pt('T-2', 'x', '1', 3), pt('T-10', 'x', '1', 1)]);
  assert.equal(enc, 'T-10=1,T-2=3');
  const prev = decodeMembers(enc);
  const d = diffMembers(prev, [pt('T-2', 'x', '1', 5), pt('T-11', 'x', '1', 1)]);
  assert.deepEqual(d, { a: ['T-11'], r: ['T-10'], e: [['T-2', 3, 5]] });
  const m = addChanges({}, '2027-01-05', { a: ['A', 'B', 'C'], r: [], e: [] }, 2);
  assert.deepEqual(m['2027-01-05'], { a: ['A', 'B'], r: [], e: [], more: 1 });
  assert.deepEqual(projectsOf(['CCD-1', 'CCD-2', 'RM-4', 'bad']), ['CCD', 'RM']);
});

// ---------- job with fakes ----------

function fakes(issues) {
  const kv = new Map();
  const store = { get: async (k) => structuredClone(kv.get(k)), set: async (k, v) => { kv.set(k, structuredClone(v)); }, delete: async (k) => { kv.delete(k); } };
  const calls = [];
  let updated = 0;
  const rq = async (method, path, body) => {
    calls.push(path.split('?')[0]);
    if (path.startsWith('/rest/api/3/field')) return [];
    if (path.startsWith('/rest/api/3/jql/parse')) return { queries: [{ errors: [] }] };
    if (path.startsWith('/rest/api/3/search/approximate-count')) return { count: updated };
    if (path.startsWith('/rest/api/3/search/jql')) return { issues: issues.map((i) => ({ id: i.id, key: i.key, fields: { created: i.created, status: { id: i.status }, resolutiondate: null } })) };
    if (path.startsWith('/rest/api/3/changelog/bulkfetch')) return { issueChangeLogs: [] };
    throw new Error(path);
  };
  return { store, kv, rq, calls, setUpdated: (n) => { updated = n; } };
}

test('job: first run reconstructs once (with changelog); daily runs without changelog; scope changes logged', async () => {
  const issues = [{ id: '1', key: 'T-1', created: '2026-12-01T10:00:00Z', status: '5' }, { id: '2', key: 'T-2', created: '2026-12-15T10:00:00Z', status: '3' }];
  const f = fakes(issues);
  await f.store.set('burnup:b1', { id: 'b1', config: CONFIG });
  const t0 = Date.parse('2027-01-05T06:00:00Z');
  assert.equal((await snapshotJob({ kv: f.store, rq: f.rq, id: 'b1', now: t0 })).status, 'created');
  assert.ok(f.calls.includes('/rest/api/3/changelog/bulkfetch'));
  assert.equal(f.kv.get('members:b1'), 'T-1=1,T-2=1');
  f.calls.length = 0;
  issues.pop();
  issues.push({ id: '3', key: 'T-3', created: '2027-01-05T09:00:00Z', status: '1' });
  assert.equal((await snapshotJob({ kv: f.store, rq: f.rq, id: 'b1', now: t0 + 86400000 })).status, 'updated');
  assert.ok(!f.calls.includes('/rest/api/3/changelog/bulkfetch'), f.calls.join());
  assert.deepEqual(f.kv.get('changes:b1:2027-01')['2027-01-06'], { a: ['T-3'], r: ['T-2'], e: [] });
  const h = unpackHist(f.kv.get('hist:b1'));
  assert.equal(typeof f.kv.get('hist:b1').p, 'string');
  assert.deepEqual(h.pts.slice(-1)[0], ['2027-01-06', 2, 0, 1]);
});

test('job: quick refresh - recent skipped, unchanged = one count call and only the time stored, changed = full run', async () => {
  const issues = [{ id: '1', key: 'T-1', created: '2026-12-01T10:00:00Z', status: '1' }];
  const f = fakes(issues);
  await f.store.set('burnup:b1', { id: 'b1', config: CONFIG });
  const t0 = Date.parse('2027-01-05T06:00:00Z');
  await snapshotJob({ kv: f.store, rq: f.rq, id: 'b1', now: t0 });
  assert.equal((await snapshotJob({ kv: f.store, rq: f.rq, id: 'b1', now: t0 + 1800000, quick: true })).status, 'recent');
  f.calls.length = 0;
  f.setUpdated(0);
  assert.equal((await snapshotJob({ kv: f.store, rq: f.rq, id: 'b1', now: t0 + 2 * 3600000, quick: true })).status, 'unchanged');
  assert.deepEqual(f.calls, ['/rest/api/3/search/approximate-count']);
  assert.deepEqual(unpackHist(f.kv.get('hist:b1')).projects, ['T']);
  assert.equal(unpackHist(f.kv.get('hist:b1')).at, new Date(t0 + 2 * 3600000).toISOString());
  f.setUpdated(3);
  issues[0].status = '5';
  assert.equal((await snapshotJob({ kv: f.store, rq: f.rq, id: 'b1', now: t0 + 4 * 3600000, quick: true })).status, 'updated');
  assert.deepEqual(unpackHist(f.kv.get('hist:b1')).pts.slice(-1)[0], ['2027-01-05', 1, 0, 1]);
  // changed configuration -> new history (created again)
  await f.store.set('burnup:b1', { id: 'b1', config: { ...CONFIG, doneStatuses: ['5', '6'] } });
  assert.equal((await snapshotJob({ kv: f.store, rq: f.rq, id: 'b1', now: t0 + 5 * 3600000, quick: true })).status, 'created');
  // truncated results are not stored
  assert.equal((await snapshotJob({ kv: f.store, rq: f.rq, id: 'missing', now: t0 })).status, 'missing');
});

test('packed storage round-trips and is smaller', () => {
  const h = { key: 'k', since: '2027-01-01', lines: ['Scope', 'Done'], pts: [['2026-12-01', 10, 0], ['2026-12-08', 12.5, 3], ['2027-01-01', 12.5, 7]] };
  const p = packHist(h);
  assert.equal(p.p, '0:10,0;7:12.5,3;31:12.5,7');
  assert.deepEqual(unpackHist(p), h);
  assert.deepEqual(unpackHist(packHist({ ...h, pts: [] })).pts, []);
  assert.equal(unpackHist(null), null);
});

test('change log: months back across a year, rows newest first, cut days reported', () => {
  assert.deepEqual(monthsBack('2027-02-10', 4), ['2027-02', '2027-01', '2026-12', '2026-11']);
  assert.equal(monthsBack('2027-02-10', CHANGE_MONTHS + 1)[CHANGE_MONTHS], '2025-01');
  const { rows, cut } = changeRows([{ '2027-02-03': { a: ['T-9'], r: [], e: [['T-1', 3, 5]] } }, undefined, { '2027-01-20': { a: [], r: ['T-2'], e: [], more: 4 } }]);
  assert.deepEqual(rows, [
    { day: '2027-02-03', kind: 'added', key: 'T-9' },
    { day: '2027-02-03', kind: 'estimate', key: 'T-1', from: 3, to: 5 },
    { day: '2027-01-20', kind: 'removed', key: 'T-2' },
  ]);
  assert.deepEqual(cut, [{ day: '2027-01-20', more: 4 }]);
});
