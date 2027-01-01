// Baselines (FRG-50) and notes (FRG-51): stored in the burnup itself (read with it anyway - no extra storage reads).
// Pure logic, no Forge imports.
import { addDays, daysBetween, isDay } from './burnup.js';

export const MAX_BASELINES = 5;
export const MAX_NOTES = 50;
export const NOTE_CHARS = 200;
export const NAME_CHARS = 60;

const num = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : 0);
const day = (v) => (isDay(v) ? v : null);
export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Baseline = the plan frozen on `day`: scope and done then, target and predicted completion then. */
export function normaliseBaseline(input, today) {
  const d = day(input?.day) || today;
  return {
    id: String(input?.id || newId()).slice(0, 20),
    name: String(input?.name || '').trim().slice(0, NAME_CHARS) || `Baseline ${d}`,
    day: d,
    scope: num(input?.scope),
    done: num(input?.done),
    target: day(input?.target),
    forecast: day(input?.forecast),
  };
}

export function normaliseNote(input, today) {
  const text = String(input?.text || '').trim().slice(0, NOTE_CHARS);
  return text ? { id: String(input?.id || newId()).slice(0, 20), day: day(input?.day) || today, text } : null;
}

/** New list with `item` added (newest kept when over the limit), sorted by day. */
export const addItem = (list, item, max) => [...(list || []), item].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)).slice(-max);
export const removeItem = (list, id) => (list || []).filter((x) => x.id !== id);

/** The baseline's planned completion: its target, else what was predicted then. */
export const baselineEnd = (b) => b.target || b.forecast || null;

/**
 * Chart + baseline: a 'Baseline' line from (baseline day, done then) to (planned completion, scope then) - or flat at
 * the baseline scope without a plan date - and summary.baseline: scope change and slip against it.
 */
export function withBaseline(chart, baseline) {
  if (!baseline || !chart?.series) return chart;
  const end = baselineEnd(baseline);
  const from = baseline.day < chart.start ? chart.start : baseline.day;
  const valueOn = (d) => {
    if (!end || end <= baseline.day) return baseline.scope;
    const f = Math.min(1, Math.max(0, daysBetween(baseline.day, d) / daysBetween(baseline.day, end)));
    return Math.round((baseline.done + (baseline.scope - baseline.done) * f) * 100) / 100;
  };
  const to = end && end > from ? end : chart.end > from ? chart.end : addDays(from, 1);
  const points = [{ date: from, line: 'Baseline', value: valueOn(from) }, { date: to, line: 'Baseline', value: valueOn(to) }];
  const s = chart.summary;
  const slip = end && s.forecast ? daysBetween(end, s.forecast) : null;
  const lines = [...chart.lines];
  lines.splice(lines.indexOf('Done') + 1, 0, 'Baseline');
  return {
    ...chart,
    lines,
    series: [...chart.series, ...points].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
    baseline,
    summary: {
      ...s,
      baseline: {
        name: baseline.name,
        day: baseline.day,
        end,
        scopeChange: Math.round((s.scope - baseline.scope) * 100) / 100,
        scopePercent: baseline.scope ? Math.round(((s.scope - baseline.scope) / baseline.scope) * 100) : null,
        slipDays: s.remaining === 0 ? null : slip,
      },
    },
  };
}
