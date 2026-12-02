'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  path = require('node:path');
const M = require('../domain/analysis-studio'),
  A = require('../domain/a4-report'),
  state = require('../domain/module-state');
const { createAnalysisStudioHost } = require('../desktop/analysis-studio-host');
test('business week uses a Monday to Sunday across calendar years', () => {
  assert.deepEqual(M.businessWeek('2026-01-01'), { start: '2025-12-29', end: '2026-01-04' });
  assert.deepEqual(M.businessWeek('2026-11-22'), { start: '2026-11-16', end: '2026-11-22' });
  assert.throws(() => M.businessWeek('2026-02-30'), /有效的日期/);
});
test('analysis defaults use the previous calendar date at every hour, with a separate step back', () => {
  assert.deepEqual(M.periods.map((period) => M.viewDefaults(period).range), ['calendarDay', 'calendarWeek', 'calendarMonth']);
  assert.equal(M.calendarRangeEnd('calendarDay', new Date(2026, 10, 27, 4, 30)), '2026-11-26');
  assert.equal(M.calendarRangeEnd('calendarWeek', new Date(2026, 10, 27, 7)), '2026-11-26');
  assert.equal(M.calendarRangeEnd('calendarMonth', new Date(2026, 0, 1, 0, 0)), '2025-12-31');
  assert.equal(M.calendarRangeEnd('yesterday', new Date(2026, 10, 27, 4, 30)), '2026-11-25');
  assert.deepEqual(M.periods.map((period) => M.calendarRange(period, true)), ['yesterday', 'previousWeek', 'previousMonth']);
  assert.equal(M.calendarRangeEnd('previousWeek', new Date(2026, 10, 27, 4, 30)), '2026-11-22');
  assert.equal(M.calendarRangeEnd('previousMonth', new Date(2026, 10, 27, 4, 30)), '2026-10-31');
  assert.equal(M.calendarRangeEnd('previousWeek', new Date(2026, 10, 30)), '2026-11-29');
  assert.equal(M.calendarRangeEnd('previousMonth', new Date(2026, 0, 1)), '2025-12-31');
  for (const period of M.periods)
    assert.equal(M.query({ ...M.viewDefaults(period), range: M.calendarRange(period, true) }).range, M.calendarRange(period, true));
});
test('reinspection preserves explicit date choice, fills Work Date only when missing, and respects filename dates', () => {
  const columns = [
      { id: 'h_0000000000000001' },
      { id: 'h_0000000000000002' },
      { id: 'h_0000000000000003' },
    ],
    inspection = { columns, mapping: { date: columns[0].id, defect: columns[2].id } };
  assert.equal(
    M.reconcileMapping({ mapping: { date: columns[1].id } }, inspection).date,
    columns[1].id,
  );
  assert.equal(M.reconcileMapping({ mapping: {} }, inspection).date, columns[0].id);
  assert.equal(
    M.reconcileMapping({ mapping: {}, dateFromFilename: true }, inspection).date,
    undefined,
  );
  assert.equal(
    M.reconcileMapping({ mapping: { date: 'h_9999999999999999' } }, inspection).date,
    columns[0].id,
  );
});
function config() {
  const c = M.defaults(),
    s = M.freshSource('defects', 'test');
  s.folder = 'C:\\合成资料';
  c.sources = [s];
  c.activeSource = s.id;
  return c;
}
test('production source optionally binds one full Windows Excel path', () => {
  const source = M.freshSource('production', 'output');
  assert.equal(Object.hasOwn(M.source(source), 'filePath'), false);
  assert.equal(M.source({ ...source, filePath: '' }).filePath, '');
  for (const filePath of ['Z:\\质量\\月产量.xlsx', '\\\\server\\share\\月产量.XLSX']) {
    const data = config();
    data.sources.push({ ...source, filePath: '  "' + filePath + '"  ' });
    assert.equal(M.validate(JSON.parse(JSON.stringify(data))).sources[1].filePath, filePath);
  }
  assert.throws(() => M.source({ ...source, filePath: 'https://example.test/book.xlsx' }), /网页共享链接/);
  for (const filePath of ['Z:月产量.xlsx', '\\月产量.xlsx', 'Z:\\质量\\月产量.csv',
    '\\\\?\\C:\\质量\\月产量.xlsx', 'file:///Z:/月产量.xlsx']) {
    assert.throws(() => M.source({ ...source, filePath }), /完整的本机、共享盘文件路径/);
  }
  assert.throws(() => M.source({ ...source, kind: 'defects', filePath: '' }));
  assert.throws(() => M.source({ ...source, folder: 'Z:\\质量', filePath: 'Z:\\质量\\产量.xlsx' }));
});
test('daily export settings are source-scoped, optional for old configs, and reject mismatched denominator bindings', () => {
  const c = config();
  c.sources.push(M.freshSource('production', 'output'), M.freshSource('defects', 'second'));
  c.dailyReports.test = { ...M.dailyReport(c, 'test'), includeRate: true, productionId: 'output',
    templatePath: 'D:\\模板\\每日目标.xlsx', rateBasis: 'selected-defects' };
  const restored = M.validate(JSON.parse(JSON.stringify(c)));
  assert.equal(M.dailyReport(restored, 'test').productionId, 'output');
  assert.equal(M.dailyReport(restored, 'second').includeRate, false);
  assert.throws(() => M.validate({ ...c, dailyReports: { test: { ...c.dailyReports.test, productionId: 'second' } } }));
  delete c.dailyReports;
  assert.deepEqual(M.validate(c).dailyReports, {});
  const p = M.freshSource('production', 'output');
  p.productionBinding = { layout: 'rows', fillDown: ['date'], processAliases: {}, shiftAliases: { 晚班: '夜班' }, missingQuantity: 'pending' };
  assert.deepEqual(M.source(p).productionBinding, p.productionBinding);
  assert.throws(() => M.source({ ...p, productionBinding: { ...p.productionBinding, missingQuantity: 'zero' } }));
});

test('daily keyword defaults remain editable independent copies and support source-scoped OR rules', () => {
  const defaults = M.defaultRateKeywords();
  assert.equal(new Set(defaults.map(({ label }) => label)).size, 14);
  assert(defaults.filter(({ label }) => label === '物料穿错').length > 1);
  assert(defaults.some(({ label, keywords }) => label === 'MPO纤缩/无纤' && keywords.includes('纤缩')));
  assert(defaults.some(({ label, keywords }) => label === 'MPO纤缩/无纤' && keywords.includes('无纤')));
  defaults[0].keywords.push('edited');
  assert(!M.defaultRateKeywords()[0].keywords.includes('edited'));
  const settings = config();
  settings.sources.push(M.freshSource('defects', 'other'));
  const rules = [
    { label: 'MPO并纤反', keywords: ['MPO', '并纤反'] },
    { label: 'MPO并纤反', keywords: ['MPO', '并反'] },
  ];
  settings.dailyReports.test = { dailyTitle: '日报标题', rateKeywords: rules };
  const restored = M.validate(JSON.parse(JSON.stringify(settings)));
  assert.deepEqual(M.dailyReport(restored, 'test').rateKeywords, rules);
  assert.equal(M.dailyReport(restored, 'test').dailyTitle, '日报标题');
  assert.deepEqual(M.dailyReport(restored, 'other').rateKeywords, []);
  restored.dailyReports.test.rateKeywords = [];
  assert.deepEqual(M.dailyReport(M.validate(restored), 'test').rateKeywords, []);
  assert.equal(new Set(M.defaultRateKeywords().map(({ label }) => label)).size, 14);
});

