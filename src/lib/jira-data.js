// Chart data from Jira (moved from index.js for capacity tests, FRG-48). rq(method, path, body) -> JSON; paths are plain
// strings built only from validated values (issue keys checked by normaliseConfig, ids numeric) - index.js wraps them.
import { buildBurnup, chunk, childrenJql, keyList, levelOf, measureFieldIds, measureValue, statusTimeline, toDay } from './burnup.js';
import { applyHistory } from './history.js';
import { timeFields, timeTotals } from './time.js';

export const MAX_ISSUES = 5000;
export const MAX_DEPTH = 6;          // without a level choice (burnups saved before FRG-59)
export const MAX_LEVEL_DEPTH = 12;   // with a level choice: walked down to the lowest counted level
export const TIME_BUDGET_MS = 20000;
export const BROWSER_BUDGET_MS = 120000;   // browser: no function time limit

/** fetch-like request(path, init) (requestJira from @forge/bridge) -> rq(method, path, body) -> JSON, Jira's error message. */
export function jiraClient(request) {
  return async (method, path, body) => {
    const res = await request(path, { method, headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) throw new Error([...(data.errorMessages || []), ...Object.values(data.errors || {})].join('; ') || `Jira HTTP ${res.status}`);
    return data;
  };
}
const today = () => new Date().toISOString().slice(0, 10);

async function search(rq, jql, fields, budget) {
  const issues = [];
  let nextPageToken;
  do {
    const page = await rq('POST', `/rest/api/3/search/jql`, { jql, fields, maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}) });
    issues.push(...(page.issues || []));
    nextPageToken = page.nextPageToken;
    if (issues.length >= MAX_ISSUES || budget()) return { issues, truncated: Boolean(nextPageToken) };
  } while (nextPageToken);
  return { issues, truncated: false };
}

async function validate(rq, jql) {
  const p = await rq('POST', `/rest/api/3/jql/parse?validation=strict`, { queries: [jql] });
  const errors = p.queries?.[0]?.errors || [];
  if (errors.length) throw new Error(`JQL: ${errors.join('; ')}`);
}

/**
 * Issues in scope: everything below the top issue (level by level), or a JQL query; optional extra filter.
 * FRG-59 scope.levels (hierarchy levels to count): below a top issue the walk stops at the lowest counted level (its
 * children are not searched); only issues on the counted levels are returned (also for JQL). No levels = all, as before.
 */
async function scopeIssues(rq, scope, fields, budget) {
  const levels = scope.levels || null;
  const keep = (list) => (levels ? list.filter((i) => levels.includes(levelOf(i))) : list);
  if (scope.type === 'jql') {
    await validate(rq, scope.jql);
    const r = await search(rq, scope.jql, fields, budget);
    return { issues: keep(r.issues), truncated: r.truncated, all: r.issues, top: null };
  }
  const top = await rq('GET', `/rest/api/3/issue/${scope.issueKey}?fields=${['summary', 'issuetype', ...fields.filter((f) => /^(timespent|aggregatetimespent|customfield_\d+)$/.test(f))].join(',')}`).catch(() => null);
  if (!top) throw new Error(`Issue ${scope.issueKey} does not exist or you cannot see it.`);
  if (scope.filterJql) await validate(rq, scope.filterJql);
  const lowest = levels ? Math.min(...levels) : -1;
  if (levels && levelOf(top) <= lowest) throw new Error(`${scope.issueKey} is on a level that is not above the levels counted - choose a higher issue or lower levels.`);
  const maxDepth = levels ? MAX_LEVEL_DEPTH : MAX_DEPTH;
  const found = new Map();
  let level = [scope.issueKey];
  let truncated = false;
  for (let depth = 0; depth < maxDepth && level.length && !truncated; depth += 1) {
    const next = [];
    for (const part of chunk(level, 50)) {
      const r = await search(rq, childrenJql(part, scope.includeSubtasks), fields, budget);
      truncated = truncated || r.truncated;
      for (const i of r.issues) {
        if (found.has(i.key)) continue;
        found.set(i.key, i);
        if (!levels || levelOf(i) > lowest) next.push(i.key);   // nothing to count below the lowest counted level
      }
      if (found.size >= MAX_ISSUES || budget()) { truncated = true; break; }
    }
    level = next;
  }
  const all = [...found.values()];
  let issues = keep(all);
  if (scope.filterJql && issues.length) {
    const keep = new Set();
    for (const part of chunk(issues.map((i) => i.key), 100)) {
      const r = await search(rq, `key in (${keyList(part)}) AND (${scope.filterJql})`, ['key'], budget);
      r.issues.forEach((i) => keep.add(i.key));
    }
    issues = issues.filter((i) => keep.has(i.key));
  }
  return { issues, truncated, all, top };
}

