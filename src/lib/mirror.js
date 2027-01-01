// FRG-56: Confluence macro. Forge storage is separate per Atlassian app ("data stored in Jira is not accessible from
// Confluence"), so the Jira side keeps a copy of what a macro shows in Jira app properties (/rest/forge/1/app/properties,
// readable only by this app, asApp): name, owner, share settings, period, daily totals, latest baseline and notes -
// aggregates only, never issue keys or summaries. The Confluence side reads it with asApp().requestJira.
import { normaliseConfig } from './burnup.js';
import { historyKey } from './history.js';

export const PROPERTY_CHARS = 32768;          // Jira app property value limit
export const MIRROR_PREFIX = 'burnup-';
export const MIRROR_INDEX = 'burnup-index';
// FRG-61: { "CCD-18": ["id1", "id2"], ... } - issues tracked by a burnup and their burnups; the issue view panel's
// display condition (Jira expression) and its resolver read it - a panel view reads only that issue's burnups
export const TRACKED_ISSUES = 'burnup-issues';

/** Index entries -> tracked issue keys with their burnup ids (fits the property: roughly 1000 issues). */
export function trackedIssues(entries) {
  const map = {};
  for (const e of entries) if (e.top && /^[A-Z][A-Z0-9_]*-\d+$/.test(e.top)) (map[e.top] = map[e.top] || []).push(e.id);
  const keys = Object.keys(map);
  while (JSON.stringify(map).length > PROPERTY_CHARS && keys.length) delete map[keys.pop()];
  return map;
}
export const mirrorKey = (id) => `${MIRROR_PREFIX}${String(id).replace(/[^a-z0-9]/gi, '')}`;
const fits = (doc) => JSON.stringify(doc).length <= PROPERTY_CHARS;

/** Burnup + its stored totals -> the macro's copy (shrunk to fit: fewer notes, then the oldest points). */
export function mirrorDoc(b, hist) {
  const { config } = normaliseConfig(b.config);
  const valid = hist && hist.key === historyKey(config) ? hist : null;
  const baselines = b.baselines || [];
  const doc = {
    v: 1, id: b.id, name: b.name, owner: b.owner, share: b.share || null, updated: b.updated || null,
    config: { start: config.start, end: config.end, target: config.target },
    hist: valid, baseline: baselines[baselines.length - 1] || null, notes: (b.notes || []).slice(-20),
  };
  while (!fits(doc) && doc.notes.length) doc.notes = doc.notes.slice(Math.ceil(doc.notes.length / 2));
  while (!fits(doc) && doc.hist && doc.hist.pts.length > 2) doc.hist = { ...doc.hist, pts: doc.hist.pts.slice(Math.ceil(doc.hist.pts.length / 4)) };
  return fits(doc) ? doc : { ...doc, hist: null };
}

/** Index of all burnups for the macro's picker: id, name, owner, share (largest share lists dropped first if needed). */
export function mirrorIndex(entries) {
  let list = entries.map((e) => ({ id: e.id, name: e.name, owner: e.owner, share: e.share || null }));
  const doc = () => ({ v: 1, burnups: list });
  // too many: keep burnups shared with everyone / the smallest share lists (the picker says some are missing)
  let cut = false;
  if (!fits(doc())) {
    list = list.sort((a, b) => JSON.stringify(a).length - JSON.stringify(b).length);
    while (!fits(doc()) && list.length) { list = list.slice(0, Math.floor(list.length * 0.9)); cut = true; }
  }
  return { ...doc(), cut };
}

/** rq(method, path, body) as the app. */
export const putMirror = (rq, key, value) => rq('PUT', `/rest/forge/1/app/properties/${key}`, value);
export const deleteMirror = (rq, key) => rq('DELETE', `/rest/forge/1/app/properties/${key}`).catch(() => null);
/** Property value; Jira returns it as a JSON string (seen on TEST, FRG-61) - parsed here, objects pass through. */
export const propertyValue = (r) => {
  const v = r?.value;
  if (typeof v !== 'string') return v ?? null;
  try { return JSON.parse(v); } catch (e) { return null; }
};
export const getMirror = (rq, key) => rq('GET', `/rest/forge/1/app/properties/${key}`).then(propertyValue).catch(() => null);

/**
 * Viewer for the share check from Confluence (no Jira session there): groups and browse permission on the shared projects,
 * asked as the app. rq as the app; accountId from the resolver context (trusted).
 */
export async function viewerAsApp(rq, accountId, docs) {
  if (!accountId || !/^[\w:-]+$/.test(accountId)) return { accountId: null, groupIds: new Set(), projectIds: new Set() };
  const groups = await rq('GET', `/rest/api/3/user/groups?accountId=${encodeURIComponent(accountId)}`).catch(() => []);
  const groupIds = new Set((Array.isArray(groups) ? groups : []).map((g) => g.groupId));
  const projects = new Map();
  for (const d of docs) for (const p of d.share?.projects || []) if (/^[A-Z][A-Z0-9_]*$/.test(p.key || '')) projects.set(p.id, p.key);
  const projectIds = new Set();
  for (const [id, key] of projects) {
    const users = await rq('GET', `/rest/api/3/user/viewissue/search?projectKey=${key}&accountId=${encodeURIComponent(accountId)}&maxResults=1`).catch(() => []);
    if (Array.isArray(users) && users.some((u) => u.accountId === accountId)) projectIds.add(id);
  }
  return { accountId, groupIds, projectIds };
}
