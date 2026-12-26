import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import { MEASURES, buildBurnup, normaliseConfig, numberFields, toPoint } from './lib/burnup';

const PAGE = 1000;
const MAX_ISSUES = 20000;
const TIME_BUDGET_MS = 20000;

const resolver = new Resolver();

// All Jira calls as the viewer: the chart only counts issues the viewer may see.
async function jira(method, path, body) {
  const res = await api.asUser().requestJira(path, {
    method,
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const msg = [...(data.errorMessages || []), ...Object.values(data.errors || {})].join('; ');
    throw new Error(msg || `Jira HTTP ${res.status}`);
  }
  return data;
}

async function measures() {
  const fields = await jira('GET', route`/rest/api/3/field`);
  return [
    { value: 'count', label: MEASURES.count.label },
    { value: 'timeoriginalestimate', label: `${MEASURES.timeoriginalestimate.label} (hours)` },
    ...numberFields(fields).map((f) => ({ value: f.id, label: f.name })),
  ];
}

async function validate(jql) {
  const p = await jira('POST', route`/rest/api/3/jql/parse?validation=strict`, { queries: [jql] });
  const errors = p.queries?.[0]?.errors || [];
  return errors.length ? errors.join('; ') : null;
}

async function search(jql, measure) {
  const fields = ['created', 'resolutiondate', 'statuscategorychangedate', 'updated', 'status'];
  if (measure !== 'count') fields.push(measure);
  const issues = [];
  const started = Date.now();
  let nextPageToken;
  do {
    const page = await jira('POST', route`/rest/api/3/search/jql`, { jql, fields, maxResults: PAGE, ...(nextPageToken ? { nextPageToken } : {}) });
    issues.push(...(page.issues || []));
    nextPageToken = page.nextPageToken;
    if (issues.length >= MAX_ISSUES || Date.now() - started > TIME_BUDGET_MS) return { issues, truncated: Boolean(nextPageToken) };
  } while (nextPageToken);
  return { issues, truncated: false };
}

resolver.define('getMeasures', async () => {
  try {
    return { measures: await measures() };
  } catch (e) {
    return { measures: [{ value: 'count', label: MEASURES.count.label }], error: String(e.message || e) };
  }
});

resolver.define('getBurnup', async ({ payload, context }) => {
  const project = context.extension?.project?.key;
  const cfg = normaliseConfig(payload?.config, project ? `project = "${project}"` : '');
  if (!cfg.jql) return { error: 'Enter a JQL query that selects the work to track.' };
  try {
    const invalid = await validate(cfg.jql);
    if (invalid) return { error: `JQL: ${invalid}` };
    const { issues, truncated } = await search(cfg.jql, cfg.measure);
    const today = new Date().toISOString().slice(0, 10);
    const chart = buildBurnup(issues.map((i) => toPoint(i, cfg.measure)), { ...cfg, today });
    const all = await measures().catch(() => []);
    const label = all.find((m) => m.value === cfg.measure)?.label || cfg.measure;
    return { config: cfg, measureLabel: label, unit: cfg.measure === 'count' ? 'issues' : cfg.measure === 'timeoriginalestimate' ? 'h' : '', truncated, ...chart };
  } catch (e) {
    return { error: String(e.message || e) };
  }
});

export const handler = resolver.getDefinitions();
