// Snapshot ledger storage (FRG-48): ledger:<id>:meta + ledger:<id>:<n>. kv = { get, set, delete } (Forge kvs or a test fake).
import { joinLedger, splitLedger } from './snapshots.js';

export const LEDGER = 'ledger:';

export async function loadLedger(kvs, id) {
  const meta = await kvs.get(`${LEDGER}${id}:meta`);
  if (!meta) return null;
  const parts = await Promise.all(Array.from({ length: meta.parts }, (_, i) => kvs.get(`${LEDGER}${id}:${i}`)));
  return joinLedger(meta, parts.map((x) => x || {}));
}

export async function saveLedger(kvs, id, ledger) {
  const old = await kvs.get(`${LEDGER}${id}:meta`);
  const { meta, parts } = splitLedger(ledger);
  for (const [i, part] of parts.entries()) await kvs.set(`${LEDGER}${id}:${i}`, part);
  await kvs.set(`${LEDGER}${id}:meta`, meta);   // meta last: readers never see a part count without its parts
  for (let i = parts.length; i < (old?.parts || 0); i += 1) await kvs.delete(`${LEDGER}${id}:${i}`);
}

export async function deleteLedger(kvs, id) {
  const meta = await kvs.get(`${LEDGER}${id}:meta`);
  if (!meta) return;
  await kvs.delete(`${LEDGER}${id}:meta`);
  for (let i = 0; i < meta.parts; i += 1) await kvs.delete(`${LEDGER}${id}:${i}`);
}

