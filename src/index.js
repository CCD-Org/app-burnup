import Resolver from '@forge/resolver';
import api, { assumeTrustedRoute, route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import { Queue } from '@forge/events';
import {
  EMPTY_SHARE, canEdit, canView, chunk, defaultDoneStatuses, hierarchyLevels, normaliseConfig, normaliseShare, numberFields, scopeSummary, shareSummary,
  statusOptions,
} from './lib/burnup';
import { CHANGE_MONTHS, HOUR_MS, changeRows, historyKey, monthsBack } from './lib/history';
import { snapshotJob } from './lib/job';
import { MAX_BASELINES, MAX_NOTES, addItem, normaliseBaseline, normaliseNote, removeItem } from './lib/plan';
import { PREFIX, deleteHistory, indexCurrent, indexEntry, loadIndex, saveIndex, updateIndex } from './lib/store';
import { MIRROR_INDEX, TRACKED_ISSUES, deleteMirror, getMirror, mirrorDoc, mirrorIndex, mirrorKey, putMirror, trackedIssues, viewerAsApp } from './lib/mirror';

// FRG-48 (v2, sized with scripts/capacity.mjs for the Forge free tier): charts are computed in the browser (requestJira as
// the viewer - no function compute); the server stores burnups and daily totals. Scheduled trigger (daily) and the widget
// (totals older than an hour) put events on the queue; the consumer (timeout 900 s) takes the snapshot (lib/job.js).
const snapshotQueue = new Queue({ key: 'burnup-snapshots' });
const queueSnapshot = (id, quick = false) => snapshotQueue.push({ body: { id, quick } }).catch((e) => console.error(`snapshot ${id}: ${e.message}`));

const resolver = new Resolver();

// ---------- licensing (FRG-57) ----------
// Paid on the Marketplace: context.license.active === false -> refuse; no license object (development, free) -> allowed.
// The state is kept in storage (key 'license', only while inactive) so the daily job can skip the site too.
export const LICENSE_ERROR = 'The Burnup app license for this site is not active. A Jira admin can renew it in Manage apps.';
const licensed = (context) => !context?.license || context.license.active !== false;
const define = (name, fn) => resolver.define(name, async (req) => {
  if (!licensed(req.context)) {
    await kvs.set('license', { active: false, at: new Date().toISOString() }).catch(() => {});
    return { error: LICENSE_ERROR, license: false };
  }
  return fn(req);
});

// Jira calls as the viewer: in the app a burnup only counts issues the viewer may see, also when it is shared.
// The daily job uses appJira (stored totals); the dashboard widget shows those totals to people the burnup is shared with.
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
  scope: b.config ? scopeSummary(b.config.scope) : b.scope,   // list entries come from the index (no config)
  sharedWith: shareSummary(b.share),
  editable: canEdit(b, accountId),
  baselines: b.baselines || [],
  notes: b.notes || [],
});

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** All burnups from the index (built from storage once, when it does not exist yet). */
async function burnupList() {
  const list = await loadIndex(kvs);
  if (indexCurrent(list)) return list;
  const entries = (await allBurnups()).map(indexEntry);
  await saveIndex(kvs, entries);
  return entries;
}
const indexPut = (b) => updateIndex(kvs, b, allBurnups);
const indexDrop = (b) => updateIndex(kvs, b, allBurnups, true);

// ---------- copy for the Confluence macro (FRG-56, lib/mirror.js) ----------
// Never fails the caller: a missing copy only means the macro shows the previous state until the next change / snapshot.
async function mirror(id) {
  try {
    const b = await kvs.get(`${PREFIX}${id}`);
    if (!b) { await deleteMirror(appJira, mirrorKey(id)); return; }
    await putMirror(appJira, mirrorKey(id), mirrorDoc(b, await kvs.get(`hist:${id}`)));
  } catch (e) { console.error(`mirror ${id}: ${e.message}`); }
}
/**
 * The Jira side of the installation holds the burnups. Storage is separate per Atlassian app, so a trigger running for
 * Confluence sees none - it must never overwrite the copies in Jira app properties with an empty list.
 */
async function jiraSide() {
  if (await kvs.get('side:jira')) return true;
  const list = await loadIndex(kvs);
  const found = (list && list.length > 0) || (await kvs.query().where('key', WhereConditions.beginsWith(PREFIX)).limit(1).getMany()).results.length > 0;
  if (found) await kvs.set('side:jira', true);
  return found;
}

async function mirrorList() {
  try {
    if (!(await jiraSide())) return;
    const list = await burnupList();
    await putMirror(appJira, MIRROR_INDEX, mirrorIndex(list));
    await putMirror(appJira, TRACKED_ISSUES, trackedIssues(list));   // FRG-61: which issues show the issue view panel
  } catch (e) { console.error(`mirror index: ${e.message}`); }
}
const mirrorAll = (id, withIndex = true) => Promise.all([mirror(id), withIndex ? mirrorList() : null]);