test('keyword lists survive configuration validation while prefix matching stays single-valued', () => {
  const query = M.viewDefaults('day');
  const rule = { field: 'process', op: 'contains', values: ['剪线', '装管'], caseSensitive: false };
  for (const op of ['contains', 'notContains']) {
    query.filters = [{ ...rule, op }];
    assert.deepEqual(M.query(query).filters, query.filters);
    assert.throws(() => M.query({ ...query, filters: [{ ...rule, op, values: ['剪线', ' '] }] }));
  }
  assert.throws(() => M.query({ ...query, filters: [{ ...rule, op: 'startsWith' }] }));
});

test('independent day/week/month and source configurations round-trip without changing legacy state', () => {
  const c = config();
  c.views.test = {
    day: M.viewDefaults('day'),
    week: M.viewDefaults('week'),
    month: M.viewDefaults('month'),
  };
  c.views.test.day.filters = [
    { field: 'defect', op: 'in', values: ['装管反', '断裂'], caseSensitive: false },
  ];
  const restored = state.validate({ scope: 'module', module: 'analysis-studio' }, c);
  assert.equal(restored.views.test.week.range, 'calendarWeek');
  assert.equal(restored.views.test.month.range, 'calendarMonth');
  assert.deepEqual(restored.views.test.week.filters, []);
  restored.views.test.day.filters[0].values.push('其他');
  assert.equal(c.views.test.day.filters[0].values.length, 2);
  assert.deepEqual(state.defaultData({ scope: 'module', module: 'analysis' }), {
    datasetId: '',
    start: '',
    end: '',
    filters: {},
    chart: 'rate',
  });
  assert.throws(() => M.validate({ ...c, activeSource: 'missing' }));
  assert.throws(() => M.query({ ...M.viewDefaults('day'), start: '2026-02-30' }));
});

test('pinned filter headers round trip by source independently of query values and current period', () => {
  const c = config();
  const order = { id: 'h_0000000000000001', label: '工单', type: 'text' };
  const owner = { id: 'h_0000000000000002', label: '责任人', type: 'text' };
  c.sources[0].columns = [order, owner];
  c.sources.push({ ...M.freshSource('defects', 'other'), columns: [owner] });
  c.views.test = { day: { ...M.viewDefaults('day'),
    filters: [{ field: order.id, op: 'in', values: ['工单一'], caseSensitive: false }] } };
  const address = { scope: 'module', module: 'analysis-studio' };
  const withoutPins = { ...c };
  delete withoutPins.quickFilterFields;
  assert.deepEqual(state.validate(address, withoutPins).quickFilterFields, {});
  c.quickFilterFields = { test: [owner.id, order.id], other: [] };
  c.tab = 'week';
  const saved = state.validate(address, JSON.parse(JSON.stringify(c)));
  assert.deepEqual(saved.quickFilterFields, c.quickFilterFields);
  assert.deepEqual(saved.views.test.day.filters, c.views.test.day.filters);
  assert.deepEqual(M.currentView(saved).filters, []);
  saved.quickFilterFields.test.pop();
  assert.deepEqual(c.quickFilterFields.test, [owner.id, order.id]);
});

test('stale pins are pruned on source schema changes without resetting other metadata or explicit empty lists', () => {
  const c = config();
  const id = 'h_0000000000000001';
  const old = 'h_0000000000000002';
  c.sources[0].columns = [{ id, label: '工单', type: 'text' }];
  c.sources.push(M.freshSource('production', 'yield'));
  c.quickFilterFields = { test: [old, id, id], missing: [id], yield: [id] };
  c.views.test = { day: M.viewDefaults('day') };
  assert.deepEqual(M.validate(c).quickFilterFields, { test: [id] });
  c.sources[0].columns = [];
  const changed = M.validate(c);
  assert.deepEqual(changed.quickFilterFields, { test: [] });
  assert.deepEqual(changed.views, c.views);
  assert.throws(() => M.validate({ ...c, quickFilterFields: { test: ['employee'] } }));
  assert.throws(() => M.validate({ ...c, quickFilterFields: { test: id } }));
});

test('manual production stores explicit zero and rejects duplicate or invalid cohort entries', () => {
  const c = config();
  c.sources.push(M.freshSource('defects', 'other'));
  const row = { date: '2026-11-16', process: ' 剪线 ', shift: '白班', quantity: 0 };
  c.dailyReports.test = { productionMode: 'manual', chartLayout: 'hidden', manualProduction: [row] };
  const saved = M.validate(c);
  assert.deepEqual(M.dailyReport(saved, 'test').manualProduction, [{ ...row, process: '剪线' }]);
  assert.deepEqual(M.dailyReport(saved, 'other').manualProduction, []);
  assert.equal(M.dailyReport(saved, 'other').chartLayout, 'readable');
  c.dailyReports.test.manualProduction.push({ ...row, process: '剪线' });
  assert.throws(() => M.validate(c), /重复/);
  c.dailyReports.test.manualProduction = [{ ...row, quantity: '' }];
  assert.throws(() => M.validate(c), /非负整数/);
  c.dailyReports.test.manualProduction = [{ ...row, date: '2026-02-30' }];
  assert.throws(() => M.validate(c), /日期/);
});
test('reason groups persist per source with the exact original reasons and legacy settings stay compatible', () => {
  const c = config();
  c.sources.push(M.freshSource('defects', 'other'));
  c.dailyReports.test = { chartLayout: 'reason-columns', reasonGroups: [
    { name: ' 组合甲 ', reasons: ['CN-MPO裂纹', 'T-MPO裂纹'] },
    { name: '', reasons: ['裂纹\n需返修'] },
  ] };
  c.dailyReports.other = { chartLayout: 'readable' };
  const stateType = { scope: 'module', module: 'analysis-studio' };
  const saved = state.validate(stateType, JSON.parse(JSON.stringify(c)));
  assert.deepEqual(M.dailyReport(saved, 'test').reasonGroups, [
    { name: '组合甲', reasons: ['CN-MPO裂纹', 'T-MPO裂纹'] },
    { name: '', reasons: ['裂纹\n需返修'] },
  ]);
  assert.deepEqual(M.dailyReport(saved, 'other').reasonGroups, []);
  assert.equal(Object.hasOwn(saved.dailyReports.other, 'reasonGroups'), false);
  M.dailyReport(saved, 'test').reasonGroups[0].reasons.pop();
  assert.equal(saved.dailyReports.test.reasonGroups[0].reasons.length, 2);
});

test('reason groups reject overlap, blank reasons and unsupported configuration shapes', () => {
  const c = config();
  const a = { name: '', reasons: ['CN-MPO断裂'] };
  assert.deepEqual(M.validateReasonGroups([{ reasons: ['CN-MPO断裂', 'T-MPO断裂'] }]), [
    { name: '', reasons: ['CN-MPO断裂', 'T-MPO断裂'] },
  ]);
  for (const [groups, message] of [
    [[a, { name: '重复组', reasons: ['CN-MPO断裂'] }], /重复/],
    [[{ ...a, reasons: ['同一项', '同一项'] }], /重复/],
    [[{ ...a, reasons: [' '] }], /无效/],
    [[{ ...a, reasons: ['字'.repeat(513)] }], /无效/],
    [[{ ...a, name: '长'.repeat(32) }], /31/],
    [[{ ...a, name: '多\n行' }], /31/],
    [[{ ...a, reasons: Array.from({ length: 17 }, (_, i) => String(i)) }], /16/],
    [Array.from({ length: 33 }, (_, i) => ({ name: '', reasons: [String(i)] })), /32/],
    [[{ ...a, extra: true }], /16/],
    [null, /32/],
  ]) {
    c.dailyReports.test = { reasonGroups: groups };
    assert.throws(() => M.validate(c), message);
  }
});
test('unconfirmed source drafts remain separate and cannot bypass production field requirements', () => {
  const s = M.freshSource('production', 'draft');
  s.name = '';
  assert.deepEqual(
    state.validate({ scope: 'draft', module: 'analysis-source' }, { source: s }).source,
    s,
  );
  assert.throws(() => M.source({ ...s, name: '产量', confirmed: true }));
  assert.deepEqual(M.defaults().sources, []);
});
const charts = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: 'c' + i,
    title: '9月19日装管反人员 ' + (i + 1),
    type: 'bar',
    metric: 'quantity',
    data: [
      { label: '张三', value: 10 },
      { label: '李四', value: 6 },
      { label: '王五', value: 3 },
    ],
  }));
