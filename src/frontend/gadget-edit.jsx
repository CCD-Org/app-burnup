import React from 'react';
import ForgeReconciler, { useProductContext } from '@forge/react';
import { view } from '@forge/bridge';
import { ConfigForm } from './components';

const App = () => {
  const context = useProductContext();
  if (!context) return null;
  const saved = context.extension?.gadgetConfiguration || {};
  const initial = { jql: '', measure: 'count', start: '', end: '', target: '', title: '', ...saved };
  return <ConfigForm initial={initial} withTitle applyLabel="Save" onApply={(c) => view.submit(c)} />;
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
