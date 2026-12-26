// Chart geometry helpers (pure, unit-tested).

const DAY = 86400000;
export const dayMs = (d) => Date.parse(`${d}T00:00:00Z`);

/** "Nice" upper bound and tick step for a value axis starting at 0. */
export function niceTicks(max, count = 5) {
  if (!(max > 0)) return { max: 1, ticks: [0, 1] };
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const top = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = 0; v <= top + step / 2; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return { max: top, ticks };
}

/** Date ticks: daily, weekly (Mondays) or monthly, at most ~maxTicks labels. */
export function dateTicks(start, end, maxTicks = 8) {
  const days = Math.round((dayMs(end) - dayMs(start)) / DAY);
  const out = [];
  if (days <= maxTicks) {
    for (let t = dayMs(start); t <= dayMs(end); t += DAY) out.push(t);
    return out;
  }
  if (days <= maxTicks * 7 * 2) {
    const every = Math.max(1, Math.ceil(days / 7 / maxTicks));
    let t = dayMs(start);
    while (new Date(t).getUTCDay() !== 1) t += DAY; // first Monday
    for (let i = 0; t <= dayMs(end); t += 7 * DAY, i += 1) if (i % every === 0) out.push(t);
    return out;
  }
  const months = days / 30.4;
  const every = Math.max(1, Math.ceil(months / maxTicks));
  const s = new Date(dayMs(start));
  let y = s.getUTCFullYear();
  let m = s.getUTCMonth() + 1;
  for (let i = 0; ; i += 1, m += 1) {
    if (m > 11) { m = 0; y += 1; }
    const t = Date.UTC(y, m, 1);
    if (t > dayMs(end)) break;
    if (i % every === 0) out.push(t);
  }
  return out;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Jira style short date: "8 Dec", with the year when it differs from `refYear` ("8 Dec 2027"). */
export function shortDate(t, refYear) {
  const d = new Date(t);
  const base = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  return refYear !== undefined && d.getUTCFullYear() !== refYear ? `${base} ${d.getUTCFullYear()}` : base;
}

/** Step-after SVG path through points [[x, y], ...]. */
export function stepPath(points) {
  if (!points.length) return '';
  let d = `M${points[0][0]},${points[0][1]}`;
  for (let i = 1; i < points.length; i += 1) d += `H${points[i][0]}V${points[i][1]}`;
  return d;
}

/** Closed area under a step path down to baseline y. */
export function stepArea(points, baseline) {
  if (!points.length) return '';
  return `${stepPath(points)}V${baseline}H${points[0][0]}Z`;
}

/** Groups the flat series rows [{ date, line, value }] by line, sorted by date. */
export function byLine(series) {
  const out = {};
  for (const p of series) (out[p.line] = out[p.line] || []).push(p);
  for (const k of Object.keys(out)) out[k].sort((a, b) => (a.date < b.date ? -1 : 1));
  return out;
}

/** Value of a stepped line on a day (last known point at or before it). */
export function valueAt(points, date) {
  let v = null;
  for (const p of points) {
    if (p.date > date) break;
    v = p.value;
  }
  return v;
}