test('1/2/3/4/6/9 charts fit one landscape A4 without overlap, missing categories or clipped geometry', () => {
  for (const n of [1, 2, 3, 4, 6, 9]) {
    const p = A.compose(charts(n), M.defaults().report, {
      title: '9月19日装管失效人员',
      subtitle: '合成数据，仅供验证',
    });
    assert.equal(p.pages.length, 1);
    assert.equal(p.pages[0].charts.length, n);
    const boxes = p.pages[0].boxes;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      assert.ok(b.x >= 8 && b.y >= 8 && b.x + b.width <= 289.01 && b.y + b.height <= 202);
      for (let j = i + 1; j < boxes.length; j++) {
        const c = boxes[j];
        assert.ok(
          b.x + b.width <= c.x + 0.001 ||
            c.x + c.width <= b.x + 0.001 ||
            b.y + b.height <= c.y + 0.001 ||
            c.y + c.height <= b.y + 0.001,
        );
      }
    }
    assert.equal(
      p.pages[0].commands.filter((c) => c.kind === 'text' && c.text === '张三').length,
      n,
    );
  }
});
test('long titles and categories wrap; unreadable reports request explicit pagination without dropping data', () => {
  const rows = charts(6);
  rows.forEach(
    (c) => (c.data = Array.from({ length: 20 }, (_, i) => ({ label: '员工' + i, value: i + 1 }))),
  );
  assert.throws(
    () => A.compose(rows, M.defaults().report, { title: '完整报表' }),
    /放不下|无法|分页/,
  );
  const p = A.compose(
    rows,
    { ...M.defaults().report, singlePage: false },
    { title: '质量改善分析：不同不良类型的人员分布与日期统计' },
  );
  assert.ok(p.pages.length > 1);
  assert.deepEqual(
    p.pages.flatMap((p) => p.charts),
    rows.map((c) => c.id),
  );
  assert.throws(() => A.chartSvg({ ...rows[0], type: 'pie', metric: 'rate' }), /不良率不能/);
});
test('trend SVG labels every valid point, leaves gaps and escapes user text', () => {
  const svg = A.chartSvg({
    title: '<script>标题',
    type: 'line',
    metric: 'quantity',
    data: [
      { label: '周一', value: 8 },
      { label: '周二', value: null },
      { label: '周三', value: 4 },
    ],
  });
  assert.ok(svg.includes('&lt;script&gt;'));
  assert.equal((svg.match(/<circle /g) || []).length, 2);
  assert.ok(svg.includes('周二'));
  assert.ok(svg.includes('>8</text>'));
  assert.ok(svg.includes('>4</text>'));
  assert.ok(!svg.includes('<polyline '));
});
test('dashboard chart keeps its accessible name with the visible title omitted', () => {
  const chart = {
    title: '不良趋势',
    type: 'line',
    metric: 'quantity',
    data: [{ label: '周一', value: 8 }],
  };
  const embedded = A.chartSvg(chart, { showTitle: false });
  assert.ok(embedded.includes('aria-label="不良趋势"'));
  assert.ok(embedded.includes('>8</text>'));
  assert.ok(!embedded.includes('>不良趋势</text>'));
  assert.ok(A.chartSvg(chart).includes('>不良趋势</text>'));
});
test('BI chart inspection overlays target the original finite values and stay out of reports', () => {
  for (const type of ['line', 'bar', 'column']) {
    const chart = {
      id: 'points', type, title: '待核对', metric: 'quantity',
      data: [
        { label: '已知为零', value: 0 },
        { label: '缺数', value: null },
        { label: '有数据', value: 8 },
      ],
    };
    const interactive = A.chartSvg(chart, { inspect: '不良数量' });
    assert.match(interactive, /role="group"/);
    assert.deepEqual([...interactive.matchAll(/data-chart-index="(\d+)"/g)].map((match) => match[1]), ['0', '2']);
    assert.doesNotMatch(A.chartSvg(chart), /data-chart-index/);
    assert.doesNotMatch(A.svg(A.compose([chart], {}).pages[0]), /data-chart-index/);
  }
});
function hostHarness({ template = null, output = null, layoutOnly = false, productionFile = null,
    usualSources = [], reportProduction = {}, chartPeriods = {} } = {}) {
  let c = {
      unlocked: true,
      mode: 'file',
      file: path.resolve(process.env.PLATFORM_TEST_ROOT || '.', 'synthetic.eap'),
      sessionId: 'one',
    },
    data = config(),
    calls = [],
    abort = 0,
    saveFailure = false;
  const worker = {
    ready: Promise.resolve(),
    abort() {
      abort++;
    },
    request: async ({ body }) => {
      calls.push(body);
      if (body.action === 'inspectOriginalTemplate')
        return { fileName: '目标模板.xlsx', sheets: ['总表'], ...(layoutOnly ? { layoutOnly: true } : {}) };
      if (body.action === 'inspectBackup') return { config: data };
      if (body.action === 'restore') return { config: data, revision: 9 };
      return { done: true };
    },
  };
  const host = createAnalysisStudioHost({
    controller: { hostContext: () => c },
    memory: {
      readModuleState: async (a) => ({
        data:
          a.module === 'analysis-calendar'
            ? require('../domain/analysis-calendar').defaults()
            : a.module === 'analysis-report-scope' ? { sources: usualSources }
              : a.module === 'analysis-report-charts' ? { sources: chartPeriods }
              : a.module === 'analysis-report-production' ? { sources: reportProduction } : data,
        revision: 0,
      }),
      saveModuleState: async () => {
        if (saveFailure) throw Error('write failed');
      },
    },
    profile: '.',
    python: 'unused',
    script: 'unused.py',
    workerFactory: () => worker,
    pickFolder: async () => null,
    pickProductionFile: async () => productionFile,
    saveFile: async () => output,
    pickOriginalTemplate: async () => template,
    pickBackup: async () => '/synthetic.labpack',
  });
  return {
    host,
    calls,
    setData: (v) => {
      data = v;
    },
    setContext: (v) => {
      c = v;
    },
    failSave: () => {
      saveFailure = true;
    },
    aborts: () => abort,
  };
}
test('report capacity mappings are stored separately and follow the selected production workbook', async () => {
  const address = { scope: 'module', module: 'analysis-report-production' };
  const matching = {
    productionId: 'output',
    totalProductionProcesses: ['剪线', '并带', '剥线', '装管'],
    productionProcessMappings: [{ process: '装管', keywords: ['装管', '穿套管'] }],
  };
  const data = state.validate(address, { sources: { test: matching } });
  assert.deepEqual(data.sources.test, matching);
  assert.throws(() => state.validate(address, { sources: { test: {
    ...matching, totalProductionProcesses: ['剪线', '剪线'],
  } } }), /配置内容/);
  assert.throws(() => state.validate(address, { sources: { test: {
    ...matching, productionProcessMappings: [{ process: '装管', keywords: [] }],
  } } }), /配置内容/);

  const settings = config();
  settings.sources.push(M.freshSource('production', 'output'), M.freshSource('production', 'other'));
  settings.dailyReports.test = { ...M.dailyReport(settings), productionId: 'output', includeRate: true };
  const h = hostHarness({ reportProduction: data.sources });
  h.setData(settings);
  const request = { action: 'previewDailyRate', sourceId: 'test', revision: 1, query: M.viewDefaults('day') };
  await h.host.request(request);
  const applied = h.calls.at(-1).config.dailyReports.test;
  assert.deepEqual(applied.totalProductionProcesses, matching.totalProductionProcesses);
  assert.deepEqual(applied.productionProcessMappings, matching.productionProcessMappings);
  assert(!Object.hasOwn(settings.dailyReports.test, 'totalProductionProcesses'));

  settings.dailyReports.test.productionId = 'other';
  await h.host.request(request);
  assert(!Object.hasOwn(h.calls.at(-1).config.dailyReports.test, 'totalProductionProcesses'));
  await assert.rejects(h.host.request({ action: 'productionProcesses', sourceId: 'test' }), /产量来源/);
});
test('the selected daily rules follow day, week and month without modifying the saved query format', async () => {
  const settings = config();
  const source = settings.sources[0];
  const active = hostHarness({ usualSources: [source.id] });
  const ordinary = hostHarness();
  active.setData(settings);
  ordinary.setData(settings);
  for (const period of M.periods) {
    const query = M.viewDefaults(period);
    await active.host.request({ action: 'analyze', sourceId: source.id, period, query });
    await ordinary.host.request({ action: 'analyze', sourceId: source.id, period, query });
    assert.deepEqual(active.calls.at(-1).query, { ...query, useUsualRules: true });
    assert.deepEqual(ordinary.calls.at(-1).query, query);
    assert.equal(Object.hasOwn(query, 'useUsualRules'), false);
    assert.deepEqual(active.calls.at(-1).config, ordinary.calls.at(-1).config);
  }
});
test('weekly ranking pins exactly seven dates, preserves filters, and uses only the selected output path', async () => {
  const settings = config();
  const source = settings.sources[0];
  source.columns = [
    { id: 'h_0000000000000001', label: '判定时间', type: 'date' },
    { id: 'h_0000000000000002', label: '判定原因', type: 'text' },
  ];
  source.mapping = { date: source.columns[0].id, defect: source.columns[1].id };
  source.confirmed = true;
  const output = 'C:/测试/一周不良排行.xlsx';
  const h = hostHarness({ output });
  h.setData(settings);
  const query = { ...M.viewDefaults('week'),
    filters: [{ field: source.columns[1].id, op: 'in', values: ['PIN孔堵'], caseSensitive: true }] };
  const input = { action: 'exportWeeklyQualityReport', sourceId: source.id,
    query, revision: 2, weekStart: '2025-12-29' };
  await assert.rejects(h.host.request({ ...input, weekStart: '2026-01-01' }), /周一/);
  await assert.rejects(h.host.request({ ...input, output }));
  await h.host.request(input);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.calls[0].query, { ...query, range: 'custom', start: '2025-12-29', end: '2026-01-04' });
  assert.equal(h.calls[0].period, 'week');
  assert.equal(h.calls[0].output, output);
  const cancelled = hostHarness();
  cancelled.setData(settings);
  assert.deepEqual(await cancelled.host.request(input), { cancelled: true });
  assert.equal(cancelled.calls.length, 0);
});
test('production workbook picker returns its own path or cancels before starting the worker', async () => {
  const productionFile = '\\\\server\\share\\产量.xlsx';
  const chosen = hostHarness({ productionFile });
  const request = { action: 'pickProductionFile' };
  assert.deepEqual(await chosen.host.request(request), { filePath: productionFile });
  assert.deepEqual(await chosen.host.request({ action: 'pick' }), { cancelled: true });
  assert.deepEqual(await hostHarness().host.request(request), { cancelled: true });
  assert.deepEqual(chosen.calls, []);
});
test('employee category details accept only exact category text and bounded page numbers', async () => {
  const h = hostHarness();
  const input = {
    action: 'employeeDetails',
    sourceId: config().sources[0].id,
    employee: '责任人甲',
    query: M.viewDefaults('day'),
    range: { start: '2026-11-10', end: '2026-11-12' },
    revision: 3,
  };
  await assert.rejects(h.host.request({ ...input, employeeReason: ['PIN孔堵'] }), /分类选项无效/);
  await assert.rejects(h.host.request({ ...input, action: 'analyze', range: undefined, employee: undefined,
    employeeReason: 'PIN孔堵' }), /分类选项无效/);
  await assert.rejects(h.host.request({ ...input, reasonPage: 0 }), /分类页码无效/);
  await h.host.request({ ...input, employeeReason: '' });
  assert.equal(h.calls.at(-1).employeeReason, '', 'an explicitly selected empty cell remains an exact choice');
  await h.host.request({ ...input, action: 'employeeTrend', range: undefined, reasonPage: 2 });
  assert.equal(h.calls.at(-1).reasonPage, 2);
});
test('BI history uses the applied query, revision, anchor and an exact key', async () => {
  const h = hostHarness();
  const settings = config();
  const source = settings.sources[0];
  source.columns = [
    { id: 'h_0000000000000001', label: '判定时间', type: 'date' },
    { id: 'h_0000000000000002', label: '判定原因', type: 'text' },
  ];
  source.mapping = { date: source.columns[0].id, defect: source.columns[1].id };
  source.confirmed = true;
  h.setData(settings);
  const query = { ...M.viewDefaults('day'), range: 'custom', start: '2026-11-10', end: '2026-11-11' };
  const input = { action: 'historyComparison', sourceId: settings.sources[0].id,
    query, revision: 3, period: 'week', dimension: 'process', anchor: '2026-11-11', key: '', reasonPage: 2 };
  await assert.rejects(h.host.request({ ...input, dimension: 'reporter' }), /周期和分类/);
  await assert.rejects(h.host.request({ ...input, anchor: '' }), /周期和分类/);
  await assert.rejects(h.host.request({ ...input, reasonPage: 0 }), /分类页码/);
  await assert.rejects(h.host.request({ ...input, action: 'analyze' }), /历史对比参数/);
  assert.equal(h.calls.length, 0);
  await h.host.request(input);
  assert.equal(h.calls.length, 1);
  const payload = h.calls[0];
  assert.deepEqual(payload.query, query);
  assert.equal(payload.key, '');
  assert.equal(payload.anchor, '2026-11-11');
  assert.equal(payload.reasonPage, 2);
  await assert.rejects(h.host.request({ ...input, comparePreviousCoveredDay: true }), /已回查的业务日/);
  const day = { ...query, start: query.end };
  await h.host.request({ ...input, period: 'day', query: day, comparePreviousCoveredDay: true });
  assert.equal(h.calls.at(-1).comparePreviousCoveredDay, true);
});
test('history Excel exports all comparison groups from the applied scope and uses the save dialog', async () => {
  const settings = config();
  const source = settings.sources[0];
  source.columns = [
    { id: 'h_0000000000000001', label: '判定时间', type: 'date' },
    { id: 'h_0000000000000002', label: '判定原因', type: 'text' },
  ];
  source.mapping = { date: source.columns[0].id, defect: source.columns[1].id };
  source.confirmed = true;
  const output = 'C:/测试/分项历史对比.xlsx';
  const h = hostHarness({ output });
  h.setData(settings);
  const query = { ...M.viewDefaults('day'), range: 'yesterday',
    filters: [{ field: source.columns[1].id, op: 'in', values: ['装管反'], caseSensitive: false }] };
  const request = { action: 'exportHistoryComparison', sourceId: source.id, query, revision: 2, anchor: '2026-11-24' };
  await assert.rejects(h.host.request({ ...request, output }));
  await assert.rejects(h.host.request({ ...request, anchor: '' }), /请先查询/);
  for (const extra of [{ dimension: 'process' }, { search: '装管' }, { page: 1 }, { period: 'day' }])
    await assert.rejects(h.host.request({ ...request, ...extra }), /全部时段和分组/);
  await h.host.request(request);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].output, output);
  assert.equal(h.calls[0].anchor, request.anchor);
  assert.deepEqual(h.calls[0].query, query);
  const cancelled = hostHarness();
  cancelled.setData(settings);
  assert.deepEqual(await cancelled.host.request(request), { cancelled: true });
  assert.equal(cancelled.calls.length, 0);
});
test('native Excel export uses only dialog paths and an analyzed query', async () => {
  const template = 'C:\\测试\\模板.xlsx',
    output = 'C:\\测试\\输出.xlsx',
    h = hostHarness({ template, output }),
    settings = config(),
    input = {
      action: 'exportOriginalReport',
      sourceId: settings.sources[0].id,
      query: { ...M.viewDefaults('day'), range: 'all' },
      revision: 3,
    };
  await assert.rejects(() => h.host.request({ ...input, template: 'unchecked.xlsx' }));
  await assert.rejects(() => h.host.request({ ...input, revision: -1 }), /先查询/);
  assert.deepEqual(await hostHarness().host.request(input), { cancelled: true });
  assert.deepEqual(await hostHarness({ template }).host.request(input), { cancelled: true });
  await h.host.request(input);
  assert.deepEqual(h.calls[0], { action: 'inspectOriginalTemplate', template });
  const request = h.calls[1];
  assert.equal(h.calls.length, 2);
  assert.equal(request.template, template);
  assert.equal(request.output, output);
  assert.equal(request.query.range, 'all');
  assert.equal(request.revision, 3);
  assert.equal(request.config.dailyReports.test.chartLayout, 'readable');
});
test('usual process export uses built-in layout even with a remembered optional template', async () => {
  const template = 'C:/合成/自选模板.xlsx', output = 'C:/合成/常用工序.xlsx';
  const h = hostHarness({ output });
  const settings = config();
  settings.dailyReports.test = { fiveProcessPreset: true, templatePath: template,
    usualProcessRules: [{ id: 'line', label: '项目', processKeywords: ['装管'], reasonKeywords: ['端子错位'] }] };
  h.setData(settings);
  const input = { action: 'exportOriginalReport', sourceId: 'test',
    query: { ...M.viewDefaults('day'), range: 'latest' }, revision: 2 };
  await h.host.request(input);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].template, null);
  assert.equal(h.calls[0].output, output);
  assert.equal(h.calls[0].config.dailyReports.test.chartLayout, 'reason-columns');
  assert.deepEqual(h.calls[0].config.dailyReports.test.usualProcessRules, settings.dailyReports.test.usualProcessRules);
  await h.host.request({ ...input, useDailyTemplate: true });
  assert.deepEqual(h.calls[1], { action: 'inspectOriginalTemplate', template });
  assert.equal(h.calls[2].template, template);
  await assert.rejects(h.host.request({ ...input, action: 'analyze', useDailyTemplate: true }), /每日导表/);
});
test('template tutorial validates the picked file and restricts its token to the active workspace', async () => {
  const template = 'C:/合成/目标模板.xlsx', output = 'C:/合成/目标表.xlsx';
  const h = hostHarness({ template, output });
  const chosen = await h.host.request({ action: 'chooseOriginalTemplate' });
  assert.deepEqual(h.calls[0], { action: 'inspectOriginalTemplate', template });
  assert.equal(chosen.fileName, '目标模板.xlsx');
  assert.equal(Object.hasOwn(chosen, 'template'), false);
  const input = { action: 'exportOriginalReport', sourceId: 'test',
    query: M.viewDefaults('day'), revision: 2, templateToken: chosen.templateToken };
  await assert.rejects(h.host.request({ ...input, templateToken: 'unknown' }), /模板选择已失效/);
  await h.host.request(input);
  assert.equal(h.calls.at(-1).template, template);
  assert.equal(h.calls.at(-1).output, output);
  h.setContext({ unlocked: true, mode: 'file', file: 'other.eap', sessionId: 'two' });
  await assert.rejects(h.host.request(input), /模板选择已失效/);
});

