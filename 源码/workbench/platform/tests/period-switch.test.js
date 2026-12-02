'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../desktop/app/period-switch');

function fixture(t, { reduced = false, forced = false, theme = 'silver' } = {}) {
  const original = global.document;
  const calls = [];
  let now = 0;
  const makeNode = (tag) => ({
    tag,
    attrs: {},
    children: [],
    setAttribute(key, value) { this.attrs[key] = value; },
    append(node) { this.children.push(node); },
    animate(frames, options) { this.motion = { frames, options }; },
    focus() { document.activeElement = this; },
    contains(node) { return this.children.includes(node); },
  });
  global.document = {
    createElement: makeNode,
    body: makeNode('body'),
    documentElement: { dataset: { theme } },
    defaultView: {
      performance: { now: () => now },
      matchMedia: (query) => ({ matches: query.includes('reduced-motion') ? reduced : forced }),
    },
  };
  t.after(() => { global.document = original; });
  return {
    calls,
    clock(time) { now = time; },
    render(selected, motionKey = 'fixture') {
      return create({ label: '首页分析周期', selected, motionKey, onSelect: (key) => calls.push(key) });
    },
  };
}

const position = (frame) => Number(frame.transform.match(/translateX\((.+)%\)/)[1]);
const indicator = (group) => group.children[0];
const buttons = (group) => group.children.slice(1);

test('period switch offers real buttons with a single pressed period and keyboard movement', (t) => {
  const h = fixture(t);
  const group = h.render('week');
  assert.equal(group.attrs.role, 'group');
  assert.equal(group.attrs['aria-label'], '首页分析周期');
  assert.equal(group.attrs['data-selected-period'], 'week');
  assert.deepEqual(buttons(group).map((button) => [button.tag, button.type, button.textContent, button.attrs['aria-pressed']]),
    [['button', 'button', '每日', 'false'], ['button', 'button', '每周', 'true'], ['button', 'button', '每月', 'false']]);
  buttons(group)[2].onclick();
  let prevented = false;
  buttons(group)[1].onkeydown({ key: 'ArrowLeft', preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(document.activeElement, buttons(group)[0]);
  assert.deepEqual(h.calls, ['month', 'day']);
});

test('switch overshoots once, settles exactly, and retargets a mid-query redraw from its live position', (t) => {
  const h = fixture(t);
  h.render('day');
  h.clock(25);
  const first = indicator(h.render('week')).motion;
  const positions = first.frames.map(position);
  assert.equal(positions[0], 0);
  assert.ok(Math.max(...positions) > 100 && Math.max(...positions) < 108);
  assert.equal(positions.at(-1), 100);
  const peakIndex = positions.indexOf(Math.max(...positions));
  assert.ok(positions.slice(0, peakIndex).every((value, i) => value <= positions[i + 1]));
  assert.ok(positions.slice(peakIndex).every((value, i) => value >= (positions[peakIndex + i + 1] ?? value)));
  assert.ok(first.options.duration < 300);
  h.clock(100);
  const rerender = indicator(h.render('week')).motion;
  const retarget = indicator(h.render('month')).motion;
  assert.equal(position(retarget.frames[0]), position(rerender.frames[0]));
  assert.ok(position(retarget.frames[0]) > 0 && position(retarget.frames[0]) < 100);
  assert.equal(position(retarget.frames.at(-1)), 200);
  assert.equal(indicator(h.render('week', 'another-view')).motion, undefined);
  h.clock(500);
  assert.equal(indicator(h.render('month')).motion, undefined);
});

test('reduced motion and contrast change selected segments immediately', async (t) => {
  for (const settings of [{ reduced: true }, { forced: true }, { theme: 'contrast' }]) {
    await t.test(JSON.stringify(settings), (subtest) => {
      const h = fixture(subtest, settings);
      h.render('day');
      h.clock(20);
      const next = h.render('month');
      assert.equal(next.attrs['data-selected-period'], 'month');
      assert.equal(indicator(next).motion, undefined);
    });
  }
});

test('an Enter click restores focus to the new selected segment after a content redraw', async (t) => {
  const h = fixture(t);
  buttons(h.render('day'))[2].onclick({ detail: 0 });
  document.activeElement = document.body;
  const next = h.render('month');
  next.isConnected = true;
  await Promise.resolve();
  assert.equal(document.activeElement, buttons(next)[2]);
});
