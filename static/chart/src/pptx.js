// PowerPoint export of a burnup (FRG-54): a 16:9 deck with a native, editable chart (data embedded as a workbook, as
// PowerPoint does itself) and a summary slide. Pure - built in the browser, tested in node; no external libraries.
import { xlsx, zip } from './xlsx.js';

const enc = new TextEncoder();
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const NS_C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const NS_PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const W = 12192000; const H = 6858000;   // 16:9, EMU
const EMU = 914400;                      // per inch

// Light theme, same colours as the chart in the app (Atlassian chart tokens)
const COLOR = { Scope: '758195', Done: '1D7AFC', Ideal: '8590A2', Forecast: '0C66E4', Baseline: 'E56910' };
const EXTRA = ['8270DB', '2898BD', 'CD519D', 'E56910', '6A9A23', 'B38600'];
const DASHED = new Set(['Ideal', 'Forecast', 'Baseline']);
const TEXT = '172B4D'; const SUBTLE = '626F86';

// eslint-disable-next-line no-control-regex
const xml = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const col = (i) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
/** YYYY-MM-DD -> Excel / PowerPoint date serial. */
export const serial = (d) => Math.round((Date.parse(`${d}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86400000);
const niceDate = (d) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '-');
const num = (v) => (v === null || v === undefined ? '-' : Number.isInteger(v) ? String(v) : v.toFixed(1));

/** Chart table: dates (all line points) x lines; null where a line has no point (the chart spans the gap). */
export function chartTable(data) {
  const dates = [...new Set(data.series.map((p) => p.date))].sort();
  const at = new Map(data.series.map((p) => [`${p.line}|${p.date}`, p.value]));
  return { dates, lines: data.lines, values: data.lines.map((l) => dates.map((d) => (at.has(`${l}|${d}`) ? at.get(`${l}|${d}`) : null))) };
}

/** Key figures for the summary slide: [[label, value]] (same wording as the burnup page). */
export function keyFigures(data) {
  const s = data.summary; const mc = s.monteCarlo; const b = s.baseline;
  const forecast = s.remaining === 0 ? 'Complete' : s.forecast ? niceDate(s.forecast) : 'No progress';
  return [
    ['Done', `${s.percent}%  (${num(s.done)} of ${num(s.scope)})`],
    ['Remaining', num(s.remaining)],
    ['Likely done by', mc ? `${niceDate(mc.p85)}  (85%; 50%: ${niceDate(mc.p50)}, 95%: ${mc.p95 ? niceDate(mc.p95) : 'over 5 years'})` : forecast],
    ...(data.target ? [['Target', niceDate(data.target)]] : []),
    ...(data.target && mc && mc.chanceByTarget !== null ? [['Chance by target', `${mc.chanceByTarget}%`]] : []),
    ...(data.time && (data.time.logged || data.time.planned !== null)
      ? [['Time', data.time.planned !== null ? `${num(data.time.logged)} of ${num(data.time.planned)} planned days logged${data.time.used !== null ? ` (${data.time.used}%)` : ''}` : `${num(data.time.logged)} days logged`]] : []),
    ['Scope change', `${s.scopeChange >= 0 ? '+' : ''}${num(s.scopeChange)} since ${niceDate(data.start)}`],
    ['Velocity / week', `${num(s.velocityPerWeek)} (last 4 weeks)`],
    ...s.extra.map((l) => [l.name, num(l.value)]),
    ...(b ? [['Scope vs baseline', `${b.scopeChange >= 0 ? '+' : ''}${num(b.scopeChange)}${b.scopePercent !== null ? ` (${b.scopePercent >= 0 ? '+' : ''}${b.scopePercent}%)` : ''} - ${b.name}, ${niceDate(b.day)}`]] : []),
    ...(b && b.end ? [['Vs baseline plan', b.slipDays === null ? '-' : b.slipDays === 0 ? 'On plan' : `${Math.abs(b.slipDays)} days ${b.slipDays > 0 ? 'late' : 'early'}`]] : []),
  ];
}

// ---------- chart part ----------
function lineXml(color, dashed, w = 28575) {
  return `<a:ln w="${w}" cap="rnd"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill>${dashed ? '<a:prstDash val="dash"/>' : ''}<a:round/></a:ln>`;
}
function serXml(t, i, color, kind) {
  const n = t.dates.length;
  const c = col(i + 1);
  const name = t.lines[i];
  const cat = `<c:cat><c:numRef><c:f>Sheet1!$A$2:$A$${n + 1}</c:f><c:numCache><c:formatCode>yyyy-mm-dd</c:formatCode><c:ptCount val="${n}"/>`
    + t.dates.map((d, k) => `<c:pt idx="${k}"><c:v>${serial(d)}</c:v></c:pt>`).join('') + '</c:numCache></c:numRef></c:cat>';
  const val = `<c:val><c:numRef><c:f>Sheet1!$${c}$2:$${c}$${n + 1}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${n}"/>`
    + t.values[i].map((v, k) => (v === null ? '' : `<c:pt idx="${k}"><c:v>${v}</c:v></c:pt>`)).join('') + '</c:numCache></c:numRef></c:val>';
  const tx = `<c:tx><c:strRef><c:f>Sheet1!$${c}$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${xml(name)}</c:v></c:pt></c:strCache></c:strRef></c:tx>`;
  const head = `<c:idx val="${i}"/><c:order val="${i}"/>${tx}`;
  if (kind === 'area') {
    return `<c:ser>${head}<c:spPr><a:solidFill><a:srgbClr val="${color}"><a:alpha val="30000"/></a:srgbClr></a:solidFill>${lineXml(color, false, 19050)}</c:spPr>${cat}${val}</c:ser>`;
  }
  return `<c:ser>${head}<c:spPr>${lineXml(color, DASHED.has(name))}</c:spPr><c:marker><c:symbol val="none"/></c:marker>${cat}${val}<c:smooth val="0"/></c:ser>`;
}
const txPr = (sz, color) => `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${sz}"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;

export function chartXml(data) {
  const t = chartTable(data);
  let x = 0;
  const colorOf = (l) => COLOR[l] || EXTRA[(x++) % EXTRA.length];
  const colors = t.lines.map(colorOf);
  const doneIdx = t.lines.indexOf('Done');
  const area = doneIdx >= 0 ? `<c:areaChart><c:grouping val="standard"/><c:varyColors val="0"/>${serXml(t, doneIdx, colors[doneIdx], 'area')}<c:axId val="1001"/><c:axId val="1002"/></c:areaChart>` : '';
  const lines = t.lines.map((l, i) => (i === doneIdx ? '' : serXml(t, i, colors[i], 'line'))).join('');
  return `${HEAD}<c:chartSpace xmlns:c="${NS_C}" xmlns:a="${NS_A}" xmlns:r="${NS_R}"><c:date1904 val="0"/><c:roundedCorners val="0"/>`
    + '<c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/>'
    + area
    + `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${lines}<c:marker val="1"/><c:axId val="1001"/><c:axId val="1002"/></c:lineChart>`
    + '<c:dateAx><c:axId val="1001"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/>'
    + '<c:numFmt formatCode="d mmm" sourceLinked="0"/><c:majorTickMark val="out"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>'
    + `<c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="C1C7D0"/></a:solidFill></a:ln></c:spPr>${txPr(1000, SUBTLE)}`
    + '<c:crossAx val="1002"/><c:crosses val="autoZero"/><c:auto val="0"/><c:lblOffset val="100"/><c:baseTimeUnit val="days"/></c:dateAx>'
    + '<c:valAx><c:axId val="1002"/><c:scaling><c:orientation val="minMax"/><c:min val="0"/></c:scaling><c:delete val="0"/><c:axPos val="l"/>'
    + '<c:majorGridlines><c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="EBECF0"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>'
    + '<c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>'
    + `<c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${txPr(1000, SUBTLE)}<c:crossAx val="1001"/><c:crosses val="autoZero"/><c:crossBetween val="midCat"/></c:valAx>`
    + '</c:plotArea>'
    + `<c:legend><c:legendPos val="t"/><c:overlay val="0"/>${txPr(1100, TEXT)}</c:legend><c:plotVisOnly val="1"/><c:dispBlanksAs val="span"/></c:chart>`
    + '<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1000"/></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>'
    + '<c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>';
}

/** The chart's workbook (PowerPoint's "Edit data"): Date + one column per line. */
export function chartWorkbook(data) {
  const t = chartTable(data);
  return xlsx([{ name: 'Sheet1', dateCols: [0], rows: [['Date', ...t.lines], ...t.dates.map((d, k) => [serial(d), ...t.values.map((v) => (v[k] === null ? '' : v[k]))])] }]);
}

// ---------- slides ----------
const GRP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const run = (text, { sz = 1400, b = false, color = TEXT } = {}) => `<a:r><a:rPr lang="en-US" sz="${sz}"${b ? ' b="1"' : ''} dirty="0"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:rPr><a:t>${xml(text)}</a:t></a:r>`;
/** paragraphs: [[runs...]] */
function textBox(id, name, x, y, w, h, paragraphs) {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xml(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>`
    + `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>`
    + '<p:txBody><a:bodyPr wrap="square" lIns="0" rIns="0" tIns="0" bIns="0" rtlCol="0"><a:normAutofit/></a:bodyPr><a:lstStyle/>'
    + paragraphs.map((runs) => `<a:p><a:pPr><a:spcAft><a:spcPts val="600"/></a:spcAft></a:pPr>${runs.join('')}</a:p>`).join('')
    + '</p:txBody></p:sp>';
}
const slide = (shapes) => `${HEAD}<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld><p:spTree>${GRP}${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
const M = Math.round(0.5 * EMU);

function chartSlide(name, data) {
  const s = data.summary;
  const measure = data.measureLabel === 'Issue count' ? 'issues' : String(data.measureLabel || '').toLowerCase();
  const sub = `${num(s.done)} of ${num(s.scope)} ${measure} done (${s.percent}%) · ${niceDate(data.start)} - ${niceDate(data.end)}`
    + (s.monteCarlo ? ` · likely done by ${niceDate(s.monteCarlo.p85)}` : '');
  const graphic = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Burnup chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>`
    + `<p:xfrm><a:off x="${M}" y="${Math.round(1.45 * EMU)}"/><a:ext cx="${W - 2 * M}" cy="${H - Math.round(1.45 * EMU) - M}"/></p:xfrm>`
    + `<a:graphic><a:graphicData uri="${NS_C}"><c:chart xmlns:c="${NS_C}" r:id="rId2"/></a:graphicData></a:graphic></p:graphicFrame>`;
  return slide(textBox(2, 'Title', M, Math.round(0.4 * EMU), W - 2 * M, Math.round(0.6 * EMU), [[run(name || 'Burnup', { sz: 2800, b: true })]])
    + textBox(3, 'Subtitle', M, Math.round(1.0 * EMU), W - 2 * M, Math.round(0.4 * EMU), [[run(sub, { sz: 1400, color: SUBTLE })]])
    + graphic);
}

