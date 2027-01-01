// Burnup chart - pure logic (no Forge imports, tested with node --test).
// Every issue has a status timeline built from its changelog, so each line can be evaluated on any past day:
//   Scope(t) = measure of issues created by day t
//   <line>(t) = measure of issues created by day t whose status on day t is in the line's status set
// "Done" is the line made of the finished statuses; forecast and ideal line are based on it.
// Measure values are current values (Jira keeps no searchable history of estimates).

import { monteCarlo, weeklyThroughput } from './forecast.js';

export const DAY = 86400000;
export const MAX_DAYS = 730;
export const MAX_LINES = 6;

export const toDay = (v) => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return new Date(v).toISOString().slice(0, 10);
  const s = String(v);
  // Timestamps with an offset are normalised to UTC, like changelog times (epoch ms).
  return s.length > 10 && !Number.isNaN(Date.parse(s)) ? new Date(Date.parse(s)).toISOString().slice(0, 10) : s.slice(0, 10);
};
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
export const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const round = (n) => Math.round(n * 100) / 100;

// ---------- configuration ----------

export const STORY_POINT_NAMES = ['Story point estimate', 'Story Points'];

export const DEFAULT_CONFIG = {
  scope: { type: 'issue', issueKey: '', includeSubtasks: false, filterJql: '', jql: '', levels: [0] },
  measure: { type: 'count', fieldId: '' },
  unestimated: 0,
  doneStatuses: [],
  lines: [],
  start: '', end: '', target: '',
  cost: { fieldId: '', hoursPerDay: 8 },   // FRG-62: planned cost field (days); logged work in days of hoursPerDay
};

const str = (v) => (typeof v === 'string' ? v.trim() : '');

// ---------- hierarchy (FRG-59) ----------
// Jira's issue type hierarchy: hierarchyLevel -1 sub-task, 0 story level (Story, Task, Bug...), 1 Epic, 2+ levels above
// Epic (Jira Premium, e.g. Initiative). One `parent` field links every level, so the scope is walked level by level.

export const MAX_LEVEL = 20;

/** Levels counted in a burnup: unique integers -1..MAX_LEVEL, highest first; not an array = null (all levels, as before). */
export function normaliseLevels(v) {
  if (!Array.isArray(v)) return null;
  return [...new Set(v.map(Number).filter((n) => Number.isInteger(n) && n >= -1 && n <= MAX_LEVEL))].sort((a, b) => b - a);
}

/** Hierarchy level of an issue from its issuetype field (missing = story level). */
export const levelOf = (issue) => {
  const n = Number(issue?.fields?.issuetype?.hierarchyLevel);
  return Number.isInteger(n) ? n : (issue?.fields?.issuetype?.subtask ? -1 : 0);
};

const PREFERRED = ['Initiative', 'Epic', 'Story', 'Task', 'Bug', 'Sub-task', 'Subtask'];

