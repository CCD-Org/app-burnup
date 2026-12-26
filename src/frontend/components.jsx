import React, { useEffect, useState } from 'react';
import {
  Box, Button, Checkbox, DatePicker, Heading, Inline, Label, LineChart, Lozenge, RadioGroup, SectionMessage, Select, Spinner, Stack, Text,
  TextArea, Textfield, Tooltip, UserPicker, xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';

// Fixed colours: base lines by name, extra status lines by their position (never by rank of value).
const BASE = { Scope: '#1D7AFC', Done: '#22A06B', Ideal: '#8590A2', Forecast: '#E56910' };
const EXTRA = ['#8270DB', '#2898BD', '#CD519D', '#B38600', '#C9372C', '#626F86'];
const palette = (lines) => {
  let i = 0;
  return lines.map((name) => ({ key: name, value: BASE[name] || EXTRA[(i++) % EXTRA.length] }));
};

const CARD = xcss({ borderColor: 'color.border', borderStyle: 'solid', borderWidth: 'border.width', borderRadius: 'border.radius', padding: 'space.150' });
const STAT = xcss({ borderColor: 'color.border', borderStyle: 'solid', borderWidth: 'border.width', borderRadius: 'border.radius', padding: 'space.100' });
const WIDE = xcss({ minWidth: '320px' });

const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

export const call = (name, payload) => invoke(name, payload).catch((e) => ({ error: String(e?.message || e) }));

export const Errors = ({ title = 'Burnup', errors }) => (errors && errors.length
  ? <SectionMessage appearance="error" title={title}>{errors.map((e) => <Text key={e}>{e}</Text>)}</SectionMessage>
  : null);

const Stat = ({ label, value, hint }) => {
  const box = (
    <Box xcss={STAT}>
      <Stack space="space.050">
        <Text size="small" color="color.text.subtle">{label}</Text>
        <Text weight="bold">{value}</Text>
      </Stack>
    </Box>
  );
  return hint ? <Tooltip content={hint}>{box}</Tooltip> : box;
};

// ---------- chart ----------

/** Chart of a saved burnup (id) or of an unsaved configuration (config). */
export const BurnupChart = ({ id, config, title, compact = false }) => {
  const [data, setData] = useState(null);
  const dep = id || JSON.stringify(config);
  useEffect(() => {
    setData(null);
    call('computeBurnup', id ? { id } : { config }).then(setData);
  }, [dep]);

  if (!data) return <Spinner label="Loading issues and status history" />;
  if (data.error) return <Errors errors={[data.error]} />;
  const s = data.summary;
  if (!s.issues) return <SectionMessage appearance="information" title="No issues"><Text>The scope has no issues you can see.</Text></SectionMessage>;
  const forecast = s.remaining === 0 ? 'complete' : s.forecast || 'no progress in 4 weeks';
  return (
    <Stack space="space.200">
      <Inline space="space.100" shouldWrap alignBlock="center">
        <Stat label="Done / scope" value={`${fmt(s.done)} / ${fmt(s.scope)} (${s.percent}%)`} />
        {s.extra.map((l) => <Stat key={l.name} label={l.name} value={fmt(l.value)} />)}
        <Stat label="Remaining" value={fmt(s.remaining)} />
        <Stat label="Scope change" value={`${s.scopeChange >= 0 ? '+' : ''}${fmt(s.scopeChange)}`} hint={`Since ${data.start}`} />
        <Stat label="Velocity / week" value={fmt(s.velocityPerWeek)} hint="Done line, average of the last 4 weeks" />
        <Stat label="Forecast" value={forecast} hint="At the current velocity" />
        {data.target && s.onTrack !== null && (
          <Lozenge appearance={s.onTrack ? 'success' : 'removed'} isBold>{s.onTrack ? 'On track' : 'Behind target'}</Lozenge>
        )}
      </Inline>
      <LineChart
        data={data.series}
        xAccessor="date"
        yAccessor="value"
        colorAccessor="line"
        colorPalette={palette(data.lines)}
        height={compact ? 300 : 420}
        title={title || `Burnup - ${data.measureLabel}`}
        subtitle={`${data.measureLabel}, ${data.start} - ${data.end}${data.target ? `, target ${data.target}` : ''}`}
      />
      <Text size="small" color="color.text.subtle">
        {`${s.issues} issues. Status lines use each issue's status history; an issue enters Scope on its creation date. `
          + 'Estimates are current values; issues moved out of the scope are not shown in the past.'
          + (s.unestimated ? ` ${s.unestimated} issues have no estimate and use the default value.` : '')
          + (data.truncated ? ' Not all issues were loaded - narrow the scope.' : '')}
      </Text>
    </Stack>
  );
};

// ---------- editor ----------

const SCOPE_TYPES = [
  { value: 'issue', label: 'Everything below an issue (Epic, Initiative, Story...)' },
  { value: 'jql', label: 'JQL query' },
];
const MEASURES = [
  { value: 'count', label: 'Issue count' },
  { value: 'storyPoints', label: 'Story points' },
  { value: 'field', label: 'Custom field' },
];

const pick = (options, ids) => options.filter((o) => ids.includes(o.value));
const values = (sel) => (Array.isArray(sel) ? sel : sel ? [sel] : []).map((o) => o.value);

export const emptyBurnup = (meta) => ({
  name: '',
  config: {
    scope: { type: 'issue', issueKey: '', includeSubtasks: true, filterJql: '', jql: '' },
    measure: { type: 'count', fieldId: '' },
    unestimated: 0,
    doneStatuses: meta?.defaultDone || [],
    lines: [],
    start: '', end: '', target: '',
  },
});

export const BurnupEditor = ({ initial, onSaved, onCancel }) => {
  const [meta, setMeta] = useState(null);
  const [name, setName] = useState(initial.name || '');
  const [cfg, setCfg] = useState(initial.config);
  const [errors, setErrors] = useState([]);
  const [preview, setPreview] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    call('getMeta').then((m) => {
      setMeta(m);
      if (!initial.id && !initial.config.doneStatuses.length && m.defaultDone) setCfg((c) => ({ ...c, doneStatuses: m.defaultDone }));
    });
  }, []);
  if (!meta) return <Spinner label="Loading statuses and fields" />;
  if (meta.error) return <Errors errors={[meta.error]} />;

  const set = (patch) => { setCfg({ ...cfg, ...patch }); setPreview(null); };
  const setScope = (patch) => set({ scope: { ...cfg.scope, ...patch } });
  const setMeasure = (patch) => set({ measure: { ...cfg.measure, ...patch } });
  const setLine = (i, patch) => set({ lines: cfg.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const fieldOptions = meta.fields.map((f) => ({ value: f.id, label: f.name }));

  const save = async () => {
    setSaving(true);
    const r = await call('saveBurnup', { id: initial.id, name, config: cfg });
    setSaving(false);
    if (r.errors || r.error) setErrors(r.errors || [r.error]);
    else onSaved(r.burnup);
  };

  return (
    <Stack space="space.200">
      <Errors title="Cannot save" errors={errors} />
      <Stack space="space.050">
        <Label labelFor="b-name">Name</Label>
        <Textfield id="b-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Release R-2027-03-16 - portal" />
      </Stack>

      <Box xcss={CARD}>
        <Stack space="space.150">
          <Heading as="h4">Scope</Heading>
          <RadioGroup name="scope-type" options={SCOPE_TYPES} value={cfg.scope.type} onChange={(e) => setScope({ type: e.target.value })} />
          {cfg.scope.type === 'issue' ? (
            <Stack space="space.100">
              <Label labelFor="b-top">Top issue key</Label>
              <Textfield id="b-top" value={cfg.scope.issueKey} placeholder="e.g. CCD-18" onChange={(e) => setScope({ issueKey: e.target.value })} />
              <Checkbox label="Include sub-tasks" isChecked={cfg.scope.includeSubtasks} onChange={(e) => setScope({ includeSubtasks: e.target.checked })} />
              <Label labelFor="b-filter">Only issues matching (optional JQL)</Label>
              <TextArea id="b-filter" value={cfg.scope.filterJql} minimumRows={1} isMonospaced placeholder="e.g. issuetype != Bug"
                onChange={(e) => setScope({ filterJql: e.target.value })} />
              <Text size="small" color="color.text.subtle">All issues below the top issue are counted, level by level (child issues, their children, sub-tasks). The top issue itself is not counted.</Text>
            </Stack>
          ) : (
            <Stack space="space.100">
              <Label labelFor="b-jql">JQL</Label>
              <TextArea id="b-jql" value={cfg.scope.jql} minimumRows={2} isMonospaced placeholder='e.g. fixVersion = "R-2027-03-16"'
                onChange={(e) => setScope({ jql: e.target.value })} />
            </Stack>
          )}
        </Stack>
      </Box>

      <Box xcss={CARD}>
        <Stack space="space.150">
          <Heading as="h4">Measure</Heading>
          <RadioGroup name="measure" options={MEASURES} value={cfg.measure.type} onChange={(e) => setMeasure({ type: e.target.value })} />
          {cfg.measure.type === 'storyPoints' && (
            <Text size="small" color="color.text.subtle">{meta.storyPoints.length ? `Uses ${meta.storyPoints.join(' or ')} (first filled value).` : 'This site has no story point field - choose a custom field.'}</Text>
          )}
          {cfg.measure.type === 'field' && (
            <Box xcss={WIDE}>
              <Select inputId="b-field" options={fieldOptions} placeholder="Choose a number field"
                value={fieldOptions.find((o) => o.value === cfg.measure.fieldId)} onChange={(o) => setMeasure({ fieldId: o?.value || '' })} />
            </Box>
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
          <Heading as="h4">Finished work (Done line)</Heading>
          <Select inputId="b-done" isMulti options={meta.statuses} value={pick(meta.statuses, cfg.doneStatuses)}
            onChange={(sel) => set({ doneStatuses: values(sel) })} placeholder="Statuses that count as finished" />
          <Heading as="h4">Additional lines</Heading>
          <Text size="small" color="color.text.subtle">Each line counts the issues whose status on that day is one of the chosen statuses, e.g. "Delivered" = Ready for UAT Deployment, In UAT Test, Ready for PROD, Done.</Text>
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
          <Heading as="h4">Period</Heading>
          <Inline space="space.200" shouldWrap>
            <Stack space="space.050"><Label labelFor="b-start">From</Label><DatePicker id="b-start" value={cfg.start || undefined} placeholder="first issue" onChange={(v) => set({ start: v || '' })} /></Stack>
            <Stack space="space.050"><Label labelFor="b-end">To</Label><DatePicker id="b-end" value={cfg.end || undefined} placeholder="today" onChange={(v) => set({ end: v || '' })} /></Stack>
            <Stack space="space.050"><Label labelFor="b-target">Target date</Label><DatePicker id="b-target" value={cfg.target || undefined} placeholder="none" onChange={(v) => set({ target: v || '' })} /></Stack>
          </Inline>
        </Stack>
      </Box>

      <Inline space="space.100">
        <Button appearance="primary" isDisabled={saving} onClick={save}>Save</Button>
        <Button onClick={() => setPreview(cfg)}>Preview</Button>
        <Button appearance="subtle" onClick={onCancel}>Cancel</Button>
      </Inline>
      {preview && <BurnupChart config={preview} title={name || 'Preview'} />}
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
      <Text>Like Jira filters: people you share with can open the burnup and copy it; only you can change or delete it. Everyone sees only the issues they have access to.</Text>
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
      <Inline space="space.100">
        <Button appearance="primary" onClick={save}>Save sharing</Button>
        <Button appearance="subtle" onClick={onCancel}>Cancel</Button>
      </Inline>
    </Stack>
  );
};
