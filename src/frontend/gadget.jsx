import React from 'react';
import ForgeReconciler, { SectionMessage, Text, useProductContext } from '@forge/react';
import { BurnupChart } from './components';

// Dashboard gadget: shows one saved burnup (chosen in gadget-edit.jsx) to anyone who can see the dashboard, if its owner
// allowed it on dashboards; computed with the app's access (aggregates only).
const App = () => {
  const context = useProductContext();
  if (!context) return null;
  const { burnupId } = context.extension?.gadgetConfiguration || {};
  if (!burnupId) {
    return (
      <SectionMessage appearance="information" title="Choose a burnup">
        <Text>Open the gadget menu, choose Edit and pick a burnup. Only burnups whose owner allowed them on dashboards are listed (Apps &gt; Burnups &gt; Share).</Text>
      </SectionMessage>
    );
  }
  return <BurnupChart id={burnupId} compact embedded />;
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
