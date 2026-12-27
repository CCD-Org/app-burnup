import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Label, Select, Spinner, Stack, Text } from '@forge/react';
import { useWidgetConfig } from '@forge/hooks/dashboards';
import { widgetEdit } from '@forge/dashboards-bridge';
import { Errors, call } from './components';

// The dashboard owns the Save button: store the chosen burnup as the widget configuration; refuse to save without one.
widgetEdit.onProductSave(async (config) => {
  if (!config?.burnupId) throw new Error('Choose a burnup.');
  return { burnupId: String(config.burnupId), name: String(config.name || '') };
});
widgetEdit.onSaveError(() => {});

const App = () => {
  const { config, updateConfig } = useWidgetConfig();
  const [lists, setLists] = useState(null);
  useEffect(() => { call('listBurnups').then(setLists); }, []);
  if (!lists) return <Spinner label="Loading burnups" />;
  if (lists.error) return <Errors errors={[lists.error]} />;
  const options = [...lists.mine, ...lists.shared].filter((b) => b.embed).map((b) => ({ value: b.id, label: b.name }));
  if (!options.length) {
    return <Text>No burnup can be added to a dashboard yet. In Apps &gt; Burnups open a burnup, choose Share and tick Allow on dashboards.</Text>;
  }
  const current = options.find((o) => o.value === config?.burnupId) || null;
  return (
    <Stack space="space.150">
      <Label labelFor="widget-burnup">Burnup</Label>
      <Select inputId="widget-burnup" options={options} value={current}
        onChange={(o) => updateConfig({ ...(config || {}), burnupId: o?.value, name: o?.label })} />
      <Text size="small" color="color.text.subtle">Everyone who can see this dashboard will see the chart and its totals.</Text>
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
