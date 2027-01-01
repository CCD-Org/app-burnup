import React, { useEffect, useState } from 'react';
import ForgeReconciler, { DatePicker, Label, RadioGroup, SectionMessage, Select, Spinner, Stack, Text, useConfig } from '@forge/react';
import { BurnupChart, Errors, LicenseMessage, call, niceDate, useLicenseBlock } from './components';

// FRG-56: Confluence macro - a saved burnup (Apps > Burnups in Jira), live or frozen on a date so old status pages keep
// their picture. Totals come from the copy the Jira side keeps in Jira app properties; only people the burnup is shared
// with see it (same share settings as in Jira).
const MODES = [{ value: 'live', label: 'Live - latest daily totals' }, { value: 'asOf', label: 'As of a date - the chart stays as it was' }];

const Config = () => {
  const [list, setList] = useState(null);
  const config = useConfig() || {};
  useEffect(() => { call('listForMacro').then(setList); }, []);
  if (!list) return <Spinner label="Loading burnups" />;
  if (list.error) return <Errors errors={[list.error]} />;
  const options = list.burnups.map((b) => ({ value: b.id, label: b.name }));
  return (
    <Stack space="space.150">
      <Label labelFor="burnupId">Burnup</Label>
      <Select name="burnupId" inputId="burnupId" options={options} placeholder="Choose a burnup"
        defaultValue={options.find((o) => o.value === config.burnupId)} />
      {!options.length && <Text size="small">No burnups yet. Create one in Jira (Apps &gt; Burnups) or ask a colleague to share theirs with you.</Text>}
      {list.cut && <Text size="small">Some burnups are not listed (too many on this site).</Text>}
      <Label labelFor="mode">Show</Label>
      <RadioGroup name="mode" options={MODES} defaultValue={config.mode || 'live'} />
      <Label labelFor="asOf">Date (for "As of a date")</Label>
      <DatePicker name="asOf" id="asOf" defaultValue={config.asOf || undefined} />
      <Text size="small" color="color.text.subtle">Only people the burnup is shared with see the chart. Totals only - no issue keys or summaries.</Text>
    </Stack>
  );
};

const App = () => {
  const config = useConfig();
  const blocked = useLicenseBlock();
  if (blocked) return <LicenseMessage />;
  if (config === undefined) return <Spinner label="Loading" />;
  // Select keeps { value, label } in the classic macro config
  const id = typeof config?.burnupId === 'object' ? config.burnupId?.value : config?.burnupId;
  if (!id) {
    return (
      <SectionMessage appearance="information" title="Choose a burnup">
        <Text>Edit this macro and pick a burnup from Jira (Apps &gt; Burnups).</Text>
      </SectionMessage>
    );
  }
  const asOf = config.mode === 'asOf' && /^\d{4}-\d{2}-\d{2}$/.test(config.asOf || '') ? config.asOf : '';
  return (
    <Stack space="space.100">
      {asOf && <Text size="small" color="color.text.subtle">{`As of ${niceDate(asOf)}`}</Text>}
      <BurnupChart id={id} compact embedded="confluence" asOf={asOf} />
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
ForgeReconciler.addConfig(<Config />);