test('host scopes manual production to the selected report and uses its saved layout', async () => {
  const settings = config();
  const h = hostHarness({ template: 'C:/模板/日报.xlsx', output: 'C:/测试/输出.xlsx' });
  const request = { sourceId: 'test', query: M.viewDefaults('day'), revision: 2 };
  await h.host.request({ ...request, action: 'dailyProductionCohorts' });
  assert.equal(h.calls.at(-1).config.dailyReports.test.chartLayout, 'readable');
  settings.dailyReports.test = { includeRate: true, productionMode: 'manual', chartLayout: 'hidden' };
  h.setData(settings);
  await assert.rejects(h.host.request({ ...request, action: 'exportOriginalReport' }), /填写并保存/);
  settings.dailyReports.test.manualProduction = [{ date: '2026-11-16', process: '包材', shift: '白班', quantity: 500 }];
  await h.host.request({ ...request, action: 'exportOriginalReport' });
  assert.equal(h.calls.at(-1).config.dailyReports.test.manualProduction[0].quantity, 500);
  assert.equal(h.calls.at(-1).config.dailyReports.test.chartLayout, 'hidden');
});
test('host lets reason-column previews and exports proceed with missing production while old layouts require it', async () => {
  for (const productionMode of ['bound', 'manual']) {
    const settings = config();
    settings.dailyReports.test = { includeRate: true, productionMode, chartLayout: 'readable' };
    const h = hostHarness({ template: 'C:/模板/日报.xlsx', output: 'C:/测试/输出.xlsx' });
    h.setData(settings);
    const request = { sourceId: 'test', query: M.viewDefaults('day'), revision: 2 };
    await assert.rejects(h.host.request({ ...request, action: 'exportOriginalReport' }), /产量/);
    settings.dailyReports.test.chartLayout = 'reason-columns';
    settings.dailyReports.test.dailyTitle = '装管人员日报';
    settings.dailyReports.test.rateKeywords = [{ label: '并纤反', keywords: ['MPO', '并纤反'] }];
    await h.host.request({ ...request, action: 'previewDailyRate' });
    const preview = h.calls.at(-1);
    assert.equal(preview.action, 'previewDailyRate');
    assert.equal(preview.config.dailyReports.test.dailyTitle, '装管人员日报');
    assert.deepEqual(preview.config.dailyReports.test.rateKeywords, settings.dailyReports.test.rateKeywords);
    assert.equal(preview.config.dailyReports.test.chartLayout, 'reason-columns');
    await h.host.request({ ...request, action: 'exportOriginalReport' });
    assert.equal(h.calls.at(-1).action, 'exportOriginalReport');
    assert.equal(h.calls.at(-1).config.dailyReports.test.productionMode, productionMode);
  }
});

