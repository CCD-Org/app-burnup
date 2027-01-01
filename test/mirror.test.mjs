import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canView, normaliseConfig } from '../src/lib/burnup.js';
import { historyKey } from '../src/lib/history.js';
import { PROPERTY_CHARS, getMirror, mirrorDoc, mirrorIndex, mirrorKey, propertyValue, viewerAsApp } from '../src/lib/mirror.js';

const config = normaliseConfig({ scope: { type: 'issue', issueKey: 'A-1', levels: [0] }, doneStatuses: ['5'], target: '2027-03-01' }).config;
const burnup = (extra = {}) => ({ id: 'abc123', name: 'Release', owner: 'owner-1', config, share: { everyone: false, users: [], groups: [{ id: 'g1', name: 'Team' }], projects: [{ id: '100', key: 'PORT', name: 'Portal' }] },
  baselines: [{ id: 'b1', name: 'Plan' }, { id: 'b2', name: 'Replan' }], notes: [{ id: 'n1', day: '2027-01-02', text: 'x' }], ...extra });
const hist = (n = 10) => ({ key: historyKey(config), day: '2027-01-20', at: '2027-01-20T10:00:00Z', since: '2027-01-01', lines: ['Scope', 'Done'], label: 'Issue count',
  pts: Array.from({ length: n }, (_, i) => [`2027-01-${String((i % 28) + 1).padStart(2, '0')}`, [i, i]]) });

test('copy for Confluence: totals, latest baseline, notes - no issue data; stale history dropped', () => {
  const d = mirrorDoc(burnup(), hist());
  assert.equal(d.name, 'Release');
  assert.equal(d.baseline.id, 'b2');
  assert.equal(d.config.target, '2027-03-01');
  assert.equal(d.hist.pts.length, 10);
  assert.ok(!('scope' in d.config) && !JSON.stringify(d).includes('A-1'), 'no scope / issue keys in the copy');
  assert.equal(mirrorDoc(burnup(), { ...hist(), key: 'other' }).hist, null);
  assert.equal(mirrorKey('ab:c-1'), 'burnup-abc1');
});

test('copy fits the 32 KB property limit (oldest points dropped)', () => {
  const big = { ...hist(4000), lines: ['Scope', 'A', 'B', 'C', 'Done'], pts: Array.from({ length: 4000 }, (_, i) => [`d${i}`, [i, i, i, i, i]]) };
  const d = mirrorDoc(burnup({ notes: Array.from({ length: 50 }, (_, i) => ({ id: `n${i}`, day: '2027-01-01', text: 'y'.repeat(200) })) }), big);
  assert.ok(JSON.stringify(d).length <= PROPERTY_CHARS);
  assert.ok(d.hist.pts.length > 100 && d.hist.pts.length < 4000);
  assert.equal(d.hist.pts[d.hist.pts.length - 1][0], 'd3999', 'newest points kept');
});

test('index for the picker: lean; cut when too large', () => {
  const small = mirrorIndex([burnup()]);
  assert.deepEqual(Object.keys(small.burnups[0]), ['id', 'name', 'owner', 'share']);
  assert.equal(small.cut, false);
  const many = mirrorIndex(Array.from({ length: 600 }, (_, i) => burnup({ id: `id${i}`, name: `Burnup ${i}` })));
  assert.ok(many.cut && JSON.stringify(many).length <= PROPERTY_CHARS);
});

test('viewer asked as the app: groups and browse permission on shared projects', async () => {
  const calls = [];
  const rq = async (m, path) => {
    calls.push(path);
    if (path.startsWith('/rest/api/3/user/groups')) return [{ groupId: 'g9' }];
    if (path.startsWith('/rest/api/3/user/viewissue/search')) return path.includes('projectKey=PORT') ? [{ accountId: 'viewer-1' }] : [];
    throw new Error(path);
  };
  const d = mirrorDoc(burnup(), hist());
  const v = await viewerAsApp(rq, 'viewer-1', [d]);
  assert.ok(v.projectIds.has('100'));
  assert.ok(canView(d, v), 'project member sees it');
  const noProject = mirrorDoc(burnup({ share: { everyone: false, users: [], groups: [], projects: [{ id: '200', key: 'HR' }] } }), hist());
  assert.equal(canView(noProject, await viewerAsApp(rq, 'viewer-1', [noProject])), false);
  assert.equal(canView(d, await viewerAsApp(rq, undefined, [d])), false, 'anonymous Confluence viewer sees nothing');
  assert.equal(canView(d, await viewerAsApp(rq, 'bad id&x=1', [d])), false);
  assert.ok(calls.every((c) => !c.includes('&x=1')));
});

test('property value: JSON string from Jira parsed, object passes, broken -> null', async () => {
  assert.deepEqual(propertyValue({ key: 'k', value: '{"FRG-47":["a"]}' }), { 'FRG-47': ['a'] });
  assert.deepEqual(propertyValue({ key: 'k', value: { a: 1 } }), { a: 1 });
  assert.equal(propertyValue({ key: 'k', value: '{bad' }), null);
  assert.equal(propertyValue({}), null);
  assert.deepEqual(await getMirror(async () => ({ key: 'burnup-index', value: '{"v":1,"burnups":[]}' }), 'burnup-index'), { v: 1, burnups: [] });
  assert.equal(await getMirror(async () => { throw new Error('404'); }, 'x'), null);
});
