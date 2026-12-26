import React from 'react';
import ForgeReconciler, { SectionMessage, Text, useProductContext } from '@forge/react';
import { BurnupChart } from './components';

// Dashboard gadget: configuration saved by Jira for this gadget instance (gadget-edit.jsx).
const App = () => {
  const context = useProductContext();
  if (!context) return null;
  const config = context.extension?.gadgetConfiguration || {};
  if (!config.jql) {
    return (
      <SectionMessage appearance="information" title="Configure the burnup">
        <Text>Open the gadget menu and choose Edit to enter the JQL and measure.</Text>
      </SectionMessage>
    );
  }
  return <BurnupChart config={config} compact />;
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
