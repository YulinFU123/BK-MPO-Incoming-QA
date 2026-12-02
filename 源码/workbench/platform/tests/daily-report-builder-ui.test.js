'use strict';
// Event-driven DOM-model checks. The packaged browser run separately verifies layout and visibility.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const firstSheet = () => ({ id: 'sheet-first', field: 'reason', values: ['CN_MPO_装管反'],
  name: '', separator: '、', chart: 'column', sort: 'quantity-desc' });
const baseline = () => ({ sheets: [firstSheet()], processField: '', processRules: [],
  dailySheetIds: null, dailyRateIds: ['overall'] });
function harness(options = {}) {
  let root;
  class Node {
    constructor(tag) {
      this.tagName = tag; this.children = []; this._text = ''; this.value = '';
      this.classList = { toggle() {} };
      this.validity = { valid: true };
      this.events = {};
    }
    set textContent(value) { this._text = String(value); this.children = []; }
    get textContent() { return this._text + this.children.map((node) => node.textContent).join(''); }
    get isConnected() { return this === root || Boolean(this.parent?.isConnected); }
    append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
    replaceChildren(...nodes) { this.children.forEach((node) => { node.parent = null; }); this.children = []; this._text = ''; this.append(...nodes); }
    setAttribute(name, value) { this[name] = value; }
    add(node) { this.append(node); }
    focus() {}
    remove() {
      if (!this.parent) return;
      this.parent.children = this.parent.children.filter((child) => child !== this);
      this.parent = null;
    }
    addEventListener(name, listener) { this.events[name] = listener; }
    showModal() { this.open = true; }
    close() { this.open = false; this.events.close?.(); }
  }
  root = new Node('root');
  const state = { open: true, draft: null, dirty: false, selectedId: '' };
  const calls = [], writes = [];
  let saved = options.saved || null, fail = false;
  const context = { window: {}, document: { createElement: (tag) => new Node(tag) },
    Option: class extends Node { constructor(text, value) { super('option'); this.textContent = text; this.value = value; } },
    structuredClone, crypto: { randomUUID }, queueMicrotask, setTimeout, clearTimeout };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../desktop/app/daily-report-builder-ui.js'), 'utf8'), context);
  function paint() {
    root.replaceChildren();
    context.window.renderDailyReportBuilder(root, {
      reportBuilderState: state,
      source: { id: 'synthetic', columns: [{ id: 'reason', label: '判定原因' }, { id: 'process', label: '责任工序' }],
        mapping: { defect: 'reason', process: 'process' } },
      automaticReason: 'reason',
      settings: { reportBuilder: saved },
      previewSheetName: (sheet) => sheet.name.trim() || sheet.values.map((value) => value.replace(/^CN_MPO_/, '')).join(sheet.separator || '、') || '未选择内容',
      reasonRateChoices: options.reasonRateChoices,
      loadColumnOptions: async (field, search, offset) => {
        calls.push({ field, search, offset });
        if (options.load) return options.load(field, search, offset);
        return { values: [
          { value: 'CN_MPO_装管反', label: 'CN_MPO_装管反', count: 2 },
          { value: '0012', label: '0012', count: 1 },
          { value: '装管', label: '装管', count: 3 },
        ].filter((item) => item.value.includes(search)), more: false };
      },
      saveReportBuilder: async (builder) => {
        if (fail) return false;
        saved = builder === null ? null : structuredClone(builder);
        writes.push(saved);
        state.draft = null; state.dirty = false;
        paint();
        return true;
      },
    });
  }
  paint();
  const walk = (node) => [node, ...node.children.flatMap(walk)];
  const all = () => walk(root);
  const button = (text) => {
    const found = all().find((node) => node.tagName === 'button' && node.textContent === text);
    assert(found, 'missing ' + text); return found;
  };
  const control = (text) => {
    const found = all().find((node) => node.tagName === 'label' && node._text === text)?.children[0] ||
      all().find((node) => ['select', 'input'].includes(node.tagName) && node['aria-label'] === text);
    assert(found, 'missing control ' + text); return found;
  };
  const choice = (text) => {
    const found = all().find((node) => node.className === 'drb-check' && node.children[1].textContent === text)?.children[0];
    assert(found, 'missing choice ' + text); return found;
  };
  function openA4(options) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../desktop/app/daily-report-ui.js'), 'utf8'), context);
    const el = (tag, value, className) => Object.assign(new Node(tag), { _text: value || '', className });
    const btn = (value, onclick) => Object.assign(el('button', value), { onclick });
    context.window.openDailyProcessA4({ mount: root, el, btn,
      range: { start: '2026-11-26', end: '2026-11-27' }, ...options });
    return (value) => {
      const label = all().find((node) => node.className === 'lab-daily-a4-option' && node.children[1].textContent === value);
      assert(label, 'missing choice ' + value);
      return label.children[0];
    };
  }
  function openSettings({ loadProductionProcesses, settings: initial = {} }) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../desktop/app/daily-report-ui.js'), 'utf8'), context);
    context.document.getElementById = (id) => all().find((node) => node.id === id);
    const el = (tag, value, className) => Object.assign(new Node(tag), { _text: value || '', className });
    const btn = (value, onclick) => Object.assign(el('button', value), { onclick });
    const field = (label, value, onchange, tag = 'input') => {
      const node = el('label', label);
      node.append(Object.assign(el(tag), { value, onchange }));
      return node;
    };
    const check = (label, checked, update) => {
      const node = el('label', undefined, 'lab-check');
      const input = Object.assign(el('input'), { type: 'checkbox', checked });
      input.onchange = () => update(input.checked);
      node.append(input, el('span', label));
      return node;
    };
    const capacityState = { draft: null };
    let settings = { fiveProcessPreset: true, productionId: 'production-a', ...initial };
    const rerender = () => {
      root.replaceChildren();
      context.window.renderDailyReportSettings(root, {
        el, btn, check, field, select: (label, choices, value, update) => field(label, value, update, 'select'),
        source: { columns: [], mapping: {} }, settings, productions: [], capacityState,
        usualProcessDefaults: () => [{ processKeywords: ['剪线'] }, { processKeywords: ['CN-MPO-装管'] }],
        loadProductionProcesses,
        saveProductionMatching: async (changes) => {
          const normalized = structuredClone(changes);
          writes.push(normalized);
          settings = { ...settings, ...normalized };
          return true;
        }, rerender,
      });
    };
    rerender();
    return { capacityState, checkbox: (text) => all().find((node) =>
      node.className === 'lab-check' && node.children[1].textContent === text)?.children[0] };
  }
  return { root, all, state, calls, writes, paint, button, control, choice,
    openA4, openSettings,
    saved: () => saved, fail: (value) => { fail = value; },
    click: async (text) => { await button(text).onclick(); await tick(); },
    input: (label, value) => { const input = control(label); input.value = value; input.oninput(); },
    change: async (label, value) => { const input = control(label); input.value = value; await input.onchange(); await tick(); },
    check: async (label, yes) => { const input = choice(label); input.checked = yes; await input.onchange(); await tick(); },
  };
}

