import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBurnup } from '../src/lib/burnup.js';
import { withBaseline } from '../src/lib/plan.js';
import { burnupSheets, fileName } from '../static/chart/src/sheets.js';
import { xlsx } from '../static/chart/src/xlsx.js';

const pt = (key, status, value = 1) => ({ key, created: '2027-01-01', value, estimated: value !== 0, timeline: [{ day: '2027-01-01', status }] });

test('Excel: summary, burnup, issues, visible scope changes only, notes', () => {
  const chart = withBaseline(buildBurnup([pt('T-1', '5', 3), pt('T-2', '1', 2)], { doneStatuses: ['5'], lines: [], start: '2027-01-01', end: '2027-01-20', target: '', today: '2027-01-20' }),
    { id: 'b', name: 'Plan', day: '2027-01-05', scope: 4, done: 1, target: '2027-01-30', forecast: null });
  const data = { ...chart, measureLabel: 'Story points', notes: [{ id: 'n', day: '2027-01-10', text: 'Client added scope' }], history: null };
  const sheets = burnupSheets({
    name: 'Release 1', data,
    issues: [{ key: 'T-1', type: 'Story', value: 3, estimated: true, status: 'Done' }, { key: 'T-2', value: 2, estimated: true, status: 'To Do' }],
    summaries: { 'T-1': 'Login', 'T-2': 'Logout', 'T-3': 'Search' },
    changes: { rows: [{ day: '2027-01-12', kind: 'added', key: 'T-3' }, { day: '2027-01-11', kind: 'removed', key: 'SECRET-1' }], cut: [] },
  });
  assert.deepEqual(sheets.map((s) => s.name), ['Summary', 'Burnup', 'Issues', 'Scope changes', 'Notes']);
  const sum = Object.fromEntries(sheets[0].rows);
  assert.equal(sum.Scope, 5);
  assert.equal(sum['Scope vs baseline'], 1);
  assert.deepEqual(sheets[1].rows[0], ['Date', 'Scope', 'Done', 'Baseline']);
  assert.deepEqual(sheets[2].rows[1], ['T-1', 'Story', 'Login', 'Done', 3, 'yes']);
  const changes = sheets[3].rows;
  assert.deepEqual(changes[1], ['2027-01-12', 'Added', 'T-3', 'Search', '', '']);
  assert.ok(!JSON.stringify(changes).includes('SECRET-1'));
  assert.match(changes[2][1], /1 changes to issues you cannot see/);
  const bytes = xlsx(sheets);
  assert.equal(String.fromCharCode(bytes[0], bytes[1]), 'PK');
  assert.equal(fileName('Release 1 / Q1', '2027-01-20'), 'burnup-Release-1-Q1-2027-01-20.xlsx');
});
