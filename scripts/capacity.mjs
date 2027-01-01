// Capacity model (FRG-48): how much of the Forge free allowance the burnup app uses per month.
// Runs the real code (lib/job.js, lib/store.js, lib/history.js) on a synthetic Jira and a counting KVS.
// Only server work is billed: charts on the app page are computed in the browser (requestJira, not billed); the widget reads
// stored totals and at most hourly queues a quick refresh.
//   node scripts/capacity.mjs [--budget 0.5] [--only small,medium]  -> per scenario; exit 1 if one uses more than budget x free tier
// Free allowance per app per month (all environments together), developer.atlassian.com/platform/forge/forge-platform-pricing
// (read 2027-01-01): functions 200,000 GB-s; KVS reads 0.1 GB; KVS writes 0.1 GB. Reads/writes are billed by volume;
// KVS rate limits count requests in 10 KB units and an empty read as 1 KB - both "actual" and "10 KB rounded" are shown.
// Compute: GB-s = memory (GB) x duration; waiting on Jira counts, so duration = modelled Jira latency + measured CPU + overhead.
import { snapshotJob } from '../src/lib/job.js';
import { PROPERTY_CHARS, mirrorDoc } from '../src/lib/mirror.js';
import { indexEntry, loadIndex, saveIndex } from '../src/lib/store.js';
import { HOUR_MS } from '../src/lib/history.js';

export const FREE = { gbs: 200000, readBytes: 0.1 * 1024 ** 3, writeBytes: 0.1 * 1024 ** 3 };
// overage USD per unit (same page): GB-s 0.000025, KVS read GB 0.055, KVS write GB 1.090
export const PRICE = { gbs: 0.000025, readGB: 0.055, writeGB: 1.09 };
// billed by volume (actual bytes); the 10 KB rounding applies to rate limits and is shown for information
export const overUsd = (u) => Math.max(0, u.gbs - FREE.gbs) * PRICE.gbs
  + Math.max(0, u.readBytes - FREE.readBytes) / 1024 ** 3 * PRICE.readGB + Math.max(0, u.writeBytes - FREE.writeBytes) / 1024 ** 3 * PRICE.writeGB;
export const worstShare = (u) => Math.max(u.gbs / FREE.gbs, u.readBytes / FREE.readBytes, u.writeBytes / FREE.writeBytes);
export const MEMORY_GB = 512 / 1024;           // default function memory
export const OVERHEAD_S = 0.3;                 // per invocation (start, resolver routing) - assumption
export const LATENCY_MS = { search: 350, bulkfetch: 800, field: 250, parse: 150, issue: 150, count: 250, other: 200 };   // assumption
const DAYS = 30;
const KB10 = 10 * 1024;

// ---------- synthetic Jira ----------

const pad = (n) => String(n).padStart(2, '0');
const dayStr = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

/** Project with n issues over the last year; each issue goes To Do -> In Progress -> (Review) -> Done over time. */
export function makeProject(n, seed = 1) {
  let x = seed;
  const rnd = () => { x = (x * 48271) % 2147483647; return x / 2147483647; };
  const now = Date.parse('2027-01-01T12:00:00Z');
  const issues = [];
  for (let i = 0; i < n; i += 1) {
    const created = now - Math.floor(rnd() * 365) * 86400000;
    const steps = [['1', '3'], ['3', '4'], ['4', '5']].slice(0, 1 + Math.floor(rnd() * 3));
    let t = created;
    const histories = steps.map(([from, to]) => { t += Math.floor(rnd() * 20 + 1) * 86400000; return { created: Math.min(t, now - 3600000), items: [{ fieldId: 'status', from, to }] }; });
    issues.push({ id: String(10000 + i), key: `CAP-${i + 1}`, created: new Date(created).toISOString(), status: steps[steps.length - 1][1],
      points: [1, 2, 3, 5, 8][Math.floor(rnd() * 5)], histories });
  }
  return { issues, rnd };
}