test('host forwards the persisted reason chart layout and leaves other sources at their default', async () => {
  const settings = config();
  const secondary = M.freshSource('defects', 'other');
  settings.sources.push(secondary);
  const savedGroups = [{ name: '组合甲', reasons: ['CN-MPO裂纹', 'T-MPO裂纹'] }];
  settings.dailyReports.test = { chartLayout: 'reason-columns', reasonGroups: savedGroups };
  const normalized = M.validate(settings);
  assert.equal(M.dailyReport(normalized, 'other').chartLayout, 'readable');
  assert.equal(M.dailyReport(normalized, 'test').chartLayout, 'reason-columns');

  const h = hostHarness({ template: 'C:/模板/日报.xlsx', output: 'C:/测试/输出.xlsx' });
  h.setData(settings);
  const request = { action: 'exportOriginalReport', sourceId: 'test',
    query: M.viewDefaults('day'), revision: 2 };
  await assert.rejects(h.host.request({ ...request, reasonGroups: [] }), /参数无效/);
  assert.equal(h.calls.length, 0);
  await h.host.request(request);
  assert.equal(h.calls.at(-1).config.dailyReports.test.chartLayout, 'reason-columns');
  assert.deepEqual(h.calls.at(-1).config.dailyReports.test.reasonGroups, savedGroups);
});

