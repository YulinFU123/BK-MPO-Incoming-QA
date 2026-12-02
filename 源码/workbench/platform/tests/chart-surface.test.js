'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const chart = require('../desktop/chart-surface');

test('inspection shows the hovered value and keeps a single keyboard or mouse selection', () => {
  function mark(tagName) {
    const attrs = new Map();
    return {
      tagName,
      textContent: '',
      hasAttribute: (key) => attrs.has(key),
      getAttribute: (key) => attrs.get(key),
      setAttribute: (key, value) => attrs.set(key, value),
      removeAttribute: (key) => attrs.delete(key),
    };
  }
  const original = global.document;
  global.document = { createElement: mark };
  try {
    const updates = [];
    const { readout, bind } = chart.feedback({ onMarkChange: (point) => updates.push(point) });
    const first = mark('circle'), second = mark('rect');
    let opened = 0;
    bind(first, '11月24日，不良数量 2', () => { opened++; });
    bind(second, '装配偏差，不良数量 6');
    first.onpointerenter();
    assert.equal(first.getAttribute('data-chart-hovered'), '');
    assert.match(readout.textContent, /11月24日，不良数量 2 · 点击查看明细/);
    first.onclick();
    first.onpointerleave();
    assert.equal(opened, 1);
    assert.equal(first.getAttribute('aria-pressed'), 'true');
    assert.match(readout.textContent, /^已选中/);
    assert.deepEqual(updates, [first], 'selection and pointer leave within the selected mark do not repaint its guide');
    second.onfocus();
    assert.match(readout.textContent, /装配偏差，不良数量 6 · 点击选中/);
    let prevented = false;
    second.onkeydown({ key: ' ', preventDefault: () => { prevented = true; } });
    second.onblur();
    assert.equal(prevented, true);
    assert.equal(first.hasAttribute('data-chart-selected'), false);
    assert.equal(second.getAttribute('aria-pressed'), 'true');
    assert.match(readout.textContent, /^已选中 · 装配偏差/);
    first.onpointerenter();
    first.onpointercancel();
    assert.equal(first.hasAttribute('data-chart-hovered'), false);
    assert.equal(updates.at(-1), second);
  } finally {
    global.document = original;
  }
});

test('transition redraws only for a different chart and respects reduced motion and high contrast', () => {
  const animations = [];
  const media = new Set();
  const browser = { matchMedia: (query) => ({ matches: media.has(query) }) };
  const ownerDocument = { defaultView: browser, documentElement: { dataset: {} } };
  const mount = () => ({ ownerDocument, animate: (frames, timing) => animations.push({ frames, timing }) });
  chart.animateUpdate(mount(), 'trend', ['11-10', 4]);
  chart.animateUpdate(mount(), 'trend', ['11-10', 4]);
  chart.animateUpdate(mount(), 'trend', ['11-11', 4]);
  chart.animateUpdate(mount(), 'rank', ['11-11', 4]);
  assert.deepEqual(animations.map(({ frames }) => frames.at(-1)), [{ opacity: 1 }, { opacity: 1 }, { opacity: 1 }]);
  assert.ok(animations.every(({ frames }) => frames[0].opacity >= .85));
  media.add('(prefers-reduced-motion: reduce)');
  chart.animateUpdate(mount(), 'trend', ['11-12', 8]);
  media.clear();
  chart.animateUpdate(mount(), 'trend', ['11-12', 8]);
  media.add('(forced-colors: active)');
  chart.animateUpdate(mount(), 'trend', ['11-13', 4]);
  media.clear();
  ownerDocument.documentElement.dataset.uiTheme = 'contrast';
  chart.animateUpdate(mount(), 'trend', ['11-14', 6]);
  assert.equal(animations.length, 3);
});

test('quantity scale keeps integer ticks, includes zero, and bounds every finite original value', () => {
  for (const values of [[0, 0], [1], [3, 9], [8, 10], [9999, 120000], [-3, 5]]) {
    const scale = chart.scale(values, true);
    assert.ok(scale.ticks.every(Number.isInteger));
    assert.ok(scale.ticks.every(Number.isFinite));
    assert.ok(scale.min <= Math.min(0, ...values));
    assert.ok(scale.max >= Math.max(...values));
    assert.ok(scale.max > scale.min);
    assert.ok(scale.ticks.length <= 8);
  }
});
test('chart formatting keeps missing distinct from zero and formats rates once as percentages', () => {
  assert.equal(chart.format(null), '缺少数据');
  assert.equal(chart.format(undefined), '缺少数据');
  assert.equal(chart.format(NaN), '缺少数据');
  assert.equal(chart.format(0), '0');
  assert.equal(chart.format(0.0267, true), '2.67%');
  assert.equal(chart.format(0.00001, true), '0.001%');
  assert.equal(chart.format(1, true), '100%');
  const domain = chart.scale([0, 0.0267]);
  assert.ok(domain.max >= 0.0267 && domain.max < 0.1);
});
test('dense charts allocate room for every original point and reject mismatched periods', () => {
  const labels = Array.from({ length: 121 }, (_, i) => String(i));
  const series = [{ name: '构造检验数', values: labels.map((_, i) => (i % 7 ? 12345678 : null)) }];
  const copy = structuredClone(series);
  const geometry = chart.layout(labels, series);
  assert.ok(geometry.width >= 120 * geometry.gap);
  assert.ok(geometry.gap > 70);
  assert.deepEqual(series, copy);
  assert.throws(() => chart.layout(labels, [{ values: [1] }]), /长度不一致/);
});

