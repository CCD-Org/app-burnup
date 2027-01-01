// Snapshot job (FRG-48 v2) - storage and Jira injected (Forge in index.js, fakes in scripts/capacity.mjs).
// Full run (daily trigger, after save): today's issues without changelog -> today's totals; membership diff -> change log.
// First run / changed scope: issues with changelog -> past reconstructed once. Quick run (widget older than an hour):
// one approximate count of issues updated since the last snapshot in the scope's projects; nothing -> only the time is stored;
// something -> today's totals again (membership / change log stay with the daily run).
import { normaliseConfig } from './burnup.js';
import { collect, updatedCount } from './jira-data.js';
import {
  CHANGE_MONTHS, HOUR_MS, addChanges, monthsBack, packHist, unpackHist, decodeMembers, diffMembers, emptyDiff, encodeMembers, historyKey, newHistory, projectsOf, recordDay, totalsOn,
} from './history.js';
import { PREFIX } from './store.js';
import { buildBurnup } from './burnup.js';

export const SNAPSHOT_BUDGET_MS = 600000;

export async function snapshotJob({ kv, rq, id, now = Date.now(), quick = false, budgetMs = SNAPSHOT_BUDGET_MS }) {
  const b = await kv.get(`${PREFIX}${id}`);
  if (!b) return { status: 'missing' };
  const { config, errors } = normaliseConfig(b.config);
  if (errors.length) return { status: 'invalid' };
  const at = new Date(now).toISOString();
  const day = at.slice(0, 10);
  const hist = unpackHist(await kv.get(`hist:${id}`));
  const fresh = !hist || hist.key !== historyKey(config);
  if (quick && !fresh) {
    const age = now - Date.parse(hist.at);
    if (age < HOUR_MS) return { status: 'recent' };   // another viewer already refreshed it
    // hist.projects: stored with the totals, so the check reads nothing else
    if (hist.day === day && (await updatedCount(rq, config.scope, hist.projects, age / 60000 + 5)) === 0) {
      await kv.set(`hist:${id}`, packHist({ ...hist, at }));
      return { status: 'unchanged' };
    }
  }
  const { points, truncated, label, time } = await collect(config, rq, budgetMs, fresh);
  // not stored: missing issues would look as if they had left the scope
  if (truncated) return { status: 'truncated', issues: points.length };
  let next;
  if (fresh) {
    next = newHistory(config, buildBurnup(points, { ...config, today: day }), day, at, label);
  } else {
    next = { ...hist, label };
  }
  const issues = points.length;
  const unestimated = points.filter((p) => !p.estimated).length;
  next = { ...recordDay(next, day, totalsOn(points, config, day), at, { issues, unestimated }), projects: projectsOf(points.map((p) => p.key)),
    time };   // FRG-62: logged / planned days today (widget, issue panel, Confluence)
  // membership and day-by-day scope changes: daily run only (a quick refresh would split the day's diff), written on change
  const prevRaw = fresh ? null : quick ? undefined : await kv.get(`members:${id}`);
  const encoded = encodeMembers(points);
  if (prevRaw !== undefined && encoded !== prevRaw) {
    await kv.set(`members:${id}`, encoded);
    if (!fresh) {
      const diff = diffMembers(decodeMembers(prevRaw), points);
      if (!emptyDiff(diff)) {
        const mk = `changes:${id}:${day.slice(0, 7)}`;
        const month = await kv.get(mk);
        // first change of a month: the month that left the retention window goes
        if (!month) await kv.delete(`changes:${id}:${monthsBack(day, CHANGE_MONTHS + 1)[CHANGE_MONTHS]}`);
        await kv.set(mk, addChanges(month, day, diff));
      }
    }
  }
  await kv.set(`hist:${id}`, packHist(next));
  return { status: fresh ? 'created' : 'updated', issues };
}
