// Excel export of a burnup (FRG-55). Pure - tested in node. Numbers stay numbers, dates as YYYY-MM-DD text.
const KIND = { added: 'Added', removed: 'Removed', estimate: 'Re-estimated' };
const v = (x) => (x === null || x === undefined ? '' : x);

/**
 * { name, data (chart with summary, lines, series, notes, baseline), issues: [{ key, value, estimated, status }],
 *   summaries: { KEY: summary }, changes: { rows, cut } | null } -> [{ name, rows }]
 */
export function burnupSheets({ name, data, issues = [], summaries = {}, changes = null }) {
  const s = data.summary;
  const mc = s.monteCarlo;
  const b = s.baseline;
  const summary = [['Burnup', name || ''],
    ['Measure', data.measureLabel || ''],
    ['Period', `${data.start} - ${data.end}`],
    ['Issues in scope', s.issues],
    ['Scope', s.scope], ['Done', s.done], ['Remaining', s.remaining], ['Done %', s.percent],
    ...s.extra.map((l) => [l.name, l.value]),
    ['Scope change since start', s.scopeChange],
    ['Velocity / week (last 4 weeks)', s.velocityPerWeek],
    ['Predicted (current velocity)', v(s.forecast)],
    ...(mc ? [['Monte Carlo 50%', v(mc.p50)], ['Monte Carlo 85%', v(mc.p85)], ['Monte Carlo 95%', v(mc.p95)],
      ...(mc.chanceByTarget !== null ? [['Chance by target %', mc.chanceByTarget]] : [])] : []),
    ...(data.target ? [['Target', data.target]] : []),
    ...(data.time ? [['Logged (days)', data.time.logged], ...(data.time.planned !== null ? [['Planned cost (days)', data.time.planned], ['Budget used %', v(data.time.used)]] : []),
      ['Hours per day', data.time.hoursPerDay]] : []),
    ...(b ? [['Baseline', `${b.name} (${b.day})`], ['Scope vs baseline', b.scopeChange], ['Planned completion (baseline)', v(b.end)],
      ['Slip vs baseline (days)', v(b.slipDays)]] : []),
    ['Daily totals since', data.history ? data.history.since : ''],
    ['Exported', data.today]];
  const sheets = [{ name: 'Summary', rows: [['Figure', 'Value'], ...summary.slice(0)] }];

  const dates = [...new Set(data.series.map((p) => p.date))].sort();
  const at = new Map(data.series.map((p) => [`${p.line}|${p.date}`, p.value]));
  sheets.push({ name: 'Burnup', rows: [['Date', ...data.lines], ...dates.map((d) => [d, ...data.lines.map((l) => v(at.get(`${l}|${d}`)))])] });

  if (issues.length) {
    sheets.push({ name: 'Issues', rows: [['Key', 'Type', 'Summary', 'Status', data.measureLabel || 'Value', 'Estimated'],
      ...issues.map((i) => [i.key, i.type || '', summaries[i.key] || '', i.status || '', i.value, i.estimated ? 'yes' : 'no (default value)'])] });
  }
  if (changes) {
    const seen = changes.rows.filter((r) => summaries[r.key] !== undefined);
    const rows = [['Date', 'Change', 'Key', 'Summary', 'From', 'To'],
      ...seen.map((r) => [r.day, KIND[r.kind], r.key, summaries[r.key], v(r.from), v(r.to)])];
    const hidden = changes.rows.length - seen.length;
    if (hidden) rows.push(['', `${hidden} changes to issues you cannot see (or deleted) not listed`, '', '', '', '']);
    sheets.push({ name: 'Scope changes', rows });
  }
  if (data.notes?.length) sheets.push({ name: 'Notes', rows: [['Date', 'Note'], ...data.notes.map((n) => [n.day, n.text])] });
  return sheets;
}

export const fileName = (name, day, ext = 'xlsx') => `burnup-${String(name || 'chart').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60) || 'chart'}-${day}.${ext}`;