/** Day of churn: ~1% status changes, 0.3% re-estimates, 0.2% added, 0.2% removed. */
export function churn(project) {
  const { issues, rnd } = project;
  const n = issues.length;
  for (let k = 0; k < Math.ceil(n * 0.01); k += 1) { const is = issues[Math.floor(rnd() * n)]; is.status = is.status === '5' ? '3' : '5'; is.histories.push({ created: Date.now(), items: [{ fieldId: 'status', from: '3', to: is.status }] }); }
  for (let k = 0; k < Math.ceil(n * 0.003); k += 1) issues[Math.floor(rnd() * n)].points += 1;
  for (let k = 0; k < Math.ceil(n * 0.002); k += 1) issues.splice(Math.floor(rnd() * issues.length), 1);
  for (let k = 0; k < Math.ceil(n * 0.002); k += 1) {
    const i = issues.length + 100000 + k;
    issues.push({ id: String(10000 + i), key: `CAP-${i}`, created: new Date().toISOString(), status: '1', points: 3, histories: [] });
  }
}

/** rq(method, path, body) over the project; counts calls and modelled latency. */
export function fakeJira(project) {
  const stats = { calls: 0, latencyMs: 0, byKind: {} };
  const hit = (kind) => { stats.calls += 1; stats.latencyMs += LATENCY_MS[kind]; stats.byKind[kind] = (stats.byKind[kind] || 0) + 1; };
  const rq = async (method, path, body) => {
    if (path.startsWith('/rest/api/3/field')) { hit('field'); return [{ id: 'customfield_10016', name: 'Story point estimate', schema: { type: 'number' } }, ...Array.from({ length: 120 }, (_, i) => ({ id: `customfield_${11000 + i}`, name: `F${i}`, schema: { type: 'string' } }))]; }
    if (path.startsWith('/rest/api/3/jql/parse')) { hit('parse'); return { queries: [{ errors: [] }] }; }
    if (path.startsWith('/rest/api/3/search/approximate-count')) { hit('count'); return { count: project.updatedLastHour ?? 1 }; }
    if (path.startsWith('/rest/api/3/search/jql')) {
      hit('search');
      const start = Number(body.nextPageToken || 0);
      const page = project.issues.slice(start, start + body.maxResults).map((is) => ({ id: is.id, key: is.key,
        fields: { created: is.created, status: { id: is.status }, resolutiondate: null, customfield_10016: is.points } }));
      const next = start + body.maxResults;
      return { issues: page, ...(next < project.issues.length ? { nextPageToken: String(next) } : {}) };
    }
    if (path.startsWith('/rest/api/3/changelog/bulkfetch')) {
      hit('bulkfetch');
      const ids = new Set(body.issueIdsOrKeys);
      return { issueChangeLogs: project.issues.filter((is) => ids.has(is.id)).map((is) => ({ issueId: is.id, changeHistories: is.histories })) };
    }
    hit('other');
    return {};
  };
  return { rq, stats };
}

/** KVS fake counting bytes (actual JSON size, empty read = 1 KB) and 10 KB-rounded request units. */
export function countingKv() {
  const m = new Map();
  const s = { reads: 0, readBytes: 0, readRounded: 0, writes: 0, writeBytes: 0, writeRounded: 0 };
  const size = (v) => Buffer.byteLength(JSON.stringify(v ?? null));
  return {
    stats: s, map: m,
    reset() { Object.keys(s).forEach((k) => { s[k] = 0; }); },
    async get(k) { const v = m.get(k); const b = v === undefined ? 1024 : size(v); s.reads += 1; s.readBytes += b; s.readRounded += Math.ceil(b / KB10) * KB10; return v === undefined ? undefined : structuredClone(v); },
    async set(k, v) { const b = size(v); s.writes += 1; s.writeBytes += b; s.writeRounded += Math.ceil(b / KB10) * KB10; m.set(k, structuredClone(v)); },
    async delete(k) { s.writes += 1; s.writeRounded += KB10; m.delete(k); },
  };
}

