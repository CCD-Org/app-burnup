import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, axis, buildBurnup, daysBetween, measureValue, normaliseConfig, numberFields, stepFor, toPoint,
} from '../src/lib/burnup.js';

const issue = (key, created, done, extra = {}) => ({
  key,
  fields: {
    created: `${created}T10:00:00.000+0100`,
    status: { statusCategory: { key: done ? 'done' : 'indeterminate' } },
    resolutiondate: done ? `${done}T12:00:00.000+0100` : null,
    statuscategorychangedate: done ? `${done}T12:00:00.000+0100` : `${created}T10:00:00.000+0100`,
    ...extra,
  },
});
const at = (chart, line, date) => chart.series.find((p) => p.line === line && p.date === date)?.value;

test('dates', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(daysBetween('2026-12-01', '2027-01-01'), 31);
  assert.deepEqual(axis('2026-12-01', '2026-12-04', 2), ['2026-12-01', '2026-12-03', '2026-12-04']);
  assert.deepEqual([stepFor(30), stepFor(200), stepFor(500)], [1, 7, 14]);
});

test('measure values: count, number field, original estimate in hours, missing value', () => {
  assert.deepEqual(measureValue({}, 'count'), { value: 1, estimated: true });
  assert.deepEqual(measureValue({ customfield_10016: 5 }, 'customfield_10016'), { value: 5, estimated: true });
  assert.deepEqual(measureValue({ timeoriginalestimate: 7200 }, 'timeoriginalestimate'), { value: 2, estimated: true });
  assert.deepEqual(measureValue({ customfield_10016: null }, 'customfield_10016'), { value: 0, estimated: false });
});

test('done date: resolution date, else status category change; reopened issues are not done', () => {
  assert.equal(toPoint(issue('A-1', '2026-12-01', '2026-12-05'), 'count').done, '2026-12-05');
  const noResolution = issue('A-2', '2026-12-01', '2026-12-06', { resolutiondate: null });
  assert.equal(toPoint(noResolution, 'count').done, '2026-12-06');
  const reopened = issue('A-3', '2026-12-01', null, { resolutiondate: '2026-12-04T10:00:00.000+0100' });
  assert.equal(toPoint(reopened, 'count').done, null);
});

test('scope and done lines; scope change and summary', () => {
  const pts = [
    issue('A-1', '2026-12-01', '2026-12-03'),
    issue('A-2', '2026-12-01', '2026-12-08'),
    issue('A-3', '2026-12-05', null),
    issue('A-4', '2026-12-09', null),
  ].map((i) => toPoint(i, 'count'));
  const c = buildBurnup(pts, { start: '2026-12-01', end: '2026-12-10', today: '2026-12-26' });
  assert.equal(c.step, 1);
  assert.equal(at(c, 'Scope', '2026-12-01'), 2);
  assert.equal(at(c, 'Scope', '2026-12-05'), 3);
  assert.equal(at(c, 'Scope', '2026-12-10'), 4);
  assert.equal(at(c, 'Done', '2026-12-02'), 0);
  assert.equal(at(c, 'Done', '2026-12-03'), 1);
  assert.equal(at(c, 'Done', '2026-12-10'), 2);
  assert.deepEqual(
    [c.summary.scope, c.summary.done, c.summary.remaining, c.summary.percent, c.summary.scopeChange],
    [4, 2, 2, 50, 2],
  );
});

test('defaults: start = earliest created, end = today', () => {
  const c = buildBurnup([toPoint(issue('A-1', '2026-12-20', null), 'count')], { today: '2026-12-26' });
  assert.equal(c.start, '2026-12-20');
  assert.equal(c.end, '2026-12-26');
  assert.equal(c.target, null);
});

test('ideal line reaches the current scope on the target date; forecast from velocity', () => {
  const pts = [
    issue('A-1', '2026-12-01', '2026-12-05'),
    issue('A-2', '2026-12-01', '2026-12-10'),
    issue('A-3', '2026-12-01', null),
    issue('A-4', '2026-12-01', null),
  ].map((i) => toPoint(i, 'count'));
  const c = buildBurnup(pts, { start: '2026-12-01', end: '2026-12-11', target: '2026-12-21', today: '2026-12-26' });
  assert.equal(at(c, 'Ideal', '2026-12-01'), 0);
  assert.equal(at(c, 'Ideal', '2026-12-11'), 2);
  assert.equal(at(c, 'Ideal', '2026-12-21'), 4);
  // 2 done in a 10-day window -> 0.2 per day -> 2 remaining = 10 days.
  assert.equal(c.summary.velocityPerWeek, 1.4);
  assert.equal(c.summary.forecast, '2026-12-21');
  assert.equal(c.summary.onTrack, true);
  assert.equal(at(c, 'Forecast', '2026-12-11'), 2);
  assert.equal(at(c, 'Forecast', '2026-12-21'), 4);
  assert.ok(c.series.every((p, i, a) => i === 0 || a[i - 1].date <= p.date), 'series sorted by date');
});

test('no progress -> no forecast; finished scope -> forecast = end', () => {
  const open = [toPoint(issue('A-1', '2026-12-01', null), 'count')];
  const c1 = buildBurnup(open, { start: '2026-12-01', end: '2026-12-10', today: '2026-12-26' });
  assert.equal(c1.summary.forecast, null);
  assert.ok(!c1.series.some((p) => p.line === 'Forecast'));
  const finished = [toPoint(issue('A-1', '2026-12-01', '2026-12-02'), 'count')];
  const c2 = buildBurnup(finished, { start: '2026-12-01', end: '2026-12-10', today: '2026-12-26' });
  assert.equal(c2.summary.forecast, '2026-12-10');
});

test('estimates: unestimated issues count as 0 and are reported', () => {
  const pts = [
    issue('A-1', '2026-12-01', '2026-12-02', { customfield_10016: 3 }),
    issue('A-2', '2026-12-01', null, { customfield_10016: 5 }),
    issue('A-3', '2026-12-01', null, { customfield_10016: null }),
  ].map((i) => toPoint(i, 'customfield_10016'));
  const c = buildBurnup(pts, { start: '2026-12-01', end: '2026-12-05', today: '2026-12-26' });
  assert.deepEqual([c.summary.scope, c.summary.done, c.summary.unestimated], [8, 3, 1]);
});

test('long ranges use weekly points and are capped', () => {
  const c = buildBurnup([toPoint(issue('A-1', '2024-01-01', null), 'count')], { end: '2026-12-26', today: '2026-12-26' });
  assert.equal(c.start, '2024-12-26');
  assert.equal(c.step, 14);
});

test('config normalisation and number fields', () => {
  assert.deepEqual(normaliseConfig({ jql: '  ', start: 'x', end: '2026-12-01' }, 'project = "FRG"'),
    { jql: 'project = "FRG"', measure: 'count', start: '', end: '2026-12-01', target: '', title: '' });
  const fields = numberFields([
    { id: 'customfield_1', name: 'Budget', schema: { type: 'number' } },
    { id: 'customfield_10016', name: 'Story point estimate', schema: { type: 'number' } },
    { id: 'timeoriginalestimate', name: 'Original estimate', schema: { type: 'number' } },
    { id: 'summary', name: 'Summary', schema: { type: 'string' } },
  ]);
  assert.deepEqual(fields.map((f) => f.id), ['customfield_10016', 'customfield_1']);
});
