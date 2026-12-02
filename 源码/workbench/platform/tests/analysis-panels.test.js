'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs/promises'),
  os = require('node:os'),
  path = require('node:path');
const M = require('../domain/analysis-studio'),
  P = require('../domain/analysis-panels');
const { createAnalysisPanelsHost } = require('../desktop/analysis-panels-host');
test('panel geometry survives a new host and sharing with the rest of the scheme intact', async (t) => {
  const h = await harness(t);
  const loaded = await h.load();
  const s = P.active(loaded.state, 'bi');
  const before = structuredClone(s);
  const day = s.periods.day;
  const arranged = [
    { id: 'ranking', width: 2, height: 552 },
    { id: 'trend', width: 1, height: 296 },
  ];
  assert.throws(() => P.applyLayout(day, [arranged[0], arranged[0]]));
  assert.throws(() => P.applyLayout(day, [arranged[0], { ...arranged[1], height: 901 }]));
  assert.deepEqual(s, before);
  P.applyLayout(day, arranged);
  await h.save(loaded);
  const reopened = P.active((await h.create().request({ action: 'panelsLoad' })).state, 'bi');
  const shared = P.readShare(P.share(reopened), h.c.sources[0]);
  assert.deepEqual(reopened, shared);
  assert.deepEqual(shared.periods.day.panels.map(({ id, width, height }) => ({ id, width, height })), arranged);
  assert.deepEqual(shared.periods.week, before.periods.week);
  assert.deepEqual(shared.periods.day.panels[0].query, before.periods.day.panels[1].query);
});
test('BI trend interpretation uses the actual points and percentage points, respects gaps and partial dates', () => {
  const q = { metric: 'rate' };
  const a = { label: '11-10', quantity: 2, production: 100, rate: .02, coverage: 1, days: 1 };
  const b = { label: '11-12', quantity: 3, production: 100, rate: .03, coverage: 1, days: 1 };
  const data = { trend: [], panelTrend: [a, { label: '11-11', rate: null, coverage: 0 }, b] };
  let insight = P.chartInsight('trend', data, q);
  assert.match(insight.summary, /11-12.*3.00%/);
  assert.match(insight.detail, /3 件 ÷ 匹配产量 100.*较 11-10 增加 1 个百分点.*1 个时段缺少可用值/);
  b.partial = true;
  assert.doesNotMatch(P.chartInsight('trend', data, q).detail, /较 11-10/);
  delete b.partial;
  b.days = 3;
  insight = P.chartInsight('trend', data, { metric: 'quantity' });
  assert.match(insight.detail, /覆盖天数/);
  assert.equal(P.chartInsight('trend', { trend: [{ rate: null, rateReason: '缺少对应工序产量；其他' }] }, q).detail, '缺少对应工序产量');
});
test('BI category interpretation excludes the rollup, uses full filtered quantity, and limits top-N rate claims', () => {
  const data = { quantity: 100, metricLabel: '不良件数', points: [
    { label: '装管', key: 'tube', quantity: 14, rate: .08 },
    { label: '剪线', key: 'cut', quantity: 6, rate: null },
    { label: '其他（12类）', other: true, quantity: 80, rate: .15 },
  ], breakdown: { processField: 'bound-process', groups: [{ key: 'tube', issues: [{ key: '装管反', quantity: 9 }] }] } };
  const q = { dimension: 'bound-process', metric: 'quantity' };
  const quantity = P.chartInsight('chart', data, q, '责任工序');
  assert.match(quantity.summary, /图中责任工序最高.*装管 14 件/);
  assert.match(quantity.detail, /筛选不良总量 14.00%.*装管反（9 件）/);
  const rate = P.chartInsight('chart', data, { ...q, metric: 'rate' }, '责任工序');
  assert.match(rate.summary, /图中责任工序最高.*装管 8.00%/);
  assert.match(rate.detail, /有匹配产量/);
  data.points[1].quantity = 14;
  const tied = P.chartInsight('chart', data, q, '责任工序');
  assert.match(tied.summary, /并列最高.*装管、剪线 各 14 件/);
  assert.match(tied.detail, /各占.*14.00%/);
  assert.doesNotMatch(tied.detail, /装管反/);
  data.points.unshift({ label: '(空白)', key: '', quantity: 39, rate: .2 });
  const unassigned = P.chartInsight('chart', data, q, '责任员工');
  assert.match(unassigned.summary, /图中已填写的责任员工中并列最高.*装管、剪线 各 14 件/);
  assert.match(unassigned.detail, /另有 39 件未填写责任员工/);
  const noNames = P.chartInsight('chart', { ...data, points: data.points.slice(0, 1) }, q, '责任员工');
  assert.match(noNames.summary, /39 件未填写责任员工/);
  assert.doesNotMatch(noNames.summary, /最高/);
});
function config() {
  const c = M.defaults(),
    s = M.freshSource('defects', 'bi');
  s.folder = 'C:\\private-downloads';
  s.columns = [{ id: 'h_0000000000000001', label: 'Employee Name', type: 'text' }];
  c.sources = [s];
  c.activeSource = s.id;
  return c;
}
async function harness(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'panel-config-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const c = config();
  let current = {
    mode: 'file',
    file: path.join(folder, 'one.eap'),
    sessionId: 'one',
    unlocked: true,
  };
  let selected = null,
    output = path.join(folder, 'shared.json');
  const create = (io = fs) =>
    createAnalysisPanelsHost({
      context: () => ({ ...current }),
      check: (captured) => {
        assert.equal(captured.sessionId, current.sessionId, 'session changed');
      },
      root: (ctx) => ctx.file + '.analysis-data',
      readConfig: async () => c,
      saveFile: async () => output,
      pickScheme: async () => selected,
      io,
    });
  const host = create();
  return {
    folder,
    c,
    host,
    create,
    setContext: (v) => (current = v),
    setSelected: (v) => (selected = v),
    setOutput: (v) => (output = v),
    output: () => output,
    load: () => host.request({ action: 'panelsLoad' }),
    save: (r) =>
      host.request({ action: 'panelsSave', panelState: r.state, signature: r.signature }),
  };
}
test('existing source/day/week queries migrate once; panels and file do not copy records or source paths', () => {
  const c = config();
  c.views.bi = {
    day: {
      ...M.viewDefaults('day'),
      filters: [{ field: 'process', op: 'in', values: ['装管'], caseSensitive: false }],
    },
  };
  const state = P.defaults(c),
    s = P.active(state, 'bi');
  assert.equal(s.periods.day.query.filters[0].values[0], '装管');
  s.periods.day.panels[0].title = '日';
  assert.equal(s.periods.week.panels[0].title, '变化趋势');
  assert.ok(!JSON.stringify(P.share(s)).includes('private-downloads'));
  assert.equal(c.views.bi.day.filters.length, 1);
});
test('portable custom columns rebind by exact unique header, missing or ambiguous targets are rejected', () => {
  const c = config(),
    source = c.sources[0],
    q = { ...M.viewDefaults('day'), dimension: source.columns[0].id };
  const portable = P.portableQuery(q, source);
  assert.deepEqual(portable.dimension, { column: 'Employee Name' });
  const other = { ...source, columns: [{ ...source.columns[0], id: 'h_0000000000000002' }] };
  assert.equal(P.bindQuery(portable, other).dimension, other.columns[0].id);
  assert.throws(() => P.bindQuery(portable, { ...other, columns: [] }));
  assert.throws(() =>
    P.bindQuery(portable, { ...other, columns: [...other.columns, ...other.columns] }),
  );
});
test('panel scopes follow all, follow filters with local dimension, or use an independent date range', () => {
  const c = config(),
    s = c.sources[0],
    base = {
      ...M.viewDefaults('day'),
      range: 'latest',
    ignorePendingDecisions: false,
      filters: [{ field: 'process', op: 'equals', values: ['装管'], caseSensitive: false }],
    };
  const p = P.seedPanel('chart', 'p', M.viewDefaults('day'), s);
  p.query.dimension = 'shift';
  p.query.filters = [{ field: 'defect', op: 'equals', values: ['装管反'], caseSensitive: false }];
  assert.deepEqual(P.effective(p, base, s), base);
  p.scope = 'filters';
  assert.equal(P.effective(p, base, s).dimension, 'shift');
  assert.equal(P.effective(p, base, s).filters.length, 2);
  assert.equal(P.effective(p, base, s).ignorePendingDecisions, false);
  p.scope = 'independent';
  assert.equal(P.effective(p, base, s).range, 'calendarDay');
  assert.deepEqual(P.effective(p, base, s).filters, [...base.filters, ...p.query.filters]);
  assert.equal(P.effective(p, base, s).ignorePendingDecisions, false);
});
test('linked periods inherit only the source filters and preserve their own dates and filters', () => {
  const c = config(), source = c.sources[0], scheme = P.active(P.defaults(c), 'bi');
  const { day, week, month } = scheme.periods;
  const process = { field: 'process', op: 'in', values: ['装管', '剪线'], caseSensitive: false };
  const employee = {
    field: { column: 'Employee Name' }, op: 'equals', values: ['合成人员'], caseSensitive: false,
  };
  const reason = { field: 'defect', op: 'notIn', values: ['装管反'], caseSensitive: false };
  // The source chart's field is not needed for inherited filter binding.
  day.query.dimension = { column: 'Source Chart Only' };
  day.query.range = 'latest';
  day.query.filters = [process, employee];
  week.filterSource = month.filterSource = 'day';
  week.query.filters = [reason, { ...process, values: [...process.values].reverse() }];
  week.query.chartType = 'column';

  P.scheme(scheme);
  const query = P.periodQuery(scheme, 'week', source);
  assert.equal(query.range, 'calendarWeek');
  assert.equal(query.chartType, 'column');
  assert.deepEqual(query.filters, [
    ...week.query.filters, { ...employee, field: source.columns[0].id },
  ]);
  assert.deepEqual(P.inheritedFilters(scheme, 'month', source), [
    process, { ...employee, field: source.columns[0].id },
  ]);
  day.query.filters = [{ ...process, values: ['并带'] }];
  assert.equal(P.periodQuery(scheme, 'week', source).filters.at(-1).values[0], '并带');
  assert.equal(P.periodQuery(scheme, 'month', source).filters.length, 1);
  assert.equal(week.query.filters.length, 2);
  delete week.filterSource;
  assert.deepEqual(P.periodQuery(scheme, 'week', source).filters, week.query.filters);
});
test('linked schemes reject unsupported, chained and circular references and too many merged filters', () => {
  const c = config(), scheme = P.active(P.defaults(c), 'bi');
  const { day, week, month } = scheme.periods;
  for (const invalid of ['week', 'share', '', null]) {
    week.filterSource = invalid;
    assert.throws(() => P.scheme(scheme), /引用/);
  }
  week.filterSource = 'day';
  day.filterSource = 'week';
  assert.throws(() => P.scheme(scheme), /引用/);
  day.filterSource = 'month';
  assert.throws(() => P.scheme(scheme), /独立周期/);
  delete day.filterSource;
  month.filterSource = 'day';
  assert.equal(P.scheme(scheme).periods.month.filterSource, 'day');
  day.query.filters = Array.from({ length: 20 }, (_, i) => ({
    field: 'defect', op: 'equals', values: ['原因' + i], caseSensitive: false,
  }));
  week.query.filters = [{ ...day.query.filters[0] }];
  P.scheme(scheme);
  week.query.filters[0].caseSensitive = true;
  assert.throws(() => P.scheme(scheme), /20 条筛选/);
});
test('bad kinds, malicious fields, impossible rate pie and duplicate IDs never validate', () => {
  const c = config(),
    state = P.defaults(c),
    v = state.sources.bi.schemes[0].periods.day;
  v.panels[1].query.metric = 'rate';
  v.panels[1].query.chartType = 'pie';
  assert.throws(() => P.validate(state));
  v.panels[1].query.metric = 'quantity';
  v.panels[1].id = v.panels[0].id;
  assert.throws(() => P.validate(state));
  assert.throws(() =>
    P.readShare(
      { format: P.SHARE, version: 1, scheme: { id: 'x', name: 'x', password: 'x' } },
      c.sources[0],
    ),
  );
});
test('disk configuration survives a new host and external replacement with unchanged revision is detected', async (t) => {
  const h = await harness(t),
    r = await h.load();
  r.state.sources.bi.schemes[0].name = '装管';
  const saved = await h.save(r);
  const reopened = await h.create().request({ action: 'panelsLoad' });
  assert.equal(reopened.state.sources.bi.schemes[0].name, '装管');
  const external = structuredClone(saved.state);
  external.sources.bi.schemes[0].name = '剪线';
  await fs.writeFile(saved.file, JSON.stringify(external));
  const changed = await h.load();
  assert.notEqual(changed.signature, saved.signature);
  assert.equal(changed.state.revision, saved.state.revision);
  await assert.rejects(h.save(saved), /外部修改/);
  assert.equal((await h.load()).state.sources.bi.schemes[0].name, '剪线');
});
test('the first linked save forks settings and rollback keeps the previous settings byte-identical', async (t) => {
  const h = await harness(t), initial = await h.load();
  const prior = await fs.readFile(initial.file);
  const scheme = P.active(initial.state, 'bi');
  scheme.periods.week.filterSource = 'day';
  scheme.periods.day.query.filters = [
    { field: 'process', op: 'equals', values: ['装管'], caseSensitive: false },
  ];
  const saved = await h.save(initial);
  assert.equal(path.basename(initial.file), 'analysis-panels.settings.json');
  assert.equal(path.basename(saved.file), 'analysis-panels.v2.settings.json');
  assert.deepEqual(await fs.readFile(initial.file), prior);
  const reopened = await h.create().request({ action: 'panelsLoad' });
  assert.equal(reopened.file, saved.file);
  assert.deepEqual(P.periodQuery(P.active(reopened.state, 'bi'), 'week', h.c.sources[0]).filters,
    scheme.periods.day.query.filters);

  h.setOutput(initial.file);
  await assert.rejects(h.host.request({
    action: 'panelsExport', sourceId: 'bi', schemeId: 'default', panelState: reopened.state,
  }), /不能覆盖/);
  delete P.active(reopened.state, 'bi').periods.week.filterSource;
  const unlinked = await h.save(reopened);
  assert.equal(unlinked.file, saved.file);
  assert.deepEqual(await fs.readFile(initial.file), prior);
  assert.equal((await h.create().request({ action: 'panelsLoad' })).file, saved.file);
});
test('a failed first linked save leaves the legacy config writable and permits retry', async (t) => {
  const h = await harness(t), initial = await h.load();
  const prior = await fs.readFile(initial.file);
  const broken = Object.create(fs);
  broken.rename = async () => {
    throw Object.assign(Error('synthetic no space'), { code: 'ENOSPC' });
  };
  P.active(initial.state, 'bi').periods.week.filterSource = 'day';
  await assert.rejects(h.create(broken).request({
    action: 'panelsSave', signature: initial.signature, panelState: initial.state,
  }), /no space/);
  assert.deepEqual(await fs.readFile(initial.file), prior);
  assert.equal((await h.load()).file, initial.file);
  assert.equal(path.basename((await h.save(initial)).file), 'analysis-panels.v2.settings.json');
});
test('partial or corrupt external JSON preserves last working state and cannot be overwritten by autosave', async (t) => {
  const h = await harness(t),
    r = await h.load();
  r.state.sources.bi.schemes[0].name = '有效方案';
  const saved = await h.save(r);
  await fs.writeFile(saved.file, '{"partial":');
  const held = await h.load();
  assert.equal(held.writable, false);
  assert.equal(held.state.sources.bi.schemes[0].name, '有效方案');
  await assert.rejects(h.save(held));
  assert.equal(await fs.readFile(saved.file, 'utf8'), '{"partial":');
  await fs.writeFile(saved.file, JSON.stringify(saved.state));
  assert.equal((await h.load()).writable, true);
});
test('missing config uses recovery snapshot after restart instead of resetting unrelated business data', async (t) => {
  const h = await harness(t),
    r = await h.load();
  r.state.sources.bi.schemes[0].name = '下一次';
  const saved = await h.save(r);
  await fs.unlink(saved.file);
  const recovery = await h.create().request({ action: 'panelsLoad' });
  assert.equal(recovery.writable, false);
  assert.match(recovery.warning, /缺失/);
  assert.ok(await fs.stat(saved.file + '.last-good'));
});
test('two workspaces isolate all schemes while file operations queued before a switch never apply to the new one', async (t) => {
  const h = await harness(t),
    a = await h.load();
  a.state.sources.bi.schemes[0].name = '工作区A';
  await h.save(a);
  h.setContext({
    mode: 'file',
    file: path.join(h.folder, 'two.eap'),
    sessionId: 'two',
    unlocked: true,
  });
  const b = await h.load();
  assert.equal(b.state.sources.bi.schemes[0].name, '默认分析');
  const pending = h.host.request({
    action: 'panelsSave',
    panelState: b.state,
    signature: b.signature,
  });
  h.setContext({
    mode: 'file',
    file: path.join(h.folder, 'one.eap'),
    sessionId: 'one-again',
    unlocked: true,
  });
  await assert.rejects(pending, /session changed/);
  assert.equal((await h.load()).state.sources.bi.schemes[0].name, '工作区A');
});
test('sharing and importing transfer definition, preserve original scheme, and never restore source directories', async (t) => {
  const h = await harness(t),
    r = await h.load();
  r.state.sources.bi.schemes[0].name = '可分享';
  const saved = await h.save(r);
  await h.host.request({
    action: 'panelsExport',
    sourceId: 'bi',
    schemeId: 'default',
    panelState: saved.state,
  });
  const bytes = await fs.readFile(h.output(), 'utf8');
  assert.ok(!bytes.includes('private-downloads'));
  assert.ok(!bytes.includes('one.eap'));
  h.setSelected(h.output());
  const imported = await h.host.request({
    action: 'panelsImport',
    sourceId: 'bi',
    signature: saved.signature,
  });
  assert.equal(imported.state.sources.bi.schemes.length, 2);
  assert.equal(imported.state.sources.bi.schemes[0].id, 'default');
  assert.notEqual(imported.state.sources.bi.active, 'default');
});
test('sharing and importing a linked scheme restores references in a different workspace', async (t) => {
  const h = await harness(t), original = await h.load();
  const scheme = P.active(original.state, 'bi');
  scheme.periods.month.filterSource = 'week';
  scheme.periods.week.query.filters = [{
    field: { column: 'Employee Name' }, op: 'contains', values: ['合成'], caseSensitive: false,
  }];
  await h.host.request({
    action: 'panelsExport', sourceId: 'bi', schemeId: 'default', panelState: original.state,
  });
  h.setContext({
    mode: 'file', file: path.join(h.folder, 'two.eap'), sessionId: 'two', unlocked: true,
  });
  const destination = await h.load();
  h.setSelected(h.output());
  const imported = await h.host.request({
    action: 'panelsImport', sourceId: 'bi', signature: destination.signature,
  });
  const restored = P.active(imported.state, 'bi');
  assert.equal(restored.periods.month.filterSource, 'week');
  assert.equal(P.periodQuery(restored, 'month', h.c.sources[0]).filters[0].field,
    h.c.sources[0].columns[0].id);
  assert.equal(path.basename(imported.file), 'analysis-panels.v2.settings.json');
  assert.deepEqual(await fs.readFile(destination.file), await fs.readFile(original.file));
});
test('write failure never reports saved and the original file remains readable', async (t) => {
  const h = await harness(t),
    r = await h.load();
  const broken = Object.create(fs);
  broken.rename = async () => {
    const e = Error('synthetic no space');
    e.code = 'ENOSPC';
    throw e;
  };
  const bad = h.create(broken);
  await bad.request({ action: 'panelsLoad' });
  r.state.sources.bi.schemes[0].name = '不能落盘';
  await assert.rejects(
    bad.request({ action: 'panelsSave', panelState: r.state, signature: r.signature }),
    /no space/,
  );
  assert.equal((await h.load()).state.sources.bi.schemes[0].name, '默认分析');
});
test('demo is explicitly non-persistent and does not create a settings file', async (t) => {
  const h = await harness(t);
  h.setContext({ mode: 'demo', file: null, sessionId: 'demo', unlocked: true });
  const r = await h.load();
  assert.equal(r.persisted, false);
  assert.equal(r.file, null);
  await h.save(r);
  assert.deepEqual(await fs.readdir(h.folder), []);
});
test('share export cannot overwrite the active settings file, including Windows case variants', async (t) => {
  const h = await harness(t),
    r = await h.load();
  h.setOutput(process.platform === 'win32' ? r.file.toUpperCase() : r.file);
  await assert.rejects(
    h.host.request({
      action: 'panelsExport',
      sourceId: 'bi',
      schemeId: 'default',
      panelState: r.state,
    }),
    /不能覆盖/,
  );
  assert.equal((await h.load()).signature, r.signature);
});
test('an incompatible imported field leaves the active scheme byte-identical', async (t) => {
  const h = await harness(t),
    r = await h.load(),
    value = P.share(P.active(r.state, 'bi'));
  value.scheme.periods.day.query.dimension = { column: 'Missing Column' };
  const file = path.join(h.folder, 'incompatible.json');
  await fs.writeFile(file, JSON.stringify(value));
  h.setSelected(file);
  await assert.rejects(
    h.host.request({ action: 'panelsImport', sourceId: 'bi', signature: r.signature }),
    /Missing Column/,
  );
  assert.equal((await h.load()).signature, r.signature);
});
test('an oversized configuration is rejected before any file replacement', async (t) => {
  const h = await harness(t),
    r = await h.load();
  r.state.sources.bi.schemes[0].periods.day.query.filters = Array.from({ length: 20 }, () => ({
    field: 'defect',
    op: 'in',
    values: Array(500).fill('x'.repeat(512)),
    caseSensitive: false,
  }));
  await assert.rejects(h.save(r), /4MB/);
  assert.equal((await h.load()).signature, r.signature);
});