function summarySlide(name, data) {
  const figures = keyFigures(data).map(([l, v]) => [run(`${l}: `, { sz: 1600, b: true }), run(v, { sz: 1600 })]);
  const notes = (data.notes || []).slice().sort((a, b) => (a.day < b.day ? -1 : 1)).slice(-14)
    .map((n) => [run(`${niceDate(n.day)}  `, { sz: 1200, b: true, color: SUBTLE }), run(n.text, { sz: 1200 })]);
  const half = Math.round((W - 3 * M) / 2);
  const top = Math.round(1.3 * EMU);
  return slide(textBox(2, 'Title', M, Math.round(0.4 * EMU), W - 2 * M, Math.round(0.6 * EMU), [[run(`${name || 'Burnup'} - summary`, { sz: 2800, b: true })]])
    + textBox(3, 'Key figures', M, top, notes.length ? half : W - 2 * M, H - top - M, figures)
    + (notes.length ? textBox(4, 'Notes', 2 * M + half, top, half, H - top - M, [[run('Notes', { sz: 1600, b: true })], ...notes]) : '')
    + textBox(5, 'Footer', M, H - Math.round(0.45 * EMU), W - 2 * M, Math.round(0.3 * EMU),
      [[run(`${data.measureLabel}. Exported ${niceDate(data.today)} from Burnup for Jira.`, { sz: 1000, color: SUBTLE })]]));
}

