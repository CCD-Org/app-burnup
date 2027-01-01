import React, { useEffect, useState } from 'react';
import { DynamicTable, Heading, Inline, Link, Lozenge, Select, SectionMessage, Spinner, Stack, Text } from '@forge/react';
import { browserJira, call, fmt, niceDate } from './components';
import { chunk } from '../lib/burnup';

// FRG-49: which issues joined or left the scope on each day and which were re-estimated (recorded by the daily job).
// Keys come from the server; summaries are loaded here as the viewer - changes to issues the viewer cannot see are only
// counted, never listed.
const PERIODS = [{ value: 1, label: 'Last month' }, { value: 3, label: 'Last 3 months' }, { value: 12, label: 'Last 12 months' }];
const KIND = {
  added: { label: 'Added', appearance: 'success' },
  removed: { label: 'Removed', appearance: 'removed' },
  estimate: { label: 'Re-estimated', appearance: 'moved' },
};

/** Summaries and statuses of the keys the viewer can see (bulk fetch skips the rest without failing). */
async function visibleIssues(keys) {
  const out = new Map();
  for (const part of chunk([...new Set(keys)], 100)) {
    const r = await browserJira('POST', '/rest/api/3/issue/bulkfetch', { issueIdsOrKeys: part, fields: ['summary', 'status'] });
    for (const i of r.issues || []) out.set(i.key, { summary: i.fields?.summary || '', status: i.fields?.status?.name || '' });
  }
  return out;
}

export const ScopeLog = ({ id }) => {
  const [months, setMonths] = useState(3);
  const [data, setData] = useState(null);
  useEffect(() => {
    setData(null);
    let live = true;
    (async () => {
      const r = await call('getChanges', { id, months });
      if (r.error) return r;
      const seen = r.rows.length ? await visibleIssues(r.rows.map((x) => x.key)) : new Map();
      return { ...r, seen };
    })().catch((e) => ({ error: String(e?.message || e) })).then((d) => { if (live) setData(d); });
    return () => { live = false; };
  }, [id, months]);

  const header = (
    <Inline spread="space-between" alignBlock="center">
      <Heading size="small" as="h2">Scope changes</Heading>
      <Select inputId="scope-log-period" options={PERIODS} value={PERIODS.find((p) => p.value === months)} onChange={(o) => setMonths(o.value)} spacing="compact" />
    </Inline>
  );
  if (!data) return <Stack space="space.150">{header}<Spinner label="Loading scope changes" /></Stack>;
  if (data.error) return <Stack space="space.150">{header}<SectionMessage appearance="error"><Text>{data.error}</Text></SectionMessage></Stack>;

  const shown = data.rows.filter((r) => data.seen.has(r.key));
  const hidden = data.rows.length - shown.length;
  const cut = data.cut.reduce((s, c) => s + c.more, 0);
  return (
    <Stack space="space.150">
      {header}
      {!data.rows.length ? (
        <Text color="color.text.subtle">
          {data.since
            ? `No issues were added, removed or re-estimated since ${niceDate(data.since)} in this period.`
            : 'Changes are recorded from the first daily snapshot after the burnup is saved.'}
        </Text>
      ) : (
        <DynamicTable
          head={{ cells: [{ key: 'day', content: 'Date' }, { key: 'kind', content: 'Change' }, { key: 'issue', content: 'Issue' }, { key: 'status', content: 'Status' }] }}
          rows={shown.map((r, i) => {
            const issue = data.seen.get(r.key);
            return {
              key: `${r.day}-${r.kind}-${r.key}-${i}`,
              cells: [
                { key: r.day, content: <Text>{niceDate(r.day)}</Text> },
                { key: r.kind, content: <Inline space="space.075" alignBlock="center"><Lozenge appearance={KIND[r.kind].appearance}>{KIND[r.kind].label}</Lozenge>{r.kind === 'estimate' && <Text size="small">{`${fmt(r.from)} → ${fmt(r.to)}`}</Text>}</Inline> },
                { key: r.key, content: <Text><Link href={`/browse/${r.key}`} openNewTab>{r.key}</Link>{` ${issue.summary}`}</Text> },
                { key: issue.status, content: <Text color="color.text.subtle">{issue.status}</Text> },
              ],
            };
          })}
          rowsPerPage={15}
        />
      )}
      {(hidden > 0 || cut > 0) && (
        <Text size="small" color="color.text.subtlest">
          {[hidden ? `${hidden} change${hidden === 1 ? '' : 's'} to issues you cannot see (or deleted issues) not listed.` : '',
            cut ? `${cut} more change${cut === 1 ? '' : 's'} on days with very large scope changes not recorded individually.` : ''].filter(Boolean).join(' ')}
        </Text>
      )}
    </Stack>
  );
};
