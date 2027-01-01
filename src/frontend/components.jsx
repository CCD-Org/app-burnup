import React, { useEffect, useMemo, useState } from 'react';
import {
  Box, Button, Checkbox, DatePicker, DynamicTable, Frame, Heading, Inline, Label, Lozenge, Modal, ModalBody, ModalFooter, ModalHeader, ModalTitle,
  ModalTransition, ProgressBar, RadioGroup, SectionMessage, Select,
  Spinner, Stack, Text, TextArea, Textfield, Tooltip, UserPicker, useProductContext, xcss,
} from '@forge/react';
import { events, invoke, requestJira } from '@forge/bridge';
import { advancedChanges, levelsLabel, normaliseConfig } from '../lib/burnup';
import { BROWSER_BUDGET_MS, compute, jiraClient } from '../lib/jira-data';
import { chartFromHistory, unpackHist } from '../lib/history';
import { withBaseline } from '../lib/plan';
import { timeText } from '../lib/time';

// FRG-48: the chart is computed here, in the browser, as the viewer (no Forge function compute); the widget draws the
// stored daily totals (getEmbedded) - Jira is not called per widget view.
export const browserJira = jiraClient(requestJira);
const todayUtc = () => new Date().toISOString().slice(0, 10);

async function loadChart({ id, config, embedded, asOf }) {
  if (embedded) {
    // FRG-56: in Confluence the totals come from the copy in Jira app properties (getForMacro), optionally as of a date
    const r = await call(embedded === 'confluence' ? 'getForMacro' : 'getEmbedded', { id, asOf });
    if (r.error) return r;
    const h = unpackHist(r.hist);
    if (!h) return { pending: true };
    return { ...chartFromHistory(h, r.config), measureLabel: h.label, history: { since: h.since, at: h.at }, embedded: true,
      baselines: r.baseline ? [r.baseline] : [], notes: r.notes || [] };
  }
  let cfg = config;
  let hist = null;
  let saved = null;
  if (id) {
    const r = await call('getBurnup', { id });
    if (r.error) return r;
    saved = r.burnup;
    cfg = saved.config;
    hist = unpackHist(r.hist);
  }
  const { config: norm, errors } = normaliseConfig(cfg);
  if (errors.length) return { error: errors.join(' ') };
  return { ...(await compute(norm, browserJira, hist, todayUtc(), BROWSER_BUDGET_MS)), baselines: saved?.baselines || [], notes: saved?.notes || [],
    name: saved?.name || 'preview' };
}

// Form sections in the Jira style: a heading and fields, no boxes.
const CARD = xcss({ paddingBlock: 'space.100' });
const WIDE = xcss({ minWidth: '320px' });
const FIGURE = xcss({ minWidth: '120px' });

export const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const niceDate = (d) => (d ? `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}` : '');

export const call = (name, payload) => invoke(name, payload).catch((e) => ({ error: String(e?.message || e) }));

/** FRG-57: paid app - a lapsed license (license.active === false; no license object in development / free) blocks the app. */
export const useLicenseBlock = () => {
  const context = useProductContext();
  return context?.license?.active === false;
};

export const LicenseMessage = () => (
  <SectionMessage appearance="warning" title="Burnup license not active">
    <Text>The license for the Burnup app on this site has expired or was cancelled. A Jira admin can renew it in Apps &gt; Manage apps. Saved burnups are kept.</Text>
  </SectionMessage>
);

export const Errors = ({ title = 'Burnup', errors }) => (errors && errors.length
  ? <SectionMessage appearance="error" title={title}>{errors.map((e) => <Text key={e}>{e}</Text>)}</SectionMessage>
  : null);

/** Key figure in the style of the Jira release page: small subtle label above a larger value. */
const Figure = ({ label, value, hint }) => {
  const body = (
    <Box xcss={FIGURE}>
      <Stack space="space.050">
        <Text size="small" color="color.text.subtle">{label}</Text>
        <Heading size="small" as="span">{value}</Heading>
      </Stack>
    </Box>
  );
  return hint ? <Tooltip content={hint}>{body}</Tooltip> : body;
};

// ---------- chart ----------

/** Sends the computed chart to the Frame app (static/chart) - on load and whenever the Frame says it is ready. */
const useChartFrame = (payload, onExport) => {
  const context = useProductContext();
  const localId = context?.localId;
  useEffect(() => {
    if (!payload || !context) return undefined;
    const mine = (msg) => !msg?.localId || !localId || msg.localId === localId;
    const send = () => events.emit('burnup-chart:data', { localId, data: payload });
    const sub = events.on('burnup-chart:ready', (msg) => { if (mine(msg)) send(); });
    // FRG-55: the Frame asks for the export data (button click there), builds the .xlsx and downloads it
    const exp = onExport ? events.on('burnup-chart:export-request', (msg) => {
      if (!mine(msg)) return;
      onExport().then((extra) => events.emit('burnup-chart:export-data', { localId, ...extra }))
        .catch((e) => events.emit('burnup-chart:export-data', { localId, error: String(e?.message || e) }));
    }) : null;
    send();
    return () => { sub.then((s) => s.unsubscribe()); if (exp) exp.then((s) => s.unsubscribe()); };
  }, [payload, localId]);
};

