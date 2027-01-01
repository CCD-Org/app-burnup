// Burnup chart rendered in a UI Kit <Frame>: SVG in the style of Jira's version / release burnup reports.
// Data comes from the UI Kit host over the Events API (the host already computed it with the resolver).
import { events, view } from '@forge/bridge';
import { byLine, dateTicks, dayMs, niceTicks, shortDate, stepArea, stepPath, valueAt } from './scale';
import { burnupSheets, fileName } from './sheets';
import { xlsx } from './xlsx';
import { burnupPptx } from './pptx';

const SVG = 'http://www.w3.org/2000/svg';
const BASE_CLASS = { Scope: 'c-scope', Done: 'c-done', Ideal: 'c-ideal', Forecast: 'c-forecast', Baseline: 'c-baseline' };
const STRAIGHT = new Set(['Ideal', 'Forecast', 'Baseline']);
const EXTRA_CLASSES = ['c-x1', 'c-x2', 'c-x3', 'c-x4', 'c-x5', 'c-x6'];
const M = { top: 28, right: 20, bottom: 30, left: 44 };

const app = document.getElementById('app');
let current = null;
let localId = null;

const el = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (parent) parent.appendChild(n);
  return n;
};
const html = (tag, cls, parent, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  if (parent) parent.appendChild(n);
  return n;
};
const fmt = (v) => (v === null || v === undefined ? '-' : Number.isInteger(v) ? String(v) : v.toFixed(1));

/** Value of a straight (interpolated) line on `date`; null outside it. */
function straightAt(rows, date) {
  const t = dayMs(date);
  for (let i = 0; i < rows.length; i += 1) {
    const a = rows[i];
    if (a.date === date) return a.value;
    const b = rows[i + 1];
    if (b && dayMs(a.date) < t && t < dayMs(b.date)) return Math.round((a.value + ((b.value - a.value) * (t - dayMs(a.date))) / (dayMs(b.date) - dayMs(a.date))) * 10) / 10;
  }
  return null;
}

function classes(lines) {
  let i = 0;
  return Object.fromEntries(lines.map((l) => [l, BASE_CLASS[l] || EXTRA_CLASSES[(i++) % EXTRA_CLASSES.length]]));
}

