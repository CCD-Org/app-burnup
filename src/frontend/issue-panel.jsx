import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Box, Button, Select, Spinner, Stack, Text } from '@forge/react';
import { BurnupChart, Errors, LicenseMessage, call, useLicenseBlock } from './components';

// FRG-61: issue view panel (Apps > Burnup, loads only after "Show burnup") on the issue a burnup tracks (shown only there - display condition on the app property
// 'burnup-issues'). Stored daily totals, like the dashboard widget; only burnups shared with the viewer.
const App = () => {
  const blocked = useLicenseBlock();
  const [data, setData] = useState(null);
  const [id, setId] = useState(null);
  const [open, setOpen] = useState(false);   // nothing is called until the user asks for the chart
  useEffect(() => { if (open) call('burnupsForIssue').then((d) => { setData(d); setId(d?.burnups?.[0]?.id || null); }); }, [open]);
  if (blocked) return <LicenseMessage />;
  if (!open) return <Box><Button onClick={() => setOpen(true)}>Show burnup</Button></Box>;
  if (!data) return <Spinner label="Loading burnup" />;
  if (data.error) return <Errors errors={[data.error]} />;
  const options = data.burnups.map((b) => ({ value: b.id, label: b.name }));
  const hidden = data.hidden ? `${data.hidden} burnup${data.hidden > 1 ? 's' : ''} tracking this issue ${data.hidden > 1 ? 'are' : 'is'} not shared with you.` : '';
  if (!options.length) return <Text color="color.text.subtle">{hidden || 'No burnup tracks this issue any more.'}</Text>;
  return (
    <Stack space="space.100">
      {options.length > 1 && (
        <Select inputId="issue-burnup" options={options} value={options.find((o) => o.value === id)} onChange={(o) => setId(o?.value || id)} />
      )}
      <BurnupChart key={id} id={id} compact embedded />
      <Text size="small" color="color.text.subtlest">{`Full chart, baselines, notes and exports: Apps > Burnups.${hidden ? ` ${hidden}` : ''}`}</Text>
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
