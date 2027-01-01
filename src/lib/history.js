// FRG-48 (v2, sized for the Forge free tier - see scripts/capacity.mjs): daily totals of a saved burnup.
// Pure logic, no Forge imports. Stored per burnup (hist:<id>):
//   { key, since, day, at, label, issues, unestimated, projects, lines: ['Scope', ...status lines, 'Done'], pts: [[day, v0, v1, ...]] }
// stored packed (packHist): pts as "days since the first row:v0,v1,...;..." - about half the JSON size, read on every view.
// pts are steps: a row holds from its day until the next row (identical days are not stored). Rows before `since` are
// reconstructed from the issues' status history on the first snapshot; from `since` on they are the real daily totals,
// so issues that left the scope stay in the past and re-estimates do not rewrite it.
// Older than DAILY_DAYS: one row per week; older than RETENTION_DAYS: dropped (the last one before is kept as a start value).
import { addDays, assemble, inScope, statusAt, valueAt } from './burnup.js';

export const HOUR_MS = 3600000;
export const DAILY_DAYS = 62;
export const RETENTION_DAYS = 730;
export const MAX_CHANGES_PER_DAY = 300;

/** What the totals depend on (scope, measure, statuses, lines; changed = a new history) as a short hash (read on every view). */
export function historyKey(c) {
  const s = JSON.stringify([c.scope, c.measure, c.unestimated, c.doneStatuses, c.lines]);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i += 1) {
    h1 = Math.imul(h1 ^ s.charCodeAt(i), 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ s.charCodeAt(i), 0x5bd1e995) >>> 0;
  }
  return h1.toString(36) + h2.toString(36);
}

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const round = (n) => Math.round(n * 100) / 100;

/** Stored form: pts -> p = "offset:v0,v1;offset:..." (offset = days since `p0`). */
export function packHist(hist) {
  const { pts, ...rest } = hist;
  if (!pts.length) return { ...rest, p0: null, p: '' };
  const p0 = pts[0][0];
  const base = Date.parse(`${p0}T00:00:00Z`);
  const p = pts.map(([d, ...v]) => `${Math.round((Date.parse(`${d}T00:00:00Z`) - base) / 86400000)}:${v.join(',')}`).join(';');
  return { ...rest, p0, p };
}

export function unpackHist(stored) {
  if (!stored || Array.isArray(stored.pts)) return stored || null;
  const { p0, p, ...rest } = stored;
  const pts = !p0 || !p ? [] : p.split(';').map((row) => {
    const [off, vals] = row.split(':');
    return [addDays(p0, Number(off)), ...vals.split(',').map(Number)];
  });
  return { ...rest, pts };
}

/** Line values on `day` from issues: [scope, ...lines, done]. */
export function totalsOn(points, config, day) {
  const sum = (pick) => round(points.reduce((s, p) => (inScope(p, day) && pick(statusAt(p.timeline, day)) ? s + valueAt(p, day) : s), 0));
  const done = new Set(config.doneStatuses.map(String));
  return [sum(() => true), ...config.lines.map((l) => { const set = new Set(l.statuses.map(String)); return sum((st) => set.has(st)); }), sum((st) => done.has(st))];
}

/** History from the first snapshot: past rows from the reconstructed chart (its axis), then today's real totals. */
export function newHistory(config, chart, today, at, label) {
  const lines = ['Scope', ...config.lines.map((l) => l.name), 'Done'];
  const byDate = new Map();
  for (const p of chart.series) {
    if (p.date >= today || !lines.includes(p.line)) continue;
    if (!byDate.has(p.date)) byDate.set(p.date, new Array(lines.length).fill(0));
    byDate.get(p.date)[lines.indexOf(p.line)] = p.value;
  }
  const hist = { key: historyKey(config), since: today, day: today, at, label, issues: chart.summary.issues,
    unestimated: chart.summary.unestimated, lines, pts: [] };
  for (const d of [...byDate.keys()].sort()) addRow(hist, d, byDate.get(d));
  return hist;
}

function addRow(hist, day, values) {
  const last = hist.pts[hist.pts.length - 1];
  if (last && last[0] === day) {
    hist.pts.pop();
    const prev = hist.pts[hist.pts.length - 1];
    if (!prev || !same(prev.slice(1), values)) hist.pts.push([day, ...values]);
    return;
  }
  if (!last || !same(last.slice(1), values)) hist.pts.push([day, ...values]);
}

/** Today's totals into the history (same day twice = replaced). */
export function recordDay(hist, day, values, at, summary = {}) {
  const h = { ...hist, pts: hist.pts.map((r) => [...r]), day, at };
  if (summary.issues !== undefined) { h.issues = summary.issues; h.unestimated = summary.unestimated || 0; }
  addRow(h, day, values);
  return prune(h, day);
}

const weekOf = (day) => { const t = Date.parse(`${day}T00:00:00Z`); return Math.floor((t / 86400000 + 3) / 7); };   // Monday-based

