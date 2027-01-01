// Capacity model (FRG-48): how much of the Forge free allowance the burnup app uses per month.
// Runs the real code (lib/jira-data.js, lib/snapshots.js, lib/ledger-store.js) on a synthetic Jira and a counting KVS.
//   node scripts/capacity.mjs [--budget 0.5]   -> table per scenario; exit 1 if a scenario uses more than budget x free tier
// Free allowance per app per month (all environments together), developer.atlassian.com/platform/forge/forge-platform-pricing
// (read 2027-01-01): functions 200,000 GB-s; KVS reads 0.1 GB; KVS writes 0.1 GB. Reads/writes are billed by volume;
// KVS rate limits count requests in 10 KB units and an empty read as 1 KB - both "actual" and "10 KB rounded" are shown.
// Compute: GB-s = memory (GB) x duration; waiting on Jira counts, so duration = modelled Jira latency + measured CPU + overhead.
import { compute, collect } from '../src/lib/jira-data.js';
import { updateLedger } from '../src/lib/snapshots.js';
import { loadLedger, saveLedger } from '../src/lib/ledger-store.js';

export const FREE = { gbs: 200000, readBytes: 0.1 * 1024 ** 3, writeBytes: 0.1 * 1024 ** 3 };
// overage USD per unit (same page): GB-s 0.000025, KVS read GB 0.055, KVS write GB 1.090
export const PRICE = { gbs: 0.000025, readGB: 0.055, writeGB: 1.09 };
export const overUsd = (u) => Math.max(0, u.gbs - FREE.gbs) * PRICE.gbs
  + Math.max(0, u.readRounded - FREE.readBytes) / 1024 ** 3 * PRICE.readGB + Math.max(0, u.writeRounded - FREE.writeBytes) / 1024 ** 3 * PRICE.writeGB;
export const MEMORY_GB = 512 / 1024;           // default function memory
export const OVERHEAD_S = 0.3;                 // per invocation (start, resolver routing) - assumption
export const LATENCY_MS = { search: 350, bulkfetch: 800, field: 250, parse: 150, issue: 150, other: 200 };   // assumption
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
  embed: true, config: CONFIG, created: '2026-12-01T10:00:00.000Z', updated: '2026-12-20T10:00:00.000Z' };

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

/** Measures the current design for a burnup of n issues: daily snapshot (steady state) and one chart view. */
export async function measure(n) {
  const project = makeProject(n);
  const kv = countingKv();
  const day = (i) => dayStr(new Date(Date.parse('2027-01-01T00:00:00Z') + i * 86400000));
  // warm-up: first snapshot + 2 days of churn, then measure day 3
  for (let i = 0; i < 3; i += 1) {
    const j = fakeJira(project);
    const { points } = await collect(CONFIG, j.rq, 600000);
    await saveLedger(kv, DOC.id, updateLedger(await loadLedger(kv, DOC.id), day(i), points));
    churn(project);
  }
  kv.reset();
  const js = fakeJira(project);
  const snap = await timed(async () => {
    const { points } = await collect(CONFIG, js.rq, 600000);
    await saveLedger(kv, DOC.id, updateLedger(await loadLedger(kv, DOC.id), day(3), points));
  });
  const snapshot = cost(js.stats, kv, snap.cpuS);

  kv.reset();
  const jv = fakeJira(project);
  const v = await timed(async () => {
    await kv.get(`burnup:${DOC.id}`);            // loadVisible / computeEmbedded read the burnup
    jv.stats.calls += 1; jv.stats.latencyMs += LATENCY_MS.other;   // viewerOf: /myself
    return compute(CONFIG, jv.rq, await loadLedger(kv, DOC.id), day(3));
  });
  const view = cost(jv.stats, kv, v.cpuS);
  const ledgerParts = (await kv.get(`ledger:${DOC.id}:meta`))?.parts || 0;
  return { n, snapshot, view, ledgerParts, docBytes: Buffer.byteLength(JSON.stringify(DOC)), truncated: v.r.truncated };
}

// ---------- scenarios ----------

export const SCENARIOS = [
  { name: 'small', burnups: 10, issues: 300, appViews: 5, widgetViews: 10, pageOpens: 20 },
  { name: 'medium', burnups: 50, issues: 1000, appViews: 10, widgetViews: 30, pageOpens: 100 },
  { name: 'large', burnups: 200, issues: 3000, appViews: 10, widgetViews: 50, pageOpens: 300 },
];

