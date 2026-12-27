import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, axis, buildBurnup, canEdit, canEmbed, canView, childrenJql, daysBetween, defaultDoneStatuses, measureFieldIds, measureValue,
  normaliseConfig, normaliseShare, numberFields, shareSummary, statusAt, statusOptions, statusTimeline, stepFor, toDay,
} from '../src/lib/burnup.js';

// Status ids as on the CCD site
const TODO = '10009', PROG = '3', RUAT = '10013', UAT = '10014', RPROD = '10015', DONE = '10007';
const ms = (day, h = 12) => Date.parse(`${day}T${String(h).padStart(2, '0')}:00:00Z`);
const hist = (day, from, to, h) => ({ created: ms(day, h), items: [{ fieldId: 'status', from, to }] });

/** point with a status path: [[day, status], ...]; first entry = creation. */
const point = (key, path, value = 1, estimated = true) => {
  const [[created, first], ...rest] = path;
  const histories = [];
  let prev = first;
  for (const [d, s] of rest) { histories.push(hist(d, prev, s)); prev = s; }
  return { key, created, value, estimated, timeline: statusTimeline(`${created}T09:00:00.000+0000`, prev, histories) };
};
const at = (c, line, date) => c.series.find((p) => p.line === line && p.date === date)?.value;

test('dates', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(daysBetween('2026-12-01', '2027-01-01'), 31);
  assert.equal(toDay('2026-12-06T00:30:00.000+0100'), '2026-12-05', 'offsets are normalised to UTC');
  assert.equal(toDay(ms('2026-12-06')), '2026-12-06');
  assert.deepEqual(axis('2026-12-01', '2026-12-04', 2), ['2026-12-01', '2026-12-03', '2026-12-04']);
  assert.deepEqual([stepFor(30), stepFor(200), stepFor(500)], [1, 7, 14]);
});

test('status timeline from changelog: unordered entries, several changes a day, no changes', () => {
  const t = statusTimeline('2026-12-01T08:00:00.000+0000', DONE, [
    hist('2026-12-05', RUAT, DONE),
    hist('2026-12-02', TODO, PROG, 9),
    hist('2026-12-02', PROG, RUAT, 15),
  ]);
  assert.deepEqual(t, [{ day: '2026-12-01', status: TODO }, { day: '2026-12-02', status: RUAT }, { day: '2026-12-05', status: DONE }]);
  assert.equal(statusAt(t, '2026-11-30'), null);
  assert.equal(statusAt(t, '2026-12-03'), RUAT);
  assert.equal(statusAt(t, '2026-12-09'), DONE);
  assert.deepEqual(statusTimeline('2026-12-01T08:00:00Z', PROG, []), [{ day: '2026-12-01', status: PROG }]);
});

test('issues without status history (CSV import): resolved ones enter their status on the resolution date', () => {
  assert.deepEqual(statusTimeline('2026-06-01T10:00:00Z', DONE, [], '2026-07-15T10:00:00Z'),
    [{ day: '2026-06-01', status: '' }, { day: '2026-07-15', status: DONE }]);
  assert.deepEqual(statusTimeline('2026-06-01T10:00:00Z', PROG, [], null), [{ day: '2026-06-01', status: PROG }]);
  const withHistory = statusTimeline('2026-06-01T10:00:00Z', DONE, [hist('2026-06-03', TODO, DONE)], '2026-09-01T10:00:00Z');
  assert.equal(statusAt(withHistory, '2026-06-04'), DONE, 'history wins over the resolution date');
});

test('lines follow status history; reopened issues leave Done again', () => {
  const pts = [
    point('A-1', [['2026-12-01', TODO], ['2026-12-03', RUAT], ['2026-12-05', DONE]]),
    point('A-2', [['2026-12-01', TODO], ['2026-12-04', UAT], ['2026-12-06', DONE], ['2026-12-08', PROG]]), // reopened
    point('A-3', [['2026-12-05', TODO]]),
  ];
  const c = buildBurnup(pts, {
    doneStatuses: [DONE], lines: [{ name: 'Delivered', statuses: [RUAT, UAT, RPROD, DONE] }],
    start: '2026-12-01', end: '2026-12-10', today: '2026-12-26',
  });
  assert.deepEqual(c.lines, ['Scope', 'Delivered', 'Done', 'Forecast']);
  assert.equal(at(c, 'Scope', '2026-12-04'), 2);
  assert.equal(at(c, 'Scope', '2026-12-05'), 3);
  assert.equal(at(c, 'Delivered', '2026-12-03'), 1);
  assert.equal(at(c, 'Delivered', '2026-12-04'), 2);
  assert.equal(at(c, 'Done', '2026-12-06'), 2);
  assert.equal(at(c, 'Done', '2026-12-08'), 1, 'A-2 reopened on 12-08');
  assert.equal(at(c, 'Delivered', '2026-12-08'), 1);
  assert.deepEqual([c.summary.scope, c.summary.done, c.summary.remaining, c.summary.percent], [3, 1, 2, 33]);
  assert.deepEqual(c.summary.extra, [{ name: 'Delivered', value: 1 }]);
});