// ---------- metadata for the editor ----------

define('getMeta', async () => {
  try {
    const [statuses, fields, types] = await Promise.all([jira('GET', route`/rest/api/3/status`), jira('GET', route`/rest/api/3/field`),
      jira('GET', route`/rest/api/3/issuetype`)]);
    const storyPoints = fields.filter((f) => ['Story point estimate', 'Story Points'].includes(f.name)).map((f) => f.name);
    return { statuses: statusOptions(statuses), defaultDone: defaultDoneStatuses(statuses), fields: numberFields(fields), storyPoints,
      levels: hierarchyLevels(types) };
  } catch (e) { return fail(e); }
});

define('searchGroups', async ({ payload }) => {
  try {
    const r = await jira('GET', route`/rest/api/3/groups/picker?query=${payload?.query || ''}&maxResults=50`);
    return { groups: (r.groups || []).map((g) => ({ id: g.groupId, name: g.name })) };
  } catch (e) { return fail(e); }
});

define('searchProjects', async ({ payload }) => {
  try {
    const r = await jira('GET', route`/rest/api/3/project/search?query=${payload?.query || ''}&maxResults=50`);
    return { projects: (r.values || []).map((p) => ({ id: String(p.id), key: p.key, name: p.name })) };
  } catch (e) { return fail(e); }
});

// ---------- burnups ----------

define('listBurnups', async ({ context }) => {
  try {
    if (!(await kvs.get('side:jira'))) await kvs.set('side:jira', true);   // Apps > Burnups exists only in Jira
    // licensed again after a lapse: the daily job may run again (one tiny read per page open)
    if (context?.license && (await kvs.get('license'))) await kvs.delete('license');
    const all = await burnupList();
    const viewer = await viewerOf(context.accountId, all);
    const visible = all.filter((b) => canView(b, viewer)).sort((a, b) => a.name.localeCompare(b.name));
    return {
      mine: visible.filter((b) => b.owner === context.accountId).map((b) => view(b, context.accountId)),
      shared: visible.filter((b) => b.owner !== context.accountId).map((b) => view(b, context.accountId)),
    };
  } catch (e) { return fail(e); }
});

/** Burnup + its daily totals; the browser computes the live chart (lib/jira-data.js compute) and merges the totals. */
define('getBurnup', async ({ payload, context }) => {
  try {
    const b = await loadVisible(payload.id, context.accountId);
    const hist = await kvs.get(`hist:${b.id}`);
    return { burnup: view(b, context.accountId), hist: hist && hist.key === historyKey(b.config) ? hist : null };
  } catch (e) { return fail(e); }
});

define('saveBurnup', async ({ payload, context }) => {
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
    await indexPut(b);
    await mirrorAll(b.id);
    if (fresh) {
      // new or changed scope/measure/lines: new history, first snapshot right away (backfill), then daily
      await deleteHistory(kvs, b.id);
      await queueSnapshot(b.id);
    }
    return { burnup: view(b, context.accountId) };
  } catch (e) { return fail(e); }
});

define('shareBurnup', async ({ payload, context }) => {
  try {
    const b = await kvs.get(`${PREFIX}${payload.id}`);
    if (!canEdit(b, context.accountId)) return { error: 'Only the owner can share this burnup.' };
    const { embed, ...rest } = b;   // FRG-58: the former "Allow on dashboards" flag - sharing alone decides now
    const next = { ...rest, share: normaliseShare(payload.share), updated: new Date().toISOString() };
    await kvs.set(`${PREFIX}${b.id}`, next);
    await indexPut(next);
    await mirrorAll(b.id);
    return { burnup: view(next, context.accountId) };
  } catch (e) { return fail(e); }
});

define('copyBurnup', async ({ payload, context }) => {
  try {
    const src = await loadVisible(payload.id, context.accountId);
    const b = { id: newId(), owner: context.accountId, share: EMPTY_SHARE, name: `Copy of ${src.name}`, config: src.config,
      created: new Date().toISOString(), updated: new Date().toISOString() };
    await kvs.set(`${PREFIX}${b.id}`, b);
    await indexPut(b);
    await mirrorAll(b.id);
    await queueSnapshot(b.id);
    return { burnup: view(b, context.accountId) };
  } catch (e) { return fail(e); }
});

