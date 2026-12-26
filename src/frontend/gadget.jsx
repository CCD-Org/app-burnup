import React from 'react';
import ForgeReconciler, { SectionMessage, Text, useProductContext } from '@forge/react';
import { BurnupChart } from './components';

// Dashboard gadget: shows one saved burnup (chosen in gadget-edit.jsx); computed for the viewer.
const App = () => {
  const context = useProductContext();
  if (!context) return null;
  const { burnupId, name } = context.extension?.gadgetConfiguration || {};
  if (!burnupId) {
    return (
      <SectionMessage appearance="information" title="Choose a burnup">
        <Text>Open the gadget menu, choose Edit and pick one of your burnups or one shared with you (Apps &gt; Burnups).</Text>
      </SectionMessage>
    );
  }
  return <BurnupChart id={burnupId} title={name} compact />;
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