test('analysis workbook layout is derived from the inspected file across all three export paths', async (t) => {
  const template = 'C:/合成/旧分析报表.xlsx', output = 'C:/合成/输出.xlsx';
  const input = { action: 'exportOriginalReport', sourceId: 'test',
    query: M.viewDefaults('day'), revision: 2 };
  for (const route of ['guide', 'saved-path', 'file-picker']) {
    await t.test(route, async () => {
      const h = hostHarness({ template, output, layoutOnly: true });
      const settings = config();
      settings.sources.push(M.freshSource('defects', 'other'));
      settings.dailyReports.test = { chartLayout: 'hidden',
        ...(route === 'saved-path' ? { templatePath: template } : {}) };
      settings.dailyReports.other = { chartLayout: 'original' };
      h.setData(settings);
      const choice = route === 'guide'
        ? await h.host.request({ action: 'chooseOriginalTemplate' }) : null;
      if (choice) assert.equal(choice.layoutOnly, true);
      await h.host.request({ ...input, ...(choice ? { templateToken: choice.templateToken } : {}) });
      assert.deepEqual(h.calls[0], { action: 'inspectOriginalTemplate', template });
      const request = h.calls.at(-1);
      assert.equal(request.output, output);
      assert.equal(request.template, template);
      assert.equal(request.config.dailyReports.test.chartLayout, 'reason-columns');
      assert.equal(request.config.dailyReports.other.chartLayout, 'original');
      assert.equal(settings.dailyReports.test.chartLayout, 'hidden', 'layout override remains scoped to the export request');
    });
  }
  const h = hostHarness({ template, output });
  await assert.rejects(h.host.request({ ...input, layoutOnly: true }), /参数无效/);
});

test('process A4 export retains all applied filters, validates its choices and bypasses template and production pickers', async () => {
  const settings = config();
  settings.dailyReports.test = { templatePath: 'C:/测试/不能打开的旧模板.xlsx',
    chartLayout: 'original', includeRate: true, productionMode: 'manual' };
  const output = 'C:/测试/工序A4日报.xlsx';
  const h = hostHarness({ output });
  h.setData(settings);
  const query = { ...M.viewDefaults('week'), range: 'custom', start: '2026-11-23', end: '2026-11-27',
    filters: [{ field: 'process', op: 'in', values: ['剪线', '装管'], caseSensitive: false },
      { field: 'defect', op: 'in', values: ['PIN孔堵'], caseSensitive: false }] };
  const dailyA4 = { date: '2026-11-27', processValues: ['CN-LC-剪线', 'CN-MPO-装管'] };
  const req = { action: 'exportOriginalReport', sourceId: 'test', query, revision: 3, dailyA4 };
  await assert.rejects(h.host.request({ ...req, useDailyTemplate: true }), /责任工序/);
  await assert.rejects(h.host.request({ ...req, dailyA4: { ...dailyA4, date: '2026-11-28' } }), /日期/);
  await assert.rejects(h.host.request({ ...req, dailyA4: { ...dailyA4, processValues: ['剪线', '剪线'] } }), /责任工序/);
  assert.equal(h.calls.length, 0);
  await h.host.request(req);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.calls[0].query, M.query(query));
  assert.deepEqual(h.calls[0].dailyA4, dailyA4);
  assert.equal(h.calls[0].output, output);
  assert.equal(h.calls[0].template, undefined);
  assert.equal(h.calls[0].config.dailyReports.test.chartLayout, 'original');
  const cancelled = hostHarness();
  cancelled.setData(settings);
  assert.deepEqual(await cancelled.host.request(req), { cancelled: true });
  assert.equal(cancelled.calls.length, 0);
});

test('process A4 choices use one business day or a date list and share the saved pairing rules with export', async () => {
  const settings = config();
  const source = settings.sources[0];
  source.columns = [
    { id: 'h_0000000000000001', label: '判定时间', type: 'date' },
    { id: 'h_0000000000000002', label: '判定原因', type: 'text' },
  ];
  source.mapping = { date: source.columns[0].id, defect: source.columns[1].id };
  source.confirmed = true;
  const rules = [{ id: 'material', label: '物料穿错', processKeywords: ['剪线'], reasonKeywords: ['物料少穿'] }];
  settings.dailyReports.test = { usualProcessRules: rules };
  const h = hostHarness({ output: 'C:/测试/工序A4日报.xlsx' });
  h.setData(settings);
  const date = '2026-11-26';
  const query = { ...M.viewDefaults('day'), range: 'custom', start: date, end: date };
  const choices = { action: 'dailyA4Options', sourceId: 'test', revision: 3, query,
    useUsualRules: true, search: 'clip', offset: 200, templateMap: { 判定时间: source.mapping.date } };
  const dateQuery = { ...query, range: 'all', start: '', end: '' };
  const dailyA4 = { date, processValues: ['CN-LC-剪线'], useUsualRules: true };
  const exportRequest = { action: 'exportOriginalReport', sourceId: 'test', revision: 3, query, dailyA4 };
  for (const change of [
    { revision: -1 }, { query: { ...query, end: '2026-11-28' } },
    { query: dateQuery }, { field: source.mapping.date },
    { useUsualRules: false }, { offset: 500001 }, { dailyA4 },
  ])
    await assert.rejects(h.host.request({ ...choices, ...change }), { code: 'INVALID_ARGUMENT' });
  for (const wrongExport of [
    { ...exportRequest, useUsualRules: true }, { ...exportRequest, dailyA4: { ...dailyA4, useUsualRules: false } },
    { ...exportRequest, dailyA4: undefined, combinedDaily: dailyA4 },
  ])
    await assert.rejects(h.host.request(wrongExport), { code: 'INVALID_ARGUMENT' });
  assert.equal(h.calls.length, 0);
  await h.host.request({ ...choices, query: dateQuery, search: '', offset: 0 });
  assert.deepEqual(h.calls.at(-1).query, M.query(dateQuery));
  await h.host.request(choices);
  assert.deepEqual(h.calls.at(-1).query, M.query(query));
  assert.equal(h.calls.at(-1).useUsualRules, true);
  assert.equal(h.calls.at(-1).offset, 200);
  assert.equal(h.calls.at(-1).output, undefined);
  assert.deepEqual(h.calls.at(-1).config.dailyReports.test.usualProcessRules, rules);
  await h.host.request(exportRequest);
  assert.deepEqual(h.calls.at(-1).dailyA4, dailyA4);
  assert.deepEqual(h.calls.at(-1).config.dailyReports.test.usualProcessRules, rules);
});