// ---------- package ----------
const THEME = `${HEAD}<a:theme xmlns:a="${NS_A}" name="Burnup"><a:themeElements>`
  + '<a:clrScheme name="Burnup"><a:dk1><a:srgbClr val="172B4D"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546F"/></a:dk2><a:lt2><a:srgbClr val="F7F8F9"/></a:lt2>'
  + '<a:accent1><a:srgbClr val="1D7AFC"/></a:accent1><a:accent2><a:srgbClr val="758195"/></a:accent2><a:accent3><a:srgbClr val="E56910"/></a:accent3><a:accent4><a:srgbClr val="8270DB"/></a:accent4>'
  + '<a:accent5><a:srgbClr val="2898BD"/></a:accent5><a:accent6><a:srgbClr val="6A9A23"/></a:accent6><a:hlink><a:srgbClr val="0C66E4"/></a:hlink><a:folHlink><a:srgbClr val="5E4DB2"/></a:folHlink></a:clrScheme>'
  + '<a:fontScheme name="Burnup"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>'
  + '<a:fmtScheme name="Burnup"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>'
  + '<a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>'
  + '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>'
  + '<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>'
  + '</a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>';
const CLRMAP = 'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';
const rels = (list) => `${HEAD}<Relationships xmlns="${NS_PKG}">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${type.startsWith('http') ? type : `${NS_R}/${type}`}" Target="${target}"/>`).join('')}</Relationships>`;
const CT = 'application/vnd.openxmlformats-officedocument';

/** { name, data (chart with summary, notes) } -> Uint8Array of a .pptx */
export function burnupPptx({ name, data }) {
  const f = (n, t) => ({ name: n, data: typeof t === 'string' ? enc.encode(t) : t });
  return zip([
    f('[Content_Types].xml', `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
      + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
      + `<Default Extension="xlsx" ContentType="${CT}.spreadsheetml.sheet"/>`
      + `<Override PartName="/ppt/presentation.xml" ContentType="${CT}.presentationml.presentation.main+xml"/>`
      + `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${CT}.presentationml.slideMaster+xml"/>`
      + `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${CT}.presentationml.slideLayout+xml"/>`
      + `<Override PartName="/ppt/slides/slide1.xml" ContentType="${CT}.presentationml.slide+xml"/>`
      + `<Override PartName="/ppt/slides/slide2.xml" ContentType="${CT}.presentationml.slide+xml"/>`
      + `<Override PartName="/ppt/theme/theme1.xml" ContentType="${CT}.theme+xml"/>`
      + `<Override PartName="/ppt/presProps.xml" ContentType="${CT}.presentationml.presProps+xml"/>`
      + `<Override PartName="/ppt/charts/chart1.xml" ContentType="${CT}.drawingml.chart+xml"/></Types>`),
    f('_rels/.rels', rels([['rId1', 'officeDocument', 'ppt/presentation.xml']])),
    f('ppt/presentation.xml', `${HEAD}<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" saveSubsetFonts="1">`
      + '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>'
      + '<p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst>'
      + `<p:sldSz cx="${W}" cy="${H}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`),
    f('ppt/_rels/presentation.xml.rels', rels([['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId2', 'slide', 'slides/slide1.xml'],
      ['rId3', 'slide', 'slides/slide2.xml'], ['rId4', 'theme', 'theme/theme1.xml'], ['rId5', 'presProps', 'presProps.xml']])),
    f('ppt/presProps.xml', `${HEAD}<p:presentationPr xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"/>`),
    f('ppt/theme/theme1.xml', THEME),
    f('ppt/slideMasters/slideMaster1.xml', `${HEAD}<p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">`
      + `<p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GRP}</p:spTree></p:cSld>`
      + `<p:clrMap ${CLRMAP}/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>`
      + '<p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>'),
    f('ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']])),
    f('ppt/slideLayouts/slideLayout1.xml', `${HEAD}<p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" type="blank" preserve="1">`
      + `<p:cSld name="Blank"><p:spTree>${GRP}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`),
    f('ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']])),
    f('ppt/slides/slide1.xml', chartSlide(name, data)),
    f('ppt/slides/_rels/slide1.xml.rels', rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'chart', '../charts/chart1.xml']])),
    f('ppt/slides/slide2.xml', summarySlide(name, data)),
    f('ppt/slides/_rels/slide2.xml.rels', rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']])),
    f('ppt/charts/chart1.xml', chartXml(data)),
    f('ppt/charts/_rels/chart1.xml.rels', rels([['rId1', 'package', '../embeddings/Microsoft_Excel_Worksheet1.xlsx']])),
    f('ppt/embeddings/Microsoft_Excel_Worksheet1.xlsx', chartWorkbook(data)),
  ]);
}