test('destructive report actions stay distinct and clear selection follows the real checkboxes', async () => {
  const h = harness({ saved: baseline() });
  await h.click('编辑自定义导表');
  assert.match(h.button('移除此工作表').className, /\bdanger\b/);
  assert.match(h.button('保存并应用导表方案').className, /\bprimary\b/);
  const clear = h.button('清空本表选值');
  assert.match(clear.className, /\bdanger\b/);
  assert.equal(clear.disabled, false);
  await h.click('清空本表选值');
  assert.equal(clear.disabled, true);
  await h.check('0012（1 条）', true);
  assert.equal(clear.disabled, false);
  await h.check('0012（1 条）', false);
  assert.equal(clear.disabled, true);
});

test('production matching keeps saved checks across search and saves independent per-process keywords', async () => {
  const h = harness();
  const ids = [];
  const { capacityState, checkbox } = h.openSettings({
    settings: { totalProductionProcesses: ['旧装管'] },
    loadProductionProcesses: async (id) => {
      ids.push(id);
      return { values: ['剪线', '剥线', '装管'] };
    },
  });
  assert.match(h.root.textContent, /总产量取 旧装管/);
  await h.click('编辑产量工序匹配');
  assert.deepEqual(ids, ['production-a']);
  assert.equal(checkbox('旧装管（当前来源未找到）').checked, true);
  assert.equal(h.button('保存产量工序匹配').disabled, true);
  const set = (name, checked) => { const input = checkbox(name); input.checked = checked; input.onchange(); };
  set('旧装管（当前来源未找到）', false);
  set('剪线', true);
  h.input('搜索产量表工序', '剥');
  assert.equal(checkbox('剪线'), undefined);
  assert.match(h.root.textContent, /已勾选 剪线/);
  set('剥线', true);
  h.input('装管的产量关键词', '装配一区\n装配二区，装配一区');
  assert.equal(capacityState.draft.dirty, true);
  await h.click('保存产量工序匹配');
  assert.deepEqual(h.writes, [{ totalProductionProcesses: ['剪线', '剥线'],
    productionProcessMappings: [{ process: '装管', keywords: ['装配一区', '装配二区'] }] }]);
  assert.equal(capacityState.draft, null);
  assert.match(h.root.textContent, /总产量取 剪线、剥线的产量合计/);

  await h.click('编辑产量工序匹配');
  assert.equal(checkbox('剥线').checked, true);
  assert.equal(h.control('装管的产量关键词').value, '装配一区、装配二区');
  set('剥线', false);
  await h.click('取消产量匹配编辑');
  assert.equal(h.writes.length, 1);
  assert.match(h.root.textContent, /总产量取 剪线、剥线的产量合计/);
});

