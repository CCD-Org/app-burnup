import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseConfig } from '../src/lib/burnup.js';
import { PROPERTY_CHARS, trackedIssues } from '../src/lib/mirror.js';
import { indexCurrent, indexEntry, loadIndex, saveIndex, updateIndex } from '../src/lib/store.js';

const cfg = (scope) => normaliseConfig({ scope, doneStatuses: ['5'] }).config;
const b = (id, scope) => ({ id, name: id, owner: 'o', share: null, updated: 'u', config: cfg(scope) });
const memKv = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } }; };

test('index entry knows the tracked issue; JQL scopes track none; old index is rebuilt', () => {
  assert.equal(indexEntry(b('a', { type: 'issue', issueKey: 'ccd-18', levels: [0] })).top, 'CCD-18');
  assert.equal(indexEntry(b('j', { type: 'jql', jql: 'project = X' })).top, null);
  assert.equal(indexCurrent([{ id: 'a', top: null }]), true);
  assert.equal(indexCurrent([{ id: 'a' }]), false, 'written before FRG-61');
  assert.equal(indexCurrent(null), false);
});

test('tracked issues for the display condition: counts per issue, valid keys only, fits a property', () => {
  const entries = [indexEntry(b('a', { type: 'issue', issueKey: 'CCD-18', levels: [0] })), indexEntry(b('c', { type: 'issue', issueKey: 'CCD-18', levels: [1] })),
    indexEntry(b('d', { type: 'issue', issueKey: 'INIT-1', levels: [0] })), indexEntry(b('j', { type: 'jql', jql: 'x' })), { id: 'bad', top: 'x"]; y' }];
  assert.deepEqual(trackedIssues(entries), { 'CCD-18': ['a', 'c'], 'INIT-1': ['d'] });
  const many = trackedIssues(Array.from({ length: 5000 }, (_, i) => ({ top: `PROJECT-${i}` })));
  assert.ok(JSON.stringify(many).length <= PROPERTY_CHARS);
});

test('index update from full burnups (index missing) stores lean entries with top', async () => {
  const kv = memKv();
  await updateIndex(kv, b('n', { type: 'issue', issueKey: 'A-2' }), async () => [b('o', { type: 'issue', issueKey: 'A-1' })]);
  const list = await loadIndex(kv);
  assert.deepEqual(list.map((e) => [e.id, e.top, 'config' in e]), [['o', 'A-1', false], ['n', 'A-2', false]]);
  await saveIndex(kv, list);
});
