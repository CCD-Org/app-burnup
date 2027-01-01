import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBurnup } from '../src/lib/burnup.js';
import { withBaseline } from '../src/lib/plan.js';
import { burnupPptx, chartTable, chartXml, keyFigures, serial } from '../static/chart/src/pptx.js';
import { fileName } from '../static/chart/src/sheets.js';

const pt = (key, status, day, value = 1) => ({ key, created: '2027-01-01', value, estimated: true, timeline: [{ day: '2027-01-01', status: '1' }, ...(status === '5' ? [{ day, status: '5' }] : [])] });
export function sample() {
  const chart = withBaseline(buildBurnup([pt('T-1', '5', '2027-01-05', 3), pt('T-2', '5', '2027-01-12', 2), pt('T-3', '1', null, 5)],
    { doneStatuses: ['5'], lines: [], start: '2027-01-01', end: '2027-01-20', target: '2027-02-10', today: '2027-01-20' }),
  { id: 'b', name: 'Plan A', day: '2027-01-05', scope: 8, done: 1, target: '2027-02-05', forecast: '2027-02-05' });
  return { ...chart, name: 'Release <1> & co', measureLabel: 'Story points', notes: [{ id: 'n', day: '2027-01-10', text: 'Client added "search"' }], history: null };
}
const unzipNames = (bytes) => {
  const names = []; const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let p = 0; p + 30 < bytes.length && dv.getUint32(p, true) === 0x04034b50;) {
    const size = dv.getUint32(p + 18, true); const n = dv.getUint16(p + 26, true);
    names.push(new TextDecoder().decode(bytes.subarray(p + 30, p + 30 + n))); p += 30 + n + size;
  }
  return names;
};

test('PowerPoint: serial dates, chart table with gaps, key figures', () => {
  assert.equal(serial('1900-01-01'), 2);
  assert.equal(serial('2027-01-01'), 46388);
  const data = sample();
  const t = chartTable(data);
  assert.deepEqual(t.lines, data.lines);
  assert.ok(t.values[t.lines.indexOf('Ideal')].some((v) => v !== null));
  assert.ok(t.values[t.lines.indexOf('Forecast')].some((v) => v === null), 'forecast only from today on');
  const figures = Object.fromEntries(keyFigures(data));
  assert.match(figures.Done, /^50% \s*\(5 of 10\)$/);
  assert.equal(figures.Target, '10 Feb 2027');
  assert.match(figures['Scope vs baseline'], /^\+2 \(\+25%\) - Plan A/);
});

test('PowerPoint: package parts, native chart with Done as area, escaped text, file name', () => {
  const data = sample();
  const bytes = burnupPptx({ name: data.name, data });
  const names = unzipNames(bytes);
  for (const part of ['[Content_Types].xml', 'ppt/presentation.xml', 'ppt/slides/slide1.xml', 'ppt/slides/slide2.xml', 'ppt/charts/chart1.xml',
    'ppt/embeddings/Microsoft_Excel_Worksheet1.xlsx', 'ppt/theme/theme1.xml', 'ppt/slideMasters/slideMaster1.xml']) assert.ok(names.includes(part), part);
  const xml = chartXml(data);
  assert.equal((xml.match(/<c:ser>/g) || []).length, data.lines.length);
  assert.match(xml, /<c:areaChart>.*<c:v>Done<\/c:v>.*<\/c:areaChart>/s);
  assert.match(xml, /<c:dateAx>/);
  const text = new TextDecoder().decode(bytes);
  assert.ok(text.includes('Release &lt;1&gt; &amp; co'));
  assert.ok(!text.includes('Release <1>'));
  assert.equal(fileName('Release 1', '2027-01-20', 'pptx'), 'burnup-Release-1-2027-01-20.pptx');
});