function render() {
  const data = current;
  app.textContent = '';
  if (!data) return;
  const cls = classes(data.lines);
  const lines = byLine(data.series);
  const width = Math.max(320, app.clientWidth || 600);
  const height = data.height > 0 ? data.height : data.compact ? 280 : 360;
  const pw = width - M.left - M.right;
  const ph = height - M.top - M.bottom;

  // Legend (Atlassian chart style: swatch + label, above the plot).
  const legend = html('div', 'legend', app);
  for (const l of data.lines) {
    const item = html('span', 'legend-item', legend);
    html('span', `swatch ${cls[l]} ${STRAIGHT.has(l) ? 'dashed' : l === 'Done' ? 'area' : ''}`, item);
    html('span', '', item, l);
  }
  if (data.exportable) {
    const group = html('span', 'export-group', legend);
    html('span', 'export-label', group, 'Export');
    const btn = html('button', 'export', group, exportState.busy ? 'Preparing...' : 'Excel');
    btn.type = 'button';
    btn.disabled = exportState.busy;
    btn.title = 'Summary, chart data, issues, scope changes and notes (.xlsx)';
    btn.addEventListener('click', requestExport);
    const ppt = html('button', 'export', group, 'PowerPoint');
    ppt.type = 'button';
    ppt.title = 'Editable chart and summary slide (.pptx)';
    ppt.addEventListener('click', exportPptx);
    if (exportState.error) html('span', 'export-error', legend, exportState.error);
  }

  const dates = data.series.map((p) => p.date);
  const x0 = dayMs(data.start);
  const x1 = dayMs(dates.reduce((m, d) => (d > m ? d : m), data.end));
  const yMax = niceTicks(Math.max(1, ...data.series.map((p) => p.value)), data.compact ? 4 : 5);
  const sx = (t) => M.left + ((t - x0) / Math.max(1, x1 - x0)) * pw;
  const sy = (v) => M.top + ph - (v / yMax.max) * ph;
  const refYear = new Date(x0).getUTCFullYear();

  const svg = el('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': `Burnup chart ${data.start} to ${data.end}` }, app);

  // Grid and axes
  const grid = el('g', { class: 'grid' }, svg);
  for (const v of yMax.ticks) {
    el('line', { x1: M.left, x2: M.left + pw, y1: sy(v), y2: sy(v), class: v === 0 ? 'axis' : 'gridline' }, grid);
    el('text', { x: M.left - 8, y: sy(v) + 4, class: 'tick', 'text-anchor': 'end' }, grid).textContent = fmt(v);
  }
  for (const t of dateTicks(data.start, dates.reduce((m, d) => (d > m ? d : m), data.end), Math.max(3, Math.floor(pw / 90)))) {
    el('text', { x: sx(t), y: M.top + ph + 20, class: 'tick', 'text-anchor': 'middle' }, grid).textContent = shortDate(t, refYear);
  }

  // Monte Carlo range (FRG-52): band between the 50% and 95% dates, ticks at 50 / 85 / 95%
  const mc = data.summary?.monteCarlo;
  if (mc && mc.p50) {
    const xa = Math.max(M.left, sx(dayMs(mc.p50)));
    const xb = Math.min(M.left + pw, sx(dayMs(mc.p95 || mc.p85 || mc.p50)));
    if (xb > xa) el('rect', { x: xa, y: M.top, width: xb - xa, height: ph, class: 'mc-band' }, svg);
    for (const [p, d] of [['50%', mc.p50], ['85%', mc.p85], ['95%', mc.p95]]) {
      if (!d) continue;
      const x = sx(dayMs(d));
      if (x < M.left || x > M.left + pw) continue;
      el('line', { x1: x, x2: x, y1: M.top + ph - 6, y2: M.top + ph, class: 'mc-tick' }, svg);
      el('text', { x, y: M.top + ph - 9, class: 'mc-label', 'text-anchor': 'middle' }, svg).textContent = p;
    }
  }

  // Markers: target date and today
  const marker = (date, label, klass) => {
    const x = sx(dayMs(date));
    if (x < M.left || x > M.left + pw) return;
    el('line', { x1: x, x2: x, y1: M.top - 6, y2: M.top + ph, class: `marker ${klass}` }, svg);
    el('text', { x, y: M.top - 10, class: `marker-label ${klass}`, 'text-anchor': 'middle' }, svg).textContent = label;
  };
  if (data.target) marker(data.target, `Target ${shortDate(dayMs(data.target), refYear)}`, 'm-target');
  if (data.today && data.today !== data.target) marker(data.today, 'Today', 'm-today');

  const pts = (rows) => rows.map((p) => [sx(dayMs(p.date)), sy(p.value)]);
  // Done: filled step area like the "completed" area in Jira's version report
  if (lines.Done) el('path', { d: stepArea(pts(lines.Done), sy(0)), class: `area ${cls.Done}`, 'fill-opacity': 0.14 }, svg);
  for (const l of data.lines) {
    if (!lines[l]) continue;
    const straight = STRAIGHT.has(l);
    const p = pts(lines[l]);
    el('path', { d: straight ? `M${p.map((q) => q.join(',')).join('L')}` : stepPath(p), class: `line ${cls[l]} ${straight ? 'dashed' : ''}`, fill: 'none' }, svg);
  }
  // Predicted completion point at the end of the forecast
  if (lines.Forecast && data.summary?.forecast) {
    const last = lines.Forecast[lines.Forecast.length - 1];
    const [fx, fy] = [sx(dayMs(last.date)), sy(last.value)];
    el('circle', { cx: fx, cy: fy, r: 4, class: `dot ${cls.Forecast}` }, svg);
    if (last.date === data.summary.forecast) {
      el('text', { x: Math.min(fx, M.left + pw - 4), y: fy - 10, class: 'marker-label', 'text-anchor': fx > M.left + pw - 80 ? 'end' : 'middle' }, svg)
        .textContent = `Predicted ${shortDate(dayMs(data.summary.forecast), refYear)}`;
    }
  }

  // Notes (FRG-51): numbered markers on the date axis (1 = oldest, as in the list under the chart)
  const axisDates = [...new Set(dates)].sort();
  const nearest = (day) => axisDates.reduce((best, d) => (Math.abs(dayMs(d) - dayMs(day)) < Math.abs(dayMs(best) - dayMs(day)) ? d : best), axisDates[0]);
  const notes = (data.notes || []).map((n, i) => ({ ...n, n: i + 1, at: nearest(n.day) }));
  for (const n of notes) {
    const x = sx(dayMs(n.day));
    if (x < M.left || x > M.left + pw) continue;
    el('line', { x1: x, x2: x, y1: M.top, y2: M.top + ph, class: 'note-line' }, svg);
    const g = el('g', { class: 'note' }, svg);
    el('circle', { cx: x, cy: M.top + ph, r: 7 }, g);
    el('text', { x, y: M.top + ph + 3.5, 'text-anchor': 'middle' }, g).textContent = String(n.n);
    el('title', {}, g).textContent = `${n.day}: ${n.text}`;
  }

  // Hover: crosshair, dots and tooltip card
  const hover = el('g', { class: 'hover hidden' }, svg);
  const cross = el('line', { y1: M.top, y2: M.top + ph, class: 'crosshair' }, hover);
  const dots = data.lines.map((l) => el('circle', { r: 4, class: `dot ${cls[l]}` }, hover));
  const tip = html('div', 'tooltip hidden', app);
  const hit = el('rect', { x: M.left, y: M.top, width: pw, height: ph, class: 'hit' }, svg);
  const move = (evt) => {
    const box = svg.getBoundingClientRect();
    const px = evt.clientX - box.left;
    const t = x0 + ((px - M.left) / pw) * (x1 - x0);
    let date = axisDates[0];
    for (const d of axisDates) if (Math.abs(dayMs(d) - t) < Math.abs(dayMs(date) - t)) date = d;
    const x = sx(dayMs(date));
    cross.setAttribute('x1', x); cross.setAttribute('x2', x);
    tip.textContent = '';
    html('div', 'tip-title', tip, shortDate(dayMs(date), 0));
    data.lines.forEach((l, i) => {
      const v = lines[l] ? (STRAIGHT.has(l) ? straightAt(lines[l], date) : valueAt(lines[l], date)) : null;
      if (v === null) { dots[i].setAttribute('class', 'hidden'); return; }
      dots[i].setAttribute('class', `dot ${cls[l]}`);
      dots[i].setAttribute('cx', x); dots[i].setAttribute('cy', sy(v));
      const row = html('div', 'tip-row', tip);
      html('span', `swatch ${cls[l]}`, row);
      html('span', 'tip-label', row, l);
      html('span', 'tip-value', row, fmt(v));
    });
    for (const n of notes.filter((x) => x.at === date)) html('div', 'tip-note', tip, `${n.n}. ${n.text}`);
    hover.setAttribute('class', 'hover');
    tip.className = 'tooltip';
    const left = x + 14 + tip.offsetWidth > width ? x - 14 - tip.offsetWidth : x + 14;
    tip.style.left = `${left}px`;
    tip.style.top = `${M.top + legend.offsetHeight}px`;
  };
  hit.addEventListener('mousemove', move);
  hit.addEventListener('mouseleave', () => { hover.setAttribute('class', 'hover hidden'); tip.className = 'tooltip hidden'; });
}

