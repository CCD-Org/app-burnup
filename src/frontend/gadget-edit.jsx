import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Button, Label, Select, Spinner, Stack, Text, useProductContext } from '@forge/react';
import { view } from '@forge/bridge';
import { Errors, call } from './components';

const App = () => {
  const context = useProductContext();
  const [lists, setLists] = useState(null);
  const [selected, setSelected] = useState(null);
  useEffect(() => { call('listBurnups').then(setLists); }, []);
  if (!context || !lists) return <Spinner label="Loading burnups" />;
  if (lists.error) return <Errors errors={[lists.error]} />;
  const options = [...lists.mine, ...lists.shared].filter((b) => b.embed).map((b) => ({ value: b.id, label: b.name }));
  const current = selected || options.find((o) => o.value === context.extension?.gadgetConfiguration?.burnupId);
  if (!options.length) {
    return <Text>No burnup can be added to a dashboard yet. In Apps &gt; Burnups open a burnup, choose Share and tick Allow on dashboards.</Text>;
  }
  return (
    <Stack space="space.150">
      <Label labelFor="gadget-burnup">Burnup</Label>
      <Select inputId="gadget-burnup" options={options} value={current} onChange={setSelected} />
      <Text size="small" color="color.text.subtle">Everyone who can see this dashboard will see the chart and its totals.</Text>
      <Button appearance="primary" isDisabled={!current} onClick={() => view.submit({ burnupId: current.value, name: current.label })}>Save</Button>
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
