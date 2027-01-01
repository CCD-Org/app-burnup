// FRG-48: daily snapshots of a saved burnup - pure logic (no Forge imports, tested with node --test).
// Instead of a full copy per day, a ledger keeps per issue what changes over time:
//   c: created day, p: periods in scope [[from, to|null]] (to = first day NOT in scope), v: measure values [[day, value]],
//   t: status timeline [[day, statusId]] (latest, so issues that left the scope keep their history).
// Past days are then evaluated from the ledger: issues that left the scope stay in the past Scope, re-estimates keep
// their old value before the change, and issues added later count from the day they joined (not their creation day).
// Before the first snapshot nothing is known about scope membership: issues count from creation (as before FRG-48).
import { addDays } from './burnup.js';

export const RETENTION_DAYS = 730;   // same window as the chart (MAX_DAYS)
export const PART_CHARS = 180000;    // Forge KVS value limit is 240 KiB - ledger split into parts below it

const compactTimeline = (timeline) => (timeline || []).map((x) => [x.day, String(x.status)]);
const expandTimeline = (t) => (t || []).map(([day, status]) => ({ day, status }));

/**
 * Ledger after today's snapshot. points: [{ key, created, value, timeline: [{ day, status }] }] = issues in scope today.
 * Same day twice = same result (values and periods of the day are replaced, not added).
 */
export function updateLedger(ledger, today, points) {
  const first = !ledger;
  const prev = ledger || { started: today, updated: null, issues: {} };
  const issues = {};
  for (const [k, e] of Object.entries(prev.issues)) issues[k] = { ...e, p: e.p.map((x) => [...x]), v: e.v.map((x) => [...x]) };
  const seen = new Set();
  for (const pt of points) {
    seen.add(pt.key);
    let e = issues[pt.key];
    if (!e) {
      // first snapshot: backfill from creation; later: created since the last snapshot = born in scope, else joined today
      const from = first || (prev.updated && pt.created > prev.updated) ? pt.created : today;
      e = { c: pt.created, p: [[from < today ? from : today, null]], v: [[today, pt.value]], t: [] };
      issues[pt.key] = e;
    } else {
      const last = e.p[e.p.length - 1];
      if (last[1] !== null) {
        if (last[1] === today) last[1] = null;   // left and came back the same day
        else e.p.push([today, null]);
      }
      const lv = e.v[e.v.length - 1];
      if (lv[1] !== pt.value) {
        if (lv[0] === today) lv[1] = pt.value; else e.v.push([today, pt.value]);
        // same day back to the value before: drop the duplicate
        if (e.v.length > 1 && e.v[e.v.length - 1][1] === e.v[e.v.length - 2][1]) e.v.pop();
      }
    }
    e.c = pt.created;
    e.t = compactTimeline(pt.timeline);
  }
  for (const [k, e] of Object.entries(issues)) {
    if (seen.has(k)) continue;
    const last = e.p[e.p.length - 1];
    if (last[1] === null) {
      if (last[0] === today) e.p.pop();   // joined and left the same day - never counted
      else last[1] = today;
    }
    if (!e.p.length) delete issues[k];
  }
  return prune({ started: prev.started, updated: today, issues }, today);
}

/** Drops issues out of scope for longer than the retention window and value history before it (keeps the last value before). */
export function prune(ledger, today) {
  const cutoff = addDays(today, -RETENTION_DAYS);
  const issues = {};
  for (const [k, e] of Object.entries(ledger.issues)) {
    const last = e.p[e.p.length - 1];
    if (last && last[1] !== null && last[1] < cutoff) continue;
    const i = e.v.findIndex((x) => x[0] > cutoff);
    const v = i <= 0 ? (i === 0 ? e.v : e.v.slice(-1)) : e.v.slice(i - 1);
    issues[k] = { ...e, v };
  }
  return { ...ledger, issues };
}

/**
 * Chart points from today's live issues and the ledger: live issues get their periods and value history; issues that left
 * the scope come from the ledger. Without a ledger the live points are returned unchanged.
 */
export function mergePoints(live, ledger, today) {
  if (!ledger) return live;
  const out = [];
  const seen = new Set();
  for (const p of live) {
    seen.add(p.key);
    const e = ledger.issues[p.key];
    if (!e) { out.push({ ...p, periods: [[p.created > ledger.updated ? p.created : today, null]] }); continue; }
    const periods = e.p.map((x) => [...x]);
    const last = periods[periods.length - 1];
    if (last[1] !== null) periods.push([today, null]);   // came back since the last snapshot
    const values = e.v.map((x) => [...x]);
    if (values[values.length - 1][1] !== p.value) values.push([today, p.value]);
    out.push({ ...p, periods, values });
  }
  for (const [key, e] of Object.entries(ledger.issues)) {
    if (seen.has(key)) continue;
    const periods = e.p.map((x) => [...x]);
    const last = periods[periods.length - 1];
    if (last[1] === null) last[1] = today;   // gone since the last snapshot
    out.push({ key, created: e.c, value: e.v[e.v.length - 1][1], estimated: true, timeline: expandTimeline(e.t), periods, values: e.v, departed: true });
  }
  return out;
}

// ---------- storage parts ----------

/** Ledger -> [meta, ...parts] for KVS: each part's JSON under PART_CHARS. */
export function splitLedger(ledger) {
  const parts = [];
  let cur = {};
  let size = 2;
  for (const [k, e] of Object.entries(ledger.issues)) {
    const n = JSON.stringify(k).length + JSON.stringify(e).length + 2;
    if (size + n > PART_CHARS && Object.keys(cur).length) { parts.push(cur); cur = {}; size = 2; }
    cur[k] = e;
    size += n;
  }
  if (Object.keys(cur).length || !parts.length) parts.push(cur);
  return { meta: { started: ledger.started, updated: ledger.updated, parts: parts.length }, parts };
}

export const joinLedger = (meta, parts) => (meta ? { started: meta.started, updated: meta.updated, issues: Object.assign({}, ...parts) } : null);
