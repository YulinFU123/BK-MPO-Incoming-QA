'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const model = require('../domain/home-workspaces'),
  { buildHomeReport, bucket } = require('../domain/home-report');
const { homeDemo } = require('../fixtures/home-demo'),
  { adaptLegacyState } = require('../adapters/legacy/state-adapter'),
  { previewBiRows } = require('../adapters/bi/rows-adapter');
function snapshot() {
  const f = homeDemo('2026-10-29');
  return {
    legacyState: f.legacyState,
    observations: adaptLegacyState(f.legacyState, { mappings: f.legacyMappings }).observations,
    datasets: [f.dataset],
    facts: previewBiRows({
      rows: f.rows,
      dataset: f.dataset,
      mapping: f.mapping,
      source: { batchId: 'home-test' },
    }).facts,
  };
}
const query = () => ({
  start: '2026-09-30',
  end: '2026-10-29',
  datasetId: 'demoQuality',
  filters: {},
  grain: 'week',
});
test('homepage chart sizes use an independent JSON-safe module and preserve legacy selections', () => {
  const state = require('../domain/module-state');
  const { assertJSONData } = require('../ports/dto');
  const a = state.address({ scope: 'module', module: 'home-chart-layouts' });
  const cards = [{ id: 'owners', width: 2, height: 480 }, { id: 'trend', width: 1, height: undefined }];
  const saved = model.chartLayouts({ views: [{ id: 'overview', cards }] });
  assert.equal(saved.views[0].cards[1].height, null);
  assert.doesNotThrow(() => assertJSONData(saved));
  assert.deepEqual(state.validate(a, saved), saved);
  assert.deepEqual(model.visibleChartCards(['trend', 'owners', 'issues'], saved.views[0].cards)
    .map((card) => card.id), ['owners', 'trend', 'issues']);
  assert.deepEqual(model.visibleChartCards(['process', 'trend', 'issues']).map((card) => card.id),
    ['trend', 'issues', 'process']);
  assert.deepEqual(model.visibleChartCards(['trend'], saved.views[0].cards).map((card) => card.id), ['trend']);
  for (const bad of [[cards[0], cards[0]], [{ id: 'other', width: 2 }], [{ id: 'trend', width: 1, height: 50000 }]]) {
    assert.throws(() => state.validate(a, { views: [{ id: 'overview', cards: bad }] }));
  }
  const legacyView = model.defaults();
  assert.deepEqual(model.validate(legacyView), legacyView);
  assert.equal(Object.hasOwn(legacyView.views[0], 'cards'), false);
});
const get = (s, q = {}) => buildHomeReport(s, { ...query(), ...q }, { today: '2026-10-29' });
test('home counts, quantities and rates use distinct source records and facts', () => {
  const s = snapshot(),
    r = get(s);
  assert.equal(r.recordCount, 45);
  assert.equal(r.selectedIdCount, 45);
  const facts = s.facts.filter((f) => f.businessDate >= query().start);
  assert.equal(
    r.quality.totals.defectiveUnits,
    facts.reduce((a, f) => a + f.measures.defectiveUnits, 0),
  );
  assert.equal(
    r.quality.rate.value,
    r.quality.totals.defectiveUnits / r.quality.totals.inspectedUnits,
  );
  assert.notEqual(r.recordCount, r.quality.totals.defectiveUnits);
});
test('follow-up counts apply status and deadline before pagination', () => {
  const s = snapshot(),
    all = get(s),
    r = get(s, { followup: 'overdue', pageSize: 5 });
  const ids = new Set(
    s.legacyState.records
      .filter(
        (x) =>
          x.workflow.status !== '已关闭' &&
          x.workflow.dueDate < '2026-10-29' &&
          x.values.found_date >= query().start,
      )
      .map((x) => x.id),
  );
  assert.equal(all.overdue, ids.size);
  assert.equal(r.total, ids.size);
  assert.ok(r.rows.every((x) => ids.has(x.id)));
  assert.equal(r.quality.totals.inspectedUnits, null);
});
test('owner and reporter remain separate; unsupported quality filter is not discarded', () => {
  const s = snapshot(),
    r = get(s, { filters: { owner: '示例甲' } });
  assert.ok(r.rows.every((x) => x.owner === '示例甲'));
  assert.equal(r.quality.totals.defectiveUnits, null);
  assert.ok(!r.filterOptions.reporter.includes('示例甲'));
  assert.ok(r.filterOptions.reporter.includes('示例报检员A'));
});
test('SN search and exact identifiers never turn into unrestricted quality totals', () => {
  const s = snapshot(),
    one = get(s).rows[0],
    r = get(s, { search: one.sn });
  assert.equal(r.total, 1);
  assert.equal(r.rows[0].sn, one.sn);
  assert.equal(r.quality.totals.inspectedUnits, null);
  assert.equal(get(s, { filters: { serialNumber: one.sn } }).total, 1);
});
test('weekly and monthly groups retain all count data and shifted-period totals', () => {
  const s = snapshot();
  for (const grain of ['day', 'week', 'month']) {
    const r = get(s, { grain });
    assert.equal(
      r.trend.reduce((a, x) => a + x.recordCount, 0),
      r.recordCount,
    );
    assert.equal(
      r.trend.reduce((a, x) => a + x.previousCount, 0),
      r.previousCount,
    );
  }
  assert.equal(bucket('2026-10-29', 'week'), '2026-10-26');
});
function datedObservations(entries) {
  return { observations: entries.map(([observedOn, process], index) => ({
    id: 'test-' + (index + 1), observedOn, dimensions: { process },
  })) };
}
test('calendar overview anchors on latest source data while preserving exact scope for detail queries', () => {
  const s = datedObservations([
    ['2026-10-12', '装管'], ['2026-10-13', '装管'], ['2026-10-13', '剪线'],
  ]);
  const r = get(s, {
    start: '2026-11-01', end: '2026-11-26', grain: 'day', periodOverview: true,
    filters: { process: '装管' },
  });
  assert.deepEqual([r.scope.start, r.scope.end, r.total], ['2026-10-13', '2026-10-13', 1]);
  assert.equal(r.scope.periodOverview, undefined);
  assert.equal(r.periodTrend.length, 14);
  assert.equal(r.periodTrend.at(-2).rowCount, 1);
  assert.equal(r.periodComparison.previous.start, '2026-10-12');
  assert.equal(r.periodComparison.previous.rowCount, 1);
  assert.equal(r.periodComparison.delta, 0);
  assert.equal(get(s, r.scope).total, r.total);
  assert.equal(get(s, { start: '2026-11-01', end: '2026-11-26', grain: 'day' }).total, 0);
});
test('calendar overview compares an incomplete week with the same elapsed days', () => {
  const s = datedObservations([
    ['2026-11-09', '装管'], ['2026-11-10', '装管'], ['2026-11-11', '装管'],
    ['2026-11-16', '装管'], ['2026-11-17', '装管'], ['2026-11-17', '装管'],
  ]);
  const r = get(s, { grain: 'week', periodOverview: true });
  const c = r.periodComparison;
  assert.deepEqual([r.scope.start, r.scope.end], ['2026-11-16', '2026-11-17']);
  assert.deepEqual([c.previous.start, c.previous.end, c.previous.rowCount], ['2026-11-09', '2026-11-10', 2]);
  assert.deepEqual([c.current.rowCount, c.delta, c.changeRate, c.complete], [3, 1, 0.5, true]);
  assert.equal(r.periodTrend.at(-2).rowCount, 3);
});
test('completed calendar month compares full adjacent month across a leap February', () => {
  const s = datedObservations([
    ['2024-01-30', '装管'], ['2024-01-31', '装管'], ['2024-02-29', '装管'], ['2024-03-11', '装管'],
  ]);
  const r = get(s, { grain: 'month', periodOverview: true, periodAnchor: '2024-02-29' });
  const { current, previous } = r.periodComparison;
  assert.deepEqual([current.start, current.end, current.days, current.rowCount], ['2024-02-01', '2024-02-29', 29, 1]);
  assert.deepEqual([previous.start, previous.end, previous.days, previous.rowCount], ['2024-01-01', '2024-01-31', 31, 2]);
  assert.equal(r.trend[0].previousCount, 2);
  assert.equal(r.periodTrend.length, 6);
});
test('calendar trend keeps inspection quantities separate from abnormal record counts', () => {
  const s = snapshot();
  const q = { grain: 'month', periodOverview: true };
  const r = get(s, q);
  assert.equal(r.periodComparison.current.rowCount, r.recordCount);
  assert.equal(r.periodComparison.current.quantity, r.quality.totals.defectiveUnits);
  assert.equal(r.periodComparison.previous.quantity, r.previousQuality.totals.defectiveUnits);
  const filtered = get(s, { ...q, filters: { owner: '示例甲' } });
  assert.equal(filtered.periodComparison.current.quantity, null);
  assert.ok(filtered.periodComparison.current.rowCount > 0);
});
test('all detail headers sort in both directions and paginate without duplicates', () => {
  const s = snapshot();
  for (const field of [
    'sequence',
    'date',
    'sn',
    'process',
    'issue',
    'owner',
    'reporter',
    'shift',
    'status',
  ])
    for (const direction of ['asc', 'desc']) {
      const r = get(s, { sort: { field, direction }, pageSize: 50 });
      assert.equal(r.rows.length, 45);
      assert.equal(new Set(r.rows.map((x) => x.id)).size, 45);
      for (let i = 1; i < r.rows.length; i++) {
        const a = r.rows[i - 1][field],
          b = r.rows[i][field],
          cmp = typeof a === 'number' ? a - b : String(a).localeCompare(String(b), 'zh-CN');
        assert.ok(direction === 'asc' ? cmp <= 0 : cmp >= 0);
      }
    }
});
test('home report does not mutate source and revision changes with workflow updates', () => {
  const s = snapshot(),
    before = JSON.stringify(s),
    r = get(s);
  assert.equal(JSON.stringify(s), before);
  s.legacyState.records.at(-1).workflow.owner = '另一个示例';
  assert.notEqual(get(s).observationRevision, r.observationRevision);
});
test('analysis workspace state rejects broken active tab, invalid date and unsafe filters', () => {
  const d = model.defaults();
  assert.deepEqual(model.validate(d), d);
  for (const edit of [
    (v) => (v.activeId = 'gone'),
    (v) => (v.views[0].open = false),
    (v) => {
      v.views[0].range = 'custom';
      v.views[0].start = '2026-02-30';
      v.views[0].end = '2026-03-02';
    },
    (v) => (v.views[0].filters.unknown = 'x'),
  ]) {
    const x = structuredClone(d);
    edit(x);
    assert.throws(() => model.validate(x));
  }
});