test('production matching keeps the selection when reloading a delayed or failed source', async () => {
  const h = harness();
  let first = true;
  const { checkbox } = h.openSettings({
    settings: { totalProductionProcesses: ['剪线'] },
    loadProductionProcesses: async () => {
      if (first) { first = false; throw Error('测试读取失败'); }
      return { values: ['剪线', '并带'] };
    },
  });
  await h.click('编辑产量工序匹配');
  assert.match(h.root.textContent, /读取工序失败/);
  assert.equal(checkbox('剪线').checked, true);
  await h.click('重试读取工序');
  assert.equal(checkbox('剪线').checked, true);
  assert.equal(checkbox('并带').checked, false);
  assert.equal(h.button('保存产量工序匹配').disabled, true);
  assert.deepEqual(h.writes, []);
});

test('combined daily sends manual total production by business date, separate from A4 date', async () => {
  const h = harness(), exports = [];
  const option = h.openA4({
    combined: true,
    scopes: [{ id: 'current', label: '当前筛选' }, { id: 'default/week', label: '每周筛选' }],
    loadDates: async () => assert.fail('the combined report keeps its existing date range'),
    loadOptions: async () => ({ values: [{ value: '装管', count: 2 }] }),
    exportReport: async (request) => { exports.push(request); return true; },
  });
  await tick();
  assert.equal(h.control('A4 打印业务日').min, '2026-11-26');
  assert.ok(!h.all().some((node) => node.tagName === 'label' && node._text === '引用筛选'));
  const select = option('装管');
  select.checked = true;
  select.onchange();
  await h.click('添加日期');
  const dates = h.all().filter((n) => n['aria-label'] === '总产量日期');
  const quantities = h.all().filter((n) => n['aria-label'] === '手填总产量');
  assert.deepEqual(dates.map((n) => n.value), ['2026-11-26', '2026-11-27']);
  dates[1].value = '2026-11-26';
  quantities[0].value = '109319';
  quantities[1].value = '105023';
  await h.click('保存 Excel');
  assert.equal(exports.length, 0);
  assert.match(h.root.textContent, /同一天只需填写一个总产量/);
  dates[1].value = '2026-11-27';
  await h.click('保存 Excel');
  assert.deepEqual(JSON.parse(JSON.stringify(exports[0])), { date: '2026-11-27', processValues: ['装管'],
    totalProduction: [{ date: '2026-11-26', quantity: 109319 }, { date: '2026-11-27', quantity: 105023 }] });
});

test('missing daily report date stays selected until the earlier day is chosen explicitly', async () => {
  const h = harness(), checked = [], exports = [];
  const target = '2026-11-30', earlier = '2026-11-28';
  h.openA4({
    anchor: target,
    dailyTitle: '导出常用工序日报',
    showWeek: true,
    resolveDate: async ({ date }) => {
      checked.push(date);
      return date === target
        ? { requestedDate: date, date: null, suggestedDate: earlier }
        : { requestedDate: date, date, weekStart: '2026-11-23', weekEnd: date };
    },
    exportReport: async ({ date }) => { exports.push(date); return true; },
  });
  await tick();
  assert.deepEqual(checked, [target]);
  assert.equal(h.control('目标业务日').value, target);
  assert.match(h.root.textContent, /2026-11-30 没有符合当前筛选/);
  assert.equal(h.button('保存 Excel').disabled, true);
  await h.click('保存 Excel');
  assert.deepEqual(exports, []);

  await h.click('改选 ' + earlier);
  assert.deepEqual(checked, [target, earlier]);
  assert.equal(h.control('目标业务日').value, earlier);
  assert.match(h.root.textContent, /实际业务日 2026-11-28 · 不良率 2026-11-23 至 2026-11-28/);
  await h.click('导出 ' + earlier + ' Excel');
  assert.deepEqual(exports, [earlier]);
});

