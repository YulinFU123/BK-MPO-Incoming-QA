'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { create } = require('../desktop/app/history-comparison-ui');
const { assertJSONData } = require('../ports/dto');

class Node {
  constructor(tag, text = '', className = '') {
    Object.assign(this, { tag, text, className, children: [], attributes: {}, value: '' });
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(name, value) { this.attributes[name] = value; }
  get textContent() { return this.text + this.children.map((child) => child.textContent).join(' '); }
  focus() { this.focused = true; }
}
const all = (node) => [node, ...node.children.flatMap(all)];
const id = (node, name) => all(node).find((child) => child.id === name);
const tag = (node, name) => all(node).find((child) => child.tag === name);
const text = (node, content) => all(node).find((child) => child.text === content);
const promise = () => {
  let resolve;
  const value = new Promise((end) => { resolve = end; });
  return [value, resolve];
};
const fixture = ({
  period = 'day',
  dimension = 'employee',
  group = '员工甲',
  quantity = 10,
  previous = 5,
  change = 5,
  growth = 1,
  state = 'increase',
  comparable = true,
  comparisonReason = '',
  reasonPage = 1,
} = {}) => ({
  period, dimension, comparable, comparisonReason, metricLabel: '不良件数',
  current: { start: '2026-11-25', end: '2026-11-25', covered: 1, days: 1 },
  previous: { start: '2026-11-24', end: '2026-11-24', covered: comparable ? 1 : 0, days: 1 },
  page: 1, pages: 1,
  rows: [{ key: group, quantity, previous, change, growth, state, highest: true }],
  selected: {
    key: group,
    reasons: {
      rows: reasonPage === 1
        ? [{ key: '物料穿错', quantity: 2, previous: 0, change: 2, growth: null, state: 'new' }]
        : [{ key: '并纤反', quantity: 0, previous: 3, change: -3, growth: -1, state: 'decrease' }],
      page: reasonPage, pages: 2,
    },
  },
});

function harness(load) {
  const calls = [], guide = [], container = new Node('main');
  const controller = create({
    el: (tag, text, name) => new Node(tag, text, name),
    btn: (label, onclick) => Object.assign(new Node('button', label), { onclick }),
    load(query) { assertJSONData(query); calls.push(query); return load(query); },
    onGuide(event, node) { guide.push([event, node.id]); },
  });
  const render = (scopeKey = 'a', end = '2026-11-25') => {
    container.replaceChildren();
    return controller.render(container, { scopeKey, report: { range: { end } } });
  };
  const open = (section) => { section.open = true; return section.ontoggle(); };
  return { calls, guide, container, controller, render, open };
}

test('the comparison starts collapsed and opens the dated, ranked employee view', async () => {
  const { render, open, calls, guide } = harness(async () => fixture());
  const section = render();
  assert.equal(section.open, false);
  assert.deepEqual(calls, []);
  assert.deepEqual(guide, [['entry', 'labHistorySummary']]);
  await open(section);
  assert.equal(calls[0].period, 'day');
  assert.equal(calls[0].dimension, 'employee');
  assert.equal(Object.hasOwn(calls[0], 'key'), false);
  assert.deepEqual(guide[1], ['open', 'labHistoryDay']);
  assert.match(section.textContent, /2026-11-25.*2026-11-24/);
  assert.match(section.textContent, /本期最高.*增加 \+5 · \+100%/);
  assert.equal(id(section, 'labHistoryDetails').hidden, true);
  assert.equal(id(section, 'labHistoryDay').attributes['aria-pressed'], 'true');
});

test('period and axis navigate live results, and reason pages retain the exact group key', async () => {
  const { render, open, calls, guide } = harness(async ({ period, dimension, reasonPage }) =>
    fixture({ period, dimension, reasonPage, group: dimension === 'process' ? '装管' : '员工甲' }));
  const section = render();
  await open(section);
  await id(section, 'labHistoryWeek').onclick();
  await id(section, 'labHistoryProcess').onclick();
  assert.deepEqual(guide.filter(([step]) => ['period', 'dimension'].includes(step)),
    [['period', 'labHistoryEmployee'], ['dimension', 'labHistoryFirstDetails']]);
  assert.equal(id(section, 'labHistoryProcess').attributes['aria-pressed'], 'true');
  await id(section, 'labHistoryFirstDetails').onclick();
  assert.equal(calls.at(-1).key, '装管');
  assert.equal(calls.at(-1).period, 'week');
  assert.equal(calls.at(-1).dimension, 'process');
  assert.equal(id(section, 'labHistoryReasonsHeading').focused, true);
  assert.deepEqual(guide.at(-1), ['group', 'labHistoryReasonsHeading']);
  const reasons = id(section, 'labHistoryDetails');
  assert.match(reasons.textContent, /装管的不良项变化.*物料穿错 2 0 新增 \+2/);
  await text(reasons, '下一页').onclick();
  assert.equal(calls.at(-1).reasonPage, 2);
  assert.equal(calls.at(-1).key, '装管');
  assert.match(id(section, 'labHistoryDetails').textContent, /并纤反 0 3 减少 −3 · −100%/);
  await id(section, 'labHistoryFirstDetails').onclick();
  assert.equal(id(section, 'labHistoryDetails').hidden, true);
  assert.equal(id(section, 'labHistoryFirstDetails').focused, true);
});

test('missing coverage gives a reason without converting an unloaded baseline to zero', async () => {
  const { render, open } = harness(async () => fixture({
    comparable: false, comparisonReason: '前一天未导入，无法比较。',
    previous: null, change: null, growth: null, state: 'unavailable',
  }));
  const section = render();
  await open(section);
  assert.match(section.textContent, /前一天未导入，无法比较/);
  assert.match(section.textContent, /已导入 0 \/ 1 天/);
  assert.match(section.textContent, /员工甲 10 本期最高 — —/);
  assert.doesNotMatch(section.textContent, /新增|\+/);
});

test('an old slow response cannot replace results after the page filters change', async () => {
  const [oldReply, settle] = promise();
  let upcoming = oldReply;
  const { render, open, calls, controller } = harness(() => upcoming);
  const section = render();
  const pending = open(section);
  upcoming = Promise.resolve(fixture({ group: '员工乙' }));
  const updated = render('new');
  settle(fixture());
  await pending;
  await upcoming;
  assert.equal(calls.length, 2);
  assert.doesNotMatch(updated.textContent, /员工甲/);
  assert.match(updated.textContent, /员工乙/);
  assert.equal(updated.open, true);
  controller.reset();
  assert.equal(render('new').open, false);
});

test('reason search passes its text to the grouped analysis and shows each reason directly', async () => {
  const { render, open, calls, guide } = harness(async ({ period, dimension, search }) =>
    fixture({ period, dimension, group: search || '物料穿错' }));
  const section = render();
  await open(section);
  await id(section, 'labHistoryReason').onclick();
  assert.equal(guide.at(-1)[0], 'reasonDimension');
  assert.equal(id(section, 'labHistoryFirstDetails'), undefined);
  const form = tag(section, 'form');
  const input = tag(form, 'input');
  input.value = '  并纤反 ';
  await form.onsubmit({ preventDefault() {} });
  assert.equal(calls.at(-1).search, '并纤反');
  assert.equal(calls.at(-1).dimension, 'reason');
  assert.match(section.textContent, /并纤反 10 本期最高 5 增加/);
});

test('the guide ends with an explanation if the selected dimension has no matches', async () => {
  const { render, open, guide } = harness(async ({ period, dimension }) => ({
    ...fixture({ period, dimension }),
    rows: [],
  }));
  const section = render();
  await open(section);
  await id(section, 'labHistoryEmployee').onclick();
  assert.equal(guide.at(-1)[0], 'emptyDimension');
  assert.match(section.textContent, /没有符合条件的不良记录/);
});