/** Summaries of the keys the viewer can see (bulk fetch skips the rest). */
export async function issueSummaries(keys) {
  const out = {};
  const list = [...new Set(keys)];
  for (let i = 0; i < list.length; i += 100) {
    const r = await browserJira('POST', '/rest/api/3/issue/bulkfetch', { issueIdsOrKeys: list.slice(i, i + 100), fields: ['summary'] });
    for (const x of r.issues || []) out[x.key] = x.fields?.summary || '';
  }
  return out;
}

const DataTable = ({ data }) => {
  const dates = [...new Set(data.series.map((p) => p.date))].sort();
  const value = (line, date) => data.series.find((p) => p.line === line && p.date === date)?.value;
  return (
    <DynamicTable
      head={{ cells: [{ key: 'date', content: 'Date' }, ...data.lines.map((l) => ({ key: l, content: l }))] }}
      rows={dates.map((d) => ({ key: d, cells: [{ key: 'date', content: niceDate(d) }, ...data.lines.map((l) => ({ key: l, content: value(l, d) === undefined ? '' : fmt(value(l, d)) }))] }))}
      rowsPerPage={15}
    />
  );
};

// fitHeight (dashboard widget): the whole chart block fits this many px - header, legend and plot, no footer, no scrollbar.
const HEADER_PX = 36;
const GAP_PX = 16;
const LEGEND_PX = 28;
const SAFETY_PX = 14;
const MIN_PLOT_PX = 110;
const plotHeight = (fitHeight) => (fitHeight
  ? Math.max(MIN_PLOT_PX, Math.floor(fitHeight - HEADER_PX - GAP_PX - LEGEND_PX - SAFETY_PX))
  : undefined);

/** Chart of a saved burnup (id) or of an unsaved configuration (config). */
// ---------- baselines (FRG-50) ----------

const NONE = '__none__';

const BaselineBar = ({ id, data, editable, selected, onSelect, onChange }) => {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const list = data.baselines || [];
  const options = [{ value: NONE, label: 'No baseline' }, ...[...list].reverse().map((b) => ({ value: b.id, label: `${b.name} (${niceDate(b.day)})` }))];
  const s = data.summary;
  const save = async () => {
    setBusy(true);
    const r = await call('addBaseline', { id, baseline: { name, day: data.today, scope: s.scope, done: s.done, target: data.target, forecast: s.forecast } });
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    setOpen(false); setName(''); setError(null);
    onChange(r.baselines, r.added);
  };
  const remove = async () => {
    const r = await call('deleteBaseline', { id, baselineId: selected });
    if (r.error) { setError(r.error); return; }
    onChange(r.baselines, null);
  };
  if (!list.length && !editable) return null;
  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        {list.length > 0 && (
          <Box xcss={WIDE}>
            <Select inputId="baseline-pick" spacing="compact" options={options} value={options.find((o) => o.value === (selected || NONE))}
              onChange={(o) => onSelect(o.value === NONE ? NONE : o.value)} />
          </Box>
        )}
        {editable && <Button spacing="compact" onClick={() => setOpen(true)}>Set baseline</Button>}
        {editable && selected && selected !== NONE && <Button spacing="compact" appearance="subtle" onClick={remove}>Delete baseline</Button>}
      </Inline>
      {error && <Errors errors={[error]} />}
      <ModalTransition>
        {open && (
          <Modal onClose={() => setOpen(false)}>
            <ModalHeader><ModalTitle>Set baseline</ModalTitle></ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                <Text>{`Freezes today's plan: scope ${fmt(s.scope)}, done ${fmt(s.done)}${data.target ? `, target ${niceDate(data.target)}` : ''}${s.forecast ? `, predicted ${niceDate(s.forecast)}` : ''}. The chart then shows how scope and the predicted date moved against it.`}</Text>
                <Label labelFor="baseline-name">Name</Label>
                <Textfield id="baseline-name" value={name} placeholder={`Baseline ${niceDate(data.today)}`} onChange={(e) => setName(e.target.value)} />
                <Text size="small" color="color.text.subtle">{`Up to 5 baselines; the oldest is dropped when you add a sixth.`}</Text>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" onClick={() => setOpen(false)}>Cancel</Button>
              <Button appearance="primary" isDisabled={busy} onClick={save}>Save baseline</Button>
            </ModalFooter>
          </Modal>
        )}
      </ModalTransition>
    </Stack>
  );
};