// ---------- operations (one burnup) ----------

const CONFIG = { scope: { type: 'jql', jql: 'project = CAP', issueKey: '', includeSubtasks: true, filterJql: '' },
  measure: { type: 'storyPoints', fieldId: '' }, unestimated: 0, doneStatuses: ['5'], lines: [{ name: 'In progress', statuses: ['3', '4'] }], start: '', end: '', target: '' };
const DOC = { id: 'kx1', owner: '5b10ac8d82e05b22cc7d4ef5', name: 'Release 2027.1 burnup', share: { everyone: false, users: [], groups: [{ id: 'g1', name: 'jira-software-users' }], projects: [] },
  config: CONFIG, created: '2026-12-01T10:00:00.000Z', updated: '2026-12-20T10:00:00.000Z' };

async function timed(fn) {
  const t = process.hrtime.bigint();
  const r = await fn();
  return { r, cpuS: Number(process.hrtime.bigint() - t) / 1e9 };
}

/** Cost of one invocation: { gbs, calls, readBytes, readRounded, writeBytes, writeRounded }. */
const cost = (jiraStats, kv, cpuS) => ({
  gbs: MEMORY_GB * (jiraStats.latencyMs / 1000 + cpuS + OVERHEAD_S),
  seconds: jiraStats.latencyMs / 1000 + cpuS + OVERHEAD_S,
  calls: jiraStats.calls,
  readBytes: kv.stats.readBytes, readRounded: kv.stats.readRounded, writeBytes: kv.stats.writeBytes, writeRounded: kv.stats.writeRounded,
});

/** Measures one burnup of n issues: daily run, quick refresh (changed / unchanged), widget view, app view. */
export async function measure(n) {
  const project = makeProject(n);
  const kv = countingKv();
  const t0 = Date.parse('2027-01-01T06:00:00Z');
  const at = (d, h = 0) => t0 + d * 86400000 + h * HOUR_MS;
  await kv.set(`burnup:${DOC.id}`, DOC);
  // warm-up: first snapshot (with changelog) + 2 days of churn, then measure day 3
  const first = fakeJira(project);
  await snapshotJob({ kv, rq: first.rq, id: DOC.id, now: at(0) });
  const backfill = { calls: first.stats.calls, seconds: first.stats.latencyMs / 1000 };
  for (let d = 1; d < 3; d += 1) { churn(project); await snapshotJob({ kv, rq: fakeJira(project).rq, id: DOC.id, now: at(d) }); }
  churn(project);

  const run = async (opts) => {
    kv.reset();
    const j = fakeJira(project);
    const t = await timed(() => snapshotJob({ kv, rq: j.rq, id: DOC.id, ...opts }));
    // FRG-56: after each snapshot the copy for the Confluence macro is written to a Jira app property (one PUT)
    const stats = { ...j.stats, calls: j.stats.calls + 1, latencyMs: j.stats.latencyMs + LATENCY_MS.other };
    return { ...cost(stats, kv, t.cpuS), status: t.r.status };
  };
  const daily = await run({ now: at(3) });
  project.updatedLastHour = 0;
  const quickSame = await run({ now: at(3, 2), quick: true });
  project.updatedLastHour = 5;
  churn(project);
  const quickChanged = await run({ now: at(3, 4), quick: true });

  // widget view: getEmbedded reads the burnup + totals and checks sharing (/myself, FRG-58); no issue data from Jira
  kv.reset();
  const w = await timed(async () => { await kv.get(`burnup:${DOC.id}`); await kv.get(`hist:${DOC.id}`); });
  const widget = cost({ calls: 1, latencyMs: LATENCY_MS.other }, kv, w.cpuS);
  // app view: getBurnup reads the burnup + totals and checks sharing (/myself); the chart itself is computed in the browser
  kv.reset();
  const a2 = await timed(async () => { await kv.get(`burnup:${DOC.id}`); await kv.get(`hist:${DOC.id}`); });
  const app = cost({ calls: 1, latencyMs: LATENCY_MS.other }, kv, a2.cpuS);

  // FRG-56 Confluence macro view: getForMacro reads the copy from a Jira app property (GET) and checks sharing as the
  // app (groups + browse permission on one shared project) - 3 Jira calls, no Forge storage (KVS stays in Jira)
  const copy = JSON.stringify(mirrorDoc(kv.map.get(`burnup:${DOC.id}`), kv.map.get(`hist:${DOC.id}`)));
  kv.reset();
  const mc = await timed(async () => JSON.parse(copy));
  const macro = cost({ calls: 3, latencyMs: 3 * LATENCY_MS.other }, kv, mc.cpuS);

  // FRG-61 issue panel: burnupsForIssue reads the tracked-issues property (Jira) and this issue's burnup (KVS), /myself
  kv.reset();
  const ip = await timed(async () => { await kv.get(`burnup:${DOC.id}`); });
  const panel = cost({ calls: 2, latencyMs: 2 * LATENCY_MS.other }, kv, ip.cpuS);

  const size = (k) => Buffer.byteLength(JSON.stringify(kv.map.get(k) ?? null));
  return { n, daily, quickSame, quickChanged, widget, app, macro, panel, copyChars: copy.length, backfill,
    histBytes: size(`hist:${DOC.id}`), membersBytes: size(`members:${DOC.id}`), docBytes: size(`burnup:${DOC.id}`) };
}

