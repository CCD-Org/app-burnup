import React, { useEffect, useState } from 'react';
import {
  Box, Button, DatePicker, Inline, Label, LineChart, Lozenge, SectionMessage, Select, Spinner, Stack, Text, TextArea, Textfield, Tooltip, xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';

// Fixed colour per line (identity never depends on which lines are shown).
const PALETTE = [
  { key: 'Scope', value: '#1D7AFC' },
  { key: 'Done', value: '#22A06B' },
  { key: 'Ideal', value: '#8590A2' },
  { key: 'Forecast', value: '#E56910' },
];

const STAT = xcss({ borderColor: 'color.border', borderStyle: 'solid', borderWidth: 'border.width', borderRadius: 'border.radius', padding: 'space.100' });

const fmt = (n, unit) => `${Number.isInteger(n) ? n : n.toFixed(1)}${unit === 'h' ? ' h' : ''}`;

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

/** Settings form; onApply(config) gets the edited configuration. */
export const ConfigForm = ({ initial, onApply, onCancel, applyLabel = 'Show chart', withTitle = false }) => {
  const [cfg, setCfg] = useState(initial);
  const [measures, setMeasures] = useState(null);
  useEffect(() => { invoke('getMeasures').then((r) => setMeasures(r.measures)).catch(() => setMeasures([{ value: 'count', label: 'Issue count' }])); }, []);
  const set = (patch) => setCfg({ ...cfg, ...patch });
  const options = measures || [{ value: cfg.measure, label: cfg.measure === 'count' ? 'Issue count' : cfg.measure }];
  return (
    <Stack space="space.150">
      {withTitle && (
        <Stack space="space.050">
          <Label labelFor="burnup-title">Title (optional)</Label>
          <Textfield id="burnup-title" value={cfg.title} onChange={(e) => set({ title: e.target.value })} placeholder="e.g. Release R-2027-03-16" />
        </Stack>
      )}
      <Stack space="space.050">
        <Label labelFor="burnup-jql">Work to track (JQL)</Label>
        <TextArea id="burnup-jql" value={cfg.jql} minimumRows={2} resize="vertical" isMonospaced
          placeholder='e.g. fixVersion = "R-2027-03-16"   |   parent = CCD-18   |   sprint in openSprints()'
          onChange={(e) => set({ jql: e.target.value })} />
      </Stack>
      <Inline space="space.200" shouldWrap alignBlock="end">
        <Stack space="space.050">
          <Label labelFor="burnup-measure">Measure</Label>
          <Box xcss={xcss({ minWidth: '240px' })}>
            <Select inputId="burnup-measure" isLoading={!measures} options={options}
              value={options.find((o) => o.value === cfg.measure) || options[0]} onChange={(o) => set({ measure: o.value })} />
          </Box>
        </Stack>
        <Stack space="space.050">
          <Label labelFor="burnup-start">From</Label>
          <DatePicker id="burnup-start" value={cfg.start || undefined} placeholder="first issue" onChange={(v) => set({ start: v || '' })} />
        </Stack>
        <Stack space="space.050">
          <Label labelFor="burnup-end">To</Label>
          <DatePicker id="burnup-end" value={cfg.end || undefined} placeholder="today" onChange={(v) => set({ end: v || '' })} />
        </Stack>
        <Stack space="space.050">
          <Label labelFor="burnup-target">Target date</Label>
          <DatePicker id="burnup-target" value={cfg.target || undefined} placeholder="none" onChange={(v) => set({ target: v || '' })} />
        </Stack>
      </Inline>
      <Inline space="space.100">
        <Button appearance="primary" isDisabled={!cfg.jql.trim()} onClick={() => onApply(cfg)}>{applyLabel}</Button>
        {onCancel && <Button appearance="subtle" onClick={onCancel}>Cancel</Button>}
      </Inline>
    </Stack>
  );
};

/** Loads and renders the burnup for a configuration. */
export const BurnupChart = ({ config, compact = false }) => {
  const [data, setData] = useState(null);
  useEffect(() => {
    setData(null);
    invoke('getBurnup', { config }).then(setData).catch((e) => setData({ error: String(e?.message || e) }));
  }, [JSON.stringify(config)]);

  if (!data) return <Spinner label="Loading issues" />;
  if (data.error) return <SectionMessage appearance="error" title="Burnup chart"><Text>{data.error}</Text></SectionMessage>;

  const s = data.summary;
  const u = data.unit;
  if (!s.issues) {
    return <SectionMessage appearance="information" title="No issues"><Text>The JQL query returned no issues you can see.</Text></SectionMessage>;
  }
  const forecastText = s.remaining === 0 ? 'complete' : s.forecast || 'no progress in the last 4 weeks';
  return (
    <Stack space="space.200">
      <Inline space="space.100" shouldWrap>
        <Stat label="Done / scope" value={`${fmt(s.done, u)} / ${fmt(s.scope, u)} (${s.percent}%)`} />
        <Stat label="Remaining" value={fmt(s.remaining, u)} />
        <Stat label="Scope change" value={`${s.scopeChange >= 0 ? '+' : ''}${fmt(s.scopeChange, u)}`} hint={`Scope added since ${data.start}`} />
        <Stat label="Velocity / week" value={fmt(s.velocityPerWeek, u)} hint="Average of the last 4 weeks" />
        <Stat label="Forecast" value={forecastText} hint="At the current velocity" />
        {data.target && s.onTrack !== null && (
          <Box><Lozenge appearance={s.onTrack ? 'success' : 'removed'} isBold>{s.onTrack ? 'On track' : 'Behind target'}</Lozenge></Box>
        )}
      </Inline>
      <LineChart
        data={data.series}
        xAccessor="date"
        yAccessor="value"
        colorAccessor="line"
        colorPalette={PALETTE}
        height={compact ? 300 : 400}
        title={config.title || `Burnup - ${data.measureLabel}`}
        subtitle={`${data.start} - ${data.end}${data.target ? `, target ${data.target}` : ''}`}
      />
      <Text size="small" color="color.text.subtle">
        {`${s.issues} issues. Scope counts an issue from its creation date, Done from its resolution date (or when it moved to a Done status). `
          + 'Estimates are current values. Removed issues and reopened issues are not shown in the past.'
          + (s.unestimated && data.config.measure !== 'count' ? ` ${s.unestimated} issues have no value and count as 0.` : '')
          + (data.truncated ? ' Only the first issues were loaded - narrow the JQL.' : '')}
      </Text>
    </Stack>
  );
};