// ---------- notes (FRG-51) ----------

const NotesBar = ({ id, data, editable, onChange }) => {
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState(data.today);
  const [text, setText] = useState('');
  const [error, setError] = useState(null);
  const notes = data.notes || [];
  const add = async () => {
    const r = await call('addNote', { id, note: { day, text } });
    if (r.error) { setError(r.error); return; }
    setOpen(false); setText(''); setError(null);
    onChange(r.notes);
  };
  const remove = async (noteId) => {
    const r = await call('deleteNote', { id, noteId });
    if (r.error) { setError(r.error); return; }
    onChange(r.notes);
  };
  if (!notes.length && !editable) return null;
  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center" spread="space-between">
        <Heading size="xsmall" as="h3">{`Notes${notes.length ? ` (${notes.length})` : ''}`}</Heading>
        {editable && <Button spacing="compact" onClick={() => { setDay(data.today); setOpen(true); }}>Add note</Button>}
      </Inline>
      {!notes.length && <Text size="small" color="color.text.subtle">Mark events on the chart: scope added by the client, a holiday, a blocked week.</Text>}
      {[...notes].reverse().map((n, i) => (
        <Inline key={n.id} space="space.100" alignBlock="center">
          <Lozenge>{String(notes.length - i)}</Lozenge>
          <Text color="color.text.subtle">{niceDate(n.day)}</Text>
          <Text>{n.text}</Text>
          {editable && <Button appearance="subtle" spacing="compact" onClick={() => remove(n.id)}>Delete</Button>}
        </Inline>
      ))}
      {error && <Errors errors={[error]} />}
      <ModalTransition>
        {open && (
          <Modal onClose={() => setOpen(false)}>
            <ModalHeader><ModalTitle>Add note</ModalTitle></ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                <Label labelFor="note-day">Date</Label>
                <DatePicker id="note-day" value={day} onChange={(v) => setDay(v)} />
                <Label labelFor="note-text">Note</Label>
                <TextArea id="note-text" value={text} maxLength={200} placeholder="What happened on this day?" onChange={(e) => setText(e.target.value)} />
                <Text size="small" color="color.text.subtle">Everyone who can see this burnup sees its notes, also on dashboards.</Text>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" onClick={() => setOpen(false)}>Cancel</Button>
              <Button appearance="primary" isDisabled={!text.trim()} onClick={add}>Add note</Button>
            </ModalFooter>
          </Modal>
        )}
      </ModalTransition>
    </Stack>
  );
};

const slipText = (d) => (d === null || d === undefined ? '-' : d === 0 ? 'On plan' : d > 0 ? `${d} days late` : `${-d} days early`);