// ---------- Excel export (FRG-55): button here -> host sends issues, summaries, scope changes -> file ----------
const exportState = { busy: false, url: null, file: null, error: null };
function download() {
  const a = document.createElement('a');
  a.href = exportState.url; a.download = exportState.file;
  document.body.appendChild(a); a.click(); a.remove();
}
function requestExport() {
  // file already built for this chart: save it right away (a direct click - also when the first automatic save was blocked)
  if (exportState.url && exportState.for === current) { download(); return; }
  exportState.busy = true; exportState.error = null;
  render();
  events.emit('burnup-chart:export-request', { localId });
}
function onExportData(msg) {
  if (msg?.localId && localId && msg.localId !== localId) return;
  exportState.busy = false;
  if (msg.error || !current) { exportState.error = msg.error || 'Export failed'; render(); return; }
  const bytes = xlsx(burnupSheets({ name: msg.name, data: current, issues: msg.issues, summaries: msg.summaries, changes: msg.changes }));
  if (exportState.url) URL.revokeObjectURL(exportState.url);
  exportState.url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  exportState.file = fileName(msg.name, current.today);
  exportState.for = current;
  download();   // after the host's reply; if the browser blocks it, the next click on the button saves the same file
  render();
}

// ---------- PowerPoint export (FRG-54): everything needed is in the chart data - saved straight from the click ----------
function exportPptx() {
  if (!current) return;
  const bytes = burnupPptx({ name: current.name, data: current });
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }));
  const a = document.createElement('a');
  a.href = url; a.download = fileName(current.name, current.today, 'pptx');
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function main() {
  try { await view.theme.enable(); } catch (e) { /* tokens fall back to light values in CSS */ }
  try { localId = (await view.getContext())?.localId || null; } catch (e) { localId = null; }
  await events.on('burnup-chart:data', (payload) => {
    if (payload?.localId && localId && payload.localId !== localId) return; // another gadget on the same dashboard
    current = payload?.data || null;
    render();
  });
  await events.on('burnup-chart:export-data', onExportData);
  new ResizeObserver(() => current && render()).observe(app);
  await events.emit('burnup-chart:ready', { localId });
}

main();
