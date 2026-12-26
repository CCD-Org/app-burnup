// Burnup chart - pure logic (no Forge imports, tested with node --test).
// Scope(t) = measure of issues created by day t; Done(t) = measure of issues completed by day t.
// Completion date = resolution date, else the date the status category changed to Done.
// Measure values are current values (Jira search has no history of estimates).

export const DAY = 86400000;
export const MAX_DAYS = 730;

export const toDay = (iso) => (iso ? String(iso).slice(0, 10) : null);
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
export const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

export const MEASURES = {
  count: { label: 'Issue count', unit: 'issues' },
  timeoriginalestimate: { label: 'Original estimate', unit: 'h' },
};

/** Value of one issue for the chosen measure: count -> 1, original estimate -> hours, number field -> its value. */
export function measureValue(fields, measure) {
  if (!measure || measure === 'count') return { value: 1, estimated: true };
  const raw = fields?.[measure];
  if (raw === null || raw === undefined || raw === '') return { value: 0, estimated: false };
  const n = Number(raw);
  if (!Number.isFinite(n)) return { value: 0, estimated: false };
  return { value: measure === 'timeoriginalestimate' ? n / 3600 : n, estimated: true };
}

/** Jira issue (search result) -> { key, created, done, value, estimated }. */
export function toPoint(issue, measure) {
  const f = issue.fields || {};
  const isDone = f.status?.statusCategory?.key === 'done';
  const done = isDone ? toDay(f.resolutiondate || f.statuscategorychangedate || f.updated || f.created) : null;
  return { key: issue.key, created: toDay(f.created), done, ...measureValue(f, measure) };
}

/** Axis step: daily up to 62 days, weekly up to ~1 year, else every 14 days. */
export const stepFor = (span) => (span <= 62 ? 1 : span <= 371 ? 7 : 14);

export function axis(start, end, step) {
  const out = [];
  for (let d = start; d < end; d = addDays(d, step)) out.push(d);
  out.push(end);
  return out;
}

const round = (n) => Math.round(n * 100) / 100;
const sumUntil = (points, field, day) => round(points.reduce((s, p) => (p[field] && p[field] <= day ? s + p.value : s), 0));

/**
 * Builds the chart.
 * opts: { start?, end?, target?, today } - start defaults to the earliest creation date (max MAX_DAYS before end).
 * Returns { start, end, target, series: [{ date, line, value }], summary }.
 */
export function buildBurnup(points, opts) {
  const today = opts.today;
  const end = isDay(opts.end) ? opts.end : today;
  const earliest = points.reduce((m, p) => (p.created && p.created < m ? p.created : m), end);
  let start = isDay(opts.start) ? opts.start : earliest;
  if (start >= end) start = addDays(end, -14);
  if (daysBetween(start, end) > MAX_DAYS) start = addDays(end, -MAX_DAYS);
  const target = isDay(opts.target) && opts.target > start ? opts.target : null;

  const span = daysBetween(start, end);
  const step = stepFor(span);
  const days = axis(start, end, step);
  const series = [];
  for (const d of days) {
    series.push({ date: d, line: 'Scope', value: sumUntil(points, 'created', d) });
    series.push({ date: d, line: 'Done', value: sumUntil(points, 'done', d) });
  }

  const scope = sumUntil(points, 'created', end);
  const done = sumUntil(points, 'done', end);
  const scopeAtStart = sumUntil(points, 'created', start);
  const doneAtStart = sumUntil(points, 'done', start);

  // Velocity from the last 4 weeks of the window (or the whole window if shorter).
  const window = Math.min(28, Math.max(span, 1));
  const velocity = (done - sumUntil(points, 'done', addDays(end, -window))) / window; // per day
  const remaining = round(Math.max(scope - done, 0));
  const forecast = remaining === 0 ? end : velocity > 0 ? addDays(end, Math.ceil(remaining / velocity)) : null;

  // Future part of the axis: up to the target date and the forecast, at most one window length ahead.
  const horizon = [target, forecast].filter((d) => d && d > end).sort().pop();
  const limit = addDays(end, Math.max(span, 28));
  const future = horizon ? axis(end, horizon < limit ? horizon : limit, step).slice(1) : [];

  if (target) {
    // Ideal line: from what was done at the start to the current scope on the target date.
    const total = daysBetween(start, target);
    for (const d of [...days, ...future]) {
      if (d > target) break;
      series.push({ date: d, line: 'Ideal', value: round(doneAtStart + (scope - doneAtStart) * (daysBetween(start, d) / total)) });
    }
    if (target > end && !future.includes(target) && target <= limit) series.push({ date: target, line: 'Ideal', value: scope });
  }
  if (forecast && forecast > end && remaining > 0) {
    series.push({ date: end, line: 'Forecast', value: done });
    for (const d of future) series.push({ date: d, line: 'Forecast', value: round(Math.min(scope, done + velocity * daysBetween(end, d))) });
  }

  const issues = points.length;
  const unestimated = points.filter((p) => !p.estimated).length;
  return {
    start, end, target, step,
    series: series.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
    summary: {
      issues, unestimated, scope, done, remaining,
      percent: scope ? Math.round((done / scope) * 100) : 0,
      scopeChange: round(scope - scopeAtStart),
      doneInWindow: round(done - doneAtStart),
      velocityPerWeek: round(velocity * 7),
      forecast,
      onTrack: target && forecast ? forecast <= target : null,
    },
  };
}

/** Normalises a saved/entered configuration. */
export function normaliseConfig(cfg = {}, defaultJql = '') {
  const s = (v) => (typeof v === 'string' ? v.trim() : '');
  return {
    jql: s(cfg.jql) || defaultJql,
    measure: s(cfg.measure) || 'count',
    start: isDay(cfg.start) ? cfg.start : '',
    end: isDay(cfg.end) ? cfg.end : '',
    target: isDay(cfg.target) ? cfg.target : '',
    title: s(cfg.title),
  };
}

/** Number custom/system fields usable as a measure, sorted with estimate-like fields first. */
export function numberFields(fields) {
  const est = /story point|estimate|points|effort|size/i;
  return fields
    .filter((f) => f.schema?.type === 'number' && f.id !== 'timeoriginalestimate' && f.searchable !== false)
    .map((f) => ({ id: f.id, name: f.name }))
    .sort((a, b) => (est.test(b.name) - est.test(a.name)) || a.name.localeCompare(b.name));
}
