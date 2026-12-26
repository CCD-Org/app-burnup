import test from 'node:test';
import assert from 'node:assert/strict';
import { byLine, dateTicks, dayMs, niceTicks, shortDate, stepArea, stepPath, valueAt } from '../static/chart/src/scale.js';

test('value axis: nice maximum and ticks from 0', () => {
  assert.deepEqual(niceTicks(14), { max: 15, ticks: [0, 5, 10, 15] });
  assert.deepEqual(niceTicks(0), { max: 1, ticks: [0, 1] });
  assert.equal(niceTicks(47).max, 50);
  assert.deepEqual(niceTicks(2.3, 4), { max: 3, ticks: [0, 1, 2, 3] });
});

test('date ticks: days, Mondays, months', () => {
  assert.equal(dateTicks('2026-12-01', '2026-12-05').length, 5);
  const weeks = dateTicks('2026-12-01', '2027-01-20');
  assert.ok(weeks.every((t) => new Date(t).getUTCDay() === 1));
  const months = dateTicks('2026-01-15', '2026-12-20', 6);
  assert.ok(months.every((t) => new Date(t).getUTCDate() === 1));
  assert.ok(months.length <= 6);
});

test('labels like Jira: year only when it changes', () => {
  assert.equal(shortDate(dayMs('2026-12-08'), 2026), '8 Dec');
  assert.equal(shortDate(dayMs('2027-01-04'), 2026), '4 Jan 2027');
});

test('step paths and stepped values', () => {
  assert.equal(stepPath([[0, 10], [5, 8], [9, 2]]), 'M0,10H5V8H9V2');
  assert.equal(stepArea([[0, 10], [5, 8]], 20), 'M0,10H5V8V20H0Z');
  const lines = byLine([{ date: '2026-12-03', line: 'Done', value: 2 }, { date: '2026-12-01', line: 'Done', value: 1 }, { date: '2026-12-01', line: 'Scope', value: 4 }]);
  assert.deepEqual(lines.Done.map((p) => p.value), [1, 2]);
  assert.equal(valueAt(lines.Done, '2026-12-02'), 1);
  assert.equal(valueAt(lines.Done, '2026-11-30'), null);
});
