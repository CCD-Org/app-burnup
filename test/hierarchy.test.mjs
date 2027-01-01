import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, advancedChanges, hierarchyLevels, levelOf, normaliseConfig, normaliseLevels, scopeSummary } from '../src/lib/burnup.js';
import { collect } from '../src/lib/jira-data.js';

// Premium-like tree: INIT-1 (level 2) -> 2 Epics (1) -> 3 Stories each (0) -> 1 Sub-task each (-1)
const TYPE = { 2: { name: 'Initiative', hierarchyLevel: 2 }, 1: { name: 'Epic', hierarchyLevel: 1 }, 0: { name: 'Story', hierarchyLevel: 0 }, '-1': { name: 'Sub-task', hierarchyLevel: -1, subtask: true } };
function tree() {
  const issues = [{ key: 'INIT-1', level: 2, parent: null }];
  for (let e = 1; e <= 2; e += 1) {
    issues.push({ key: `EP-${e}`, level: 1, parent: 'INIT-1' });
    for (let s = 1; s <= 3; s += 1) {
      issues.push({ key: `ST-${e}${s}`, level: 0, parent: `EP-${e}` });
      issues.push({ key: `SUB-${e}${s}`, level: -1, parent: `ST-${e}${s}` });
    }
  }
  return issues.map((i, n) => ({ ...i, id: String(100 + n) }));
}
function fakeJira(issues) {
  const searchedParents = [];
  const rq = async (method, path, body) => {
    if (path.startsWith('/rest/api/3/field')) return [];
    if (path.startsWith('/rest/api/3/jql/parse')) return { queries: [{ errors: [] }] };
    if (path.startsWith('/rest/api/3/issue/')) {
      const key = path.split('/')[5].split('?')[0];
      const i = issues.find((x) => x.key === key);
      return i ? { key, fields: { issuetype: TYPE[i.level] } } : Promise.reject(new Error('404'));
    }
    if (path.startsWith('/rest/api/3/search/jql')) {
      const m = /parent in \(([^)]*)\)/.exec(body.jql);
      let hits;
      if (m) {
        const parents = m[1].split(',').map((s) => s.trim().replace(/"/g, ''));
        searchedParents.push(...parents);
        hits = issues.filter((i) => parents.includes(i.parent) && !(body.jql.includes('subTaskIssueTypes') && i.level === -1));
      } else hits = issues;   // JQL scope: everything
      return { issues: hits.map((i) => ({ id: i.id, key: i.key, fields: { created: '2027-01-01T10:00:00Z', status: { id: '1', name: 'To Do' }, issuetype: TYPE[i.level] } })) };
    }
    if (path.startsWith('/rest/api/3/changelog/bulkfetch')) return { issueChangeLogs: [] };
    throw new Error(path);
  };
  return { rq, searchedParents };
}
const cfg = (scope) => normaliseConfig({ scope, measure: { type: 'count' }, doneStatuses: ['5'] }).config;

test('hierarchy levels from issue types: highest first, names from the types', () => {
  const levels = hierarchyLevels([{ name: 'Story', hierarchyLevel: 0 }, { name: 'Bug', hierarchyLevel: 0 }, { name: 'Epic', hierarchyLevel: 1 },
    { name: 'Sub-task', hierarchyLevel: -1, subtask: true }, { name: 'Initiative', hierarchyLevel: 2 }]);
  assert.deepEqual(levels.map((l) => [l.level, l.name]), [[2, 'Initiative'], [1, 'Epic'], [0, 'Story level (Story, Bug)'], [-1, 'Sub-tasks (Sub-task)']]);
  assert.equal(levelOf({ fields: { issuetype: { subtask: true } } }), -1);
  assert.equal(levelOf({ fields: {} }), 0);
});

test('config: levels normalised; sub-tasks follow the level choice; none chosen = error; legacy = no levels', () => {
  assert.deepEqual(normaliseLevels([0, '1', 1, 99, 'x', -2]), [1, 0]);
  const c = normaliseConfig({ scope: { type: 'issue', issueKey: 'init-1', levels: [0, -1] }, doneStatuses: ['5'] });
  assert.deepEqual(c.config.scope.levels, [0, -1]);
  assert.equal(c.config.scope.includeSubtasks, true);
  assert.ok(normaliseConfig({ scope: { type: 'issue', issueKey: 'A-1', levels: [] }, doneStatuses: ['5'] }).errors.some((e) => /level/.test(e)));
  const legacy = normaliseConfig({ scope: { type: 'issue', issueKey: 'A-1' }, doneStatuses: ['5'] }).config.scope;
  assert.equal('levels' in legacy, false);
  assert.equal(scopeSummary(c.config.scope), 'Below INIT-1, counting story level, sub-tasks');
  assert.equal(scopeSummary({ type: 'jql', jql: 'project = X', levels: [1] }), 'project = X (counting epics)');
});

test('Initiative burnup counts only the story level and does not search below it', async () => {
  const f = fakeJira(tree());
  const { points } = await collect(cfg({ type: 'issue', issueKey: 'INIT-1', levels: [0] }), f.rq);
  assert.deepEqual(points.map((p) => p.key).sort(), ['ST-11', 'ST-12', 'ST-13', 'ST-21', 'ST-22', 'ST-23']);
  assert.ok(!f.searchedParents.some((k) => k.startsWith('ST-')), 'stories are not searched for children');
  assert.equal(points[0].type, 'Story');
});

test('levels: epics only; story level + sub-tasks; legacy counts every level', async () => {
  const epics = await collect(cfg({ type: 'issue', issueKey: 'INIT-1', levels: [1] }), fakeJira(tree()).rq);
  assert.deepEqual(epics.points.map((p) => p.key), ['EP-1', 'EP-2']);
  const withSubs = await collect(cfg({ type: 'issue', issueKey: 'INIT-1', levels: [0, -1] }), fakeJira(tree()).rq);
  assert.equal(withSubs.points.length, 12);
  const legacy = await collect(cfg({ type: 'issue', issueKey: 'INIT-1', includeSubtasks: true }), fakeJira(tree()).rq);
  assert.equal(legacy.points.length, 14);   // epics + stories + sub-tasks, as before FRG-59
  await assert.rejects(collect(cfg({ type: 'issue', issueKey: 'ST-11', levels: [0] }), fakeJira(tree()).rq), /not above the levels counted/);
});

test('JQL scope: level choice filters the results', async () => {
  const { points } = await collect(cfg({ type: 'jql', jql: 'project in (INIT, EP, ST)', levels: [1] }), fakeJira(tree()).rq);
  assert.deepEqual(points.map((p) => p.key), ['EP-1', 'EP-2']);
});

test('simple editor: defaults hide nothing; every advanced change is listed', () => {
  const base = cfg({ type: 'issue', issueKey: 'A-1', levels: [0, -1] });
  assert.deepEqual(advancedChanges(base, ['5']), []);
  assert.deepEqual(advancedChanges(cfg({ type: 'issue', issueKey: 'A-1', levels: [0] }), ['5']), ['levels'], 'story level without sub-tasks is a choice');
  const def = normaliseConfig({ ...DEFAULT_CONFIG, scope: { ...DEFAULT_CONFIG.scope, issueKey: 'A-1' }, doneStatuses: ['5'] }).config.scope;
  assert.deepEqual(def.levels, [0, -1], 'new burnups: story level + sub-tasks');
  assert.equal(def.includeSubtasks, true);
  const custom = normaliseConfig({ scope: { type: 'jql', jql: 'project = A', filterJql: 'x = 1', levels: [1, 0] }, measure: { type: 'field', fieldId: 'customfield_1' },
    doneStatuses: ['5', '6'], lines: [{ name: 'Review', statuses: ['3'] }], start: '2027-01-01' }).config;
  assert.deepEqual(advancedChanges(custom, ['5']), ['JQL scope', 'filter', 'levels', 'Done statuses', 'status lines', 'measure', 'period']);
  assert.deepEqual(advancedChanges(cfg({ type: 'issue', issueKey: 'A-1' }), ['5']), ['levels']);   // pre-FRG-59 burnup: all levels
});