export const BurnupChart = ({ id, config, compact = false, embedded = false, fitHeight, editable = false, asOf = '' }) => {
  const [raw, setData] = useState(null);
  const [table, setTable] = useState(false);
  const [details, setDetails] = useState(false);   // FRG-60: key figures first, the rest on request
  const [baselineId, setBaselineId] = useState(null);   // null = newest, NONE = hidden
  const pickBaseline = (d) => {
    const list = d?.baselines || [];
    if (baselineId === NONE) return null;
    return list.find((b) => b.id === baselineId) || list[list.length - 1] || null;
  };
  const data = useMemo(() => (raw && !raw.error && raw.series ? withBaseline(raw, pickBaseline(raw)) : raw), [raw, baselineId]);
  const dep = `${id || JSON.stringify(config)}|${asOf}`;
  useEffect(() => {
    setData(null);
    let live = true;
    loadChart({ id, config, embedded, asOf }).catch((e) => ({ error: String(e?.message || e) })).then((d) => { if (live) setData(d); });
    return () => { live = false; };
  }, [dep]);
  const ok = data && !data.error && data.summary?.issues > 0;
  const height = plotHeight(fitHeight);
  // the Frame gets the chart without the issue list (kept here; sent only for an export); export only on the app page
  const exportable = ok && !embedded && !compact;
  const payload = useMemo(() => (ok ? { ...data, issues: undefined, compact, height, exportable } : null), [data, compact, height, exportable]);
  useChartFrame(payload, exportable ? async () => {
    const changes = id ? await call('getChanges', { id, months: 25 }) : null;
    const rows = changes && !changes.error ? changes : null;
    const summaries = await issueSummaries([...(data.issues || []).map((i) => i.key), ...(rows ? rows.rows.map((r) => r.key) : [])]);
    return { name: data.name, issues: data.issues || [], summaries, changes: rows };
  } : null);

  if (!data) return <Spinner label="Loading issues and status history" />;
  if (data.error) return <Errors errors={[data.error]} />;
  if (data.pending) return <SectionMessage appearance="information" title="Preparing the chart"><Text>The first snapshot of this burnup is being taken. Reload the page in a minute.</Text></SectionMessage>;
  const s = data.summary;
  if (!s.issues) return <SectionMessage appearance="information" title="No issues"><Text>{embedded ? 'The scope has no issues.' : 'The scope has no issues you can see.'}</Text></SectionMessage>;
  const forecast = s.remaining === 0 ? 'Complete' : s.forecast ? niceDate(s.forecast) : 'No progress';
  return (
    <Stack space="space.200">
      <Stack space="space.075">
        <Inline space="space.100" alignBlock="center" spread="space-between">
          <Text>{`${fmt(s.done)} of ${fmt(s.scope)} ${data.measureLabel === 'Issue count' ? 'issues' : data.measureLabel.toLowerCase()} done`
            + (data.embedded && data.history ? ` - as of ${niceDate(data.history.at.slice(0, 10))} ${data.history.at.slice(11, 16)} UTC` : '')}</Text>
          {data.target && s.onTrack !== null && (
            <Lozenge appearance={s.onTrack ? 'success' : 'removed'} isBold>{s.onTrack ? 'On track' : 'Behind target'}</Lozenge>
          )}
        </Inline>
        <ProgressBar value={s.scope ? s.done / s.scope : 0} appearance={s.remaining === 0 ? 'success' : 'default'} ariaLabel="Done of scope" />
        {timeText(data.time) && (
          // FRG-62: logged work beside the burnup; against the planned cost when a field is chosen
          <Stack space="space.050">
            <Inline space="space.100" alignBlock="center" spread="space-between">
              <Text size="small">{`Time: ${timeText(data.time)}`}</Text>
              {data.time.used !== null && data.time.used > 100 && <Lozenge appearance="removed">Over budget</Lozenge>}
            </Inline>
            {data.time.planned ? <ProgressBar value={Math.min(1, data.time.logged / data.time.planned)} appearance={data.time.used > 100 ? 'danger' : 'default'} ariaLabel="Logged of planned time" /> : null}
          </Stack>
        )}
      </Stack>
      {!compact && (
        <Stack space="space.100">
          <Inline space="space.300" shouldWrap alignBlock="end">
            <Figure label="Done" value={`${s.percent}%`} />
            <Figure label="Remaining" value={fmt(s.remaining)} />
            {s.monteCarlo
              ? <Figure label="Likely done by" value={niceDate(s.monteCarlo.p85)} hint={`85% of ${s.monteCarlo.runs} Monte Carlo simulations from the last ${s.monteCarlo.weeks} weeks of throughput finish by then. 50%: ${niceDate(s.monteCarlo.p50)}, 95%: ${s.monteCarlo.p95 ? niceDate(s.monteCarlo.p95) : 'over 5 years'}.`} />
              : <Figure label="Likely done by" value={forecast} hint="At the current velocity (average of the last 4 weeks)" />}
            {data.target && (s.monteCarlo && s.monteCarlo.chanceByTarget !== null
              ? <Figure label={`Chance by ${niceDate(data.target)}`} value={`${s.monteCarlo.chanceByTarget}%`} hint="Share of simulations that finish by the target date" />
              : <Figure label="Target" value={niceDate(data.target)} />)}
            <Button appearance="subtle" spacing="compact" onClick={() => setDetails(!details)}>{details ? 'Hide details' : 'Show details'}</Button>
          </Inline>
          {details && (
            <Inline space="space.300" shouldWrap>
              {s.extra.map((l) => <Figure key={l.name} label={l.name} value={fmt(l.value)} />)}
              <Figure label="Scope change" value={`${s.scopeChange >= 0 ? '+' : ''}${fmt(s.scopeChange)}`} hint={`Since ${niceDate(data.start)}`} />
              <Figure label="Velocity / week" value={fmt(s.velocityPerWeek)} hint="Done line, average of the last 4 weeks" />
              {s.monteCarlo && <Figure label="Predicted (velocity)" value={forecast} hint="At the current velocity (average of the last 4 weeks)" />}
              {data.target && s.monteCarlo && s.monteCarlo.chanceByTarget !== null && <Figure label="Target" value={niceDate(data.target)} />}
              {s.baseline && <Figure label="Scope vs baseline" value={`${s.baseline.scopeChange >= 0 ? '+' : ''}${fmt(s.baseline.scopeChange)}${s.baseline.scopePercent !== null ? ` (${s.baseline.scopePercent >= 0 ? '+' : ''}${s.baseline.scopePercent}%)` : ''}`} hint={`Against ${s.baseline.name} of ${niceDate(s.baseline.day)}`} />}
              {s.baseline && s.baseline.end && <Figure label="Vs baseline plan" value={slipText(s.baseline.slipDays)} hint={`Predicted date against ${niceDate(s.baseline.end)} planned in ${s.baseline.name}`} />}
            </Inline>
          )}
        </Stack>
      )}
      {!compact && id && !embedded && (
        <BaselineBar id={id} data={data} editable={editable} selected={pickBaseline(raw)?.id || NONE}
          onSelect={setBaselineId} onChange={(baselines, added) => { setData({ ...raw, baselines }); setBaselineId(added); }} />
      )}
      {table ? <DataTable data={data} /> : <Frame resource="chart" />}
      {!fitHeight && <Inline space="space.100" alignBlock="center" spread="space-between">
        <Text size="small" color="color.text.subtlest">
          {`${data.measureLabel}. ${s.issues} issues; status lines from each issue's history. `
            // FRG-48: since the first daily snapshot Scope follows real scope changes and estimates keep their history
            + (data.history
              ? `Daily totals since ${niceDate(data.history.since)}: issues that left the scope stay in the past, estimates as they were on each day; before that reconstructed from the issues' history.`
              : 'Scope from creation date; estimates are current values (daily totals start after the burnup is saved).')
            + (data.embedded && data.history ? ` As of ${data.history.at.slice(0, 16).replace('T', ' ')} UTC.` : '')
            + (s.unestimated ? ` ${s.unestimated} without estimate use the default value.` : '')
            + (data.truncated ? ' Not all issues were loaded - narrow the scope.' : '')}
        </Text>
        <Button appearance="subtle" spacing="compact" onClick={() => setTable(!table)}>{table ? 'View as chart' : 'View as table'}</Button>
      </Inline>}
      {!compact && id && !embedded && <NotesBar id={id} data={data} editable={editable} onChange={(notes) => setData({ ...raw, notes })} />}
    </Stack>
  );
};

