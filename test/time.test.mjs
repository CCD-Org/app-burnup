import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseConfig, advancedChanges } from '../src/lib/burnup.js';
import { collect } from '../src/lib/jira-data.js';
import { timeText, timeTotals } from '../src/lib/time.js';

const H = 3600;
const issue = (key, f) => ({ key, fields: f });

test('logged: top + everything below; aggregate time when sub-tasks are not searched', () => {
  const top = issue('EP-1', { timespent: 4 * H, aggregatetimespent: 4 * H });
  const all = [issue('ST-1', { timespent: 8 * H, aggregatetimespent: 12 * H }), issue('ST-2', { timespent: null, aggregatetimespent: 8 * H })];
  assert.equal(timeTotals({ top, all, withSubtasks: false }).logged, 3);   // (4 + 12 + 8) h / 8
  const withSubs = [...all, issue('SUB-1', { timespent: 4 * H }), issue('SUB-2', { timespent: 8 * H })];
  assert.equal(timeTotals({ top, all: withSubs, withSubtasks: true }).logged, 3);   // (4 + 8 + 0 + 4 + 8) h / 8 - not twice
  assert.equal(timeTotals({ top, all, withSubtasks: false, hoursPerDay: 6 }).logged, 4);
});

test('planned: top issue value first, else the sum below; usage and text', () => {
  const all = [issue('ST-1', { timespent: 8 * H, customfield_1: 3 }), issue('ST-2', { timespent: 8 * H, customfield_1: 2.5 })];
  const fromTop = timeTotals({ top: issue('EP-1', { customfield_1: 10 }), all, fieldId: 'customfield_1' });
  assert.deepEqual([fromTop.logged, fromTop.planned, fromTop.used], [2, 10, 20]);
  const fromSum = timeTotals({ top: issue('EP-1', {}), all, fieldId: 'customfield_1' });
  assert.deepEqual([fromSum.planned, fromSum.used], [5.5, 36]);
  assert.equal(timeTotals({ top: null, all: [issue('A', {})], fieldId: 'customfield_1' }).planned, null);
  assert.equal(timeText(fromTop), '2 of 10 planned days logged (20%)');
  assert.equal(timeText({ logged: 1.5, planned: null, used: null }), '1.5 days logged');
  assert.equal(timeText({ logged: 0, planned: null, used: null }), null);
});

test('config: planned cost field and hours per day; advanced settings flag it', () => {
  const c = normaliseConfig({ scope: { type: 'issue', issueKey: 'A-1', levels: [0] }, doneStatuses: ['5'], cost: { fieldId: ' customfield_9 ', hoursPerDay: '7.5' } }).config;
  assert.deepEqual(c.cost, { fieldId: 'customfield_9', hoursPerDay: 7.5 });
  assert.equal(normaliseConfig({ cost: { hoursPerDay: 99 } }).config.cost.hoursPerDay, 8);
  assert.ok(advancedChanges(c, ['5']).includes('planned cost'));
});

test('collect: time from the whole tree (Epic container included) via the fake Jira', async () => {
  const TYPE = { 1: { name: 'Epic', hierarchyLevel: 1 }, 0: { name: 'Story', hierarchyLevel: 0 } };
  const tree = [{ key: 'EP-1', id: '1', level: 1, parent: 'INIT-1', spent: 2 * H }, { key: 'ST-1', id: '2', level: 0, parent: 'EP-1', spent: 6 * H, agg: 10 * H }];
  const rq = async (m, path, body) => {
    if (path.startsWith('/rest/api/3/field')) return [];
    if (path.startsWith('/rest/api/3/issue/INIT-1')) { assert.match(path, /timespent/); return { key: 'INIT-1', fields: { issuetype: { hierarchyLevel: 2 }, timespent: 8 * H, customfield_5: 4 } }; }
    if (path.startsWith('/rest/api/3/search/jql')) {
      const parents = /parent in \(([^)]*)\)/.exec(body.jql)[1].replace(/"/g, '').split(',').map((x) => x.trim());
      return { issues: tree.filter((t) => parents.includes(t.parent)).map((t) => ({ id: t.id, key: t.key, fields: { created: '2027-01-01T00:00:00Z', status: { id: '1' }, issuetype: TYPE[t.level], timespent: t.spent, aggregatetimespent: t.agg ?? t.spent } })) };
    }
    if (path.startsWith('/rest/api/3/changelog/bulkfetch')) return { issueChangeLogs: [] };
    throw new Error(path);
  };
  const config = normaliseConfig({ scope: { type: 'issue', issueKey: 'INIT-1', levels: [0] }, doneStatuses: ['5'], cost: { fieldId: 'customfield_5' } }).config;
  const { time, points } = await collect(config, rq);
  assert.equal(points.length, 1, 'only the story is counted on the chart');
  assert.deepEqual([time.logged, time.planned, time.used], [2.5, 4, 63]);   // (8 + 2 + 10) h / 8 = 2.5 of 4
});
