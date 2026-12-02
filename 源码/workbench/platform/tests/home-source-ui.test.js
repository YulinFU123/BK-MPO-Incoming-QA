'use strict';
// Pure DOM-model tests of the new presentation branches, not pixel/UI acceptance.
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../desktop/app/home-studio.js'), 'utf8');
const element = (tag, cls, text) => ({
  tag,
  cls,
  text,
  children: [],
  dataset: {},
  style: { setProperty(name, value) { this[name] = value; } },
  attributes: {},
  setAttribute(name, value) { this.attributes[name] = value; },
  append(...nodes) {
    this.children.push(...nodes);
  },
  replaceChildren(...nodes) {
    this.children = nodes;
  },
});
function render(available = true, dataSourceMode = 'auto', grouping = null, rate = {}, issueChanges = null, overrides = {}) {
  const panels = ['trend', 'comparison', 'issues', 'process', 'owners', 'time', 'records'];
  const elements = Object.fromEntries(
    ['hsMetrics', 'hsOtherMetrics', 'hsBiScopeStatus', ...panels.map((x) => 'hsPanel-' + x)].map((x) => [x, element('div')]),
  );
  const clicks = [],
    charts = [],
    tables = [];
  const bi = {
    grouping,
    issueChanges,
    rate,
    quantity: 100,
    previousQuantity: null,
    rowCount: 2,
    total: 2,
    page: 1,
    pageSize: 10,
    range: { start: '2026-10-01', end: '2026-10-30' },
    issues: [{ value: '装管反', count: 100 }],
    processes: [],
    employees: [],
    shifts: [],
    rows: [],
    trend: [
      {
        key: '2026-10-29',
        start: '2026-10-29',
        end: '2026-10-29',
        quantity: 100,
        previous: null,
        covered: 1,
        days: 1,
      },
    ],
    ...overrides,
  };
  vm.runInNewContext(
    source.slice(source.indexOf('  function chartHeight('), source.indexOf('  function drillBI(')) +
      '\nrenderBIData();',
    {
      report: { primary: { available }, biSource: bi, recordCount: 5, pending: 2, overdue: 1 },
      getContext: () => ({ dataSourceMode }),
      $: (id) => elements[id],
      node: element,
      button: (text, action, cls) => ({ ...element('button', cls, text), action }),
      model: { panels },
      periodNames: { day: ['每日', '本日', '上一日'] },
      requestAnimationFrame() {},
      G: {
        fmt: (n) => (n == null ? '—' : String(n)),
        donut: () => element('donut'),
        ranking: (values, options) => ({ ...element('rank'), values, options }),
        empty: (text) => element('empty', '', text),
      },
      window: {
        BIFieldLabels: require('../desktop/app/bi-field-labels'),
        ChartData: require('../domain/chart-data'),
        ChartSurface: {
          create: (opts) => {
            charts.push(opts);
            return element('chart');
          },
        },
      },
      renderRows: (...args) => tables.push(args),
      drill: (x) => clicks.push(['manual', x]),
      drillBI: (x) => clicks.push(['bi', x]),
      onAnalysisTab: (tab) => clicks.push(['analysis', tab]),
      openHomeFilters: () => clicks.push(['filters']),
      transient: () => ({}),
      refresh() {},
      shift: (date, offset) =>
        new Date(Date.parse(date) + offset * 86400000).toISOString().slice(0, 10),
    },
  );
  return { elements, charts, clicks, tables };
}
const text = (node) => [node.text ?? '', ...(node.children || []).map(text)].join(' ');
test('homepage combination preview uses displayed dates and publishes only committed local conditions', async () => {
  const M = require('../domain/analysis-studio');
  const P = require('../domain/analysis-panels');
  const ui = fs.readFileSync(path.join(__dirname, '../desktop/app/analysis-studio-ui.js'), 'utf8');
  const fn = ui.slice(ui.indexOf('  async function openHomeChartFilters('), ui.indexOf('  async function activate('));
  const localRule = { field: 'a', op: 'contains', values: ['剪线', '装管'], caseSensitive: false };
  const inherited = { field: 'a', op: 'notContains', values: ['返修'], caseSensitive: false };
  const reason = { field: 'b', op: 'in', values: ['物料少穿', '装管反'], caseSensitive: false };
  const published = { ...M.viewDefaults('day'), range: 'calendarDay', filters: [localRule, inherited] };
  const local = { ...published, filters: [localRule] };
  const config = { sources: [{ id: 's1', kind: 'defects' }], activeSource: 's1', tab: 'sources',
    sharedAnalysis: { sourceId: 's1', period: 'day', query: published } };
  const calls = [];
  let modal;
  const context = {
    epoch: 1, active: false, unlocked: () => true, whenScopeReady: async () => {}, prepareSettings: async () => true,
    config, M, document: { body: {} }, window: { AnalysisPanels: P }, lastAnalysisPeriod: 'day', drillQuery: null,
    source: () => config.sources[0], period: () => config.tab, view: () => local,
    inheritedFilters: () => [inherited],
    openCombinedFilters(options) { modal = options; return { addEventListener(event, cb) { modal.close = cb; } }; },
    updateView(patch) { Object.assign(local, patch); },
    panels: { assertValid: () => ({ ...local, filters: P.mergeFilters(local.filters, [inherited]) }),
      flush: async () => calls.push('save-local') },
    publishScope(query) { calls.push('publish'); config.sharedAnalysis.query = query; },
    client: { flush: async () => calls.push('save-shared') },
  };
  const open = vm.runInNewContext(fn + '\nopenHomeChartFilters', context);
  const scope = { sourceId: 's1', period: 'day', host: {}, range: { start: '2026-11-26', end: '2026-11-26' } };
  await open(scope, async () => calls.push('refresh'));
  assert.equal(modal.host, scope.host);
  assert.equal(modal.query.range, 'custom');
  assert.equal(modal.query.start, scope.range.start);
  assert.deepEqual(Array.from(modal.query.filters), [localRule]);
  assert.deepEqual(Array.from(modal.linked), [inherited]);
  assert.deepEqual(calls, []);
  modal.close();
  assert.equal(config.tab, 'sources');
  await open(scope, async () => calls.push('refresh'));
  await modal.onApply([localRule, reason]);
  modal.close();
  assert.equal(config.tab, 'day');
  assert.deepEqual(calls, ['save-local', 'publish', 'save-shared', 'refresh']);
  assert.equal(config.sharedAnalysis.query.range, 'calendarDay');
  assert.deepEqual(config.sharedAnalysis.query.filters, [localRule, reason, inherited]);
});
test('home readings name the most recent covered dates and keep unassigned quantities in the share denominator', () => {
  const day = (date, quantity) => ({ start: date, end: date, days: 1, covered: quantity == null ? 0 : 1, quantity });
  const { elements } = render(true, 'bi', null, {}, null, {
    dailyTrend: [day('2026-11-20', 14), day('2026-11-21', null), day('2026-11-22', 14),
      day('2026-11-23', null), day('2026-11-24', 10)],
    employees: [{value: '（未填写）', count: 60}, {value: '员工甲', count: 20}, {value: '员工乙', count: 20}],
  });
  const trend = text(elements['hsPanel-trend']);
  assert.match(trend, /最高 14.*2 天并列.*2026-11-24 较 2026-11-22 减少 4.*2 天缺少数据/);
  assert.match(text(elements['hsPanel-owners']), /员工甲 等 2 项并列最高，各 20.*20\.00%.*未填写责任员工的有 60/);
});
test('daily readings wait until the judgment business day closes at 07:00 even when rows already exist', () => {
  const date = '2026-11-26';
  const dailyTrend = ['2026-11-25', date].map((day, i) => ({
    start: day, end: day, days: 1, covered: 1, quantity: i ? 50 : 2,
  }));
  for (const flags of [{ openBusinessDay: true }, { periodComparison: { grain: 'day', open: true } }]) {
    const { elements } = render(true, 'bi', null, {}, null, { dailyTrend, ...flags });
    const reading = text(elements['hsPanel-trend']);
    assert.match(reading, /尚未结束.*07:00/);
    assert.doesNotMatch(reading, /增加|减少|持平|最高/);
  }
});
test('homepage period switch sends the corresponding previous scope and returns using the same button', async () => {
  const model = require('../domain/analysis-studio');
  const selected = { period: 'day', range: 'calendarDay' };
  const operations = [];
  const host = element('main');
  let switchOptions;
  const globals = {
    window: { PeriodSwitch: { create: (options) => { switchOptions = options; return element('div'); } } },
    M: model,
    node: element,
    transient: () => ({}),
    grain: () => selected.period,
    pastPeriod: () => selected.range === model.calendarRange(selected.period, true),
    syncsBi: () => true,
    applyBiDate: (period, dates) => {
      Object.assign(selected, { period, ...dates });
      operations.push([period, dates.range]);
    },
    periodNames: { day: ['每日', '本日'], week: ['每周', '本周'], month: ['每月', '本月'] },
    priorLabels: { day: '上一日', week: '上一周', month: '上一月' },
    button: (label, onclick, cls) => ({ ...element('button', cls, label), onclick }),
    report: null, busy: false, pendingRange: null, error: '', filterSummary: () => '', openHomeFilters() {},
  };
  const ui = source.slice(source.indexOf('  function renderPeriodTools('), source.indexOf('  function renderDateOptions('));
  const draw = () => {
    host.replaceChildren();
    vm.runInNewContext(ui + '\nrenderPeriodTools(host)', { ...globals, host });
    return host.children[0].children[0].children.filter((node) => node.cls === 'period-previous');
  };
  assert.deepEqual(draw().map((btn) => btn.text), ['上一日']);
  await switchOptions.onSelect('week');
  const [week] = draw();
  assert.equal(week.text, '上一周');
  await week.onclick();
  const [back] = draw();
  assert.equal(back.text, '返回本周');
  assert.equal(back.attributes['aria-pressed'], 'true');
  await back.onclick();
  await switchOptions.onSelect('month');
  const [month] = draw();
  assert.equal(month.text, '上一月');
  await month.onclick();
  assert.deepEqual(operations, [
    ['week', 'calendarWeek'], ['week', 'previousWeek'], ['week', 'calendarWeek'],
    ['month', 'calendarMonth'], ['month', 'previousMonth'],
  ]);
});
test('homepage switching dates separates pending and settled scope from the preceding report', () => {
  const host = element('main');
  const ui = source.slice(source.indexOf('  function renderPeriodTools('), source.indexOf('  function renderDateOptions('));
  const globals = {
    host, window: { PeriodSwitch: { create: () => element('div') } },
    M: require('../domain/analysis-studio'),
    node: element, transient: () => ({}), grain: () => 'week', pastPeriod: () => false,
    periodNames: { week: ['每周', '本周'] }, priorLabels: { week: '上一周' },
    button: (label, onclick, cls) => ({ ...element('button', cls, label), onclick }),
    report: {
      primary: { source: 'bi' },
      scope: { start: '2026-01-01', end: '2026-01-25' },
      biSource: {
        range: { start: '2026-11-18', end: '2026-11-18' },
        sharedAnalysis: { filters: [{ label: '责任工序', values: ['剪线'] }] },
      },
    },
    busy: true, pendingRange: null, error: '',
    periodDate: ({ start, end }) => start === end ? start : start + ' 至 ' + end,
    openHomeFilters() {},
  };
  const draw = (state = {}) => {
    host.replaceChildren();
    vm.runInNewContext(ui + '\nrenderPeriodTools(host)', { ...globals, ...state });
    return host.children[0].children[1];
  };
  const known = vm.runInNewContext(ui +
    '\npendingBiDateRange({ range: "calendarWeek" }, new Date(2026, 10, 27, 4, 30))', globals);
  assert.equal(known.start, '2026-11-23');
  assert.equal(known.end, '2026-11-26');
  assert.equal(draw().children[0].text, '正在读取');
  assert.equal(draw().children.length, 1);
  assert.deepEqual(draw({ pendingRange: known }).children.map((child) => child.text),
    ['2026-11-23 至 2026-11-26', '正在读取']);
  assert.deepEqual(draw({ busy: false }).children.map((child) => child.text), ['2026-11-18', '责任工序 剪线']);
  const fallback = { ...globals.report, biSource: { ...globals.report.biSource,
    dateFallback: { requestedDate: '2026-11-20', date: '2026-11-18' } } };
  const fallbackContext = draw({ busy: false, report: fallback });
  assert.deepEqual(fallbackContext.children.map((child) => child.text),
    ['2026-11-18', '目标日 2026-11-20 缺少数据，已回查', '责任工序 剪线']);
  assert.match(fallbackContext.attributes['aria-label'], /2026-11-20.*2026-11-18/);
  const latest = { ...globals.report, biSource: { ...globals.report.biSource,
    latestMatchingDay: '2026-11-18', latestCoveredDay: '2026-11-20' } };
  const drills = [];
  draw({ busy: false, report: latest, drillBI: (range) => drills.push(range) });
  const latestButton = host.children[0].children[2];
  assert.equal(latestButton.text, '最近有记录 2026-11-18');
  latestButton.onclick();
  assert.equal(drills[0].start, '2026-11-18');
  assert.equal(drills[0].end, '2026-11-18');
  const noRange = { ...globals.report, biSource: { state: 'empty', channel: 'studio' } };
  assert.equal(draw({ busy: false, report: noRange, filterSummary: () => '' }).children[0].text, '暂无可用日期');
});
test('BI homepage weekly daily trend leaves missing days empty and opens the exact date', () => {
  const dailyTrend = [6, null, 0, 10].map((quantity, i) => {
    const date = '2026-11-2' + (3 + i);
    return { key: date, start: date, end: date, days: 1, covered: quantity == null ? 0 : 1, quantity };
  });
  const r = render(true, 'bi', null, {}, null, { dailyTrend });
  const chart = r.charts[0];
  assert.deepEqual(Array.from(chart.series[0].values), [6, null, 0, 10]);
  assert.equal(chart.bridgeMissing, false);
  chart.onPoint(0, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(r.clicks)), [['bi', { start: '2026-11-26', end: '2026-11-26' }]]);
});
test('BI homepage confirms the recovered day before exporting an exact snapshot', async () => {
  const from = source.indexOf('  function confirmBIRowsExport(');
  const ui = source.slice(from, source.indexOf('  function renderData(', from));
  const date = '2026-11-22';
  const range = { start: date, end: date };
  const calls = [], downloads = [];
  const modal = { ...element('dialog'), close() { this.closed = true; } };
  const snapshot = { scope: { ...range, followSharedAnalysis: true }, biSource: {
    range, dateFallback: { requestedDate: '2026-11-25', date }, rowCount: 1, revision: 'same',
  } };
  vm.runInNewContext(ui + '\nconfirmBIRowsExport(report)', {
    report: snapshot, busy: false, sourcePreference: {},
    dialog: () => modal, node: (tag, cls, text) => tag === 'a' ? { click() { downloads.push(this.download); } } : element(tag, cls, text),
    button: (label, onclick, cls) => ({ ...element('button', cls, label), onclick }),
    G: { fmt: String },
    client: { flush: async () => {} },
    api: async (_, input) => {
      calls.push(input);
      return { biSource: { state: 'available', revision: 'same', channel: 'studio', range, rows: [{ date }] } };
    },
    window: { BIFieldLabels: { columns: () => [['date', '业务日']] } },
    biColumns: [], Blob, URL: { createObjectURL: () => 'blob:fixture' }, setTimeout() {},
  });
  assert.equal(calls.length, 0);
  assert.match(text(modal), /2026-11-25.*2026-11-22.*导出 2026-11-22 明细/);
  await modal.children[1].onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].query)),
    { ...range, periodOverview: false, followSharedAnalysis: false });
  assert.deepEqual(downloads, ['BI首页明细_2026-11-22.csv']);
  assert.equal(modal.closed, true);
});
test('BI homepage keeps BI totals and separate manual metrics with their original actions', () => {
  const r = render(),
    cards = r.elements.hsMetrics.children,
    manual = r.elements.hsOtherMetrics.children;
  assert.match(text(cards[0]), /不良数量.*100.*pcs.*2 条明细/);
  assert.match(text(manual[0]), /人工异常记录.*5.*条/);
  assert.ok(!text(r.elements.hsMetrics).includes('105'));
  cards[0].action();
  manual[0].action();
  assert.deepEqual(
    r.clicks.map((x) => x[0]),
    ['bi', 'manual'],
  );
  assert.equal(r.charts[0].unit, 'pcs');
  assert.equal(r.charts[1].series[1].values[0], null);
  assert.ok(r.tables[0][4].columns.some((x) => x[0] === 'employee'));
  assert.equal(r.tables[0][4].columns.find((x) => x[0] === 'quantity')[1], '不良数量');
});
test('unavailable explicit BI renders missing values and does not draw misleading manual charts', () => {
  const r = render(false);
  assert.equal(r.charts.length, 0);
  assert.equal(r.tables.length, 0);
  assert.match(text(r.elements.hsMetrics.children[0]), /不良数量.*—/);
  assert.equal(r.elements['hsPanel-trend'].children[0].tag, 'empty');
});
test('BI homepage distinguishes missing coverage from a valid zero and routes to import without switching periods', () => {
  const missing = render(false, 'bi', null, {}, null, {
    state: 'out-of-range', channel: 'studio',
    availableRange: { start: '2026-09-15', end: '2026-09-30' },
  });
  const status = missing.elements.hsBiScopeStatus;
  assert.equal(status.hidden, false);
  assert.match(text(status), /所选日期还没有可用的 BI 数据.*2026-09-15.*2026-09-30/);
  assert.match(text(missing.elements.hsMetrics.children[0]), /不良数量.*—/);
  assert.equal(text(missing.elements['hsPanel-trend']).trim(), '暂无可绘制数据');
  status.children[1].action();
  assert.deepEqual(missing.clicks, [['analysis', 'sources']]);

  const zero = render(true, 'bi', null, {}, null, {
    state: 'available', quantity: 0, rowCount: 0, total: 0, issues: [],
    coverageDays: 1, trend: [{ covered: 1, days: 3, start: '2026-10-01', end: '2026-10-03', key: '2026-10-01', quantity: 0 }],
  });
  const zeroStatus = zero.elements.hsBiScopeStatus;
  assert.match(text(zeroStatus), /当前筛选没有匹配记录.*有 2 天仍需补齐来源/);
  assert.match(text(zero.elements.hsMetrics.children[0]), /不良数量.*0.*0 条明细/);
  zeroStatus.children[1].action();
  assert.deepEqual(zero.clicks, [['filters']]);
});
test('explicit BI workspace features rate and separate issue share; missing rate retains quantities', () => {
  const r = render(true, 'bi');
  assert.equal(r.elements.hsMetrics.children.length, 3);
  assert.equal(r.elements.hsOtherMetrics.children.length, 0);
  const matched = render(true, 'bi', null, { value: 0.025, denominator: 4000 });
  assert.match(text(matched.elements.hsMetrics.children[1]), /不良率.*2.50%.*匹配产量 4000 件/);
  assert.match(text(matched.elements['hsPanel-issues']), /筛选内合计.*100 pcs.*装管反.*100.*100\.0%/);
  const missing = render(true, 'bi', null, { value: null, reason: '缺少产量' });
  assert.match(text(missing.elements.hsMetrics.children[1]), /不良率.*—.*暂不可计算/);
  const ring = matched.elements['hsPanel-issues'].children[0].children[0].children[0];
  assert.match(ring.style['--hs-share-ring'], /var\(--hs-share-0\) 0% 100%/);
});
test('issue shares expose the common denominator, remainder and exact drill without counting zero categories', () => {
  const items = [400, 200, 140, 120, 80, 59, 1, 0].map((count, i) => ({
    value: i === 6 ? '' : '合成不良' + i, count,
  }));
  const r = render(true, 'bi', null, {}, null, { issues: items, quantity: 1000, unitLabel: '件' });
  const [card] = r.elements['hsPanel-issues'].children;
  assert.match(text(card), /筛选内合计.*1000 件.*7 个类别.*前 5 项合计 94\.0%/);
  const more = card.children.find((node) => node.tag === 'details');
  assert.match(text(more.children[0]), /其他 2 项.*60.*6\.0%/);
  assert.equal(more.children[1].children.length, 2);
  more.children[1].children[1].action();
  assert.deepEqual(JSON.parse(JSON.stringify(r.clicks)), [['bi', { field: 'issue', value: '' }]]);
  const tiny = render(true, 'bi', null, {}, null, {
    quantity: 10000, issues: [{ value: '小比例', count: 1 }, { value: '主要', count: 9999 }],
  });
  assert.match(text(tiny.elements['hsPanel-issues']), /主要.*>99\.9%.*小比例.*<0\.1%/);
  const inconsistent = render(true, 'bi', null, {}, null, { issues: items, quantity: 1001 });
  assert.match(text(inconsistent.elements['hsPanel-issues']), /分类合计与总量不一致/);
  assert.match(text(inconsistent.elements.hsMetrics.children[0]), /1001/);
});
test('homepage BI table follows the product type name used by its dropdown and CSV', () => {
  const r = render(true, 'bi', { kind: 'productType' });
  assert.equal(r.tables[0][4].columns.find((x) => x[0] === 'process')[1], '产品类型');
});