test('single-page process report keeps selected values across searches and sends the selected date once', async () => {
  const h = harness(), loads = [], exports = [];
  const option = h.openA4({
    scopeText: '责任工序、产品类型和判定原因',
    loadOptions: async (request) => {
      loads.push(request);
      return { values: ['CN-LC-剪线', 'CN-MPO-装管', 'CN-MMC-并带']
        .filter((value) => value.includes(request.search))
        .map((value) => ({ value, label: value, count: 2 })) };
    },
    exportReport: async (request) => { exports.push(request); return exports.length > 1; },
  });
  await tick();
  assert.equal(h.control('判定业务日').value, '2026-11-27');
  assert.match(h.root.textContent, /责任工序、产品类型和判定原因/);
  assert.equal(h.button('导出 A4 Excel').disabled, true);
  const selectValue = (value) => { const input = option(value); input.checked = true; input.onchange(); };
  selectValue('CN-LC-剪线');
  h.input('查找责任工序', '装管');
  assert.equal(h.button('导出 A4 Excel').disabled, true);
  await new Promise((resolve) => setTimeout(resolve, 195));
  assert.equal(loads.at(-1).search, '装管');
  selectValue('CN-MPO-装管');
  const request = { date: '2026-11-27', processValues: ['CN-LC-剪线', 'CN-MPO-装管'] };
  await h.click('导出 A4 Excel');
  assert.equal(JSON.stringify(exports[0]), JSON.stringify(request));
  assert.equal(h.button('导出 A4 Excel').disabled, false);
  await h.click('导出 A4 Excel');
  assert.equal(JSON.stringify(exports[1]), JSON.stringify(request));
  assert.equal(h.all().some((node) => node.tagName === 'dialog'), false);
});

test('the A4 dialog references another scope, suggests the matching business days and can select all matched processes', async () => {
  const h = harness(), dateReads = [], choiceReads = [], exports = [];
  const currentDate = '2026-11-26', referencedDate = '2026-10-19';
  const scopeId = 'saved-cutting/week';
  const option = h.openA4({
    scopes: [
      { id: 'current', label: '当前筛选', summary: '当前原因 装管反' },
      { id: scopeId, label: '剪线方案 每周', summary: '责任工序 剪线、并带' },
    ],
    loadDates: async ({ scopeId: requested }) => {
      dateReads.push(requested);
      return { dates: [{ date: requested === 'current' ? currentDate : referencedDate, count: 3 }],
        moreDates: false };
    },
    loadOptions: async (request) => {
      choiceReads.push(request);
      const names = request.scopeId === scopeId ? ['剪线', '并带'] : ['装管'];
      return { values: names.map((value) => ({ value, count: 2 })), more: false };
    },
    exportReport: async (selection, requested) => {
      exports.push({ selection, scopeId: requested });
      return true;
    },
  });
  await tick();
  assert.equal(h.control('引用筛选').value, 'current');
  assert.equal(h.control('判定业务日').value, '2026-11-27');
  assert.ok(h.control('有数据的业务日').children.some((day) => day.value === currentDate));
  await h.change('有数据的业务日', currentDate);
  const prior = option('装管');
  prior.checked = true;
  prior.onchange();
  await h.change('判定业务日', '');
  const precedingOptions = choiceReads.length;
  await h.change('引用筛选', scopeId);
  assert.deepEqual(dateReads, ['current', scopeId]);
  assert.equal(choiceReads.length, precedingOptions);
  assert.equal(h.control('判定业务日').value, '');
  assert.equal(h.control('有数据的业务日').disabled, false);
  assert.match(h.root.textContent, /责任工序 剪线、并带/);
  assert.ok(h.control('有数据的业务日').children.some((day) => day.value === referencedDate));
  await h.change('有数据的业务日', referencedDate);
  assert.equal(h.control('判定业务日').value, referencedDate);
  assert.equal(choiceReads.at(-1).date, referencedDate);
  assert.equal(choiceReads.at(-1).scopeId, scopeId);
  assert.equal(option('剪线').checked, false);
  assert.equal(h.button('导出 A4 Excel').disabled, true);
  await h.click('勾选该日匹配工序');
  assert.equal(option('剪线').checked, true);
  assert.equal(option('并带').checked, true);
  assert.equal(h.button('导出 A4 Excel').disabled, false);
  await h.click('导出 A4 Excel');
  const [{ selection, scopeId: used }] = JSON.parse(JSON.stringify(exports));
  assert.equal(used, scopeId);
  assert.equal(selection.date, referencedDate);
  assert.deepEqual(selection.processValues.sort(), ['剪线', '并带']);
});