/** /rest/api/3/issuetype -> [{ level, name, types }] highest first; name from the level's issue types. */
export function hierarchyLevels(issueTypes) {
  const byLevel = new Map();
  for (const t of issueTypes || []) {
    const level = Number.isInteger(t.hierarchyLevel) ? t.hierarchyLevel : (t.subtask ? -1 : 0);
    if (!byLevel.has(level)) byLevel.set(level, new Set());
    byLevel.get(level).add(t.name);
  }
  return [...byLevel.entries()].sort((a, b) => b[0] - a[0]).map(([level, set]) => {
    const types = [...set].sort((a, b) => {
      const ia = PREFERRED.indexOf(a); const ib = PREFERRED.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
    const shown = types.slice(0, 4).join(', ') + (types.length > 4 ? ` +${types.length - 4}` : '');
    return { level, types, name: level === -1 ? `Sub-tasks (${shown})` : level === 0 ? `Story level (${shown})` : shown };
  });
}

const LEVEL_WORD = { '-1': 'sub-tasks', 0: 'story level', 1: 'epics' };
export const levelsLabel = (levels) => levels.map((l) => LEVEL_WORD[l] || `level ${l}`).join(', ');
const ids = (v) => (Array.isArray(v) ? [...new Set(v.map(String).filter(Boolean))] : []);

/** Cleans a configuration coming from the UI or storage; returns { config, errors }. */
export function normaliseConfig(raw = {}) {
  const s = raw.scope || {};
  const m = raw.measure || {};
  const config = {
    scope: {
      type: s.type === 'jql' ? 'jql' : 'issue',
      issueKey: str(s.issueKey).toUpperCase(),
      includeSubtasks: s.includeSubtasks !== false,
      filterJql: str(s.filterJql),
      jql: str(s.jql),
      levels: normaliseLevels(s.levels),
    },
    measure: { type: ['count', 'storyPoints', 'field'].includes(m.type) ? m.type : 'count', fieldId: str(m.fieldId) },
    unestimated: Number.isFinite(Number(raw.unestimated)) && raw.unestimated !== '' ? Number(raw.unestimated) : 0,
    doneStatuses: ids(raw.doneStatuses),
    lines: (Array.isArray(raw.lines) ? raw.lines : []).slice(0, MAX_LINES)
      .map((l) => ({ name: str(l?.name), statuses: ids(l?.statuses) })),
    start: isDay(raw.start) ? raw.start : '',
    end: isDay(raw.end) ? raw.end : '',
    target: isDay(raw.target) ? raw.target : '',
    cost: {
      fieldId: str(raw.cost?.fieldId),
      hoursPerDay: Number(raw.cost?.hoursPerDay) > 0 && Number(raw.cost?.hoursPerDay) <= 24 ? Number(raw.cost.hoursPerDay) : 8,
    },
  };
  // with a level choice the sub-task level decides whether sub-tasks are searched at all
  if (config.scope.levels) config.scope.includeSubtasks = config.scope.levels.includes(-1);
  else delete config.scope.levels;
  const errors = [];
  if (config.scope.levels && !config.scope.levels.length) errors.push('Scope: choose at least one level to count.');
  if (config.scope.type === 'issue' && !/^[A-Z][A-Z0-9_]*-\d+$/.test(config.scope.issueKey)) errors.push('Scope: enter the key of the top issue, e.g. CCD-18.');
  if (config.scope.type === 'jql' && !config.scope.jql) errors.push('Scope: enter a JQL query.');
  if (config.measure.type === 'field' && !config.measure.fieldId) errors.push('Measure: choose a custom field.');
  if (!config.doneStatuses.length) errors.push('Finished work: choose at least one status.');
  config.lines.forEach((l, i) => {
    if (!l.name) errors.push(`Line ${i + 1}: enter a name.`);
    if (!l.statuses.length) errors.push(`Line ${i + 1}: choose at least one status.`);
    if (['scope', 'done', 'ideal', 'forecast'].includes(l.name.toLowerCase())) errors.push(`Line ${i + 1}: "${l.name}" is a reserved name.`);
  });
  if (config.start && config.end && config.start >= config.end) errors.push('Dates: "From" must be before "To".');
  return { config, errors };
}

/** Field ids holding the measure: story points = every story point field on the site (company- and team-managed). */
export function measureFieldIds(measure, fields) {
  if (measure.type === 'storyPoints') return fields.filter((f) => STORY_POINT_NAMES.includes(f.name)).map((f) => f.id);
  if (measure.type === 'field') return measure.fieldId ? [measure.fieldId] : [];
  return [];
}

/** Value of one issue: count -> 1; otherwise the first filled measure field; empty -> the configured unestimated value. */
export function measureValue(fields, measure, fieldIds, unestimated = 0) {
  if (measure.type === 'count') return { value: 1, estimated: true };
  for (const id of fieldIds) {
    const raw = fields?.[id];
    if (raw === null || raw === undefined || raw === '') continue;
    const n = Number(raw);
    if (Number.isFinite(n)) return { value: id === 'timeoriginalestimate' ? n / 3600 : n, estimated: true };
  }
  return { value: unestimated, estimated: false };
}

/** Number fields usable as a custom measure, estimate-like names first. */
export function numberFields(fields) {
  const est = /story point|estimate|points|effort|size/i;
  return fields
    .filter((f) => f.schema?.type === 'number')
    .map((f) => ({ id: f.id, name: f.name }))
    .sort((a, b) => (est.test(b.name) - est.test(a.name)) || a.name.localeCompare(b.name));
}

/** Select options for statuses; duplicated names (team-managed projects) get the id appended. */
export function statusOptions(statuses) {
  const count = {};
  statuses.forEach((s) => { count[s.name] = (count[s.name] || 0) + 1; });
  return statuses
    .map((s) => ({ value: String(s.id), label: count[s.name] > 1 ? `${s.name} (${s.id})` : s.name, category: s.statusCategory?.key }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export const defaultDoneStatuses = (statuses) => statuses.filter((s) => s.statusCategory?.key === 'done').map((s) => String(s.id));

// ---------- status history ----------

/**
 * Status timeline of one issue: [{ day, status }] from creation, oldest first.
 * histories = changelog entries ({ created, items: [{ fieldId|field: 'status', from, to }] }), any order.
 */
export const UNKNOWN_STATUS = '';

/**
 * resolved: resolution date - used only for issues without any status change in their history (e.g. CSV imports):
 * such a resolved issue enters its current status on the resolution date; before that its status is unknown
 * (counted in Scope, in no status line). Without history and resolution the current status applies from creation.
 */
export function statusTimeline(created, currentStatus, histories = [], resolved = null) {
  const changes = [];
  for (const h of histories) {
    for (const it of h.items || []) {
      if ((it.fieldId || it.field) === 'status') changes.push({ at: typeof h.created === 'number' ? h.created : Date.parse(h.created), from: String(it.from), to: String(it.to) });
    }
  }
  changes.sort((a, b) => a.at - b.at);
  if (!changes.length) {
    const day = toDay(created);
    const done = toDay(resolved);
    return done && done > day
      ? [{ day, status: UNKNOWN_STATUS }, { day: done, status: String(currentStatus) }]
      : [{ day, status: String(currentStatus) }];
  }
  const first = changes.length ? changes[0].from : String(currentStatus);
  const out = [{ day: toDay(created), status: first }];
  for (const c of changes) {
    const day = toDay(c.at);
    if (out[out.length - 1].day === day) out[out.length - 1].status = c.to; // last change of the day wins
    else out.push({ day, status: c.to });
  }
  return out;
}

/** Status at the end of `day` (null before creation). */
export function statusAt(timeline, day) {
  let s = null;
  for (const t of timeline) {
    if (t.day > day) break;
    s = t.status;
  }
  return s;
}

// ---------- chart ----------

/** FRG-48: in scope on `day` - periods from the daily snapshots ([[from, to|null]], to exclusive), else from creation. */
export const inScope = (p, day) => (p.periods
  ? p.periods.some(([from, to]) => from <= day && (to === null || to === undefined || day < to))
  : p.created <= day);

/** FRG-48: measure value on `day` - value history from the snapshots (before the first record: the first value), else current. */
export function valueAt(p, day) {
  if (!p.values || !p.values.length) return p.value;
  let v = p.values[0][1];
  for (const [d, x] of p.values) { if (d > day) break; v = x; }
  return v;
}

export const stepFor = (span) => (span <= 62 ? 1 : span <= 371 ? 7 : 14);

export function axis(start, end, step) {
  const out = [];
  for (let d = start; d < end; d = addDays(d, step)) out.push(d);
  out.push(end);
  return out;
}

/**
 * points: [{ key, created, value, estimated, timeline, periods?, values? }]
 * opts: { doneStatuses, lines: [{ name, statuses }], start?, end?, target?, today }
 */
export function buildBurnup(points, opts) {
  const end = isDay(opts.end) ? opts.end : opts.today;
  const done = new Set((opts.doneStatuses || []).map(String));
  const extra = (opts.lines || []).map((l) => ({ name: l.name, set: new Set(l.statuses.map(String)) }));
  const inSet = (set, d) => round(points.reduce((s, p) => (inScope(p, d) && set.has(statusAt(p.timeline, d)) ? s + valueAt(p, d) : s), 0));
  return assemble(opts, {
    earliest: points.reduce((m, p) => (p.created && p.created < m ? p.created : m), end),
    names: extra.map((l) => l.name),
    scopeAt: (d) => round(points.reduce((s, p) => (inScope(p, d) ? s + valueAt(p, d) : s), 0)),
    lineAt: (i, d) => inSet(extra[i].set, d),
    doneAt: (d) => inSet(done, d),
    issues: points.filter((p) => inScope(p, end)).length,
    unestimated: points.filter((p) => inScope(p, end) && !p.estimated).length,
  });
}

/**
 * Axis, lines, ideal line, forecast and summary from line values on any day (FRG-48: shared by the live chart and the
 * chart from stored daily totals). f: { earliest, names, scopeAt(d), lineAt(i, d), doneAt(d), issues, unestimated }
 */
export function assemble(opts, f) {
  const today = opts.today;
  const end = isDay(opts.end) ? opts.end : today;
  let start = isDay(opts.start) ? opts.start : f.earliest;
  if (start >= end) start = addDays(end, -14);
  if (daysBetween(start, end) > MAX_DAYS) start = addDays(end, -MAX_DAYS);
  const target = isDay(opts.target) && opts.target > start ? opts.target : null;
  const { scopeAt, doneAt } = f;

  const span = daysBetween(start, end);
  const step = stepFor(span);
  const days = axis(start, end, step);
  const series = [];
  for (const d of days) {
    series.push({ date: d, line: 'Scope', value: scopeAt(d) });
    f.names.forEach((name, i) => series.push({ date: d, line: name, value: f.lineAt(i, d) }));
    series.push({ date: d, line: 'Done', value: doneAt(d) });
  }

  const scope = scopeAt(end);
  const doneNow = doneAt(end);
  const doneAtStart = doneAt(start);
  const window = Math.min(28, Math.max(span, 1));
  const velocity = Math.max(0, (doneNow - doneAt(addDays(end, -window))) / window);
  const remaining = round(Math.max(scope - doneNow, 0));
  const forecast = remaining === 0 ? end : velocity > 0 ? addDays(end, Math.ceil(remaining / velocity)) : null;

  // FRG-52: Monte Carlo range from the last 12 weeks of throughput (the axis reaches its 95% date)
  const mc = monteCarlo(weeklyThroughput(doneAt, start, end), remaining, end, target);
  const horizon = [target, forecast, mc?.p95].filter((d) => d && d > end).sort().pop();
  const limit = addDays(end, Math.max(span * 2, 56)); // how far ahead the axis may reach for target and forecast
  const future = horizon ? axis(end, horizon < limit ? horizon : limit, step).slice(1) : [];

  if (target) {
    const total = daysBetween(start, target);
    for (const d of [...days, ...future]) {
      if (d > target) break;
      series.push({ date: d, line: 'Ideal', value: round(doneAtStart + (scope - doneAtStart) * (daysBetween(start, d) / total)) });
    }
    if (target > end && !future.includes(target) && target <= limit) series.push({ date: target, line: 'Ideal', value: scope });
  }
  if (forecast && forecast > end && remaining > 0) {
    series.push({ date: end, line: 'Forecast', value: doneNow });
    for (const d of future) series.push({ date: d, line: 'Forecast', value: round(Math.min(scope, doneNow + velocity * daysBetween(end, d))) });
  }

  return {
    start, end, target, step, today,
    lines: ['Scope', ...f.names, 'Done', ...(target ? ['Ideal'] : []), ...(forecast && forecast > end && remaining > 0 ? ['Forecast'] : [])],
    series: series.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
    summary: {
      issues: f.issues,
      unestimated: f.unestimated,
      scope, done: doneNow, remaining,
      percent: scope ? Math.round((doneNow / scope) * 100) : 0,
      scopeChange: round(scope - scopeAt(start)),
      extra: f.names.map((name, i) => ({ name, value: f.lineAt(i, end) })),
      velocityPerWeek: round(velocity * 7),
      forecast,
      onTrack: target && forecast ? forecast <= target : null,
      monteCarlo: mc,
    },
  };
}

// ---------- scope ----------

export const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
export const keyList = (keys) => keys.map((k) => `"${k}"`).join(', ');

/** JQL for the next level of the hierarchy below `keys`. */
export const childrenJql = (keys, includeSubtasks) =>
  `parent in (${keyList(keys)})${includeSubtasks ? '' : ' AND issuetype not in subTaskIssueTypes()'}`;

// ---------- sharing (like Jira filters) ----------

export const EMPTY_SHARE = { everyone: false, users: [], groups: [], projects: [] };

export function normaliseShare(raw = {}) {
  const list = (v, f) => (Array.isArray(v) ? v.map(f).filter((x) => x && x.id) : []);
  return {
    everyone: raw.everyone === true,
    users: list(raw.users, (u) => (typeof u === 'string' ? { id: u } : { id: str(u?.id) })),
    groups: list(raw.groups, (g) => ({ id: str(g?.id), name: str(g?.name) })),
    projects: list(raw.projects, (p) => ({ id: str(p?.id), key: str(p?.key), name: str(p?.name) })),
  };
}

/** viewer: { accountId, groupIds: Set, projectIds: Set (projects the viewer can browse among the shared ones) } */
export function canView(burnup, viewer) {
  if (!burnup || !viewer?.accountId) return false;
  if (burnup.owner === viewer.accountId) return true;
  const s = burnup.share || EMPTY_SHARE;
  return s.everyone
    || s.users.some((u) => u.id === viewer.accountId)
    || s.groups.some((g) => viewer.groupIds?.has(g.id))
    || s.projects.some((p) => viewer.projectIds?.has(p.id));
}


export const canEdit = (burnup, accountId) => Boolean(burnup && accountId && burnup.owner === accountId);

export function shareSummary(share) {
  const s = share || EMPTY_SHARE;
  if (s.everyone) return 'Everyone';
  const parts = [];
  if (s.users.length) parts.push(`${s.users.length} user${s.users.length > 1 ? 's' : ''}`);
  if (s.groups.length) parts.push(s.groups.map((g) => g.name || g.id).join(', '));
  if (s.projects.length) parts.push(s.projects.map((p) => p.key || p.name || p.id).join(', '));
  return parts.join('; ') || 'Private';
}

// ---------- simple editor (FRG-60) ----------

const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

/** Advanced settings that differ from the defaults (JQL scope, filter, levels, Done, lines, custom field, period). */
export function advancedChanges(config, defaultDone = []) {
  const s = config.scope;
  const out = [];
  if (s.type === 'jql') out.push('JQL scope');
  if (s.filterJql) out.push('filter');
  if (!s.levels || !sameSet(s.levels, [0])) out.push('levels');
  if (defaultDone.length && !sameSet(config.doneStatuses.map(String), defaultDone.map(String))) out.push('Done statuses');
  if (config.lines.length) out.push('status lines');
  if (config.measure.type === 'field' || (config.measure.type !== 'count' && Number(config.unestimated) !== 0)) out.push('measure');
  if (config.start || config.end) out.push('period');
  if (config.cost?.fieldId || (config.cost && config.cost.hoursPerDay !== 8)) out.push('planned cost');
  return out;
}

export const scopeSummary = (scope) => {
  const counting = scope.levels ? `counting ${levelsLabel(scope.levels)}` : '';
  return scope.type === 'issue'
    ? `Below ${scope.issueKey}${counting ? `, ${counting}` : scope.includeSubtasks ? ' (with sub-tasks)' : ''}${scope.filterJql ? `, filter: ${scope.filterJql}` : ''}`
    : `${scope.jql}${counting ? ` (${counting})` : ''}`;
};