// ---------- editor ----------

const pick = (options, ids) => options.filter((o) => ids.includes(o.value));
const values = (sel) => (Array.isArray(sel) ? sel : sel ? [sel] : []).map((o) => o.value);

export const emptyBurnup = (meta) => ({
  name: '',
  config: {
    scope: { type: 'issue', issueKey: '', includeSubtasks: false, filterJql: '', jql: '', levels: [0] },
    measure: { type: 'count', fieldId: '' },
    unestimated: 0,
    doneStatuses: meta?.defaultDone || [],
    lines: [],
    start: '', end: '', target: '',
    cost: { fieldId: '', hoursPerDay: 8 },
  },
});

const SIMPLE_MEASURES = [{ value: 'count', label: 'Issues' }, { value: 'storyPoints', label: 'Story points' }];
const KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/;

/**
 * FRG-60: simple by default - the top issue, measure, target date and an optional name; everything else is in
 * "Advanced settings" with defaults that fit most teams (story level, Jira's Done category, whole history).
 */
export const BurnupEditor = ({ initial, onSaved, onCancel }) => {
  const [meta, setMeta] = useState(null);
  const [name, setName] = useState(initial.name || '');
  const [cfg, setCfg] = useState(initial.config);
  const [errors, setErrors] = useState([]);
  const [preview, setPreview] = useState(null);
  const [saving, setSaving] = useState(false);
  const [advanced, setAdvanced] = useState(null);   // null = decide once meta is known

  useEffect(() => {
    call('getMeta').then((m) => {
      setMeta(m);
      if (!initial.id && !initial.config.doneStatuses.length && m.defaultDone) setCfg((c) => ({ ...c, doneStatuses: m.defaultDone }));
      // an existing burnup with non-default settings opens them, so nothing is hidden by surprise
      if (initial.id) setAdvanced(advancedChanges(initial.config, m.defaultDone || []).length > 0);
    });
  }, []);
  if (!meta) return <Spinner label="Loading statuses and fields" />;
  if (meta.error) return <Errors errors={[meta.error]} />;

  const set = (patch) => { setCfg({ ...cfg, ...patch }); setPreview(null); };
  const setScope = (patch) => set({ scope: { ...cfg.scope, ...patch } });
  const setMeasure = (patch) => set({ measure: { ...cfg.measure, ...patch } });
  const setLine = (i, patch) => set({ lines: cfg.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const fieldOptions = meta.fields.map((f) => ({ value: f.id, label: f.name }));
  // FRG-59: burnups saved before the level choice count every level (sub-tasks as set) - shown that way until saved
  const levels = cfg.scope.levels || (meta.levels || []).map((l) => l.level).filter((l) => l !== -1 || cfg.scope.includeSubtasks);
  const toggleLevel = (level, on) => setScope({ levels: on ? [...new Set([...levels, level])] : levels.filter((l) => l !== level) });
  const changed = advancedChanges(cfg, meta.defaultDone || []);
  const showAdvanced = advanced === null ? false : advanced;
  const isJql = cfg.scope.type === 'jql';

  /** Empty name: "KEY summary" of the top issue (read as the user), else the query. */
  const autoName = async () => {
    if (name.trim()) return name.trim();
    if (!isJql && KEY_RE.test(cfg.scope.issueKey.trim().toUpperCase())) {
      const key = cfg.scope.issueKey.trim().toUpperCase();
      const issue = await browserJira('GET', `/rest/api/3/issue/${key}?fields=summary`).catch(() => null);
      return issue ? `${key} ${issue.fields?.summary || ''}`.trim().slice(0, 120) : key;
    }
    return isJql ? cfg.scope.jql.slice(0, 80) : '';
  };
  const save = async () => {
    setSaving(true);
    const finalName = await autoName();
    const r = await call('saveBurnup', { id: initial.id, name: finalName, config: cfg });
    setSaving(false);
    if (r.errors || r.error) setErrors(r.errors || [r.error]);
    else onSaved(r.burnup);
  };

  const summary = [
    isJql ? 'JQL scope' : null,
    `counting ${cfg.scope.levels ? levelsLabel(levels) : 'all levels'}`,
    changed.includes('Done statuses') ? `Done = ${cfg.doneStatuses.length} chosen statuses` : 'Done = Jira\'s Done statuses',
    cfg.lines.length ? `${cfg.lines.length} status line${cfg.lines.length > 1 ? 's' : ''}` : null,
    cfg.start || cfg.end ? `${cfg.start || 'first issue'} - ${cfg.end || 'today'}` : 'whole history',
    cfg.cost?.fieldId ? `planned cost: ${fieldOptions.find((o) => o.value === cfg.cost.fieldId)?.label || cfg.cost.fieldId}` : 'logged time summed',
  ].filter(Boolean).join(' · ');

  return (
    <Stack space="space.200">
      <Errors title="Cannot save" errors={errors} />

      <Box xcss={CARD}>
        <Stack space="space.150">
          {isJql ? (
            <SectionMessage appearance="information" title="Tracking a JQL query">
              <Text>{cfg.scope.jql || 'Enter the query in Advanced settings.'}</Text>
            </SectionMessage>
          ) : (
            <Stack space="space.050">
              <Label labelFor="b-top">What do you want to track?</Label>
              <Textfield id="b-top" value={cfg.scope.issueKey} placeholder="Epic, Initiative or any parent issue, e.g. CCD-18"
                onChange={(e) => setScope({ issueKey: e.target.value })} />
              <Text size="small" color="color.text.subtle">Everything below this issue is tracked, across projects.</Text>
            </Stack>
          )}
          <Stack space="space.050">
            <Label labelFor="b-measure">Measure</Label>
            <RadioGroup name="b-measure" options={SIMPLE_MEASURES} value={cfg.measure.type === 'field' ? '' : cfg.measure.type}
              onChange={(e) => setMeasure({ type: e.target.value })} />
            {cfg.measure.type === 'storyPoints' && !meta.storyPoints.length && (
              <Text size="small" color="color.text.subtle">This site has no story point field - use a custom field in Advanced settings.</Text>
            )}
            {cfg.measure.type === 'field' && <Text size="small" color="color.text.subtle">Custom field - see Advanced settings.</Text>}
          </Stack>
          <Inline space="space.200" shouldWrap>
            <Stack space="space.050">
              <Label labelFor="b-target">Target date (optional)</Label>
              <DatePicker id="b-target" value={cfg.target || undefined} placeholder="none" onChange={(v) => set({ target: v || '' })} />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="b-name">Name (optional)</Label>
              <Box xcss={WIDE}>
                <Textfield id="b-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Defaults to the issue key and summary" />
              </Box>
            </Stack>
          </Inline>
        </Stack>
      </Box>

      <Stack space="space.075">
        <Box>
          <Button appearance="subtle" spacing="compact" onClick={() => setAdvanced(!showAdvanced)}>
            {showAdvanced ? 'Hide advanced settings' : 'Advanced settings'}
          </Button>
        </Box>
        {!showAdvanced && <Text size="small" color="color.text.subtlest">{summary}</Text>}
      </Stack>

      {showAdvanced && (
        <Stack space="space.200">
          <Box xcss={CARD}>
            <Stack space="space.150">
              <Heading size="small" as="h3">Scope</Heading>
              <Checkbox label="Use a JQL query instead of a parent issue" isChecked={isJql} onChange={(e) => setScope({ type: e.target.checked ? 'jql' : 'issue' })} />
              {isJql ? (
                <Stack space="space.050">
                  <Label labelFor="b-jql">JQL</Label>
                  <TextArea id="b-jql" value={cfg.scope.jql} minimumRows={2} isMonospaced placeholder='e.g. fixVersion = "R-2027-03-16"'
                    onChange={(e) => setScope({ jql: e.target.value })} />
                </Stack>
              ) : (
                <Stack space="space.050">
                  <Label labelFor="b-filter">Only issues matching (optional JQL)</Label>
                  <TextArea id="b-filter" value={cfg.scope.filterJql} minimumRows={1} isMonospaced placeholder="e.g. issuetype != Bug"
                    onChange={(e) => setScope({ filterJql: e.target.value })} />
                </Stack>
              )}
              <Stack space="space.050">
                <Label labelFor="b-level-0">Count these levels</Label>
                {(meta.levels || []).map((l) => (
                  <Checkbox key={l.level} id={`b-level-${l.level}`} label={l.name} isChecked={levels.includes(l.level)} onChange={(e) => toggleLevel(l.level, e.target.checked)} />
                ))}
                <Text size="small" color="color.text.subtle">Default: the story level - Epics and levels above only group the work. Levels above Epic (e.g. Initiative) come with Jira Premium.</Text>
              </Stack>
            </Stack>
          </Box>

          <Box xcss={CARD}>
            <Stack space="space.150">
              <Heading size="small" as="h3">Measure</Heading>
              <Box xcss={WIDE}>
                <Select inputId="b-field" isClearable options={fieldOptions} placeholder="Use a custom number field instead"
                  value={cfg.measure.type === 'field' ? fieldOptions.find((o) => o.value === cfg.measure.fieldId) : null}
                  onChange={(o) => setMeasure(o ? { type: 'field', fieldId: o.value } : { type: 'count', fieldId: '' })} />
              </Box>
              {cfg.measure.type === 'storyPoints' && meta.storyPoints.length > 0 && (
                <Text size="small" color="color.text.subtle">{`Story points from ${meta.storyPoints.join(' or ')} (first filled value).`}</Text>
              )}
              {cfg.measure.type !== 'count' && (
                <Inline space="space.100" alignBlock="center">
                  <Label labelFor="b-unest">Value for unestimated issues</Label>
                  <Textfield id="b-unest" type="number" width={80} value={String(cfg.unestimated)} onChange={(e) => set({ unestimated: e.target.value })} />
                </Inline>
              )}
            </Stack>
          </Box>

          <Box xcss={CARD}>
            <Stack space="space.150">
              <Heading size="small" as="h3">Time (logged vs planned)</Heading>
              <Box xcss={WIDE}>
                <Select inputId="b-cost" isClearable options={fieldOptions} placeholder="Planned cost field (days) - optional"
                  value={fieldOptions.find((o) => o.value === (cfg.cost?.fieldId || '')) || null}
                  onChange={(o) => set({ cost: { ...(cfg.cost || { hoursPerDay: 8 }), fieldId: o?.value || '' } })} />
              </Box>
              <Inline space="space.100" alignBlock="center">
                <Label labelFor="b-hours">Hours per day</Label>
                <Textfield id="b-hours" type="number" width={80} value={String(cfg.cost?.hoursPerDay ?? 8)}
                  onChange={(e) => set({ cost: { ...(cfg.cost || { fieldId: '' }), hoursPerDay: e.target.value } })} />
              </Inline>
              <Text size="small" color="color.text.subtle">Work logged on the top issue and everything below it is always summed up (in days). With a planned cost field, the value on the top issue is the budget - or, when it is empty, the sum over the issues below it.</Text>
            </Stack>
          </Box>

          <Box xcss={CARD}>
            <Stack space="space.150">
              <Heading size="small" as="h3">Finished work (Done line)</Heading>
              <Select inputId="b-done" isMulti options={meta.statuses} value={pick(meta.statuses, cfg.doneStatuses)}
                onChange={(sel) => set({ doneStatuses: values(sel) })} placeholder="Statuses that count as finished" />
              <Text size="small" color="color.text.subtle">Default: all statuses in Jira's Done category.</Text>
              <Heading size="small" as="h3">Status lines</Heading>
              <Text size="small" color="color.text.subtle">Optional extra lines, e.g. "In review" or "Delivered" = statuses an issue is in on that day.</Text>
              {cfg.lines.map((l, i) => (
                <Inline key={`line-${i}`} space="space.100" alignBlock="start" shouldWrap>
                  <Textfield id={`b-line-${i}`} width={200} value={l.name} placeholder="Line name" onChange={(e) => setLine(i, { name: e.target.value })} />
                  <Box xcss={xcss({ minWidth: '420px' })}>
                    <Select inputId={`b-line-st-${i}`} isMulti options={meta.statuses} value={pick(meta.statuses, l.statuses)}
                      onChange={(sel) => setLine(i, { statuses: values(sel) })} placeholder="Statuses" />
                  </Box>
                  <Button appearance="subtle" onClick={() => set({ lines: cfg.lines.filter((_, j) => j !== i) })}>Remove</Button>
                </Inline>
              ))}
              {cfg.lines.length < 6 && <Box><Button onClick={() => set({ lines: [...cfg.lines, { name: '', statuses: [] }] })}>Add line</Button></Box>}
            </Stack>
          </Box>

          <Box xcss={CARD}>
            <Stack space="space.150">
              <Heading size="small" as="h3">Period</Heading>
              <Inline space="space.200" shouldWrap>
                <Stack space="space.050"><Label labelFor="b-start">From</Label><DatePicker id="b-start" value={cfg.start || undefined} placeholder="first issue" onChange={(v) => set({ start: v || '' })} /></Stack>
                <Stack space="space.050"><Label labelFor="b-end">To</Label><DatePicker id="b-end" value={cfg.end || undefined} placeholder="today" onChange={(v) => set({ end: v || '' })} /></Stack>
              </Inline>
            </Stack>
          </Box>
        </Stack>
      )}

      <Inline space="space.100">
        <Button appearance="primary" isDisabled={saving} onClick={save}>Save</Button>
        <Button onClick={() => setPreview(cfg)}>Preview</Button>
        <Button appearance="subtle" onClick={onCancel}>Cancel</Button>
      </Inline>
      {preview && <BurnupChart config={preview} />}
    </Stack>
  );
};

// ---------- sharing ----------

export const ShareEditor = ({ burnup, onSaved, onCancel }) => {
  const [share, setShare] = useState(burnup.share);
  const [groups, setGroups] = useState([]);
  const [projects, setProjects] = useState([]);
  const [error, setError] = useState(null);
  useEffect(() => {
    call('searchGroups', { query: '' }).then((r) => setGroups(r.groups || []));
    call('searchProjects', { query: '' }).then((r) => setProjects(r.projects || []));
  }, []);
  const gOpts = [...groups, ...share.groups].filter((g, i, a) => a.findIndex((x) => x.id === g.id) === i).map((g) => ({ value: g.id, label: g.name || g.id }));
  const pOpts = [...projects, ...share.projects].filter((p, i, a) => a.findIndex((x) => x.id === p.id) === i).map((p) => ({ value: p.id, label: `${p.name} (${p.key})` }));
  const save = async () => {
    const r = await call('shareBurnup', { id: burnup.id, share });
    if (r.error) setError(r.error); else onSaved(r.burnup);
  };
  return (
    <Stack space="space.200">
      <Heading as="h3">{`Share "${burnup.name}"`}</Heading>
      <Text>Like Jira filters: people you share with can open the burnup, add it to dashboards and copy it; only you can change or delete it. Nobody else sees it - not in the app, not on a dashboard.</Text>
      {error && <Errors errors={[error]} />}
      <Checkbox label="Everyone on this site" isChecked={share.everyone} onChange={(e) => setShare({ ...share, everyone: e.target.checked })} />
      {!share.everyone && (
        <Stack space="space.150">
          <UserPicker label="Users" name="share-users" isMulti defaultValue={share.users.map((u) => u.id)}
            onChange={(v) => setShare({ ...share, users: (Array.isArray(v) ? v : v ? [v] : []).map((u) => ({ id: u.id })) })} />
          <Stack space="space.050">
            <Label labelFor="share-groups">Groups</Label>
            <Box xcss={WIDE}>
              <Select inputId="share-groups" isMulti options={gOpts} value={gOpts.filter((o) => share.groups.some((g) => g.id === o.value))}
                onInputChange={(q) => { call('searchGroups', { query: q || '' }).then((r) => r.groups && setGroups(r.groups)); }}
                onChange={(sel) => setShare({ ...share, groups: values(sel).map((id) => ({ id, name: gOpts.find((o) => o.value === id)?.label })) })} />
            </Box>
          </Stack>
          <Stack space="space.050">
            <Label labelFor="share-projects">Projects (people who can browse the project)</Label>
            <Box xcss={WIDE}>
              <Select inputId="share-projects" isMulti options={pOpts} value={pOpts.filter((o) => share.projects.some((p) => p.id === o.value))}
                onInputChange={(q) => { call('searchProjects', { query: q || '' }).then((r) => r.projects && setProjects(r.projects)); }}
                onChange={(sel) => setShare({ ...share, projects: values(sel).map((id) => [...projects, ...share.projects].find((p) => p.id === id)).filter(Boolean) })} />
            </Box>
          </Stack>
        </Stack>
      )}
      <Text size="small" color="color.text.subtle">
        In the app everyone sees only the issues they can open. On dashboards the chart shows the daily totals counted with the
        app's access - also issues a viewer cannot open - but never issue keys or summaries.
      </Text>
      <Inline space="space.100">
        <Button appearance="primary" onClick={save}>Save sharing</Button>
        <Button appearance="subtle" onClick={onCancel}>Cancel</Button>
      </Inline>
    </Stack>
  );
};