test('a referenced scope with no available rows keeps its scope and cannot reuse a stale process selection', async () => {
  const h = harness(), reads = [], exports = [];
  const scopeId = 'saved-cutting/week';
  const option = h.openA4({
    scopes: [
      { id: 'current', label: '当前筛选', summary: '当前装管' },
      { id: scopeId, label: '剪线方案 每周', summary: '已引用剪线' },
    ],
    loadDates: async ({ scopeId: requested }) =>
      ({ dates: requested === 'current' ? [{ date: '2026-11-27', count: 1 }] : [], moreDates: false }),
    loadOptions: async (request) => {
      reads.push(request);
      return { values: request.scopeId === 'current' ? [{ value: '装管', count: 1 }] : [] };
    },
    exportReport: async (...args) => { exports.push(args); return true; },
  });
  await tick();
  const checkbox = option('装管');
  checkbox.checked = true;
  checkbox.onchange();
  assert.equal(h.button('导出 A4 Excel').disabled, false);
  const firstRead = reads.length;
  await h.change('引用筛选', scopeId);
  await h.change('判定业务日', '2026-08-30');
  assert.equal(h.control('引用筛选').value, scopeId);
  assert.equal(reads.at(-1).date, '2026-08-30');
  assert.ok(reads.slice(firstRead).every((request) => request.scopeId === scopeId),
    'an empty reference must not query the current or an unfiltered scope');
  assert.equal(h.button('导出 A4 Excel').disabled, true);
  await h.click('导出 A4 Excel');
  assert.deepEqual(exports, []);
});

test('changing the process report date drops stale choices and serializes reads', async () => {
  const h = harness(), loads = [];
  let oldDate;
  const option = h.openA4({
    loadOptions: (request) => {
      loads.push(request.date);
      if (request.date === '2026-11-27') return new Promise((resolve) => { oldDate = resolve; });
      return { values: [{ value: '装管', count: 1 }] };
    },
    exportReport: () => assert.fail('no selection should be exported'),
  });
  await tick();
  void h.change('判定业务日', '2026-11-26');
  await tick();
  assert.deepEqual(loads, ['2026-11-27']);
  oldDate({ values: [{ value: '剪线', count: 5 }] });
  await tick();
  assert.deepEqual(loads, ['2026-11-27', '2026-11-26']);
  assert.doesNotMatch(h.root.textContent, /剪线/);
  assert.equal(option('装管').checked, false);
  assert.equal(h.button('导出 A4 Excel').disabled, true);
});

test('custom sheets stay draft-only until saved and restore exact values and chart choices after reopening', async () => {
  const h = harness();
  assert.equal(h.writes.length, 0);
  await h.click('配置自定义导表');
  await h.click('新增工作表');
  assert.equal(h.calls[0].field, 'reason');
  await h.check('CN_MPO_装管反（2 条）', true);
  await h.check('0012（1 条）', true);
  h.input('中文短名（可选）', '人员装管反');
  await h.change('图表类型', 'stacked');
  await h.change('图内排序', 'quantity-asc');
  await h.change('自动名称分隔符', '＋');
  assert.equal(h.saved(), null);
  assert(h.state.dirty);
  assert.match(h.root.textContent, /工作表名称：人员装管反/);
  await h.click('保存并应用导表方案');
  const sheet = h.saved().sheets[0];
  assert.deepEqual(sheet.values, ['CN_MPO_装管反', '0012']);
  assert.equal(sheet.chart, 'stacked');
  assert.equal(sheet.sort, 'quantity-asc');
  assert.equal(sheet.separator, '＋');
  assert.equal(h.state.draft, null);
  h.paint();
  await h.click('编辑自定义导表');
  assert.equal(h.control('中文短名（可选）').value, '人员装管反');
  assert.equal(h.control('图表类型').value, 'stacked');
  assert.equal(h.control('图内排序').value, 'quantity-asc');
  assert(h.choice('0012（1 条）').checked);
  await h.click('取消自定义编辑');
  await h.click('使用原有导表设置');
  assert.equal(h.saved(), null);
});

