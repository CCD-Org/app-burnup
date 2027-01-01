// KVS layout (FRG-48 v2). kv = { get, set, delete } (Forge kvs or a counting fake in scripts/capacity.mjs).
//   burnup:<id>          burnup (name, owner, config, share)
//   index:meta, index:<n> list of all burnups for Apps > Burnups (one or a few reads instead of one per burnup)
//   hist:<id>            daily totals (lib/history.js) - read by every chart view, kept small
//   members:<id>         scope membership "KEY=value,..." - written only when it changes
//   changes:<id>:<YYYY-MM> day-by-day scope changes (FRG-49) - written only on days with changes
import { scopeSummary } from './burnup.js';
import { CHANGE_MONTHS, monthsBack } from './history.js';

export const PREFIX = 'burnup:';
export const INDEX_PART_CHARS = 180000;   // KVS value limit 240 KiB

export async function loadIndex(kv) {
  const meta = await kv.get('index:meta');
  if (!meta) return null;
  const parts = await Promise.all(Array.from({ length: meta.parts }, (_, i) => kv.get(`index:${i}`)));
  return parts.flatMap((p) => p || []);
}

export async function saveIndex(kv, entries) {
  const old = await kv.get('index:meta');
  const parts = [];
  let cur = [];
  let size = 2;
  for (const e of entries) {
    const n = JSON.stringify(e).length + 1;
    if (size + n > INDEX_PART_CHARS && cur.length) { parts.push(cur); cur = []; size = 2; }
    cur.push(e);
    size += n;
  }
  parts.push(cur);
  for (const [i, p] of parts.entries()) await kv.set(`index:${i}`, p);
  await kv.set('index:meta', { parts: parts.length });
  for (let i = parts.length; i < (old?.parts || 0); i += 1) await kv.delete(`index:${i}`);
}

/** Index entry = what the list and sharing checks need (the full burnup is read when it is opened). */
// top (FRG-61): the issue a burnup tracks ("everything below CCD-18"), null for JQL scopes - for the issue view panel
export const indexEntry = (b) => ({ id: b.id, name: b.name, owner: b.owner, scope: scopeSummary(b.config.scope), share: b.share, updated: b.updated,
  top: b.config.scope.type === 'issue' ? b.config.scope.issueKey : null });
/** Index written before FRG-61 (no top): rebuilt once from the burnups. */
export const indexCurrent = (list) => Array.isArray(list) && list.every((e) => 'top' in e);

/** Put (or with remove: drop) one burnup in the index. rebuild() -> all burnups, used when the index does not exist yet. */
export async function updateIndex(kv, b, rebuild, remove = false) {
  const list = (await loadIndex(kv)) || (await rebuild());
  const rest = list.filter((e) => e.id !== b.id).map((e) => (e.config ? indexEntry(e) : e));
  await saveIndex(kv, remove ? rest : [...rest, indexEntry(b)]);
}

/** Totals and membership (new history); withChanges: also the change log (burnup deleted). */
export async function deleteHistory(kv, id, withChanges = false, today = new Date().toISOString().slice(0, 10)) {
  await kv.delete(`hist:${id}`);
  await kv.delete(`members:${id}`);
  if (withChanges) for (const m of monthsBack(today, CHANGE_MONTHS + 1)) await kv.delete(`changes:${id}:${m}`);
}