/** Page open (listBurnups): reads the index (one part per ~180 KB) and checks sharing (/myself). */
async function measureList(burnups) {
  const kv = countingKv();
  await saveIndex(kv, Array.from({ length: burnups }, (_, i) => indexEntry({ ...DOC, id: `b${i}` })));
  kv.reset();
  const t = await timed(() => loadIndex(kv));
  return cost({ calls: 1, latencyMs: LATENCY_MS.other }, kv, t.cpuS);
}

// ---------- scenarios ----------

// refreshHours: hours a day in which the widget is viewed (each may queue one quick refresh); changedShare: share of those
// hours with an update in the scope's projects (unchanged = one count call, only the time stored)
export const SCENARIOS = [
  { name: 'small', issueViews: 2, burnups: 10, issues: 300, appViews: 5, widgetViews: 10, macroViews: 10, pageOpens: 20, refreshHours: 8, changedShare: 0.5 },
  { name: 'medium', issueViews: 5, burnups: 50, issues: 1000, appViews: 10, widgetViews: 30, macroViews: 30, pageOpens: 100, refreshHours: 10, changedShare: 0.8 },
  { name: 'large', issueViews: 10, burnups: 200, issues: 3000, appViews: 10, widgetViews: 50, macroViews: 50, pageOpens: 300, refreshHours: 12, changedShare: 1 },
];

const KEYS = ['gbs', 'readBytes', 'readRounded', 'writeBytes', 'writeRounded'];

/** Monthly usage of a scenario (views/day are per burnup; page opens per day in total). */
export function monthly(sc, m, list) {
  const refreshes = Math.min(sc.refreshHours, sc.widgetViews);
  const perBurnupDay = (k) => m.daily[k] + refreshes * (sc.changedShare * m.quickChanged[k] + (1 - sc.changedShare) * m.quickSame[k])
    + sc.widgetViews * m.widget[k] + sc.appViews * m.app[k] + (sc.macroViews || 0) * m.macro[k]
    // FRG-61 issue panel: clicks on "Show burnup" (opening an issue costs nothing) - burnupsForIssue + the chart as in the widget
    + (sc.issueViews || 0) * (m.panel[k] + m.widget[k]);
  const trigger = { gbs: MEMORY_GB * (OVERHEAD_S + 0.05 * Math.ceil(sc.burnups / 50)), readBytes: list.readBytes, readRounded: list.readRounded, writeBytes: 0, writeRounded: 0 };
  const out = {};
  for (const k of KEYS) out[k] = DAYS * (sc.burnups * perBurnupDay(k) + sc.pageOpens * list[k] + trigger[k]);
  return out;
}