/** Rows older than DAILY_DAYS thinned to the last row of each week; older than RETENTION_DAYS dropped (last one kept). */
export function prune(hist, today) {
  const daily = addDays(today, -DAILY_DAYS);
  const cutoff = addDays(today, -RETENTION_DAYS);
  const old = hist.pts.filter((r) => r[0] < daily);
  const recent = hist.pts.filter((r) => r[0] >= daily);
  const lastOfWeek = old.filter((r, i) => i === old.length - 1 || weekOf(old[i + 1][0]) !== weekOf(r[0]));
  const beforeCut = lastOfWeek.filter((r) => r[0] < cutoff);
  const kept = [...(beforeCut.length ? [beforeCut[beforeCut.length - 1]] : []), ...lastOfWeek.filter((r) => r[0] >= cutoff)];
  return { ...hist, pts: [...kept, ...recent] };
}

/** Value of line `i` on `day` (step lookup), null before the first row. */
export function histValue(hist, i, day) {
  let v = null;
  for (const r of hist.pts) { if (r[0] > day) break; v = r[i + 1]; }
  return v;
}

/** Live chart (browser) + history: days from `since` until yesterday take the stored daily totals. */
export function applyHistory(chart, hist) {
  if (!hist || hist.key === undefined) return chart;
  const series = chart.series.map((p) => {
    const i = hist.lines.indexOf(p.line);
    if (i < 0 || p.date < hist.since || p.date >= chart.today) return p;
    const v = histValue(hist, i, p.date);
    return v === null ? p : { ...p, value: v };
  });
  return { ...chart, series };
}

/** Chart only from the stored totals (dashboard widget): as of the last snapshot day. */
export function chartFromHistory(hist, opts) {
  const last = hist.lines.length - 1;
  const v = (i, d) => histValue(hist, i, d) ?? 0;
  const chart = assemble({ ...opts, today: hist.day }, {
    earliest: hist.pts.length ? hist.pts[0][0] : hist.day,
    names: hist.lines.slice(1, -1),
    scopeAt: (d) => v(0, d),
    lineAt: (i, d) => v(i + 1, d),
    doneAt: (d) => v(last, d),
    issues: hist.issues || 0,
    unestimated: hist.unestimated || 0,
  });
  return { ...chart, time: hist.time || null };
}

// ---------- scope membership (for the day-by-day scope change list, FRG-49) ----------

/** Issues in scope with their values -> compact string "KEY=value,..." (sorted). */
export const encodeMembers = (points) => points.map((p) => `${p.key}=${p.value}`).sort().join(',');

export function decodeMembers(s) {
  const m = new Map();
  for (const part of String(s || '').split(',')) {
    if (!part) continue;
    const i = part.lastIndexOf('=');
    m.set(part.slice(0, i), Number(part.slice(i + 1)));
  }
  return m;
}

/** Yesterday's members vs today's points -> { a: added keys, r: removed keys, e: [[key, old, new]] re-estimated }. */
export function diffMembers(prev, points) {
  const now = new Map(points.map((p) => [p.key, p.value]));
  const a = [...now.keys()].filter((k) => !prev.has(k)).sort();
  const r = [...prev.keys()].filter((k) => !now.has(k)).sort();
  const e = [...now.entries()].filter(([k, v]) => prev.has(k) && prev.get(k) !== v).map(([k, v]) => [k, prev.get(k), v]).sort();
  return { a, r, e };
}

export const emptyDiff = (d) => !d.a.length && !d.r.length && !d.e.length;

/** Day's changes into a month record { <day>: { a, r, e, more? } }; long lists are cut (count kept in `more`). */
export function addChanges(month, day, diff, cap = MAX_CHANGES_PER_DAY) {
  const cut = (xs) => xs.slice(0, cap);
  const more = Math.max(0, diff.a.length - cap) + Math.max(0, diff.r.length - cap) + Math.max(0, diff.e.length - cap);
  return { ...(month || {}), [day]: { a: cut(diff.a), r: cut(diff.r), e: cut(diff.e), ...(more ? { more } : {}) } };
}

export const CHANGE_MONTHS = 25;   // change log kept ~2 years (as the totals)

/** 'YYYY-MM' of `day` and the n-1 months before it (newest first). */
export function monthsBack(day, n) {
  let y = Number(day.slice(0, 4));
  let m = Number(day.slice(5, 7));
  const out = [];
  for (let i = 0; i < n; i += 1) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
  }
  return out;
}

/** Month records -> rows newest first: { day, kind: added|removed|estimate, key, from?, to? } + days with cut lists. */
export function changeRows(months) {
  const rows = [];
  const cut = [];
  const days = Object.assign({}, ...months.filter(Boolean));
  for (const day of Object.keys(days).sort().reverse()) {
    const c = days[day];
    for (const key of c.a || []) rows.push({ day, kind: 'added', key });
    for (const key of c.r || []) rows.push({ day, kind: 'removed', key });
    for (const [key, from, to] of c.e || []) rows.push({ day, kind: 'estimate', key, from, to });
    if (c.more) cut.push({ day, more: c.more });
  }
  return { rows, cut };
}

/** Projects of the scope (issue key prefixes) - for the cheap "anything updated?" check. */
export const projectsOf = (keys) => [...new Set([...keys].map((k) => String(k).replace(/-\d+$/, '')).filter((p) => /^[A-Z][A-Z0-9_]*$/.test(p)))].sort();