define('deleteBurnup', async ({ payload, context }) => {
  try {
    const b = await kvs.get(`${PREFIX}${payload.id}`);
    if (!canEdit(b, context.accountId)) return { error: 'Only the owner can delete this burnup.' };
    await kvs.delete(`${PREFIX}${b.id}`);
    await indexDrop(b);
    await deleteHistory(kvs, b.id, true);
    await mirrorAll(b.id);
    return { ok: true };
  } catch (e) { return fail(e); }
});

// ---------- baselines (FRG-50) ----------

/** Owner freezes the plan: values come from the chart the owner sees (computed in the browser). */
define('addBaseline', async ({ payload, context }) => {
  try {
    const b = await kvs.get(`${PREFIX}${payload.id}`);
    if (!canEdit(b, context.accountId)) return { error: 'Only the owner can set a baseline.' };
    const baseline = normaliseBaseline(payload.baseline, new Date().toISOString().slice(0, 10));
    const next = { ...b, baselines: addItem(b.baselines, baseline, MAX_BASELINES) };
    await kvs.set(`${PREFIX}${b.id}`, next);
    await mirror(b.id);
    return { baselines: next.baselines, added: baseline.id };
  } catch (e) { return fail(e); }
});

define('deleteBaseline', async ({ payload, context }) => {
  try {
    const b = await kvs.get(`${PREFIX}${payload.id}`);
    if (!canEdit(b, context.accountId)) return { error: 'Only the owner can delete a baseline.' };
    const next = { ...b, baselines: removeItem(b.baselines, payload.baselineId) };
    await kvs.set(`${PREFIX}${b.id}`, next);
    await mirror(b.id);
    return { baselines: next.baselines };
  } catch (e) { return fail(e); }
});

// ---------- notes (FRG-51) ----------

define('addNote', async ({ payload, context }) => {
  try {
    const b = await kvs.get(`${PREFIX}${payload.id}`);
    if (!canEdit(b, context.accountId)) return { error: 'Only the owner can add notes.' };
    const note = normaliseNote(payload.note, new Date().toISOString().slice(0, 10));
    if (!note) return { error: 'Write the note.' };
    const next = { ...b, notes: addItem(b.notes, note, MAX_NOTES) };
    await kvs.set(`${PREFIX}${b.id}`, next);
    await mirror(b.id);
    return { notes: next.notes };
  } catch (e) { return fail(e); }
});

define('deleteNote', async ({ payload, context }) => {
  try {
    const b = await kvs.get(`${PREFIX}${payload.id}`);
    if (!canEdit(b, context.accountId)) return { error: 'Only the owner can delete notes.' };
    const next = { ...b, notes: removeItem(b.notes, payload.noteId) };
    await kvs.set(`${PREFIX}${b.id}`, next);
    await mirror(b.id);
    return { notes: next.notes };
  } catch (e) { return fail(e); }
});

// ---------- scope change log (FRG-49) ----------

/**
 * Day-by-day scope changes of a saved burnup (recorded by the daily job): issue keys only - the browser loads summaries
 * as the viewer, so keys of issues the viewer cannot see are not shown with any detail.
 */
define('getChanges', async ({ payload, context }) => {
  try {
    const b = await loadVisible(payload.id, context.accountId);
    const n = Math.min(Math.max(Number(payload.months) || 3, 1), CHANGE_MONTHS);
    const months = monthsBack(new Date().toISOString().slice(0, 10), n);
    const records = await Promise.all(months.map((m) => kvs.get(`changes:${b.id}:${m}`)));
    const hist = await kvs.get(`hist:${b.id}`);
    return { ...changeRows(records), months: n, since: hist && hist.key === historyKey(b.config) ? hist.since : null };
  } catch (e) { return fail(e); }
});

// ---------- dashboard widget ----------

/**
 * Widget: the stored daily totals (aggregates, no issue keys) - only for people the burnup is shared with (FRG-58: the
 * share settings are the one guardrail, in the app and on every dashboard). Totals older than an hour queue a quick
 * refresh, so a viewed widget is at most about an hour behind.
 */
define('getEmbedded', async ({ payload, context }) => {
  try {
    const b = await loadVisible(payload?.id, context.accountId);
    const { config, errors } = normaliseConfig(b.config);
    if (errors.length) return { error: errors.join(' ') };
    const hist = await kvs.get(`hist:${b.id}`);
    const valid = hist && hist.key === historyKey(config);
    if (!valid || Date.now() - Date.parse(hist.at) > HOUR_MS) await queueSnapshot(b.id, Boolean(valid));
    const baselines = b.baselines || [];
    return { name: b.name, config: { start: config.start, end: config.end, target: config.target }, hist: valid ? hist : null,
      baseline: baselines[baselines.length - 1] || null, notes: b.notes || [] };
  } catch (e) { return fail(e); }
});

// ---------- issue view panel (FRG-61) ----------