test('field changes clear only the current sheet and a failed save retains the editable draft', async () => {
  const prior = baseline();
  prior.sheets.push({ ...firstSheet(), id: 'sheet-second', field: 'process', values: ['装管'], name: '装管' });
  const h = harness({ saved: prior });
  await h.click('编辑自定义导表');
  await h.change('选值字段', 'process');
  assert.equal(h.state.draft.sheets[0].values.length, 0);
  assert.deepEqual(h.state.draft.sheets[1].values, ['装管']);
  await h.check('装管（3 条）', true);
  h.fail(true);
  await h.click('保存并应用导表方案');
  assert.match(h.root.textContent, /未保存/);
  assert.equal(h.state.draft.sheets[0].field, 'process');
  assert.equal(h.saved().sheets[0].field, 'reason');
  h.fail(false);
  await h.click('保存并应用导表方案');
  assert.equal(h.saved().sheets[0].field, 'process');
});

test('process matching and daily selections use stable IDs and removing a rule removes only its rate selection', async () => {
  const h = harness({ saved: baseline() });
  await h.click('编辑自定义导表');
  await h.click('新增工序匹配');
  h.input('工序名称', '剪线与装管');
  assert(h.choice('剪线与装管'));
  h.input('不良工序关键词（每行一个）', 'CN-LC\n剪线');
  await h.click('保存并应用导表方案');
  assert.match(h.root.textContent, /每条工序规则需要/);
  h.input('产量工序关键词（每行一个）', '剪线\n产出');
  await h.change('不良表工序字段', 'process');
  // Enter the next sheet and return so the daily choices reflect the current names.
  await h.click('新增工作表');
  await h.check('0012（1 条）', true);
  await h.check('全部自定义工作表的图都放入日报', false);
  const second = h.state.draft.sheets[1];
  await h.check('0012', false);
  await h.check('剪线与装管', true);
  await h.click('保存并应用导表方案');
  const saved = h.saved(), rule = saved.processRules[0];
  assert.deepEqual(saved.dailySheetIds, [saved.sheets[0].id]);
  assert(!saved.dailySheetIds.includes(second.id));
  assert.deepEqual(rule.defectKeywords, ['CN-LC', '剪线']);
  assert.deepEqual(rule.productionKeywords, ['剪线', '产出']);
  assert.deepEqual(saved.dailyRateIds, ['overall', rule.id]);
  await h.click('编辑自定义导表');
  await h.click('移除工序规则 1');
  assert.deepEqual(h.state.draft.dailyRateIds, ['overall']);
  assert.equal(h.state.draft.sheets.length, 2);
});

test('a late value response cannot replace another sheet editor', async () => {
  let resolve;
  const gate = new Promise((done) => { resolve = done; });
  const prior = baseline();
  prior.sheets.push({ ...firstSheet(), id: 'sheet-second', field: 'process', values: ['装管'], name: '装管' });
  const h = harness({ saved: prior, load: (field) => field === 'reason' ? gate
    : Promise.resolve({ values: [{ value: '装管', count: 2 }], more: false }) });
  await h.click('编辑自定义导表');
  const other = h.all().find((node) => node.className === 'drb-sheet' && node.children[0].textContent === '装管');
  await other.onclick();
  await tick();
  resolve({ values: [{ value: '旧异步选值', count: 9 }], more: false });
  await tick();
  assert.equal(h.control('选值字段').value, 'process');
  assert(!h.root.textContent.includes('旧异步选值'));
  assert.deepEqual(h.state.draft.sheets[1].values, ['装管']);
});

test('reason-specific rate choices retain selections when switching between overall and process scope', async () => {
  const saved = baseline();
  saved.processRules.push({ id: 'process-tube', label: '装管', defectKeywords: ['装管'], productionKeywords: ['装管'] });
  const h = harness({ saved, reasonRateChoices: () => [
    { id: 'reason:overall:装管反', label: '整体 · 装管反' },
    { id: 'reason:process-tube:装管反', label: '装管 · 装管反' },
  ] });
  await h.click('编辑自定义导表');
  await h.check('整体 · 装管反', true);
  await h.change('分项不良率的工序范围', 'process-tube');
  await h.check('装管 · 装管反', true);
  await h.change('分项不良率的工序范围', 'overall');
  assert(h.choice('整体 · 装管反').checked);
  await h.click('保存并应用导表方案');
  assert.deepEqual(h.saved().dailyRateIds, ['overall', 'reason:overall:装管反', 'reason:process-tube:装管反']);
});
