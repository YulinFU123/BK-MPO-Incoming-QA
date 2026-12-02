'use strict';
(function (root, factory) {
  const value = factory(
    typeof module === 'object' && module.exports
      ? require('./analysis-studio')
      : root.AnalysisStudio,
  );
  if (typeof module === 'object' && module.exports) module.exports = value;
  else root.AnalysisPanels = value;
})(typeof window === 'object' ? window : null, (M) => {
  const FORMAT = 'bkmpo.analysis-panels.settings';
  const SHARE = 'bkmpo.analysis-panels.scheme';
  const periods = M.periods;
  const kinds = ['trend', 'chart', 'table', 'metric'];
  const scopes = ['page', 'filters', 'independent'];
  const text = (v, max = 120) =>
    typeof v === 'string' && v.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v);
  const object = (v) =>
    v && typeof v === 'object' && Object.prototype.toString.call(v) === '[object Object]';
  const keys = (v, names) => object(v) && Object.keys(v).every((k) => names.includes(k));
  const id = (v) =>
    typeof v === 'string' &&
    /^[a-zA-Z0-9-]{1,64}$/.test(v) &&
    !['constructor', 'prototype', '__proto__'].includes(v);
  const fail = (message) => {
    throw Error(message || '分析板块配置无效；原配置未改变。');
  };
  const clone = (v) => structuredClone(v);
  const roles = [...new Set([...M.roles, ...M.dimensions, ...M.stationFieldIds])];
  function validateRef(v) {
    if (typeof v === 'string' && roles.includes(v)) return v;
    if (keys(v, ['column']) && text(v.column, 256) && v.column.trim()) return v;
    return fail('方案字段应为业务角色或原始表头名称，不能包含本机列ID。');
  }
  function portableQuery(q, source) {
    q = M.query(q);
    const ref = (field) => {
      if (roles.includes(field)) return field;
      const c = source.columns.find((c) => c.id === field);
      if (!c) return fail('当前字段已不存在，未保存方案。');
      if (source.columns.filter((x) => x.label === c.label).length !== 1)
        return fail('表头“' + c.label + '”重复，需先明确字段名称再分享或保存。');
      return { column: c.label };
    };
    return {
      ...q,
      dimension: ref(q.dimension),
      sort: { ...q.sort, field: ref(q.sort.field) },
      filters: q.filters.map((f) => ({ ...f, field: ref(f.field) })),
    };
  }
  function validateQuery(q) {
    if (!object(q) || !Array.isArray(q.filters) || !object(q.sort)) return fail();
    const ref = (v) => (validateRef(v), typeof v === 'string' ? v : 'h_0000000000000000');
    M.query({
      ...q,
      dimension: ref(q.dimension),
      sort: { ...q.sort, field: ref(q.sort.field) },
      filters: q.filters.map((f) => ({ ...f, field: ref(f.field) })),
    });
    return clone(q);
  }
  function bindField(ref, source) {
    if (typeof ref === 'string') return ref;
    const matches = source.columns.filter((c) => c.label === ref.column);
    if (matches.length !== 1)
      return fail('方案需要唯一表头“' + ref.column + '”，当前来源未提供或存在重名。');
    return matches[0].id;
  }
  function bindQuery(q, source) {
    validateQuery(q);
    const field = (ref) => bindField(ref, source);
    return M.query({
      ...q,
      dimension: field(q.dimension),
      sort: { ...q.sort, field: field(q.sort.field) },
      filters: q.filters.map((f) => ({ ...f, field: field(f.field) })),
    });
  }
  function mergeFilters(local, inherited) {
    const merged = [], seen = new Set();
    for (const rule of [...local, ...inherited]) {
      const values = ['in', 'notIn', 'contains', 'notContains'].includes(rule.op)
        ? [...new Set(rule.values)].sort()
        : rule.values;
      const key = JSON.stringify([rule.field, rule.op, rule.caseSensitive, values]);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(rule);
    }
    if (merged.length > 20) fail('本周期和引用周期合计超过 20 条筛选。请减少条件后再应用。');
    return merged;
  }
  function inheritedFilters(s, period, source) {
    const { filterSource } = s.periods[period];
    return filterSource
      ? s.periods[filterSource].query.filters
        .map((rule) => ({ ...clone(rule), field: bindField(rule.field, source) }))
      : [];
  }
  function periodQuery(s, period, source) {
    const own = bindQuery(s.periods[period].query, source);
    return s.periods[period].filterSource
      ? M.query({ ...own, filters: mergeFilters(own.filters, inheritedFilters(s, period, source)) })
      : own;
  }
  function panel(p) {
    if (
      !keys(p, [
        'id',
        'title',
        'kind',
        'scope',
        'query',
        'width',
        'height',
        'enabled',
        'statMetric',
      ]) ||
      !id(p.id) ||
      !text(p.title) ||
      !kinds.includes(p.kind) ||
      !scopes.includes(p.scope) ||
      ![1, 2].includes(p.width) ||
      !Number.isInteger(p.height) ||
      p.height < 200 ||
      p.height > 900 ||
      typeof p.enabled !== 'boolean' ||
      !['records', 'quantity', 'production', 'rate'].includes(p.statMetric)
    )
      return fail();
    validateQuery(p.query);
    if (p.kind === 'chart' && p.query.metric === 'rate' && p.query.chartType === 'pie')
      return fail('不良率不适合构成饼图，请改用数量或其他图种。');
    return clone(p);
  }
  function seedPanel(kind, identifier, q, source) {
    return {
      id: identifier,
      title: kind === 'trend' ? '变化趋势' : '分类分析',
      kind,
      scope: 'page',
      query: portableQuery(q, source),
      width: 1,
      height: 360,
      enabled: true,
      statMetric: 'quantity',
    };
  }
  function applyLayout(view, layout) {
    const panels = new Map(view.panels.map((p) => [p.id, p]));
    if (!Array.isArray(layout) || layout.length !== panels.size ||
        new Set(layout.map((item) => item.id)).size !== panels.size)
      return fail('板块已变动，请重新打开布局。');
    view.panels = layout.map(({ id, width, height }) => {
      if (!panels.has(id)) return fail('板块已变动，请重新打开布局。');
      return panel({ ...panels.get(id), width, height });
    });
  }
  const number = (v) => v.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  const percent = (v) => (v * 100).toFixed(2) + '%';
  const blankCategory = (p) => !p.other && (typeof p.key === 'string'
    ? !p.key.trim()
    : !p.label?.trim() || ['(空白)', '（空白）'].includes(p.label));
  function chartInsight(kind, data, q, dimension) {
    const trend = kind === 'trend';
    const points = (trend ? data.panelTrend || data.trend : data.points) || [];
    const metric = q.metric;
    const rate = metric === 'rate';
    const unit = data.metricLabel === '不良件数' ? '件' : '次';
    const amount = (v) => rate ? percent(v) : number(v) + ' ' + unit;
    const blank = !trend && points.find(blankCategory);
    const unnamed = blank?.quantity > 0
      ? number(blank.quantity) + ' ' + unit + '未填写' + (dimension || '分类') : '';
    const visible = points.filter((p) => !p.other && (trend || !blankCategory(p)) &&
      Number.isFinite(p[metric]) && p.coverage !== 0);
    if (!visible.length) {
      if (unnamed && points.every((p) => p.other || blankCategory(p)))
        return { summary: unnamed, detail: '当前图中没有可排名的已填写分组' };
      const reason = rate && points.find((p) => !p.other && p.rateReason)?.rateReason;
      return reason || unnamed ? { summary: unnamed, detail: reason ? reason.split('；')[0] : '' } : null;
    }
    if (trend) {
      const last = visible.at(-1), previous = visible.at(-2);
      const note = [];
      if (rate && Number.isFinite(last.quantity) && last.production > 0)
        note.push('不良 ' + number(last.quantity) + ' 件 ÷ 匹配产量 ' + number(last.production));
      if (last.partial)
        note.push('该时段仍在进行或日期未覆盖齐全，暂缓比较');
      else if (previous?.partial || (!rate && last.days && previous?.days && previous.days !== last.days))
        note.push('两段数据的覆盖天数或完整程度不同，暂缓比较');
      else if (previous) {
        const change = last[metric] - previous[metric];
        const changeAmount = rate
          ? (Math.abs(change) * 100 < 0.005 ? '不足 0.01' : number(Math.abs(change) * 100)) + ' 个百分点'
          : amount(Math.abs(change));
        note.push('较 ' + previous.label + (change === 0 ? ' 持平' :
          (change > 0 ? ' 增加 ' : ' 减少 ') + changeAmount));
      } else note.push('当前仅一个有效时段');
      if (visible.length < points.length) note.push((points.length - visible.length) + ' 个时段缺少可用值');
      return { summary: last.label + ' ' + (rate ? '不良率 ' : '') + amount(last[metric]), detail: note.join(' · ') };
    }
    const maximum = visible.reduce((n, p) => Math.max(n, p[metric]), 0);
    if (maximum === 0)
      return { summary: rate ? '图中已填写且可计算的分组不良率均为 0%' : '图中已填写分组的不良数量均为 0', detail: unnamed };
    const leaders = visible.filter((p) => p[metric] === maximum);
    const lead = leaders[0];
    const tied = leaders.length > 1;
    const scope = points.some((p) => p.other) || rate ? '图中' : '';
    const groupLabel = dimension || '分类';
    const title = scope + (blank ? '已填写的' + groupLabel + '中' : groupLabel) + (tied ? '并列最高' : '最高');
    const names = tied ? leaders.slice(0, 2).map((p) => p.label).join('、') +
      (leaders.length > 2 ? ' 等 ' + leaders.length + ' 项' : '') : lead.label;
    let detail = '';
    if (!rate && data.quantity > 0)
      detail = (tied ? '各占' : '占') + '筛选不良总量 ' + percent(maximum / data.quantity);
    if (!tied && !rate && q.dimension === data.breakdown?.processField) {
      const reasons = data.breakdown.groups?.find((g) => g.key === lead.key)?.issues || [];
      const first = reasons[0];
      if (first?.key && first.quantity > 0 && first.quantity !== reasons[1]?.quantity)
        detail += (detail ? ' · ' : '') + '最多的判定原因是' + first.key + '（' + amount(first.quantity) + '）';
    }
    if (rate && visible.length < points.filter((p) => !p.other && !blankCategory(p)).length)
      detail = '仅比较有匹配产量的分组';
    if (unnamed) detail += (detail ? ' · 另有 ' : '') + unnamed;
    return { summary: title + ' · ' + names + (tied ? ' 各 ' : ' ') + amount(maximum), detail };
  }
  function scheme(s) {
    if (
      !keys(s, ['id', 'name', 'showSummary', 'periods']) ||
      !id(s.id) ||
      !text(s.name, 80) ||
      !s.name.trim() ||
      typeof s.showSummary !== 'boolean' ||
      !keys(s.periods, periods) ||
      periods.some((p) => !s.periods[p])
    )
      return fail();
    for (const period of periods) {
      const view = s.periods[period];
      if (
        !keys(view, ['query', 'panels', 'filterSource']) ||
        !Array.isArray(view.panels) ||
        view.panels.length > 64
      )
        return fail();
      if (Object.hasOwn(view, 'filterSource') &&
          (!periods.includes(view.filterSource) || view.filterSource === period ||
           Object.hasOwn(s.periods[view.filterSource], 'filterSource')))
        return fail('请选择一个独立周期作为筛选来源，不能引用自己或已引用的周期。');
      validateQuery(view.query);
      view.panels.forEach(panel);
      if (new Set(view.panels.map((p) => p.id)).size !== view.panels.length)
        return fail('板块ID重复。');
    }
    for (const view of Object.values(s.periods)) {
      if (view.filterSource) mergeFilters(view.query.filters, s.periods[view.filterSource].query.filters);
    }
    return clone(s);
  }
  function validate(state) {
    if (
      !keys(state, ['format', 'version', 'revision', 'sources']) ||
      state.format !== FORMAT ||
      state.version !== 1 ||
      !Number.isSafeInteger(state.revision) ||
      state.revision < 0 ||
      !object(state.sources) ||
      Object.keys(state.sources).length > 32
    )
      return fail();
    for (const [sourceId, slot] of Object.entries(state.sources)) {
      if (
        !id(sourceId) ||
        !keys(slot, ['active', 'schemes']) ||
        !id(slot.active) ||
        !Array.isArray(slot.schemes) ||
        !slot.schemes.length ||
        slot.schemes.length > 32
      )
        return fail();
      slot.schemes.forEach(scheme);
      if (
        new Set(slot.schemes.map((s) => s.id)).size !== slot.schemes.length ||
        !slot.schemes.some((s) => s.id === slot.active)
      )
        return fail();
    }
    return clone(state);
  }
  function createSlot(source, config) {
    const views = Object.fromEntries(
      periods.map((period) => {
        const q = M.currentView(config, period, source.id);
        return [
          period,
          {
            query: portableQuery(q, source),
            panels: [
              seedPanel('trend', 'trend', q, source),
              seedPanel('chart', 'ranking', q, source),
            ],
          },
        ];
      }),
    );
    return {
      active: 'default',
      schemes: [{ id: 'default', name: '默认分析', showSummary: true, periods: views }],
    };
  }
  function ensure(state, source, config) {
    state.sources[source.id] ||= createSlot(source, { ...config, activeSource: source.id });
    return state.sources[source.id];
  }
  function defaults(config) {
    const state = { format: FORMAT, version: 1, revision: 0, sources: {} };
    config.sources.filter((s) => s.kind === 'defects').forEach((s) => ensure(state, s, config));
    return validate(state);
  }
  function active(state, sourceId) {
    const slot = state.sources[sourceId];
    return slot?.schemes.find((s) => s.id === slot.active);
  }
  function effective(panel, base, source) {
    if (panel.scope === 'page') return M.query(base);
    const own = bindQuery(panel.query, source);
    return M.query({
      ...own,
      ...(panel.scope === 'independent' ? {} : { range: base.range, start: base.start, end: base.end }),
      ignorePendingDecisions: base.ignorePendingDecisions,
      filters: mergeFilters(base.filters, own.filters),
    });
  }
  function inactivePanelFilters(panel, base, source) {
    if (panel.scope !== 'page') return [];
    const rules = [];
    for (const saved of panel.query.filters) {
      let field;
      try { field = bindField(saved.field, source); }
      catch { continue; } // A retired header cannot be reapplied to the current source.
      const rule = { ...clone(saved), field };
      if (!base.filters.some((f) => mergeFilters([f], [rule]).length === 1)) rules.push(rule);
    }
    return mergeFilters(rules, []);
  }
  function share(s) {
    return { format: SHARE, version: 1, scheme: scheme(s) };
  }
  function readShare(value, source) {
    if (
      !keys(value, ['format', 'version', 'scheme']) ||
      value.format !== SHARE ||
      value.version !== 1
    )
      return fail('请选择本软件导出的分析方案JSON，当前配置未改变。');
    const next = scheme(value.scheme);
    for (const period of periods) {
      periodQuery(next, period, source);
      next.periods[period].panels.forEach((p) => bindQuery(p.query, source));
    }
    return next;
  }
  return Object.freeze({
    FORMAT,
    SHARE,
    kinds,
    scopes,
    periods,
    validate,
    panel,
    scheme,
    defaults,
    createSlot,
    ensure,
    active,
    portableQuery,
    validateQuery,
    bindQuery,
    inheritedFilters,
    periodQuery,
    mergeFilters,
    effective,
    inactivePanelFilters,
    seedPanel,
    applyLayout,
    blankCategory,
    chartInsight,
    share,
    readShare,
  });
});
