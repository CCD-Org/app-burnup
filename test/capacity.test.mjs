// CI guard (FRG-48): the Forge usage model (scripts/capacity.mjs) must stay within limits - a change that makes views or
// snapshots heavier fails here. small = within the free tier; medium = overage under $0.10/month.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SCENARIOS, overUsd, usage } from '../scripts/capacity.mjs';

test('capacity: small team fits the Forge free tier', async () => {
  const { worst } = await usage(SCENARIOS.find((s) => s.name === 'small'));
  assert.ok(worst <= 1, `small uses ${(worst * 100).toFixed(0)}% of the free tier`);
});

test('capacity: medium team costs under $0.10/month over the free tier', async () => {
  const { u } = await usage(SCENARIOS.find((s) => s.name === 'medium'));
  assert.ok(overUsd(u) < 0.1, `medium overage $${overUsd(u).toFixed(2)}/month`);
});

test('capacity: the Confluence copy of the largest burnup fits one Jira app property with room to spare', async () => {
  const { m } = await usage(SCENARIOS.find((s) => s.name === 'large'));
  assert.ok(m.copyChars < 0.5 * 32768, `copy ${m.copyChars} chars`);
});