test('reference home compact charts reduce height while preserving full point width and the original default', () => {
  const labels = ['10-01', '10-02', '10-03'];
  const series = [{ values: [1, 2, 1] }];
  const normal = chart.layout(labels, series),
    compact = chart.layout(labels, series, { compact: true });
  assert.equal(normal.height, 320);
  assert.equal(compact.height, 200);
  assert.ok(compact.width <= normal.width);
  assert.deepEqual(normal.domain, compact.domain);
  assert.ok(compact.height - compact.top - compact.bottom > 100);
});
test('BI trends can bridge internal gaps without creating points or changing their dates', () => {
  class Element {
    constructor(tagName) {
      this.tagName = tagName;
      this.attrs = new Map();
      this.children = [];
      this.textContent = '';
      this.style = { setProperty() {} };
      this.classList = { add: (name) => this.setAttribute('class', name) };
    }
    setAttribute(key, value) { this.attrs.set(key, value); }
    removeAttribute(key) { this.attrs.delete(key); }
    hasAttribute(key) { return this.attrs.has(key); }
    getAttribute(key) { return this.attrs.get(key); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    before() {}
    querySelectorAll(selector) {
      return descendants(this).filter((node) => node.hasAttribute(selector.slice(1, -1)));
    }
  }
  const descendants = (node) => node.children.flatMap((child) => [child, ...descendants(child)]);
  const original = global.document;
  global.document = {
    createElement: (tag) => new Element(tag),
    createElementNS: (_, tag) => new Element(tag),
    createTextNode: (textContent) => Object.assign(new Element('#text'), { textContent }),
  };
  try {
    const labels = Array.from({ length: 9 }, (_, i) => '2026-11-0' + (i + 1));
    const values = [null, 12, null, null, 0, 7, null, 5, null];
    const series = [{ name: '不良', values }];
    const byClass = (element, name) => descendants(element).filter((node) => node.getAttribute('class') === name);
    for (const create of [
      (onPoint) => chart.create({ labels, series, bridgeMissing: true, onPoint: (_, i) => onPoint(i) }),
      (onPoint) => chart.createFitted({
        labels, values, title: '趋势', metricLabel: '不良', bridgeMissing: true,
        pointAction: (i) => () => onPoint(i),
      }),
    ]) {
      const opened = [];
      const graph = create((i) => opened.push(labels[i]));
      const points = byClass(graph, 'cs-point');
      const bridges = byClass(graph, 'cs-gap-bridge');
      assert.deepEqual(points.map((node) => node.getAttribute('data-period')), ['1', '4', '5', '7']);
      assert.equal(bridges.length, 2);
      for (const [bridge, start, end] of [[bridges[0], points[0], points[1]], [bridges[1], points[2], points[3]]]) {
        for (const axis of ['x', 'y']) {
          assert.equal(bridge.getAttribute(axis + '1'), start.getAttribute('c' + axis));
          assert.equal(bridge.getAttribute(axis + '2'), end.getAttribute('c' + axis));
        }
        assert.equal(bridge.hasAttribute('data-chart-mark'), false);
      }
      assert.match(points[1].getAttribute('aria-label'), /2026-11-05.*0/);
      points[1].onclick();
      assert.deepEqual(opened, ['2026-11-05']);
    }
    assert.equal(byClass(chart.create({ labels, series }), 'cs-gap-bridge').length, 0);
    const boundary = [{ ...series[0], breakBefore: 6 }];
    assert.equal(byClass(chart.create({ labels, series: boundary, bridgeMissing: true }), 'cs-gap-bridge').length, 1);
  } finally {
    global.document = original;
  }
});
test('logo assets contain complete PNG and seven independently sized ICO frames without external references', () => {
  const directory = path.join(__dirname, '../desktop/app/assets');
  const svg = fs.readFileSync(path.join(directory, 'logo.svg'), 'utf8');
  assert.doesNotMatch(svg, /https?:\/\/(?!www\.w3\.org)|<script|<foreignObject|href=/i);
  const png = fs.readFileSync(path.join(directory, 'logo.png'));
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.equal(png.readUInt32BE(16), 256);
  const ico = fs.readFileSync(path.join(directory, 'logo.ico'));
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 7);
  [16, 24, 32, 48, 64, 128, 256].forEach((size, i) => {
    const at = 6 + i * 16,
      length = ico.readUInt32LE(at + 8),
      offset = ico.readUInt32LE(at + 12);
    assert.equal(ico[at] || 256, size);
    assert.equal(ico.subarray(offset + 1, offset + 4).toString(), 'PNG');
    assert.equal(ico.readUInt32BE(offset + 16), size);
    assert.ok(offset + length <= ico.length);
  });
});