test('responsibility chart and detail columns use the same grouping and exact drill', () => {
  const r = render(true, 'bi', { kind: 'process', label: '责任工序', sourceColumn: 'Workflow Step in Charge' });
  const chart = r.elements['hsPanel-process'].children[0];
  assert.equal(chart.tag, 'rank');
  assert.equal(chart.options.unmapped, '未填写责任工序');
  assert.equal(r.tables[0][4].columns.find((x) => x[0] === 'process')[1], '责任工序');
  chart.options.onSelect('CN-MPO-装管');
  assert.deepEqual(JSON.parse(JSON.stringify(r.clicks[0])),
    ['bi', { field: 'process', value: 'CN-MPO-装管' }]);
});
test('missing responsibility column replaces the process chart while preserving the BI total', () => {
  const reason = '没有可用于首页分布的责任工序表头';
  const r = render(true, 'bi', { kind: 'process', reason });
  assert.equal(r.elements['hsPanel-process'].children[0].tag, 'empty');
  assert.match(text(r.elements['hsPanel-process']), /没有可用于首页分布的责任工序表头/);
  assert.match(text(r.elements.hsMetrics.children[0]), /100/);
});

test('issue changes use explicit dates for each period and keep incomplete coverage distinct from zero', () => {
  const previous = { start: '2026-09-01', end: '2026-09-30' };
  const current = { start: '2026-10-01', end: '2026-10-30' };
  const comparison = { state: 'available', previous, current, rows: [
    { value: '装管反', current: 9, previous: 4, delta: 5 },
    { value: '端子错位', current: 0, previous: 2, delta: -2 },
  ] };
  const view = render(true, 'bi', null, {}, comparison);
  const panel = view.elements['hsPanel-issues'].children[1];
  assert.match(text(panel), /不良项变化.*2026-09-01.*2026-10-01.*装管反.*4.*9.*\+5/);
  const table = panel.children.find((n) => n.tag === 'table');
  const row = table.children[1].children[0];
  row.children[1].children[0].action();
  row.children[2].children[0].action();
  assert.deepEqual(JSON.parse(JSON.stringify(view.clicks)), [
    ['bi', { field: 'issue', value: '装管反', ...previous, previous: true }],
    ['bi', { field: 'issue', value: '装管反', ...current, previous: false }],
  ]);
  const incomplete = render(true, 'bi', null, {}, {
    ...comparison, state: 'incomplete', rows: [], reason: '缺少上期来源',
  });
  const unavailable = incomplete.elements['hsPanel-issues'].children[1];
  assert.match(text(unavailable), /缺少上期来源/);
  assert.ok(unavailable.children.every((n) => n.tag !== 'table'));
});

test('clicking comparison series requests the matching previous date and a bounded chart', () => {
  const { charts, clicks } = render();
  charts[1].onPoint(1, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(clicks[0])), ['bi', {
    start: '2026-09-29', end: '2026-09-29', previous: true,
  }]);
  assert.ok(charts[1].height >= 200 && charts[1].height <= 360);
});
