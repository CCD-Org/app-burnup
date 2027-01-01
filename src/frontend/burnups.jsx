import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, ButtonGroup, DynamicTable, EmptyState, Heading, Inline, Lozenge, Spinner, Stack, Tab, TabList, TabPanel, Tabs, Text, Textfield,
  User, xcss,
} from '@forge/react';
import { BurnupChart, BurnupEditor, Errors, LicenseMessage, ShareEditor, call, emptyBurnup, niceDate, useLicenseBlock } from './components';
import { ScopeLog } from './scope-log';

// Apps > Burnups: the user's own burnups and burnups shared with them, laid out like Jira's Filters directory.
const PAGE = xcss({ paddingBlockEnd: 'space.400' });
const TAB = xcss({ paddingBlockStart: 'space.200' });

const PageHeader = ({ title, description, actions, onBack }) => (
  <Stack space="space.100">
    {onBack && <Box><Button appearance="subtle" spacing="compact" onClick={onBack}>&lt; Burnups</Button></Box>}
    <Inline spread="space-between" alignBlock="center" shouldWrap>
      <Heading size="large" as="h1">{title}</Heading>
      {actions}
    </Inline>
    {description}
  </Stack>
);

const App = () => {
  const blocked = useLicenseBlock();
  return blocked ? <Box xcss={PAGE}><LicenseMessage /></Box> : <Burnups />;
};