async function statusHistories(rq, issues) {
  const byId = new Map();
  for (const part of chunk(issues.map((i) => i.id), 1000)) {
    let nextPageToken;
    do {
      const r = await rq('POST', `/rest/api/3/changelog/bulkfetch`, {
        issueIdsOrKeys: part, fieldIds: ['status'], maxResults: 10000, ...(nextPageToken ? { nextPageToken } : {}),
      });
      for (const l of r.issueChangeLogs || []) byId.set(String(l.issueId), [...(byId.get(String(l.issueId)) || []), ...(l.changeHistories || [])]);
      nextPageToken = r.nextPageToken;
    } while (nextPageToken);
  }
  return byId;
}

/** Issues in scope today as chart points (+ field list for the measure label). */
/**
 * Issues in scope as chart points (+ field list for the measure label).
 * withHistory = false (daily totals, FRG-48): no changelog - only today's status counts, so it is not loaded.
 */
export async function collect(config, rq, budgetMs = TIME_BUDGET_MS, withHistory = true) {
  const started = Date.now();
  const budget = () => Date.now() - started > budgetMs;
  const allFields = await rq('GET', `/rest/api/3/field`);
  const fieldIds = measureFieldIds(config.measure, allFields);
  if (config.measure.type === 'storyPoints' && !fieldIds.length) throw new Error('No story point field on this site - use a custom field.');
  const { issues, truncated, all, top } = await scopeIssues(rq, config.scope,
    ['created', 'status', 'resolutiondate', 'issuetype', ...fieldIds, ...timeFields(config.cost)], budget);
  // FRG-62: logged work / planned cost; sub-tasks searched = a JQL result with sub-tasks, or the hierarchy switch
  const withSubtasks = config.scope.type === 'jql' ? all.some((i) => i.fields?.issuetype?.subtask) : config.scope.includeSubtasks;
  const time = timeTotals({ top, all, withSubtasks, fieldId: config.cost?.fieldId, hoursPerDay: config.cost?.hoursPerDay });
  const histories = withHistory && issues.length ? await statusHistories(rq, issues) : new Map();
  const points = issues.map((i) => ({
    key: i.key,
    statusName: i.fields.status?.name || '',
    type: i.fields.issuetype?.name || '',
    created: toDay(i.fields.created),
    // without history: the current status from creation (only today is evaluated)
    timeline: withHistory
      ? statusTimeline(i.fields.created, i.fields.status?.id, histories.get(String(i.id)), i.fields.resolutiondate)
      : [{ day: toDay(i.fields.created), status: String(i.fields.status?.id) }],
    ...measureValue(i.fields, config.measure, fieldIds, config.unestimated),
  }));
  return { points, allFields, truncated, label: measureLabel(config, allFields), time };
}

export const measureLabel = (config, allFields) => (config.measure.type === 'count' ? 'Issue count'
  : config.measure.type === 'storyPoints' ? 'Story points'
    : allFields.find((f) => f.id === config.measure.fieldId)?.name || config.measure.fieldId);

/** Live chart (browser, as the viewer); hist (FRG-48) replaces days since the first snapshot with the stored daily totals. */
export async function compute(config, rq, hist = null, day = today(), budgetMs = TIME_BUDGET_MS) {
  const { points, truncated, label, time } = await collect(config, rq, budgetMs);
  const chart = applyHistory(buildBurnup(points, { ...config, today: day }), hist);
  return { ...chart, measureLabel: label, truncated, time, history: hist ? { since: hist.since, at: hist.at } : null,
    // for the Excel export (FRG-55) - the viewer's own issues, computed in the browser
    issues: points.map((p) => ({ key: p.key, type: p.type, value: p.value, estimated: p.estimated, status: p.statusName })) };
}

/**
 * Cheap check (one request, approximate count): issues updated in the last `minutes` - in the scope itself for a JQL scope,
 * else in the scope's projects (issues outside the hierarchy may count too: then the refresh just runs).
 */
export async function updatedCount(rq, scope, projects, minutes) {
  const since = `updated >= -${Math.max(1, Math.ceil(minutes))}m`;
  let jql;
  if (scope.type === 'jql') jql = `(${scope.jql.replace(/\s+order\s+by\s[\s\S]*$/i, '')}) AND ${since}`;
  else if (projects?.length) jql = `project in (${projects.map((p) => `"${p}"`).join(', ')}) AND ${since}`;
  else return 1;
  const r = await rq('POST', `/rest/api/3/search/approximate-count`, { jql });
  return Number(r?.count ?? 1);
}
