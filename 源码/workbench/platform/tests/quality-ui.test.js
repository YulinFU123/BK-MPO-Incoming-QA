'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const assert = require('node:assert/strict');

function model() {
  const createElement = () => ({
    children: [],
    setAttribute() {},
    replaceChildren(...nodes) { this.children = nodes; },
    append(...nodes) { this.children.push(...nodes); },
    prepend(...nodes) { this.children.unshift(...nodes); },
  });
  const ids = ['qualityResults', 'biQualityResults', 'qualityRefresh', 'biQualityRefresh', 'qualityScope'];
  const nodes = Object.fromEntries(ids.map((id) => [id, createElement()]));
  const window = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../desktop/app/quality-ui.js'), 'utf8'), {
    window, document: { createElement, getElementById: (id) => nodes[id] },
  });
  let scope = { start: '2026-11-01', end: '2026-11-08' };
  let resolveHistory;
  const ui = window.createDataQualityUI({
    getScope: () => {
      if (!scope) throw Error('无效日期');
      return scope;
    },
    api: (name) => name === 'biQuality'
      ? new Promise((resolve) => { resolveHistory = resolve; })
      : Promise.resolve({ scope, checks: [], checked: { facts: 1, legacy: 0 }, limits: [] }),
    unlocked: () => true,
    onOpen() {},
  });
  return { nodes, ui, setScope: (value) => { scope = value; }, resolveHistory: (report) => resolveHistory(report) };
}

test('quality history persists across same-date rechecks and stale dates never replace the current range', async () => {
  const { nodes, ui, setScope, resolveHistory } = model();
  await ui.load();
  let reading = nodes.biQualityRefresh.onclick();
  assert(nodes.biQualityRefresh.disabled);
  resolveHistory({ empty: true, checks: [], note: '该日期没有历史记录' });
  await reading;
  assert.deepEqual(nodes.biQualityResults.children.map((node) => node.textContent), ['该日期没有历史记录']);
  await ui.load();
  assert.equal(nodes.biQualityResults.children[0].textContent, '该日期没有历史记录');

  reading = nodes.biQualityRefresh.onclick();
  setScope({ start: '2026-11-09', end: '2026-11-23' });
  await ui.load();
  resolveHistory({ empty: true, checks: [], note: '上一个日期的结果' });
  await reading;
  assert.equal(nodes.biQualityResults.children[0].textContent, '按当前日期单独核对 BI 历史。');
  assert(!nodes.biQualityRefresh.disabled);
  setScope(null);
  await ui.load();
  assert(nodes.biQualityRefresh.disabled);
  assert.equal(nodes.biQualityResults.children[0].textContent, '请先选好起止日期。');
});
