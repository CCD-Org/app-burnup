import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, ButtonGroup, DynamicTable, EmptyState, Heading, Inline, Lozenge, Spinner, Stack, Tab, TabList, TabPanel, Tabs, Text, User,
} from '@forge/react';
import { BurnupChart, BurnupEditor, Errors, ShareEditor, call, emptyBurnup } from './components';

// Apps > Burnups: the user's own burnups and burnups shared with them (like Jira filters).
const App = () => {
  const [lists, setLists] = useState(null);
  const [screen, setScreen] = useState({ name: 'list' });
  const [error, setError] = useState(null);

  const reload = () => { setLists(null); call('listBurnups').then((r) => (r.error ? setError(r.error) : setLists(r))); };
  useEffect(reload, []);
  const back = () => { setScreen({ name: 'list' }); reload(); };
  const act = async (fn, payload) => {
    const r = await call(fn, payload);
    if (r.error) setError(r.error);
    return r;
  };

  if (screen.name === 'edit') {
    return (
      <Stack space="space.200">
        <Heading as="h2">{screen.burnup.id ? `Edit "${screen.burnup.name}"` : 'New burnup'}</Heading>
        <BurnupEditor initial={screen.burnup} onSaved={(b) => setScreen({ name: 'view', burnup: b })} onCancel={screen.burnup.id ? () => setScreen({ name: 'view', burnup: screen.burnup }) : back} />
      </Stack>
    );
  }
  if (screen.name === 'share') {
    return <ShareEditor burnup={screen.burnup} onSaved={(b) => setScreen({ name: 'view', burnup: b })} onCancel={() => setScreen({ name: 'view', burnup: screen.burnup })} />;
  }
  if (screen.name === 'view') {
    const b = screen.burnup;
    return (
      <Stack space="space.200">
        <Inline spread="space-between" alignBlock="center">
          <Heading as="h2">{b.name}</Heading>
          <ButtonGroup label="Burnup actions">
            <Button onClick={back}>All burnups</Button>
            {b.editable && <Button onClick={() => setScreen({ name: 'edit', burnup: b })}>Edit</Button>}
            {b.editable && <Button onClick={() => setScreen({ name: 'share', burnup: b })}>Share</Button>}
            <Button onClick={async () => { const r = await act('copyBurnup', { id: b.id }); if (r.burnup) setScreen({ name: 'edit', burnup: r.burnup }); }}>Copy</Button>
          </ButtonGroup>
        </Inline>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Text>{b.scope}</Text>
          <Lozenge>{b.sharedWith}</Lozenge>
          {!b.editable && <Inline space="space.050" alignBlock="center"><Text>Owner:</Text><User accountId={b.owner} /></Inline>}
        </Inline>
        {error && <Errors errors={[error]} />}
        <BurnupChart id={b.id} title={b.name} />
      </Stack>
    );
  }

  const table = (items, own) => ({
    head: { cells: [{ key: 'name', content: 'Name' }, { key: 'scope', content: 'Scope' }, { key: own ? 'shared' : 'owner', content: own ? 'Shared with' : 'Owner' }, { key: 'actions', content: '' }] },
    rows: items.map((b) => ({
      key: b.id,
      cells: [
        { key: 'name', content: <Button appearance="link" onClick={() => setScreen({ name: 'view', burnup: b })}>{b.name}</Button> },
        { key: 'scope', content: b.scope },
        { key: own ? 'shared' : 'owner', content: own ? <Lozenge>{b.sharedWith}</Lozenge> : <User accountId={b.owner} /> },
        {
          key: 'actions',
          content: own
            ? <Button appearance="subtle" spacing="compact" onClick={async () => { await act('deleteBurnup', { id: b.id }); reload(); }}>Delete</Button>
            : <Button appearance="subtle" spacing="compact" onClick={async () => { const r = await act('copyBurnup', { id: b.id }); if (r.burnup) setScreen({ name: 'edit', burnup: r.burnup }); }}>Copy</Button>,
        },
      ],
    })),
  });

  return (
    <Stack space="space.200">
      <Inline spread="space-between" alignBlock="center">
        <Heading as="h2">Burnups</Heading>
        <Button appearance="primary" onClick={() => setScreen({ name: 'edit', burnup: emptyBurnup() })}>Create burnup</Button>
      </Inline>
      {error && <Errors errors={[error]} />}
      {!lists && !error && <Spinner label="Loading burnups" />}
      {lists && (
        <Tabs id="burnup-tabs">
          <TabList>
            <Tab>{`My burnups (${lists.mine.length})`}</Tab>
            <Tab>{`Shared with me (${lists.shared.length})`}</Tab>
          </TabList>
          <TabPanel>
            <Box paddingBlock="space.200">
              {lists.mine.length ? <DynamicTable {...table(lists.mine, true)} /> : <EmptyState header="No burnups yet" description="Create a burnup for an Epic, a release or any JQL and share it with your team." />}
            </Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlock="space.200">
              {lists.shared.length ? <DynamicTable {...table(lists.shared, false)} /> : <Text>Nobody has shared a burnup with you yet.</Text>}
            </Box>
          </TabPanel>
        </Tabs>
      )}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