const Burnups = () => {
  const [lists, setLists] = useState(null);
  const [screen, setScreen] = useState({ name: 'list' });
  const [error, setError] = useState(null);
  const [query, setQuery] = useState('');

  const reload = () => { setLists(null); setError(null); call('listBurnups').then((r) => (r.error ? setError(r.error) : setLists(r))); };
  useEffect(reload, []);
  const back = () => { setScreen({ name: 'list' }); reload(); };
  const act = async (fn, payload) => {
    const r = await call(fn, payload);
    if (r.error) setError(r.error);
    return r;
  };
  const copy = async (b) => { const r = await act('copyBurnup', { id: b.id }); if (r.burnup) setScreen({ name: 'edit', burnup: r.burnup }); };

  // list entries carry no configuration (FRG-48: lean index) - the editor gets the full burnup
  useEffect(() => {
    if (screen.name === 'edit' && screen.burnup.id && !screen.burnup.config) {
      call('getBurnup', { id: screen.burnup.id }).then((r) => (r.error ? setError(r.error) : setScreen({ name: 'edit', burnup: r.burnup })));
    }
  }, [screen]);

  if (screen.name === 'edit') {
    const b = screen.burnup;
    if (b.id && !b.config) return error ? <Errors errors={[error]} /> : <Spinner label="Loading burnup" />;
    return (
      <Box xcss={PAGE}>
        <Stack space="space.300">
          <PageHeader title={b.id ? `Edit ${b.name}` : 'Create burnup'} onBack={back}
            description={<Text color="color.text.subtle">Choose the work to track, how to measure it and which statuses make up each line.</Text>} />
          <BurnupEditor initial={b} onSaved={(saved) => setScreen({ name: 'view', burnup: saved })} onCancel={b.id ? () => setScreen({ name: 'view', burnup: b }) : back} />
        </Stack>
      </Box>
    );
  }
  if (screen.name === 'share') {
    return (
      <Box xcss={PAGE}>
        <ShareEditor burnup={screen.burnup} onSaved={(b) => setScreen({ name: 'view', burnup: b })} onCancel={() => setScreen({ name: 'view', burnup: screen.burnup })} />
      </Box>
    );
  }
  if (screen.name === 'view') {
    const b = screen.burnup;
    return (
      <Box xcss={PAGE}>
        <Stack space="space.300">
          <PageHeader
            title={b.name}
            onBack={back}
            actions={(
              <ButtonGroup label="Burnup actions">
                {b.editable && <Button onClick={() => setScreen({ name: 'share', burnup: b })}>Share</Button>}
                {b.editable && <Button onClick={() => setScreen({ name: 'edit', burnup: b })}>Edit</Button>}
                <Button onClick={() => copy(b)}>Copy</Button>
              </ButtonGroup>
            )}
            description={(
              <Inline space="space.150" alignBlock="center" shouldWrap>
                <Text color="color.text.subtle">{b.scope}</Text>
                <Lozenge>{b.sharedWith}</Lozenge>
                {!b.editable && <Inline space="space.050" alignBlock="center"><Text color="color.text.subtle">Owner</Text><User accountId={b.owner} /></Inline>}
              </Inline>
            )}
          />
          {error && <Errors errors={[error]} />}
          <BurnupChart id={b.id} editable={b.editable} />
          <ScopeLog id={b.id} />
        </Stack>
      </Box>
    );
  }

  const match = (b) => !query.trim() || b.name.toLowerCase().includes(query.trim().toLowerCase());
  const table = (items, own) => ({
    head: {
      cells: [
        { key: 'name', content: 'Name', isSortable: true },
        { key: 'owner', content: 'Owner' },
        { key: 'shared', content: 'Shared with' },
        { key: 'scope', content: 'Scope' },
        { key: 'updated', content: 'Updated', isSortable: true },
        { key: 'actions', content: '' },
      ],
    },
    rows: items.filter(match).map((b) => ({
      key: b.id,
      cells: [
        { key: b.name.toLowerCase(), content: <Button appearance="link" spacing="none" onClick={() => setScreen({ name: 'view', burnup: b })}>{b.name}</Button> },
        { key: b.owner, content: <User accountId={b.owner} /> },
        { key: 'shared', content: <Text color="color.text.subtle">{b.sharedWith}</Text> },
        { key: 'scope', content: <Text color="color.text.subtle" maxLines={1}>{b.scope}</Text> },
        { key: b.updated || '', content: <Text color="color.text.subtle">{niceDate((b.updated || '').slice(0, 10))}</Text> },
        {
          key: 'actions',
          content: own
            ? <Button appearance="subtle" spacing="compact" onClick={async () => { await act('deleteBurnup', { id: b.id }); reload(); }}>Delete</Button>
            : <Button appearance="subtle" spacing="compact" onClick={() => copy(b)}>Copy</Button>,
        },
      ],
    })),
  });

  return (
    <Box xcss={PAGE}>
      <Stack space="space.300">
        <PageHeader
          title="Burnups"
          actions={<Button appearance="primary" onClick={() => setScreen({ name: 'edit', burnup: emptyBurnup() })}>Create burnup</Button>}
          description={<Text color="color.text.subtle">Track scope and progress of an Epic, a release or any set of issues. Save burnups and share them like filters.</Text>}
        />
        <Box xcss={xcss({ maxWidth: '320px' })}>
          <Textfield placeholder="Search burnups" value={query} onChange={(e) => setQuery(e.target.value)} />
        </Box>
        {error && <Errors errors={[error]} />}
        {!lists && !error && <Spinner label="Loading burnups" />}
        {lists && (
          <Tabs id="burnup-tabs">
            <TabList>
              <Tab>{`My burnups (${lists.mine.length})`}</Tab>
              <Tab>{`Shared with me (${lists.shared.length})`}</Tab>
            </TabList>
            <TabPanel>
              <Box xcss={TAB}>
                {lists.mine.length
                  ? <DynamicTable {...table(lists.mine, true)} defaultSortKey="name" defaultSortOrder="ASC" rowsPerPage={20} />
                  : <EmptyState header="No burnups yet" description="Create a burnup for an Epic, a release or any JQL and share it with your team."
                    primaryAction={<Button appearance="primary" onClick={() => setScreen({ name: 'edit', burnup: emptyBurnup() })}>Create burnup</Button>} />}
              </Box>
            </TabPanel>
            <TabPanel>
              <Box xcss={TAB}>
                {lists.shared.length
                  ? <DynamicTable {...table(lists.shared, false)} defaultSortKey="name" defaultSortOrder="ASC" rowsPerPage={20} />
                  : <EmptyState header="Nothing shared with you" description="Burnups that others share with you, your groups or your projects appear here." />}
              </Box>
            </TabPanel>
          </Tabs>
        )}
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
