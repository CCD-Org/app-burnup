// FRG-62: logged work and planned cost (days) beside the burnup. Pure - tested in node.
//   logged  = time logged on the top issue and on every issue found below it (containers such as Epics included -
//             work logged there still burns the budget); when sub-tasks are not searched, each issue's aggregate time
//             (its own + its sub-tasks') is used instead, so sub-task work is never lost nor counted twice
//   planned = the planned-cost field (days) of the top issue when filled, else the sum over the issues below it
export const DEFAULT_HOURS_PER_DAY = 8;
const round1 = (n) => Math.round(n * 10) / 10;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** top: the top issue (null for a JQL scope); all: every issue found (all levels); withSubtasks: sub-tasks were searched. */
export function timeTotals({ top = null, all = [], withSubtasks = true, fieldId = '', hoursPerDay = DEFAULT_HOURS_PER_DAY }) {
  const secondsOf = (i) => (withSubtasks ? num(i.fields?.timespent) : num(i.fields?.aggregatetimespent) ?? num(i.fields?.timespent)) || 0;
  const list = top ? [top, ...all] : all;
  const seconds = list.reduce((s, i) => s + secondsOf(i), 0);
  let planned = null;
  if (fieldId) {
    const topValue = top ? num(top.fields?.[fieldId]) : null;
    if (topValue !== null) planned = topValue;
    else {
      const values = all.map((i) => num(i.fields?.[fieldId])).filter((v) => v !== null);
      planned = values.length ? values.reduce((s, v) => s + v, 0) : null;
    }
  }
  const h = hoursPerDay > 0 ? hoursPerDay : DEFAULT_HOURS_PER_DAY;
  const logged = round1(seconds / 3600 / h);
  return { logged, planned: planned === null ? null : round1(planned), used: planned ? Math.round((logged / planned) * 100) : null, hoursPerDay: h };
}

/** Time fields to request from Jira. */
export const timeFields = (cost) => ['timespent', 'aggregatetimespent', ...(cost?.fieldId ? [cost.fieldId] : [])];

/** "34.5 of 50 planned days logged (69%)" / "34.5 days logged" / null when nothing to show. */
export function timeText(t) {
  if (!t || (!t.logged && t.planned === null)) return null;
  const d = (n) => `${Number.isInteger(n) ? n : n.toFixed(1)} day${n === 1 ? '' : 's'}`;
  const n = (x) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
  return t.planned !== null ? `${n(t.logged)} of ${n(t.planned)} planned day${t.planned === 1 ? '' : 's'} logged${t.used !== null ? ` (${t.used}%)` : ''}` : `${d(t.logged)} logged`;
}
