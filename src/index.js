import Resolver from '@forge/resolver';
import api, { assumeTrustedRoute, route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import { Queue } from '@forge/events';
import {
  EMPTY_SHARE, buildBurnup, canEdit, canEmbed, canView, childrenJql, chunk, defaultDoneStatuses, keyList, measureFieldIds, measureValue,
  normaliseConfig, normaliseShare, numberFields, scopeSummary, shareSummary, statusOptions, statusTimeline, toDay,
} from './lib/burnup';
import { joinLedger, mergePoints, splitLedger, updateLedger } from './lib/snapshots';

const PREFIX = 'burnup:';
const MAX_ISSUES = 5000;
const MAX_DEPTH = 6;
const TIME_BUDGET_MS = 20000;
// FRG-48: daily snapshots - scheduled trigger puts one event per burnup on the queue, the consumer (timeout 900 s) snapshots it
const LEDGER = 'ledger:';
const SNAPSHOT_BUDGET_MS = 600000;
const snapshotQueue = new Queue({ key: 'burnup-snapshots' });
const today = () => new Date().toISOString().slice(0, 10);

const resolver = new Resolver();

// Jira calls as the viewer: in the app a burnup only counts issues the viewer may see, also when it is shared.
// Embedded views (dashboard widget) use appJira instead: the owner allowed the chart there for anyone who sees it.
const requester = (asApp) => async (method, path, body) => {
  const res = await (asApp ? api.asApp() : api.asUser()).requestJira(path, {
    method,
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const msg = [...(data.errorMessages || []), ...Object.values(data.errors || {})].join('; ');
    throw new Error(msg || `Jira HTTP ${res.status}`);
  }
  return data;
};
const jira = requester(false);
const appJira = requester(true);

const fail = (e) => ({ error: String(e?.message || e) });

// ---------- storage ----------

async function allBurnups() {
  const out = [];
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(PREFIX)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    out.push(...page.results.map((r) => r.value));
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

/** Who is looking: groups and, among the projects burnups are shared with, those the viewer can browse. */
async function viewerOf(accountId, burnups) {
  const me = await jira('GET', route`/rest/api/3/myself?expand=groups`);
  const groupIds = new Set((me.groups?.items || []).map((g) => g.groupId));
  const shared = [...new Set(burnups.flatMap((b) => (b.share?.projects || []).map((p) => p.id)))];
  const projectIds = new Set();
  for (const part of chunk(shared.filter((id) => /^\d+$/.test(id)), 50)) {
    // Only numeric ids reach the query string (validated above); project/search returns projects the viewer can browse.
    const r = await jira('GET', assumeTrustedRoute(`/rest/api/3/project/search?maxResults=50&${part.map((id) => `id=${id}`).join('&')}`));
    (r.values || []).forEach((p) => projectIds.add(String(p.id)));
  }
  return { accountId, groupIds, projectIds };
}

async function loadVisible(id, accountId) {
  const b = await kvs.get(`${PREFIX}${id}`);
  if (!b) throw new Error('This burnup no longer exists.');
  if (!canView(b, await viewerOf(accountId, [b]))) throw new Error('This burnup is not shared with you.');
  return b;
}

const view = (b, accountId) => ({
  id: b.id, name: b.name, owner: b.owner, updated: b.updated, config: b.config, share: b.share || EMPTY_SHARE,
  embed: canEmbed(b), scope: scopeSummary(b.config.scope), sharedWith: `${shareSummary(b.share)}${canEmbed(b) ? ' + dashboards' : ''}`,
  editable: canEdit(b, accountId),
});

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

// ---------- snapshot ledger (FRG-48): ledger:<id>:meta + ledger:<id>:<n> ----------

async function loadLedger(id) {
  const meta = await kvs.get(`${LEDGER}${id}:meta`);
  if (!meta) return null;
  const parts = await Promise.all(Array.from({ length: meta.parts }, (_, i) => kvs.get(`${LEDGER}${id}:${i}`)));
  return joinLedger(meta, parts.map((x) => x || {}));
}

async function saveLedger(id, ledger) {
  const old = await kvs.get(`${LEDGER}${id}:meta`);
  const { meta, parts } = splitLedger(ledger);
  for (const [i, part] of parts.entries()) await kvs.set(`${LEDGER}${id}:${i}`, part);
  await kvs.set(`${LEDGER}${id}:meta`, meta);   // meta last: readers never see a part count without its parts
  for (let i = parts.length; i < (old?.parts || 0); i += 1) await kvs.delete(`${LEDGER}${id}:${i}`);
}

async function deleteLedger(id) {
  const meta = await kvs.get(`${LEDGER}${id}:meta`);
  if (!meta) return;
  await kvs.delete(`${LEDGER}${id}:meta`);
  for (let i = 0; i < meta.parts; i += 1) await kvs.delete(`${LEDGER}${id}:${i}`);
}

/** History depends on what is counted and how: a changed scope or measure starts a new history. */
const historyKey = (c) => JSON.stringify([c.scope, c.measure, c.unestimated]);

// ---------- metadata for the editor ----------

resolver.define('getMeta', async () => {
  try {
    const [statuses, fields] = await Promise.all([jira('GET', route`/rest/api/3/status`), jira('GET', route`/rest/api/3/field`)]);
    const storyPoints = fields.filter((f) => ['Story point estimate', 'Story Points'].includes(f.name)).map((f) => f.name);
    return { statuses: statusOptions(statuses), defaultDone: defaultDoneStatuses(statuses), fields: numberFields(fields), storyPoints };
  } catch (e) { return fail(e); }
});

resolver.define('searchGroups', async ({ payload }) => {
  try {
    const r = await jira('GET', route`/rest/api/3/groups/picker?query=${payload?.query || ''}&maxResults=50`);
    return { groups: (r.groups || []).map((g) => ({ id: g.groupId, name: g.name })) };
  } catch (e) { return fail(e); }
});

resolver.define('searchProjects', async ({ payload }) => {
  try {
    const r = await jira('GET', route`/rest/api/3/project/search?query=${payload?.query || ''}&maxResults=50`);
    return { projects: (r.values || []).map((p) => ({ id: String(p.id), key: p.key, name: p.name })) };
  } catch (e) { return fail(e); }
});

// ---------- burnups ----------

resolver.define('listBurnups', async ({ context }) => {
  try {
    const all = await allBurnups();
    const viewer = await viewerOf(context.accountId, all);
    const visible = all.filter((b) => canView(b, viewer)).sort((a, b) => a.name.localeCompare(b.name));
    return {
      mine: visible.filter((b) => b.owner === context.accountId).map((b) => view(b, context.accountId)),
      shared: visible.filter((b) => b.owner !== context.accountId).map((b) => view(b, context.accountId)),
    };
  } catch (e) { return fail(e); }
});

resolver.define('getBurnup', async ({ payload, context }) => {
  try { return { burnup: view(await loadVisible(payload.id, context.accountId), context.accountId) }; } catch (e) { return fail(e); }
});

resolver.define('saveBurnup', async ({ payload, context }) => {
  try {
    const name = String(payload?.name || '').trim();
    const { config, errors } = normaliseConfig(payload?.config);
    if (!name) errors.unshift('Enter a name.');
    if (errors.length) return { errors };
    let b;
    let fresh = true;
    if (payload.id) {
      b = await kvs.get(`${PREFIX}${payload.id}`);
      if (!canEdit(b, context.accountId)) return { errors: ['Only the owner can change this burnup. Use Copy to make your own.'] };
      fresh = historyKey(b.config) !== historyKey(config);
    } else {
      b = { id: newId(), owner: context.accountId, share: EMPTY_SHARE, created: new Date().toISOString() };
    }
    b = { ...b, name, config, updated: new Date().toISOString() };
    await kvs.set(`${PREFIX}${b.id}`, b);
    if (fresh) {
      // new or changed scope/measure: new history, first snapshot right away (backfill), then daily
      await deleteLedger(b.id);
      await snapshotQueue.push({ body: { id: b.id } }).catch((e) => console.error(`snapshot ${b.id}: ${e.message}`));
    }
    return { burnup: view(b, context.accountId) };
  } catch (e) { return fail(e); }
});

resolver.define('shareBurnup', async ({ payload, context }) => {
  try {
    const b = await kvs.get(`${PREFIX}${payload.id}`);
    if (!canEdit(b, context.accountId)) return { error: 'Only the owner can share this burnup.' };
    const next = { ...b, share: normaliseShare(payload.share), embed: payload.embed === true, updated: new Date().toISOString() };
    await kvs.set(`${PREFIX}${b.id}`, next);
    return { burnup: view(next, context.accountId) };
  } catch (e) { return fail(e); }
});

resolver.define('copyBurnup', async ({ payload, context }) => {
  try {
    const src = await loadVisible(payload.id, context.accountId);
    const b = { id: newId(), owner: context.accountId, share: EMPTY_SHARE, name: `Copy of ${src.name}`, config: src.config,
      created: new Date().toISOString(), updated: new Date().toISOString() };
    await kvs.set(`${PREFIX}${b.id}`, b);
    await snapshotQueue.push({ body: { id: b.id } }).catch((e) => console.error(`snapshot ${b.id}: ${e.message}`));
    return { burnup: view(b, context.accountId) };
  } catch (e) { return fail(e); }
});

resolver.define('deleteBurnup', async ({ payload, context }) => {
  try {
    const b = await kvs.get(`${PREFIX}${payload.id}`);
    if (!canEdit(b, context.accountId)) return { error: 'Only the owner can delete this burnup.' };
    await kvs.delete(`${PREFIX}${b.id}`);
    await deleteLedger(b.id);
    return { ok: true };
  } catch (e) { return fail(e); }
});

// ---------- chart data ----------

async function search(rq, jql, fields, budget) {
  const issues = [];
  let nextPageToken;
  do {
    const page = await rq('POST', route`/rest/api/3/search/jql`, { jql, fields, maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}) });
    issues.push(...(page.issues || []));
    nextPageToken = page.nextPageToken;
    if (issues.length >= MAX_ISSUES || budget()) return { issues, truncated: Boolean(nextPageToken) };
  } while (nextPageToken);
  return { issues, truncated: false };
}

async function validate(rq, jql) {
  const p = await rq('POST', route`/rest/api/3/jql/parse?validation=strict`, { queries: [jql] });
  const errors = p.queries?.[0]?.errors || [];
  if (errors.length) throw new Error(`JQL: ${errors.join('; ')}`);
}

/** Issues in scope: everything below the top issue (level by level), or a JQL query; optional extra filter. */
async function scopeIssues(rq, scope, fields, budget) {
  if (scope.type === 'jql') {
    await validate(rq, scope.jql);
    return search(rq, scope.jql, fields, budget);
  }
  const top = await rq('GET', route`/rest/api/3/issue/${scope.issueKey}?fields=summary`).catch(() => null);
  if (!top) throw new Error(`Issue ${scope.issueKey} does not exist or you cannot see it.`);
  if (scope.filterJql) await validate(rq, scope.filterJql);
  const found = new Map();
  let level = [scope.issueKey];
  let truncated = false;
  for (let depth = 0; depth < MAX_DEPTH && level.length && !truncated; depth += 1) {
    const next = [];
    for (const part of chunk(level, 50)) {
      const r = await search(rq, childrenJql(part, scope.includeSubtasks), fields, budget);
      truncated = truncated || r.truncated;
      for (const i of r.issues) if (!found.has(i.key)) { found.set(i.key, i); next.push(i.key); }
      if (found.size >= MAX_ISSUES || budget()) { truncated = true; break; }
    }
    level = next;
  }
  let issues = [...found.values()];
  if (scope.filterJql && issues.length) {
    const keep = new Set();
    for (const part of chunk(issues.map((i) => i.key), 100)) {
      const r = await search(rq, `key in (${keyList(part)}) AND (${scope.filterJql})`, ['key'], budget);
      r.issues.forEach((i) => keep.add(i.key));
    }
    issues = issues.filter((i) => keep.has(i.key));
  }
  return { issues, truncated };
}

async function statusHistories(rq, issues) {
  const byId = new Map();
  for (const part of chunk(issues.map((i) => i.id), 1000)) {
    let nextPageToken;
    do {
      const r = await rq('POST', route`/rest/api/3/changelog/bulkfetch`, {
        issueIdsOrKeys: part, fieldIds: ['status'], maxResults: 10000, ...(nextPageToken ? { nextPageToken } : {}),
      });
      for (const l of r.issueChangeLogs || []) byId.set(String(l.issueId), [...(byId.get(String(l.issueId)) || []), ...(l.changeHistories || [])]);
      nextPageToken = r.nextPageToken;
    } while (nextPageToken);
  }
  return byId;
}

/** Issues in scope today as chart points (+ field list for the measure label). */
async function collect(config, rq = jira, budgetMs = TIME_BUDGET_MS) {
  const started = Date.now();
  const budget = () => Date.now() - started > budgetMs;
  const allFields = await rq('GET', route`/rest/api/3/field`);
  const fieldIds = measureFieldIds(config.measure, allFields);
  if (config.measure.type === 'storyPoints' && !fieldIds.length) throw new Error('No story point field on this site - use a custom field.');
  const { issues, truncated } = await scopeIssues(rq, config.scope, ['created', 'status', 'resolutiondate', ...fieldIds], budget);
  const histories = issues.length ? await statusHistories(rq, issues) : new Map();
  const points = issues.map((i) => ({
    key: i.key,
    created: toDay(i.fields.created),
    timeline: statusTimeline(i.fields.created, i.fields.status?.id, histories.get(String(i.id)), i.fields.resolutiondate),
    ...measureValue(i.fields, config.measure, fieldIds, config.unestimated),
  }));
  return { points, allFields, truncated };
}

/** Chart; ledger (FRG-48) adds issues that left the scope, join days and value history to the past. */
async function compute(config, rq = jira, ledger = null) {
  const { points, allFields, truncated } = await collect(config, rq);
  const chart = buildBurnup(mergePoints(points, ledger, today()), { ...config, today: today() });
  const label = config.measure.type === 'count' ? 'Issue count'
    : config.measure.type === 'storyPoints' ? 'Story points'
      : allFields.find((f) => f.id === config.measure.fieldId)?.name || config.measure.fieldId;
  return { ...chart, measureLabel: label, truncated, history: ledger ? { since: ledger.started, updated: ledger.updated } : null };
}

/** Chart for a saved burnup (by id) or for an unsaved configuration (preview in the editor). */
resolver.define('computeBurnup', async ({ payload, context }) => {
  try {
    const saved = payload?.id ? await loadVisible(payload.id, context.accountId) : null;
    const { config, errors } = normaliseConfig(saved ? saved.config : payload?.config);
    if (errors.length) return { error: errors.join(' ') };
    return await compute(config, jira, saved ? await loadLedger(saved.id) : null);
  } catch (e) { return fail(e); }
});

/**
 * Chart for an embedded view (dashboard widget): any viewer, computed with the app's access, only if the owner allowed
 * embedding. Returns the aggregated chart only - no issue keys or summaries.
 */
resolver.define('computeEmbedded', async ({ payload }) => {
  try {
    const b = await kvs.get(`${PREFIX}${payload?.id}`);
    if (!b) return { error: 'This burnup no longer exists.' };
    if (!canEmbed(b)) return { error: 'The owner of this burnup does not allow it on dashboards.' };
    const { config, errors } = normaliseConfig(b.config);
    if (errors.length) return { error: errors.join(' ') };
    return { ...(await compute(config, appJira, await loadLedger(b.id))), name: b.name, embedded: true };
  } catch (e) { return fail(e); }
});

export const handler = resolver.getDefinitions();

// ---------- daily snapshots (FRG-48) ----------

/** Scheduled trigger (daily): one queue event per saved burnup. */
export async function snapshotAll() {
  const ids = (await allBurnups()).map((b) => b.id);
  for (const part of chunk(ids, 50)) await snapshotQueue.push(part.map((id) => ({ body: { id } })));
  console.log(`burnup snapshots queued: ${ids.length}`);
}

/**
 * Queue consumer: today's issues of one burnup (app access - same as the dashboard widget, stored as keys, values and
 * statuses only) -> ledger. A truncated result is not stored: missing issues would look as if they left the scope.
 */
export async function snapshotOne(event) {
  const id = event?.body?.id;
  const b = id && await kvs.get(`${PREFIX}${id}`);
  if (!b) return;
  const { config, errors } = normaliseConfig(b.config);
  if (errors.length) { console.warn(`snapshot ${id}: invalid config`); return; }
  const { points, truncated } = await collect(config, appJira, SNAPSHOT_BUDGET_MS);
  if (truncated) { console.warn(`snapshot ${id}: more than ${MAX_ISSUES} issues or too slow - skipped`); return; }
  const day = today();
  await saveLedger(id, updateLedger(await loadLedger(id), day, points));
  console.log(`snapshot ${id}: ${points.length} issues on ${day}`);
}