test('ideal line and forecast from the Done line', () => {
  const pts = [
    point('A-1', [['2026-12-01', TODO], ['2026-12-05', DONE]]),
    point('A-2', [['2026-12-01', TODO], ['2026-12-10', DONE]]),
    point('A-3', [['2026-12-01', TODO]]),
    point('A-4', [['2026-12-01', TODO]]),
  ];
  const c = buildBurnup(pts, { doneStatuses: [DONE], start: '2026-12-01', end: '2026-12-11', target: '2026-12-21', today: '2026-12-26' });
  assert.equal(at(c, 'Ideal', '2026-12-01'), 0);
  assert.equal(at(c, 'Ideal', '2026-12-21'), 4);
  assert.equal(c.summary.velocityPerWeek, 1.4);
  assert.equal(c.summary.forecast, '2026-12-21');
  assert.equal(c.summary.onTrack, true);
  assert.equal(at(c, 'Forecast', '2026-12-21'), 4);
  assert.ok(c.series.every((p, i, a) => i === 0 || a[i - 1].date <= p.date));
});

test('no progress -> no forecast; defaults for start and end', () => {
  const c = buildBurnup([point('A-1', [['2026-12-20', TODO]])], { doneStatuses: [DONE], today: '2026-12-26' });
  assert.deepEqual([c.start, c.end, c.summary.forecast], ['2026-12-20', '2026-12-26', null]);
  assert.ok(!c.lines.includes('Forecast'));
});

test('measures: count, story points from either field, custom field, unestimated value', () => {
  const fields = [{ id: 'customfield_10036', name: 'Story Points' }, { id: 'customfield_10016', name: 'Story point estimate' }, { id: 'customfield_1', name: 'Budget' }];
  const sp = { type: 'storyPoints' };
  const spIds = measureFieldIds(sp, fields);
  assert.deepEqual(spIds, ['customfield_10036', 'customfield_10016']);
  assert.deepEqual(measureValue({ customfield_10016: 3 }, sp, spIds, 1), { value: 3, estimated: true });
  assert.deepEqual(measureValue({ customfield_10036: null, customfield_10016: null }, sp, spIds, 1), { value: 1, estimated: false });
  assert.deepEqual(measureValue({}, { type: 'count' }, [], 5), { value: 1, estimated: true });
  assert.deepEqual(measureFieldIds({ type: 'field', fieldId: 'customfield_1' }, fields), ['customfield_1']);
  assert.deepEqual(measureValue({ timeoriginalestimate: 7200 }, { type: 'field' }, ['timeoriginalestimate'], 0).value, 2);
});

test('config validation', () => {
  const ok = normaliseConfig({ scope: { type: 'issue', issueKey: 'ccd-18' }, doneStatuses: [DONE], unestimated: '1' });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.config.scope.issueKey, 'CCD-18');
  assert.equal(ok.config.unestimated, 1);
  assert.equal(ok.config.scope.includeSubtasks, true);
  const bad = normaliseConfig({ scope: { type: 'jql', jql: '' }, measure: { type: 'field' }, lines: [{ name: 'Done', statuses: [] }] });
  assert.equal(bad.errors.length, 5);
});

test('scope: next hierarchy level, optionally without sub-tasks', () => {
  assert.equal(childrenJql(['CCD-18', 'CCD-9'], true), 'parent in ("CCD-18", "CCD-9")');
  assert.equal(childrenJql(['CCD-18'], false), 'parent in ("CCD-18") AND issuetype not in subTaskIssueTypes()');
});

test('sharing like filters: owner, everyone, users, groups, projects', () => {
  const b = { owner: 'u1', share: normaliseShare({ users: [{ id: 'u2' }], groups: [{ id: 'g1', name: 'devs' }], projects: [{ id: '10004', key: 'CCD', name: 'CCD' }] }) };
  const v = (accountId, groups = [], projects = []) => ({ accountId, groupIds: new Set(groups), projectIds: new Set(projects) });
  assert.ok(canView(b, v('u1')));
  assert.ok(canView(b, v('u2')));
  assert.ok(canView(b, v('u3', ['g1'])));
  assert.ok(canView(b, v('u4', [], ['10004'])));
  assert.ok(!canView(b, v('u5', ['g2'], ['10005'])));
  assert.ok(canView({ owner: 'u1', share: normaliseShare({ everyone: true }) }, v('u9')));
  assert.ok(!canView({ owner: 'u1' }, v('u9')), 'private by default');
  assert.ok(canEdit(b, 'u1') && !canEdit(b, 'u2'));
  assert.equal(shareSummary(b.share), '1 user; devs; CCD');
  assert.equal(shareSummary(undefined), 'Private');
});

test('metadata helpers', () => {
  const statuses = [
    { id: '10007', name: 'Done', statusCategory: { key: 'done' } },
    { id: '10099', name: 'Done', statusCategory: { key: 'done' } },
    { id: '3', name: 'In Progress', statusCategory: { key: 'indeterminate' } },
  ];
  assert.deepEqual(statusOptions(statuses).map((o) => o.label), ['Done (10007)', 'Done (10099)', 'In Progress']);
  assert.deepEqual(defaultDoneStatuses(statuses), ['10007', '10099']);
  assert.deepEqual(numberFields([
    { id: 'customfield_1', name: 'Budget', schema: { type: 'number' } },
    { id: 'customfield_10016', name: 'Story point estimate', schema: { type: 'number' } },
    { id: 'summary', name: 'Summary', schema: { type: 'string' } },
  ]).map((f) => f.id), ['customfield_10016', 'customfield_1']);
});

test('embedding is the owner\'s explicit choice', () => {
  assert.equal(canEmbed({ id: 'a', owner: 'u1' }), false);
  assert.equal(canEmbed({ id: 'a', owner: 'u1', embed: 'yes' }), false);
  assert.equal(canEmbed({ id: 'a', owner: 'u1', embed: true }), true);
  assert.equal(canEmbed(null), false);
});