/** Burnups tracking this issue (top issue of the scope): those shared with the viewer, and how many are not. */
define('burnupsForIssue', async ({ context }) => {
  try {
    const key = context?.extension?.issue?.key;
    if (!key) { console.log(`issue panel: no issue key in context (${Object.keys(context?.extension || {}).join(',')})`); return { burnups: [], hidden: 0 }; }
    // ids from the tracked-issues property (one Jira call), then only those burnups from storage; property missing or
    // without this issue (e.g. written before the burnup was saved) -> the index
    const tracked = await getMirror(appJira, TRACKED_ISSUES);
    let ids = tracked?.[key] || [];
    if (!ids.length) {
      ids = (await burnupList()).filter((b) => b.top === key).map((b) => b.id);
      console.log(`issue panel ${key}: property ${tracked ? `has ${Object.keys(tracked).length} issues, not this one` : 'not readable'}; index: ${ids.length} burnups`);
    }
    const tracking = (await Promise.all(ids.slice(0, 20).map((id) => kvs.get(`${PREFIX}${id}`))))
      .filter((b) => b && b.config?.scope?.type === 'issue' && b.config.scope.issueKey === key);
    const viewer = await viewerOf(context.accountId, tracking);
    const visible = tracking.filter((b) => canView(b, viewer)).sort((a, b) => a.name.localeCompare(b.name));
    return { burnups: visible.map((b) => ({ id: b.id, name: b.name })), hidden: tracking.length - visible.length };
  } catch (e) { return fail(e); }
});

// ---------- Confluence macro (FRG-56) ----------
// Runs in the Confluence installation: no Jira storage there - the burnups come from the copy in Jira app properties,
// checked against the share settings as the app (groups, browse permission on shared projects) for the viewer.

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

define('listForMacro', async ({ context }) => {
  try {
    const idx = await getMirror(appJira, MIRROR_INDEX);
    if (!idx) return { burnups: [], cut: false };
    const viewer = await viewerAsApp(appJira, context.accountId, idx.burnups);
    const visible = idx.burnups.filter((b) => canView(b, viewer)).sort((a, b) => a.name.localeCompare(b.name));
    return { burnups: visible.map((b) => ({ id: b.id, name: b.name, mine: b.owner === context.accountId })), cut: Boolean(idx.cut) };
  } catch (e) { return fail(e); }
});

define('getForMacro', async ({ payload, context }) => {
  try {
    const doc = await getMirror(appJira, mirrorKey(payload?.id || ''));
    if (!doc) return { error: 'This burnup no longer exists, or it has not reached Confluence yet - open it in Jira (Apps > Burnups) and save it.' };
    if (!canView(doc, await viewerAsApp(appJira, context.accountId, [doc]))) return { error: 'This burnup is not shared with you.' };
    const asOf = DAY_RE.test(payload?.asOf || '') ? payload.asOf : '';
    return { name: doc.name, config: { ...doc.config, ...(asOf ? { end: asOf } : {}) }, hist: doc.hist, baseline: doc.baseline, notes: doc.notes || [] };
  } catch (e) { return fail(e); }
});

export const handler = resolver.getDefinitions();

// ---------- snapshots (FRG-48) ----------

/** Scheduled trigger (daily): one queue event per saved burnup (full run). */
export async function snapshotAll() {
  if ((await kvs.get('license'))?.active === false) { console.log('burnup snapshots skipped: license not active'); return; }
  if (!(await jiraSide())) { console.log('burnup snapshots skipped: no burnups in this Atlassian app (Confluence side)'); return; }
  const ids = (await burnupList()).map((b) => b.id);
  for (const part of chunk(ids, 50)) await snapshotQueue.push(part.map((id) => ({ body: { id, quick: false } })));
  console.log(`burnup snapshots queued: ${ids.length}`);
  await mirrorList();   // FRG-56: the macro's picker, once a day
}

/** Install / upgrade (FRG-61): write the copies for Confluence and the issue panel right away, not at the next daily run. */
export async function lifecycle(event) {
  console.log(`lifecycle ${event?.eventType || ''}`);
  await mirrorList();
}

/** Queue consumer: one burnup, with the app's access (totals, keys and values only - no summaries). */
export async function snapshotOne(event) {
  const id = event?.body?.id;
  if (!id) return;
  const r = await snapshotJob({ kv: kvs, rq: appJira, id: String(id), quick: event.body.quick === true });
  console.log(`snapshot ${id}: ${r.status}${r.issues !== undefined ? ` (${r.issues} issues)` : ''}`);
  if (['created', 'updated', 'unchanged'].includes(r.status)) await mirror(String(id));   // FRG-56: fresh totals for Confluence
}
