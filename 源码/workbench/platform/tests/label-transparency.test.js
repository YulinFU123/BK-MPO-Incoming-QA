'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { inflateSync } = require('node:zlib');
const layout = require('../domain/label-layout');
const render = require('../desktop/label-render');
const { encode } = require('../domain/code128');
const { createLabelFiles } = require('../desktop/label-files');
const { exportWorkbook } = require('../desktop/label-workbook');
const { openZip } = require('../adapters/xlsx/zip');
const { DOMParser } = require('../vendor/xmldom');

const record = { code: '0012', name: '透明测试' };
const textElement = {
  id: 'name', type: 'text', binding: 'name', text: '',
  x: 25, y: 4, width: 30, height: 8, color: '#234567', fontSize: 10, align: 'left', bold: false,
};
const config = (elements = [
  { id: 'qr', type: 'qr', x: 4, y: 4, width: 20, height: 20 },
  { id: 'barcode', type: 'barcode', x: 4, y: 27, width: 54, height: 7 },
  { id: 'line', type: 'line', x: 25, y: 14, width: 30, height: 0, color: '#456789', strokeWidth: 0.2 },
  textElement,
]) => ({
  ...layout.preset('fixture'), width: 62, height: 40, composition: 'custom',
  template: { version: 2, width: 62, height: 40, elements },
});

function pixels(image) {
  assert.equal(image[25], 6, 'PNG needs an alpha channel');
  const width = image.readUInt32BE(16), height = image.readUInt32BE(20);
  const chunks = [];
  for (let offset = 8; offset < image.length;) {
    const length = image.readUInt32BE(offset);
    if (image.toString('ascii', offset + 4, offset + 8) === 'IDAT')
      chunks.push(image.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  const data = inflateSync(Buffer.concat(chunks));
  const rowBytes = width * 4 + 1;
  assert.equal(data.length, rowBytes * height);
  for (let y = 0; y < height; y++) assert.equal(data[y * rowBytes], 0);
  return (x, y) => {
    const offset = y * rowBytes + x * 4 + 1;
    return [...data.subarray(offset, offset + 4)];
  };
}

function verifyCodePixels(qr, bars) {
  const opaque = [0, 0, 0, 255], clear = [255, 255, 255, 0];
  const qrPixel = pixels(qr), barPixel = pixels(bars);
  const matrix = render.matrix(record.code);
  assert.deepEqual(qrPixel(0, 0), clear, 'QR quiet zone remains clear');
  for (const [y, line] of matrix.entries())
    for (const [x, dark] of line.entries())
      assert.deepEqual(qrPixel((x + 4) * 12 + 6, (y + 4) * 12 + 6), dark ? opaque : clear);
  const { bits } = encode(record.code);
  assert.equal(bars.readUInt32BE(16), bits.length * 3);
  for (let i = 0; i < bits.length; i++)
    assert.deepEqual(barPixel(i * 3 + 1, 1), bits[i] === '1' ? opaque : clear);
}

function verifySvg(svg) {
  const doc = new DOMParser().parseFromString(svg, 'application/xml');
  const rects = [...doc.getElementsByTagName('rect')];
  assert(rects.some((r) => r.parentNode.tagName === 'clipPath'));
  assert(rects.every((r) => r.parentNode.tagName === 'clipPath' || r.getAttribute('fill') === 'none'),
    'page, label and code backgrounds do not paint a rectangle');
  for (const id of ['qr', 'barcode', 'line', 'name']) {
    const group = [...doc.getElementsByTagName('g')].find((g) => g.getAttribute('data-element-id') === id);
    assert(group, `missing ${id}`);
    const item = group.firstChild;
    assert.equal(item.tagName, id === 'name' ? 'text' : 'path');
    assert.equal(item.getAttribute('fill'), { qr: '#000', barcode: '#000', line: 'none', name: '#234567' }[id]);
  }
}

test('fixture graphics paint only QR modules, barcode bars, text, and strokes in preview and output', async (t) => {
  const folder = await fs.mkdtemp(join(tmpdir(), 'bk-label-alpha-'));
  const file = join(folder, 'labels.zip');
  t.after(async () => {
    await fs.unlink(file).catch((err) => { if (err.code !== 'ENOENT') throw err; });
    await fs.rmdir(folder);
  });
  const selected = config();
  const plan = layout.plan(selected, [record]);
  verifySvg(render.labelSvg(plan));
  verifySvg(render.pageSvg(plan, 0));
  const printedSvg = render.printHtml(plan).match(/<svg\b[\s\S]*?<\/svg>/)[0];
  verifySvg(printedSvg);

  const exports = createLabelFiles({
    controller: { hostContext: () => ({ unlocked: true, sessionId: 'isolated-label-render' }) },
    save: async () => file,
  });
  await exports.export({ format: 'png', config: selected, records: [record] });
  const bundle = openZip(await fs.readFile(file));
  verifySvg(bundle.read('标签页1.svg').toString('utf8'));
  verifyCodePixels(bundle.read('001_0012.png'), bundle.read('条形码_001_1.png'));

  const workbook = openZip(exportWorkbook(plan));
  verifyCodePixels(workbook.read('xl/media/label1.png'), workbook.read('xl/media/barcode1-0.png'));
  const drawing = workbook.read('xl/drawings/drawing1.xml').toString('utf8');
  assert.match(drawing, /txBox="1"\/><\/xdr:nvSpPr><xdr:spPr>[\s\S]*?<a:noFill\//);
});

test('Excel exports a text-only fixture label without adding a QR or filling the text box', () => {
  const plan = layout.plan(config([textElement]), [record]);
  assert.equal(plan.positions[0].qr, null);
  const workbook = openZip(exportWorkbook(plan));
  assert.equal(workbook.names.some((name) => name.startsWith('xl/media/')), false);
  const drawing = workbook.read('xl/drawings/drawing1.xml').toString('utf8');
  assert.match(drawing, /<a:t xml:space="preserve">透明测试<\/a:t>/);
  assert.match(drawing, /<a:noFill\/><a:ln><a:noFill\/><\/a:ln>/);
});