test('daily date lookup keeps active filters and validates week-to-date manual totals', async () => {
  const settings = config();
  const source = settings.sources[0];
  source.columns = [{ id: 'h_0000000000000001', label: '判定时间', type: 'date' },
    { id: 'h_0000000000000002', label: '判定原因', type: 'text' }];
  source.mapping = { date: source.columns[0].id, defect: source.columns[1].id };
  source.confirmed = true;
  const h = hostHarness({ output: 'C:/测试/综合不良日报.xlsx' });
  h.setData(settings);
  const day = '2026-11-28';
  const query = { ...M.viewDefaults('day'), range: 'custom', start: day, end: day,
    filters: [{ field: 'employee', op: 'notContains', values: ['排除员工'], caseSensitive: false }] };
  const lookup = { action: 'resolveDailyReportDate', sourceId: 'test', revision: 3, query,
    reportScope: 'combined', anchor: '2026-11-30' };
  await assert.rejects(h.host.request({ ...lookup, reportScope: 'other' }), /方案/);
  await h.host.request(lookup);
  assert.deepEqual(h.calls.at(-1).query, M.query(query));
  assert.equal(h.calls.at(-1).anchor, '2026-11-30');
  const req = { action: 'exportOriginalReport', sourceId: 'test', revision: 3, query };
  const spec = { date: day, processValues: ['剪线'], weekToDate: true };
  await assert.rejects(h.host.request({ ...req, combinedDaily: { ...spec,
    totalProduction: [{date: '2026-11-22', quantity: 400}] } }), /手填总产量/);
  await h.host.request({ ...req, combinedDaily: { ...spec,
    totalProduction: [{date: '2026-11-23', quantity: 400}] } });
  assert.equal(h.calls.at(-1).combinedDaily.weekToDate, true);
});

test('host exports one combined daily workbook without falling back to the old template', async () => {
  const settings = config();
  settings.dailyReports.test = { chartLayout: 'original', templatePath: 'C:/测试/不能打开的旧模板.xlsx', includeRate: true };
  const output = 'C:/测试/综合不良日报.xlsx';
  const h = hostHarness({ output });
  h.setData(settings);
  const query = { ...M.viewDefaults('week'), range: 'custom', start: '2026-11-23', end: '2026-11-27' };
  const combinedDaily = { date: '2026-11-26', processValues: ['CN-MPO-装管'],
    totalProduction: [{ date: '2026-11-25', quantity: 109319 }] };
  const request = { action: 'exportOriginalReport', sourceId: 'test', query, revision: 3, combinedDaily };
  await assert.rejects(h.host.request({ ...request, dailyA4: combinedDaily }), /责任工序/);
  await assert.rejects(h.host.request({ ...request, productionId: 'unknown' }), /产量来源/);
  for (const totalProduction of [[{ date: '2026-11-30', quantity: 1 }],
    [{ date: '2026-11-25', quantity: -1 }], [...combinedDaily.totalProduction, ...combinedDaily.totalProduction]])
    await assert.rejects(h.host.request({ ...request, combinedDaily: { ...combinedDaily, totalProduction } }), /手填总产量/);
  assert.equal(h.calls.length, 0);
  await h.host.request(request);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.calls[0].combinedDaily, combinedDaily);
  assert.deepEqual(h.calls[0].query, M.query(query));
  assert.equal(h.calls[0].output, output);
  assert.equal(h.calls[0].template, undefined);
});

test('combined daily process choices use the saved pairing rules and the selected business day', async () => {
  const settings = config();
  settings.dailyReports.test = { usualProcessRules: [
    { id: 'material', label: '物料穿错', processKeywords: ['剪线'], reasonKeywords: ['物料少穿'] },
  ] };
  const h = hostHarness();
  h.setData(settings);
  const query = { ...M.viewDefaults('day'), range: 'custom', start: '2026-11-26', end: '2026-11-26' };
  const request = { action: 'combinedDailyProcesses', sourceId: 'test', query, revision: 3, search: '剪线', offset: 0 };
  await assert.rejects(h.host.request({ ...request, revision: undefined }), /请先查询/);
  await h.host.request(request);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.calls[0].config.dailyReports.test.usualProcessRules, settings.dailyReports.test.usualProcessRules);
  assert.deepEqual(h.calls[0].query, M.query(query));
});

test('host accepts preview drafts only for inspection and prevents cancelled dialogs from writing', async () => {
  const h = hostHarness(),
    s = M.freshSource('defects', 'new');
  s.folder = 'C:\\合成';
  await h.host.request({ action: 'inspect', sourceId: s.id, draft: s });
  assert.equal(h.calls[0].config.sources.at(-1).id, 'new');
  assert.equal(h.calls[0].draft, undefined);
  await assert.rejects(
    () => h.host.request({ action: 'import', sourceId: s.id, draft: s }),
    /仅可扫描/,
  );
  assert.deepEqual(await h.host.request({ action: 'pick' }), { cancelled: true });
  assert.deepEqual(await h.host.request({ action: 'backup' }), { cancelled: true });
  assert.equal(h.calls.length, 1);
  await assert.rejects(() => h.host.request({ action: 'unknown' }));
  await assert.rejects(() => h.host.request({ action: 'status', output: 'arbitrary' }));
  await h.host.request({ action: 'cancel' });
  assert.equal(h.aborts(), 1);
});
test('failed configuration persistence compensates an empty-workspace restore instead of claiming success', async () => {
  const h = hostHarness();
  h.setData(M.defaults());
  h.failSave();
  await assert.rejects(() => h.host.request({ action: 'restore' }), /未可靠保存/);
  assert.equal(h.calls.at(-1).action, 'rollbackRestore');
  assert.equal(h.calls.at(-1).revision, 9);
});

// Export-column mapping schemes: named, saved, switchable, strict template.
test('export column maps round-trip, honour the fixed 25 headers and stay source-scoped', () => {
  const c = config();
  const cid = (n) => 'h_' + n.toString(16).padStart(16, '0');
  assert.equal(M.templateHeaders.length, 25);
  assert.equal(M.templateHeaders[0], '容器号');
  assert.equal(c.templateMaps.length, 0, 'new config starts with no maps');
  assert.equal(c.activeTemplateMap, '');

  c.templateMaps = [
    { id: 'map1', name: 'BI表导出', sourceId: c.activeSource,
      columns: { '容器号': cid(1), '数量': cid(2), '判定原因': cid(3), '责任人': '' } },
  ];
  c.activeTemplateMap = 'map1';
  const restored = M.validate(c);
  assert.equal(restored.templateMaps.length, 1);
  assert.equal(restored.templateMaps[0].columns['容器号'], cid(1));
  assert.equal(restored.templateMaps[0].columns['责任人'], '', 'blank mapping preserved');
  assert.equal(restored.activeTemplateMap, 'map1');
});

test('legacy config without export maps validates and gets safe defaults', () => {
  const c = config();
  delete c.templateMaps;
  delete c.activeTemplateMap;
  const restored = M.validate(c);
  assert.deepEqual(restored.templateMaps, []);
  assert.equal(restored.activeTemplateMap, '');
});

test('export map validation rejects unknown template columns, bad ids and dangling sources', () => {
  const c = config();
  const cid = 'h_' + '1'.repeat(16);
  const base = { id: 'map1', name: 'x', sourceId: c.activeSource, columns: { '容器号': cid } };
  assert.throws(() => M.validate({ ...c, templateMaps: [{ ...base, columns: { '假列': cid } }] }));
  assert.throws(() => M.validate({ ...c, templateMaps: [{ ...base, columns: { '容器号': 'not-a-column' } }] }));
  assert.throws(() => M.validate({ ...c, templateMaps: [{ ...base, sourceId: 'missing-source' }] }));
  assert.throws(() => M.validate({ ...c, templateMaps: [base], activeTemplateMap: 'no-such-map' }));
  assert.throws(() => M.validate({ ...c, templateMaps: [{ ...base, name: '' }] }));
  assert.throws(() => M.validate({ ...c, templateMaps: [{ ...base, id: 'map1' }, { ...base }] }),
    'duplicate map ids rejected');
});

