import React, { useState } from 'react';
import ForgeReconciler, { Button, Heading, Inline, Stack, Text, useProductContext } from '@forge/react';
import { BurnupChart, ConfigForm } from './components';

// Project page: scope defaults to the current project; settings live in the page (nothing is stored).
const App = () => {
  const context = useProductContext();
  const project = context?.extension?.project?.key;
  const [config, setConfig] = useState(null);
  const [editing, setEditing] = useState(true);
  if (!context) return null;
  const initial = config || { jql: project ? `project = "${project}" AND issuetype in standardIssueTypes() AND issuetype != Epic` : '', measure: 'count', start: '', end: '', target: '', title: '' };
  return (
    <Stack space="space.200">
      <Heading as="h2">Burnup chart</Heading>
      <Text>Scope and completed work over time for any set of issues: a version, an Epic, a sprint, a Release or a filter.</Text>
      {editing
        ? <ConfigForm initial={initial} onApply={(c) => { setConfig(c); setEditing(false); }} onCancel={config ? () => setEditing(false) : undefined} />
        : <Inline space="space.100" alignBlock="center"><Text>{config.jql}</Text><Button spacing="compact" onClick={() => setEditing(true)}>Change settings</Button></Inline>}
      {config && !editing && <BurnupChart config={config} />}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
