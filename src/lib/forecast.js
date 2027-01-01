// Monte Carlo forecast (FRG-52): completion dates from the team's own weekly throughput (Done line), resampled.
// Pure and deterministic (seeded) - the same chart gives the same dates on every view. Runs in the browser (no Forge cost).
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);   // no import: burnup.js imports this file

export const WEEKS = 12;        // throughput history used
export const RUNS = 2000;
export const MAX_WEEKS = 260;   // give up after 5 years

/** Done added in each of the last `weeks` weeks before `end` (reopened work counts as 0), only weeks after `start`. */
export function weeklyThroughput(doneAt, start, end, weeks = WEEKS) {
  const out = [];
  for (let i = 0; i < weeks; i += 1) {
    const to = addDays(end, -7 * i);
    const from = addDays(end, -7 * (i + 1));
    if (from < start) break;
    out.push(Math.max(0, doneAt(to) - doneAt(from)));
  }
  return out;
}

function rng(seed) {   // mulberry32
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Days to finish `remaining` in each simulated future, drawing a past week's throughput for every future week.
 * -> { p50, p85, p95 (dates), chanceByTarget (0-100 | null), weeks (samples used), runs } or null without usable history.
 */
export function monteCarlo(samples, remaining, end, target = null, runs = RUNS) {
  if (!(remaining > 0) || samples.length < 3 || !samples.some((s) => s > 0)) return null;
  const rand = rng(Math.round(remaining * 100) * 31 + samples.reduce((a, s) => a * 7 + Math.round(s * 10), 17));
  const days = [];
  for (let r = 0; r < runs; r += 1) {
    let done = 0;
    let w = 0;
    let last = 0;
    while (done < remaining && w < MAX_WEEKS) { last = samples[Math.floor(rand() * samples.length)]; done += last; w += 1; }
    if (done < remaining) { days.push(Infinity); continue; }
    const over = done - remaining;                               // finished part-way through the last week
    days.push((w - 1) * 7 + Math.max(1, Math.ceil(7 * (1 - over / last))));
  }
  days.sort((a, b) => a - b);
  const at = (p) => days[Math.min(days.length - 1, Math.ceil(p * days.length) - 1)];
  const date = (d) => (Number.isFinite(d) ? addDays(end, d) : null);
  const byTarget = target && target > end ? Math.round((days.filter((d) => addDays(end, d) <= target).length / days.length) * 100) : null;
  return { p50: date(at(0.5)), p85: date(at(0.85)), p95: date(at(0.95)), chanceByTarget: byTarget, weeks: samples.length, runs };
}