test('report builder settings follow source column IDs and keep distinct exact groups and daily choices', () => {
  const c = config();
  const reason = 'h_0000000000000001', process = 'h_0000000000000002';
  c.sources[0].columns = [{ id: reason, label: '判定原因', type: 'text' }, { id: process, label: '责任工序', type: 'text' }];
  c.sources.push(M.freshSource('defects', 'other'));
  c.dailyReports.test = { reportBuilder: {
    processField: process,
    processRules: [{ id: 'cut', label: '剪线', defectKeywords: ['剪线'], productionKeywords: ['切线'] }],
    sheets: [{ id: 'reason-group', field: reason, values: ['CN_MPO_压合内断', 'CN_MMC_并纤反'], name: '',
      chart: 'line', sort: 'quantity-desc', separator: '＋' }],
    dailySheetIds: ['reason-group'], dailyRateIds: ['overall', 'cut', 'reason:overall:MPO并纤反'],
  } };
  const stored = state.validate({ scope: 'module', module: 'analysis-studio' }, c);
  assert.deepEqual(stored.dailyReports.test.reportBuilder, c.dailyReports.test.reportBuilder);
  assert.equal(M.dailyReport(stored, 'other').reportBuilder, null);
  const sheet = stored.dailyReports.test.reportBuilder.sheets[0];
  assert.equal(M.reportSheetName(sheet), '压合内断＋并纤反');
  assert.equal(M.reportSheetName({ ...sheet, separator: '/' }), '压合内断-并纤反');
  const changed = structuredClone(c);
  changed.dailyReports.test.reportBuilder.sheets[0].field = 'h_0000000000000099';
  assert.throws(() => M.validate(changed), /有效表头/);
  changed.dailyReports.test.reportBuilder.sheets[0].field = reason;
  changed.dailyReports.test.reportBuilder.dailySheetIds = ['removed'];
  assert.throws(() => M.validate(changed), /已删除/);
});

test('daily workbooks take ordered visible charts and independent filters from the chosen BI period', async () => {
  const saved = { test: 'week' };
  const h = hostHarness({ output:'日报.xlsx', usualSources:['test'], chartPeriods:saved });
  h.setContext({ unlocked:true, mode:'demo', sessionId:'chart-test' });
  const data = config(), source = data.sources[0];
  const header = 'h_0000000000000001';
  source.columns = [{id: header, label:'责任工序', type:'text'}];
  data.dailyReports.test = {fiveProcessPreset:true};
  h.setData(data);
  const loaded = await h.host.request({action:'panelsLoad'});
  const P = require('../domain/analysis-panels');
  const period = P.active(loaded.state, source.id).periods.week;
  const include = {field:{column:'责任工序'}, op:'contains', values:['剪线','并带'], caseSensitive:false};
  const exclude = {...include, op:'notContains', values:['返修']};
  const reason = {field:'defect', op:'contains', values:['并纤反'], caseSensitive:false};
  period.query.filters = [include];
  const [trend, ranking] = period.panels;
  trend.scope = 'filters';
  trend.query.filters = [exclude];
  ranking.scope = 'independent';
  ranking.query.filters = [reason];
  period.panels.push({...structuredClone(ranking), id:'hidden', enabled:false});
  await h.host.request({action:'panelsSave', panelState:loaded.state, signature:loaded.signature});
  const request = {action:'exportOriginalReport', sourceId:'test', query:M.viewDefaults('day'), revision:1};
  await h.host.request(request);
  const exported = h.calls.at(-1).workbenchCharts;
  assert.deepEqual(exported.map(p=>[p.id,p.period,p.query.useUsualRules]),
    [['trend','week',true],['ranking','week',true]]);
  assert.deepEqual(exported[0].query.filters, [{...include,field:header},{...exclude,field:header}]);
  assert.deepEqual(exported[1].query.filters, [{...include,field:header},reason]);
  saved.test = 'off';
  await h.host.request(request);
  assert.deepEqual(h.calls.at(-1).workbenchCharts, []);
  await assert.rejects(h.host.request({...request, workbenchCharts:[]}), /参数无效/);
});

test('daily batch confirms matching days before choosing a ZIP and stages the archive atomically', async (t) => {
  const fs = require('node:fs/promises');
  const root = await fs.mkdtemp(path.join(process.env.PLATFORM_TEST_ROOT || require('node:os').tmpdir(), 'bk-daily-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const output = path.join(root, '日报.zip');
  const data = config();
  const source = data.sources[0];
  source.columns = [{ id: 'h_0000000000000001', label: '判定时间', type: 'date' },
                    { id: 'h_0000000000000002', label: '判定原因', type: 'text' }];
  source.mapping = { date: source.columns[0].id, defect: source.columns[1].id };
  source.confirmed = true;
  const calls = [];
  let choices = 0, hasReports = false, shouldFail = false;
  const reports = [{ date: '2026-11-21', filename: '常用工序日报_2026-11-21.xlsx', recordCount: 2 }];
  const skipped = [{ date: '2026-11-22', reason: '没有符合当前筛选和常用工序规则的不良记录' }];
  const host = createAnalysisStudioHost({
    controller: { hostContext: () => ({ unlocked: true, mode: 'file', file: path.join(root, 'demo.eap'), sessionId: 'one' }) },
    memory: { readModuleState: async ({ module }) => ({
      data: module === 'analysis-calendar' ? require('../domain/analysis-calendar').defaults() :
        module === 'analysis-studio' ? data : {},
      revision: 1,
    }) },
    profile: root,
    python: 'unused',
    script: 'unused',
    saveFile: async (extension) => { assert.equal(extension, 'zip'); choices++; return output; },
    workerFactory: () => ({
      ready: Promise.resolve(),
      abort() {},
      async request({ body }) {
        calls.push(body);
        if (body.action === 'previewDailyReports') return { reports: hasReports ? reports : [], skipped };
        assert.equal(body.action, 'exportDailyReports');
        assert.equal(path.dirname(path.dirname(body.output)), root);
        assert.notEqual(body.output, output);
        await fs.writeFile(body.output, 'staged report');
        if (shouldFail) throw Error('generation stopped');
        return { fileName: path.basename(body.output), reports, skipped };
      },
    }),
  });
  const query = { ...M.viewDefaults('week'), range: 'custom', start: '2026-11-21', end: '2026-11-22' };
  const input = { action: 'exportDailyReports', sourceId: source.id, revision: 1, query };
  await assert.rejects(host.request({ ...input, query: { ...query, start: '2026-10-21' } }), /最多导出 31/);
  assert.equal(calls.length, 0);
  assert.deepEqual(await host.request(input), { reports: [], skipped });
  assert.equal(choices, 0);
  hasReports = true;
  assert.deepEqual(await host.request(input), { fileName: '日报.zip', reports, skipped });
  assert.equal(choices, 1);
  assert.equal(await fs.readFile(output, 'utf8'), 'staged report');
  assert.deepEqual(await fs.readdir(root), ['日报.zip']);
  await fs.writeFile(output, 'earlier report');
  shouldFail = true;
  await assert.rejects(host.request(input), /generation stopped/);
  assert.equal(await fs.readFile(output, 'utf8'), 'earlier report');
  assert.deepEqual(await fs.readdir(root), ['日报.zip']);
});