/** Monthly usage of a scenario from measured per-burnup costs (views/day are per burnup; page opens per day in total). */
export function monthly(sc, m) {
  const per = (c, k) => c[k];
  const views = sc.appViews + sc.widgetViews;
  const listReads = sc.pageOpens * sc.burnups * m.docBytes;          // listBurnups reads every burnup document
  const listRounded = sc.pageOpens * sc.burnups * Math.ceil(m.docBytes / KB10) * KB10;
  const listGbs = sc.pageOpens * MEMORY_GB * (OVERHEAD_S + LATENCY_MS.other / 1000);
  const trigger = MEMORY_GB * (OVERHEAD_S + 0.05 * sc.burnups / 50);  // snapshotAll: read docs + push events
  const sum = (k) => DAYS * sc.burnups * (per(m.snapshot, k) + views * per(m.view, k));
  return {
    gbs: sum('gbs') + DAYS * (listGbs + trigger),
    readBytes: sum('readBytes') + DAYS * (listReads + sc.burnups * m.docBytes),
    readRounded: sum('readRounded') + DAYS * (listRounded + sc.burnups * KB10),
    writeBytes: sum('writeBytes'),
    writeRounded: sum('writeRounded'),
  };
}

const pct = (a, b) => `${((a / b) * 100).toFixed(1)}%`;
const mb = (b) => `${(b / 1024 ** 2).toFixed(1)} MB`;

export async function report(budget = 1) {
  const rows = [];
  let over = false;
  for (const sc of SCENARIOS) {
    const m = await measure(sc.issues);
    const u = monthly(sc, m);
    const worst = Math.max(u.gbs / FREE.gbs, u.readRounded / FREE.readBytes, u.writeRounded / FREE.writeBytes);
    if (worst > budget) over = true;
    rows.push({ sc, m, u, worst });
  }
  console.log(`Forge free allowance per month: ${FREE.gbs.toLocaleString()} GB-s, KVS reads ${mb(FREE.readBytes)}, writes ${mb(FREE.writeBytes)}`);
  console.log(`Assumptions: ${MEMORY_GB * 1024} MB memory, Jira latency ${JSON.stringify(LATENCY_MS)} ms, ${OVERHEAD_S} s overhead/invocation, ${DAYS} days\n`);
  for (const { sc, m, u, worst } of rows) {
    console.log(`${sc.name}: ${sc.burnups} burnups x ${sc.issues} issues, ${sc.appViews} app + ${sc.widgetViews} widget views/day per burnup, ${sc.pageOpens} page opens/day`);
    console.log(`  per burnup: snapshot ${m.snapshot.seconds.toFixed(1)} s, ${m.snapshot.calls} Jira calls, writes ${(m.snapshot.writeBytes / 1024).toFixed(0)} KB (${(m.snapshot.writeRounded / 1024).toFixed(0)} KB rounded), ledger ${m.ledgerParts} part(s)`);
    console.log(`              view ${m.view.seconds.toFixed(1)} s, ${m.view.calls} Jira calls, reads ${(m.view.readBytes / 1024).toFixed(0)} KB (${(m.view.readRounded / 1024).toFixed(0)} KB rounded)`);
    console.log(`  month: compute ${Math.round(u.gbs).toLocaleString()} GB-s (${pct(u.gbs, FREE.gbs)}) | reads ${mb(u.readBytes)} / ${mb(u.readRounded)} rounded (${pct(u.readRounded, FREE.readBytes)}) | writes ${mb(u.writeBytes)} / ${mb(u.writeRounded)} rounded (${pct(u.writeRounded, FREE.writeBytes)})`);
    console.log(`  => ${worst <= budget ? 'OK' : 'OVER'} (worst ${pct(worst, 1)} of free tier, budget ${pct(budget, 1)}); overage if alone on the app: $${overUsd(u).toFixed(2)}/month\n`);
  }
  return { rows, over };
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('capacity.mjs')) {
  const i = process.argv.indexOf('--budget');
  const budget = i > 0 ? Number(process.argv[i + 1]) : 1;
  report(budget).then(({ over }) => { process.exitCode = over ? 1 : 0; });
}
