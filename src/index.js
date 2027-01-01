import Resolver from '@forge/resolver';
import api, { assumeTrustedRoute, route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import { Queue } from '@forge/events';
import {
  EMPTY_SHARE, buildBurnup, canEdit, canEmbed, canView, childrenJql, chunk, defaultDoneStatuses, keyList, measureFieldIds, measureValue,
  normaliseConfig, normaliseShare, numberFields, scopeSummary, shareSummary, statusOptions, statusTimeline, toDay,
} from './lib/burnup';
import { updateLedger } from './lib/snapshots';
import { collect as collectWith, compute as computeWith, MAX_ISSUES } from './lib/jira-data';
import { deleteLedger, loadLedger, saveLedger } from './lib/ledger-store';
const loadLedgerKv = (id) => loadLedger(kvs, id);
const saveLedgerKv = (id, l) => saveLedger(kvs, id, l);
const deleteLedgerKv = (id) => deleteLedger(kvs, id);
const collect = (config, rq, budgetMs) => collectWith(config, rq, budgetMs);
const compute = (config, rq, ledger) => computeWith(config, rq, ledger);

const PREFIX = 'burnup:';
// FRG-48: daily snapshots - scheduled trigger puts one event per burnup on the queue, the consumer (timeout 900 s) snapshots it
const SNAPSHOT_BUDGET_MS = 600000;
const snapshotQueue = new Queue({ key: 'burnup-snapshots' });
const today = () => new Date().toISOString().slice(0, 10);

const resolver = new Resolver();

// Jira calls as the viewer: in the app a burnup only counts issues the viewer may see, also when it is shared.
// Embedded views (dashboard widget) use appJira instead: the owner allowed the chart there for anyone who sees it.
const requester = (asApp) => async (method, path, body) => {
  // plain string paths come from lib/jira-data.js, built only from validated values (issue key regex, constants)
  const res = await (asApp ? api.asApp() : api.asUser()).requestJira(typeof path === 'string' ? assumeTrustedRoute(path) : path, {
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
      await deleteLedgerKv(b.id);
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
    await deleteLedgerKv(b.id);
    return { ok: true };
  } catch (e) { return fail(e); }
});

// ---------- chart data ----------

/** Chart for a saved burnup (by id) or for an unsaved configuration (preview in the editor). */
resolver.define('computeBurnup', async ({ payload, context }) => {
  try {
    const saved = payload?.id ? await loadVisible(payload.id, context.accountId) : null;
    const { config, errors } = normaliseConfig(saved ? saved.config : payload?.config);
    if (errors.length) return { error: errors.join(' ') };
    return await compute(config, jira, saved ? await loadLedgerKv(saved.id) : null);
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
    return { ...(await compute(config, appJira, await loadLedgerKv(b.id))), name: b.name, embedded: true };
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
  await saveLedgerKv(id, updateLedger(await loadLedgerKv(id), day, points));
  console.log(`snapshot ${id}: ${points.length} issues on ${day}`);
}
