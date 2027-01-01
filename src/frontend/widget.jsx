import React from 'react';
import ForgeReconciler, { SectionMessage, Spinner, Text } from '@forge/react';
import { useWidgetConfig, useWidgetContext } from '@forge/hooks/dashboards';
import { BurnupChart, LicenseMessage, useLicenseBlock } from './components';

// Widget for the new Jira dashboards (dashboards:widget): shows one saved burnup (chosen in widget-edit.jsx) to anyone
// who can see the dashboard, if its owner allowed it on dashboards; computed with the app's access (aggregates only).
const App = () => {
  const { config } = useWidgetConfig();
  const widget = useWidgetContext();
  const blocked = useLicenseBlock();
  if (blocked) return <LicenseMessage />;
  if (config === undefined) return <Spinner label="Loading" />;
  const burnupId = config?.burnupId;
  if (!burnupId) {
    return (
      <SectionMessage appearance="information" title="Choose a burnup">
        <Text>Edit this widget and pick a burnup. Only burnups whose owner allowed them on dashboards are listed (Apps &gt; Burnups &gt; Share).</Text>
      </SectionMessage>
    );
  }
  // Fit the widget's container (px from the dashboard layout) so the widget never scrolls.
  return <BurnupChart id={burnupId} compact embedded fitHeight={widget?.layout?.height} />;
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
