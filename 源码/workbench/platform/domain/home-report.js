'use strict';
const { dateRange, shiftISODate, strictISODate } = require('./validation');
const { summarizeQualityFacts } = require('./metrics');
const { PlatformError } = require('./errors');
const { createHash } = require('node:crypto');
const { filterKeys } = require('./home-workspaces');
const own = (o, k) => Object.hasOwn(o || {}, k);
function bucket(date, grain) {
  if (grain === 'month') return date.slice(0, 7) + '-01';
  if (grain === 'week') {
    const day = new Date(date + 'T00:00:00Z').getUTCDay();
    return shiftISODate(date, -((day + 6) % 7));
  }
  return date;
}
function calendarPeriod(start, grain) {
  if (grain === 'month') {
    const last = new Date(start + 'T00:00:00Z');
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    return { start, end: last.toISOString().slice(0, 10) };
  }
  return { start, end: grain === 'week' ? shiftISODate(start, 6) : start };
}
function overviewPeriods(anchor, grain, latest) {
  const size = { day: 14, week: 8, month: 6 }[grain];
  const start = bucket(anchor, grain);
  const periods = [{ start, end: latest >= start && latest < anchor ? latest : anchor }];
  while (periods.length < size) {
    const prior = bucket(shiftISODate(periods[0].start, -1), grain);
    periods.unshift(calendarPeriod(prior, grain));
  }
  return periods;
}
function overviewPrevious(periods, grain) {
  const current = periods.at(-1),
    previous = periods.at(-2);
  if (current.end === calendarPeriod(current.start, grain).end) return previous;
  const end = shiftISODate(previous.start, dateRange(current.start, current.end).days - 1);
  return { start: previous.start, end: end < previous.end ? end : previous.end };
}
function buildHomeReport(snapshot, input, { today } = {}) {
  const {
    start: requestedStart,
    end: requestedEnd,
    datasetId = '',
    filters = {},
    grain = 'week',
    search = '',
    followup = '',
    page = 1,
    pageSize = 10,
    sort = { field: 'date', direction: 'desc' },
    periodOverview = false,
    periodAnchor,
  } = input;
  const requestedRange = dateRange(requestedStart, requestedEnd);
  strictISODate(today);
  if (
    !filters ||
    typeof filters !== 'object' ||
    Array.isArray(filters) ||
    Object.keys(filters).some((k) => !filterKeys.includes(k)) ||
    Object.values(filters).some((v) => typeof v !== 'string' || v.length > 512) ||
    !['', 'notClosed', 'overdue'].includes(followup) ||
    !['day', 'week', 'month'].includes(grain) ||
    typeof periodOverview !== 'boolean' ||
    typeof search !== 'string' ||
    search.length > 128 ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    ![5, 10, 20, 50].includes(pageSize) ||
    ![
      'sequence',
      'date',
      'sn',
      'process',
      'issue',
      'owner',
      'reporter',
      'shift',
      'status',
    ].includes(sort.field) ||
    !['asc', 'desc'].includes(sort.direction)
  )
    throw new PlatformError('INVALID_QUERY', '首页筛选或排序条件无效。');
  if (periodAnchor !== undefined) strictISODate(periodAnchor, 'periodAnchor');
  const dataset = (snapshot.datasets || []).find((d) => d.id === datasetId);
  const legacy = snapshot.legacyState,
    raw = new Map((legacy?.records || []).map((r, i) => [r.id, { r, i }]));
  const templates = legacy?.templates || [];
  const rows = (snapshot.observations || []).map((o, index) => {
    const entry = raw.get(o.id),
      r = entry?.r,
      t = templates.find((t) => t.id === o.templateId);
    const field = (id, labels) => {
      const col = t?.columns?.find((c) => c.id === id || labels.includes(c.label));
      return col ? String(r?.values?.[col.id] ?? '') : '';
    };
    return {
      id: o.id,
      sequence: (entry?.i ?? index) + 1,
      date: o.observedOn,
      sn: o.serialNumber || '',
      issue: o.issue || '',
      templateId: o.templateId,
      process: o.dimensions?.process || '',
      relatedCode: o.relatedCode || '',
      owner: entry ? String(r.workflow?.owner || '') : '',
      reporter: field('reporter', ['报检人']),
      shift: field('shift', ['报检班别', 'Shift']),
      status: entry ? r.workflow?.status || '待处理' : '未提供跟进信息',
      dueDate: entry ? r.workflow?.dueDate || '' : '',
      workflowAvailable: !!entry,
    };
  });
  let periods, comparisonScope, range = requestedRange;
  if (periodOverview) {
    let latest = '';
    for (const row of rows) if (row.date > latest) latest = row.date;
    for (const fact of snapshot.facts || [])
      if (dataset && fact.datasetId === datasetId && fact.businessDate > latest)
        latest = fact.businessDate;
    periods = overviewPeriods(periodAnchor || latest || requestedEnd, grain, latest);
    range = dateRange(periods.at(-1).start, periods.at(-1).end);
    comparisonScope = overviewPrevious(periods, grain);
  }
  const { start, end } = range;
  const passes = (r) =>
    Object.entries(filters).every(
      ([key, value]) => r[key === 'serialNumber' ? 'sn' : key] === value,
    ) &&
    (!followup ||
      (followup === 'notClosed'
        ? r.workflowAvailable && r.status !== '已关闭'
        : r.workflowAvailable && r.status !== '已关闭' && r.dueDate && r.dueDate < today)) &&
    (!search ||
      Object.values(r).some(
        (v) =>
          typeof v === 'string' &&
          v.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
      ));
  const candidates = periods ? rows.filter(passes) : rows;
  const selected = candidates.filter((r) => r.date >= start && r.date <= end && (periods || passes(r)));
  const prevStart = comparisonScope?.start || shiftISODate(start, -range.days),
    prevEnd = comparisonScope?.end || shiftISODate(start, -1);
  const previous = candidates.filter((r) => r.date >= prevStart && r.date <= prevEnd && (periods || passes(r)));
  const rank = (items, key) => {
    const m = new Map();
    for (const r of items) m.set(r[key] || '', (m.get(r[key] || '') || 0) + 1);
    return [...m]
      .map(([value, count]) => ({ value, count, share: items.length ? count / items.length : 0 }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'zh-CN'));
  };
  const options = {};
  for (const key of filterKeys)
    options[key] = [
      ...new Set(
        rows
          .map((r) => r[key === 'serialNumber' ? 'sn' : key])
          .filter((v) => typeof v === 'string' && v !== ''),
      ),
    ].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const qualityFilters = {
    ...filters,
    ...(search.trim() ? { _search: search } : {}),
    ...(followup ? { _followup: followup } : {}),
  }; // Unsupported dimensions suppress quantities; never silently drop them.
  const quality = dataset
    ? summarizeQualityFacts(snapshot.facts, { start, end, datasetId, filters: qualityFilters })
    : null;
  const previousQuality = dataset
    ? summarizeQualityFacts(snapshot.facts, {
        start: prevStart,
        end: prevEnd,
        datasetId,
        filters: qualityFilters,
      })
    : null;
  const periodResult = {};
  if (periods) {
    const lookups = new Map(periods.map((span) => [span.start, { span, rows: 0, facts: [] }]));
    for (const row of candidates) {
      const item = lookups.get(bucket(row.date, grain));
      if (item && row.date <= item.span.end) item.rows++;
    }
    for (const fact of snapshot.facts || []) {
      if (!dataset || fact.datasetId !== datasetId) continue;
      const item = lookups.get(bucket(fact.businessDate, grain));
      if (item && fact.businessDate <= item.span.end) item.facts.push(fact);
    }
    const measure = (span, count, summary) => {
      const days = dateRange(span.start, span.end).days;
      return { ...span, key: span.start, days, covered: days,
        quantity: summary?.totals.defectiveUnits ?? null, rowCount: count };
    };
    const periodTrend = [...lookups.values()].map(({ span, rows, facts }) =>
      measure(span, rows, !dataset ? null : summarizeQualityFacts(facts, {
        ...span, datasetId, filters: qualityFilters,
      })),
    );
    const delta = selected.length - previous.length;
    periodResult.periodTrend = periodTrend;
    periodResult.periodComparison = {
      grain,
      current: periodTrend.at(-1),
      previous: measure(comparisonScope, previous.length, previousQuality),
      complete: true,
      delta,
      changeRate: previous.length ? delta / previous.length : null,
    };
  }
  const bins = new Map();
  for (const date of range.dates) {
    const key = bucket(date, grain);
    if (!bins.has(key))
      bins.set(key, { key, start: date, end: date, count: 0, previousCount: 0, facts: [] });
    bins.get(key).end = date;
  }
  for (const r of selected) bins.get(bucket(r.date, grain)).count++;
  for (const r of previous) {
    const aligned = periods ? start : shiftISODate(r.date, range.days),
      b = bins.get(bucket(aligned, grain));
    if (b) b.previousCount++;
  }
  for (const fact of snapshot.facts || [])
    if (
      dataset &&
      fact.datasetId === datasetId &&
      fact.businessDate >= start &&
      fact.businessDate <= end
    )
      bins.get(bucket(fact.businessDate, grain))?.facts.push(fact);
  const trend = [...bins.values()].map((b) => {
    const q = dataset
      ? summarizeQualityFacts(b.facts, {
          start: b.start,
          end: b.end,
          datasetId,
          filters: qualityFilters,
        })
      : null;
    return {
      key: b.key,
      start: b.start,
      end: b.end,
      recordCount: b.count,
      previousCount: b.previousCount,
      defectiveUnits: q?.totals.defectiveUnits ?? null,
      inspectedUnits: q?.totals.inspectedUnits ?? null,
    };
  });
  const followupAvailable = !!legacy && selected.every((r) => r.workflowAvailable),
    pending = followupAvailable ? selected.filter((r) => r.status !== '已关闭').length : null,
    overdue = followupAvailable
      ? selected.filter(
          (r) => r.status !== '已关闭' && /^\d{4}-\d\d-\d\d$/.test(r.dueDate) && r.dueDate < today,
        ).length
      : null;
  const currentCount = selected.length,
    delta = currentCount - previous.length;
  const sorted = selected.slice().sort((a, b) => {
    const av = a[sort.field],
      bv = b[sort.field];
    return (
      (sort.direction === 'asc' ? 1 : -1) *
        (typeof av === 'number' ? av - bv : String(av).localeCompare(String(bv), 'zh-CN')) ||
      a.id.localeCompare(b.id)
    );
  });
  const actualPage = Math.min(page, Math.max(1, Math.ceil(sorted.length / pageSize)));
  return {
    scope: { start, end, filters: structuredClone(filters), datasetId, grain, search },
    observationRevision: createHash('sha256').update(JSON.stringify(selected)).digest('hex'),
    recordCount: currentCount,
    previousCount: previous.length,
    recordDelta: delta,
    recordChange: previous.length ? delta / previous.length : null,
    quality,
    previousQuality,
    pending,
    overdue,
    workflowAvailable: followupAvailable,
    issues: rank(selected, 'issue'),
    processes: rank(selected, 'process'),
    owners: rank(selected, 'owner'),
    shifts: rank(selected, 'shift'),
    trend,
    filterOptions: options,
    templates: templates.map((t) => ({ id: t.id, name: t.name })),
    rows: sorted.slice((actualPage - 1) * pageSize, actualPage * pageSize),
    page: actualPage,
    pageSize,
    total: sorted.length,
    selectedIdCount: new Set(selected.map((r) => r.id)).size,
    omittedObservations: snapshot.legacyQuality?.stats?.rejected || 0,
    dateBasis: { observations: '发现日期', quality: '检验业务日' },
    ...periodResult,
    note: '关联条数不是人员责任判定；件数来自选定检验数据集，不从异常记录条数推算。',
  };
}
module.exports = { buildHomeReport, bucket };