const pct = (a, b) => `${((a / b) * 100).toFixed(1)}%`;
const mb = (b) => `${(b / 1024 ** 2).toFixed(1)} MB`;

const kb = (b) => `${(b / 1024).toFixed(1)} KB`;
const op = (c) => `${c.seconds.toFixed(2)} s, ${c.calls} Jira calls, reads ${kb(c.readBytes)}, writes ${kb(c.writeBytes)}`;

export async function usage(sc) {
  const m = await measure(sc.issues);
  const u = monthly(sc, m, await measureList(sc.burnups));
  return { sc, m, u, worst: worstShare(u) };
}

export async function report(budget = 1, only = null) {
  const rows = [];
  let over = false;
  for (const sc of SCENARIOS.filter((s) => !only || only.includes(s.name))) {
    const r = await usage(sc);
    if (r.worst > budget) over = true;
    rows.push(r);
  }
  console.log(`Forge free allowance per month: ${FREE.gbs.toLocaleString()} GB-s, KVS reads ${mb(FREE.readBytes)}, writes ${mb(FREE.writeBytes)}`);
  console.log(`Assumptions: ${MEMORY_GB * 1024} MB memory, Jira latency ${JSON.stringify(LATENCY_MS)} ms, ${OVERHEAD_S} s overhead/invocation, ${DAYS} days\n`);
  for (const { sc, m, u, worst } of rows) {
    console.log(`${sc.name}: ${sc.burnups} burnups x ${sc.issues} issues, ${sc.appViews} app + ${sc.widgetViews} widget + ${sc.macroViews} Confluence + ${sc.issueViews} issue panel views/day per burnup, ${sc.pageOpens} page opens/day, quick refresh in ${sc.refreshHours} h/day (${sc.changedShare * 100}% with changes)`);
    console.log(`  per burnup: daily run     ${op(m.daily)}`);
    console.log(`              quick, changed ${op(m.quickChanged)}`);
    console.log(`              quick, same    ${op(m.quickSame)}`);
    console.log(`              widget view    ${op(m.widget)};  app view ${op(m.app)} (+ chart in the browser)`);
    console.log(`              Confluence view ${op(m.macro)}; copy in Jira app property ${(m.copyChars / 1024).toFixed(1)} K chars of ${PROPERTY_CHARS / 1024} K`);
    console.log(`              stored: totals ${kb(m.histBytes)}, membership ${kb(m.membersBytes)}; first snapshot ${m.backfill.seconds.toFixed(1)} s, ${m.backfill.calls} Jira calls (once)`);
    console.log(`  month: compute ${Math.round(u.gbs).toLocaleString()} GB-s (${pct(u.gbs, FREE.gbs)}) | reads ${mb(u.readBytes)} (${pct(u.readBytes, FREE.readBytes)}; ${mb(u.readRounded)} in 10 KB units) | writes ${mb(u.writeBytes)} (${pct(u.writeBytes, FREE.writeBytes)}; ${mb(u.writeRounded)} in 10 KB units)`);
    console.log(`  => ${worst <= budget ? 'OK' : 'OVER'} (worst ${pct(worst, 1)} of free tier, budget ${pct(budget, 1)}); overage if alone on the app: $${overUsd(u).toFixed(2)}/month\n`);
  }
  return { rows, over };
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('capacity.mjs')) {
  const i = process.argv.indexOf('--budget');
  const budget = i > 0 ? Number(process.argv[i + 1]) : 1;
  const o = process.argv.indexOf('--only');
  report(budget, o > 0 ? process.argv[o + 1].split(',') : null).then(({ over }) => { process.exitCode = over ? 1 : 0; });
}
