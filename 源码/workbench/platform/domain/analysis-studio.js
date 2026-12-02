'use strict';
(function (root, factory) {
  const value = factory();
  if (typeof module === 'object' && module.exports) module.exports = value;
  else root.AnalysisStudio = value;
})(typeof window === 'object' ? window : null, () => {
  const periods = ['day', 'week', 'month'];
  const roles = [
    'date',
    'quantity',
    'defect',
    'employee',
    'reporter',
    'process',
    'shift',
    'floor',
    'product',
    'serial',
  ];
  const dimensions = [
    'employee',
    'reporter',
    'process',
    'shift',
    'defect',
    'floor',
    'product',
    'date',
    'week',
    'month',
  ];
  const operators = [
    'in',
    'notIn',
    'equals',
    'notEquals',
    'contains',
    'notContains',
    'startsWith',
    'endsWith',
    'gte',
    'lte',
    'between',
    'empty',
    'notEmpty',
  ];
  const types = ['bar', 'column', 'pie', 'line'];
  const stationFields = Object.freeze({
    stationCampus: '工位园区',
    stationBuilding: '工位楼栋',
    stationLine: '工位产线',
    stationFloor: '工位楼层',
    stationNumber: '工位编号',
  });
  const stationFieldIds = Object.freeze(Object.keys(stationFields));
  const stationHeaders = [
    ['工位'],
    ['工位编码', '工位代码', 'workstation', 'workstationcode', 'stationcode'],
    ['报告工位', '责任工位', 'reportstation'],
  ];
  const columnName = (text) => text.trim().toLowerCase().replace(/[\s_：:()（）-]+/g, '');
  function stationColumn(source) {
    if (source?.kind !== 'defects') return null;
    if (source.stationColumn)
      return source.columns.find((column) => column.id === source.stationColumn) || null;
    for (const labels of stationHeaders) {
      const matches = source.columns.filter((column) => labels.includes(columnName(column.label)));
      if (matches.length) return matches.length === 1 ? matches[0] : null;
    }
    return null;
  }
  function analysisColumns(source) {
    const columns = source?.columns || [];
    return stationColumn(source)
      ? [...columns, ...stationFieldIds.map((id) => ({ id, label: stationFields[id], type: 'text' }))]
      : columns;
  }
  const labels = {
    date: '日期',
    quantity: '数量',
    defect: '不良项',
    employee: '责任员工',
    reporter: '报检人',
    process: '工序',
    shift: '班次',
    floor: '楼层',
    product: '产品',
    serial: 'SN',
    week: '周',
    month: '月',
    ...stationFields,
  };
  const text = (v, n = 128) =>
    typeof v === 'string' &&
    v.length <= n &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v);
  const object = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const keys = (v, allowed) => object(v) && Object.keys(v).every((k) => allowed.includes(k));
  const id = (v) => typeof v === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(v);
  const rawField = (v) => typeof v === 'string' && /^h_[a-f0-9]{16}$/.test(v);
  const field = (v) => roles.includes(v) || stationFieldIds.includes(v) || rawField(v);
  const dimension = (v) => dimensions.includes(v) || stationFieldIds.includes(v) || rawField(v);
  const date = (v) =>
    v === '' ||
    (typeof v === 'string' &&
      /^\d{4}-\d\d-\d\d$/.test(v) &&
      Number.isFinite(Date.parse(v + 'T00:00:00Z')) &&
      new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v);
  const fail = () => {
    throw Error('自由分析配置无效，请检查字段、范围和输入长度。');
  };
  function businessWeek(day) {
    if (!day || !date(day) || day.startsWith('0000')) throw Error('请选择有效的日期。');
    const start = new Date(day + 'T00:00:00Z');
    start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 6);
    if (start.getUTCFullYear() < 1 || end.getUTCFullYear() > 9999)
      throw Error('该周超出支持的日期范围。');
    return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
  }
  const currentRanges = { day: 'calendarDay', week: 'calendarWeek', month: 'calendarMonth' };
  const previousRanges = { day: 'yesterday', week: 'previousWeek', month: 'previousMonth' };
  const calendarRange = (period, previous = false) => Object.hasOwn(currentRanges, period)
    ? (previous ? previousRanges : currentRanges)[period] : undefined;
  function dailyReportAnchor(queryRange, selectedEnd, now = new Date()) {
    if (selectedEnd && (queryRange === 'custom' || Object.values(previousRanges).includes(queryRange)))
      return selectedEnd;
    return calendarRangeEnd(now.getDay() === 1 ? 'yesterday' : 'calendarDay', now);
  }
  function calendarRangeEnd(range, now = new Date()) {
    if (!Object.values(currentRanges).includes(range) && !Object.values(previousRanges).includes(range)) return '';
    const end = new Date(now);
    if (range === 'previousWeek') end.setDate(end.getDate() - (end.getDay() + 6) % 7 - 1);
    else if (range === 'previousMonth') end.setDate(0);
    else end.setDate(end.getDate() - (range === 'yesterday' ? 2 : 1));
    const parts = [end.getFullYear(), end.getMonth() + 1, end.getDate()];
    return parts.map((part, index) => String(part).padStart(index ? 2 : 4, '0')).join('-');
  }
  const viewDefaults = (period) => ({
    range: calendarRange(period) || calendarRange('day'),
    start: '',
    end: '',
    filters: [],
    dimension: 'employee',
    chartType: 'bar',
    metric: 'quantity',
    sort: { field: 'date', direction: 'desc' },
    pageSize: 50,
    topN: 10,
    ignorePendingDecisions: true,
  });
  function query(v) {
    if (
      !keys(v, [
        'range',
        'start',
        'end',
        'filters',
        'dimension',
        'chartType',
        'metric',
        'sort',
        'pageSize',
        'topN',
        'ignorePendingDecisions',
      ]) || (v.ignorePendingDecisions !== undefined && typeof v.ignorePendingDecisions !== 'boolean') ||
      ![
        'recent14',
        'recent7',
        'recent30',
        'recent8w',
        'recent6m',
        'latest',
        'calendarDay',
        'calendarWeek',
        'calendarMonth',
        'yesterday',
        'previousWeek',
        'previousMonth',
        'week',
        'month',
        'all',
        'custom',
      ].includes(v.range) ||
      !date(v.start) ||
      !date(v.end) ||
      (v.start && v.end && v.start > v.end) ||
      !dimension(v.dimension) ||
      !types.includes(v.chartType) ||
      !['quantity', 'rate'].includes(v.metric) ||
      !Array.isArray(v.filters) ||
      v.filters.length > 20 ||
      !keys(v.sort, ['field', 'direction']) ||
      !field(v.sort.field) ||
      !['asc', 'desc'].includes(v.sort.direction) ||
      ![25, 50, 100].includes(v.pageSize) ||
      ![0, 5, 10, 20, 50].includes(v.topN)
    )
      fail();
    for (const f of v.filters)
      if (
        !keys(f, ['field', 'op', 'values', 'caseSensitive']) ||
        !field(f.field) ||
        !operators.includes(f.op) ||
        !Array.isArray(f.values) ||
        f.values.length > 500 ||
        f.values.some((x) => !text(x, 512)) ||
        typeof f.caseSensitive !== 'boolean'
      )
        fail();
    for (const f of v.filters) {
      const empty = ['empty', 'notEmpty'].includes(f.op),
        multi = ['in', 'notIn', 'contains', 'notContains'].includes(f.op);
      if (
        empty
          ? f.values.length !== 0
          : multi
            ? f.values.length < 1
            : f.values.length !== (f.op === 'between' ? 2 : 1)
      )
        throw Error('筛选条件缺少值，区间规则需要完整的上下限。');
      if (['contains', 'notContains'].includes(f.op) && f.values.length > 1 &&
          f.values.some((word) => !word.trim())) throw Error('请移除空白关键词。');
      if (['gte', 'lte', 'between'].includes(f.op)) {
        const numeric = f.values.every(
          (x) => x.trim() !== '' && Number.isFinite(Number(x.replace(/,/g, ''))),
        );
        const dates = f.values.every((x) => x !== '' && date(x));
        if (!numeric && !dates) throw Error('比较条件请填写数字，或YYYY-MM-DD格式的日期。');
        if (
          f.op === 'between' &&
          (numeric
            ? Number(f.values[0].replace(/,/g, '')) > Number(f.values[1].replace(/,/g, ''))
            : f.values[0] > f.values[1])
        )
          throw Error('区间下限不能大于上限。');
      }
    }
    return structuredClone(v);
  }
  const defaults = () => ({
    version: 1,
    sources: [],
    activeSource: '',
    productionSource: '',
    tab: 'day',
    views: {},
    report: {
      title: '{日期}{工序}不良分析',
      singlePage: true,
      margin: 8,
      gap: 4,
      titleSize: 24,
      charts: [],
    },
    templateMaps: [],
    activeTemplateMap: '',
    sharedAnalysis: null,
    quickExports: {},
    quickFilterFields: {},
    dailyReports: {},
  });
  const defaultRateKeywords = () => [
    { label: '物料穿错', keywords: ['穿错物料'] },
    { label: '物料穿错', keywords: ['物料穿反'] },
    { label: '物料穿错', keywords: ['物料少穿'] },
    { label: '物料穿错', keywords: ['多穿'] },
    ...['MPO', 'MMC'].map((product) => ({ label: product + '并纤反', keywords: [product, '并纤反'] })),
    ...['MPO', 'MMC', 'LCD'].map((product) => ({ label: product + '装管反', keywords: [product, '装管反'] })),
    ...['MPO', 'MMC', 'LCD'].map((product) => ({ label: product + '插芯内断纤', keywords: [product, '插芯', '断纤'] })),
    ...['MPO', 'MMC', 'LCD'].flatMap((product) => ['纤缩', '无纤'].map((reason) => ({
      label: product + '纤缩/无纤', keywords: [product, reason],
    }))),
    ...['MPO', 'MMC'].map((product) => ({ label: product + ' PIN孔堵', keywords: [product, 'PIN孔堵'] })),
  ];
  const usualProcessDefaults = () => [
    { id: 'material', label: '物料穿错或少穿多穿', processKeywords: ['剪线'],
      reasonKeywords: ['物料穿错', '穿错物料', '物料穿反', '物料少穿', '物料多穿', '多穿少穿', '少穿多穿'] },
    { id: 'parallel', label: '并纤反', processKeywords: ['并带'], reasonKeywords: ['并纤反'] },
    { id: 'tube-reverse', label: '装管反', processKeywords: ['装管'], reasonKeywords: ['装管反'] },
    { id: 'internal-break', label: '内断', processKeywords: ['装管'], reasonKeywords: ['内断', '插芯内部断纤'] },
    { id: 'shrink', label: '纤缩-无纤', processKeywords: ['装管'], reasonKeywords: ['纤缩', '无纤'] },
  ];
  const dailyReportDefaults = () => ({
    includeRate: false,
    productionId: '',
    productionMode: 'bound',
    manualProduction: [],
    rateTitle: '每日不良率趋势',
    period: 'day',
    rateBasis: 'same-scope',
    templatePath: '',
    chartLayout: 'readable',
    reasonGroups: [],
    reasonColumn: '',
    sheetReasons: null,
    dailyTitle: '',
    rateKeywords: [],
    reportBuilder: null,
    fiveProcessPreset: false,
    usualProcessRules: null,
    excludedProcessKeywords: [],
    usualRuleProfiles: [],
    activeUsualProfile: '',
  });
  function dailyReport(state, sourceId = state.activeSource) {
    return { ...dailyReportDefaults(), ...structuredClone(state.dailyReports?.[sourceId] || {}) };
  }
  function usesBuiltInDaily(settings) {
    return Boolean(settings && (settings.fiveProcessPreset || settings.reportBuilder ||
      settings.chartLayout === 'reason-columns'));
  }
  function validateUsualProcessRules(rules) {
    if (rules === null) return null;
    if (!Array.isArray(rules) || !rules.length || rules.length > 24)
      throw Error('常用工序日报需保存 1 至 24 条规则。');
    const ids = new Set();
    const labels = new Set();
    return rules.map((rule, index) => {
      const words = (items) => Array.isArray(items) && items.length <= 12 &&
        items.every((word) => text(word, 80) && word.trim() && !/[\r\n\t]/.test(word));
      if (!keys(rule, ['id', 'label', 'processKeywords', 'reasonKeywords', 'filters']) || !id(rule.id) || rule.id === 'overall' ||
          !text(rule.label, 31) || !rule.label.trim() || /[\r\n\t]/.test(rule.label) ||
          !words(rule.processKeywords) || !words(rule.reasonKeywords) ||
          !(rule.processKeywords.length || rule.reasonKeywords.length || rule.filters?.length))
        throw Error('第 ' + (index + 1) + ' 条请填写项目名称和至少一个筛选条件。每栏最多 12 项。');
      const filters = query({ ...viewDefaults('day'), filters: rule.filters ?? [] }).filters;
      if (filters.some((item) => !rawField(item.field))) throw Error('请选择来源中的实际表头。');
      const label = rule.label.trim();
      if (ids.has(rule.id) || labels.has(label.toLocaleLowerCase()))
        throw Error('常用工序日报的项目名称和编号需各自唯一。');
      ids.add(rule.id);
      labels.add(label.toLocaleLowerCase());
      const clean = (items) => [...new Set(items.map((word) => word.trim()))];
      return { id: rule.id, label, processKeywords: clean(rule.processKeywords),
        reasonKeywords: clean(rule.reasonKeywords), ...(filters.length ? { filters } : {}) };
    });
  }
  function applyUsualProfile(current, rules, excluded, action) {
    const saved = structuredClone(current.usualRuleProfiles || []);
    let active = current.activeUsualProfile || '';
    if (action?.name) {
      if (!saved.length) {
        saved.push({ id: 'initial', name: '原有方案', rules: current.usualProcessRules || usualProcessDefaults(),
          excluded: current.excludedProcessKeywords || [] });
      }
      if (saved.some((entry) => entry.name.toLocaleLowerCase() === action.name.trim().toLocaleLowerCase()))
        throw Error('方案名已存在，请换个名字。');
      active = action.id;
      saved.push({ id: active, name: action.name.trim(), rules, excluded });
    } else if (action?.id) {
      const selected = saved.find((entry) => entry.id === action.id);
      if (!selected) throw Error('所选规则方案已不存在。');
      active = selected.id;
      rules = selected.rules;
      excluded = selected.excluded;
    } else if (active) {
      Object.assign(saved.find((entry) => entry.id === active), { rules, excluded });
    }
    return { usualProcessRules: validateUsualProcessRules(rules), excludedProcessKeywords: excluded,
      ...(saved.length ? { usualRuleProfiles: saved, activeUsualProfile: active } : {}) };
  }
  function validateReasonGroups(groups) {
    if (!Array.isArray(groups) || groups.length > 32)
      throw Error('每个来源最多保存 32 个判定原因组合。');
    const assigned = new Set();
    return Array.from(groups, (group, index) => {
      const name = group?.name === undefined ? '' : group.name;
      if (!keys(group, ['name', 'reasons']) ||
          !text(name, 512) || /[\r\n\t]/.test(name) || name.trim().length > 31 ||
          !Array.isArray(group.reasons) || group.reasons.length < 1 || group.reasons.length > 16)
        throw Error(`第 ${index + 1} 组短名最多 31 个字符，每组需选择 1 至 16 个判定原因。`);
      for (const reason of group.reasons) {
        if (!text(reason, 512) || !reason.trim())
          throw Error(`第 ${index + 1} 组包含无效的原始判定原因。`);
        if (assigned.has(reason))
          throw Error('同一判定原因只能选择一次，不能重复加入组合。');
        // Preserve source values exactly; similar descriptions may be different reasons.
        assigned.add(reason);
      }
      return { name: name.trim(), reasons: [...group.reasons] };
    });
  }
  function validateRateKeywords(rules) {
    if (!Array.isArray(rules) || rules.length > 100)
      throw Error('每个来源最多保存 100 条不良率关键词规则。');
    return rules.map((rule, index) => {
      if (!keys(rule, ['label', 'keywords']) || !text(rule.label, 36) || !rule.label.trim() ||
          /[\r\n\t]/.test(rule.label) || !Array.isArray(rule.keywords) || !rule.keywords.length ||
          rule.keywords.length > 8 || rule.keywords.some((word) =>
            !text(word, 80) || !word.trim() || /[\r\n\t]/.test(word)))
        throw Error('第 ' + (index + 1) + ' 条需填写项目名和 1 至 8 个关键词。');
      return { label: rule.label.trim(), keywords: rule.keywords.map((word) => word.trim()) };
    });
  }
  function reportSheetName(sheet, index = 0) {
    const clean = (value) => value.replace(/[\\/:?*\[\]\u0000-\u001f]/g, '-').replace(/^[ '\s]+|[ '\s]+$/g, '');
    const values = [...new Set(sheet.values.map((value) =>
      (value.match(/[\u3400-\u9fff]+/gu) || []).join('') || value.trim()))];
    const name = clean(sheet.name || values.join(sheet.separator || '、')) || '筛选结果' + (index + 1);
    return name.slice(0, 31).replace(/[\ud800-\udbff]$/u, '').replace(/[ '\s]+$/g, '');
  }
  function validateReportBuilder(builder, src) {
    if (builder === null) return null;
    const bad = (message) => { throw Error(message); };
    if (!keys(builder, ['sheets', 'processField', 'processRules', 'dailySheetIds', 'dailyRateIds']) ||
        !Array.isArray(builder.sheets) || builder.sheets.length > 24 ||
        !Array.isArray(builder.processRules) || builder.processRules.length > 12)
      bad('报表方案最多保存 24 张分类工作表和 12 条工序匹配规则。');
    const fields = new Set(src.columns.map((c) => c.id));
    const validText = (value, limit) => text(value, limit) && !/[\r\n\t]/.test(value);
    if (builder.processField !== '' && !fields.has(builder.processField)) bad('请选择有效的责任工序表头。');
    const sheets = builder.sheets.map((item, i) => {
      const { name, field, values, chart, sort } = item || {};
      const separator = item?.separator ?? '、';
      if (!keys(item, ['id', 'field', 'values', 'name', 'chart', 'sort', 'separator']) ||
          !id(item.id) || !fields.has(field) || !validText(name, 31) ||
          !['、', '/', '＋', '·', '-', ' '].includes(separator) ||
          !['column', 'line', 'stacked'].includes(chart) ||
          !['quantity-desc', 'quantity-asc', 'name-asc', 'name-desc'].includes(sort) ||
          !Array.isArray(values) || !values.length || values.length > 24 ||
          new Set(values).size !== values.length || values.some((v) => !validText(v, 512) || !v.trim()))
        bad('第 ' + (i + 1) + ' 张分类表需要有效表头、1 至 24 个选值和有效图表设置。');
      return { id: item.id, field, values: [...values], name: name.trim(), separator, chart, sort };
    });
    const rules = builder.processRules.map((rule, i) => {
      const checked = (v) => Array.isArray(v) && v.length >= 1 && v.length <= 12 &&
        v.every((word) => validText(word, 80) && word.trim());
      if (!keys(rule, ['id', 'label', 'defectKeywords', 'productionKeywords']) ||
          !id(rule.id) || rule.id === 'overall' || !validText(rule.label, 31) || !rule.label.trim() ||
          !checked(rule.defectKeywords) || !checked(rule.productionKeywords))
        bad('第 ' + (i + 1) + ' 条工序规则需填写工序名称及不良、产量两侧各 1 至 12 个关键词。');
      const trim = (entries) => [...new Set(entries.map((word) => word.trim()))];
      return { id: rule.id, label: rule.label.trim(), defectKeywords: trim(rule.defectKeywords),
        productionKeywords: trim(rule.productionKeywords) };
    });
    const sheetIds = new Set(sheets.map((sheet) => sheet.id)), ruleIds = new Set(rules.map((rule) => rule.id));
    if (sheetIds.size !== sheets.length || ruleIds.size !== rules.length ||
        new Set(rules.map((rule) => rule.label)).size !== rules.length) bad('工作表编号、工序编号或工序名称重复。');
    const list = (v, max, accept) => Array.isArray(v) && v.length <= max &&
      new Set(v).size === v.length && v.every(accept);
    const rateId = (v) => v === 'overall' || ruleIds.has(v) || (validText(v, 112) &&
      /^reason:[a-zA-Z0-9-]+:.+$/.test(v) && (v.startsWith('reason:overall:') || ruleIds.has(v.split(':', 2)[1])));
    if ((builder.dailySheetIds !== null && !list(builder.dailySheetIds, 24, (v) => sheetIds.has(v))) ||
        !list(builder.dailyRateIds, 24, rateId)) bad('日报中选择了已删除或无效的图表。');
    return { sheets, processField: builder.processField, processRules: rules,
      dailySheetIds: builder.dailySheetIds === null ? null : [...builder.dailySheetIds], dailyRateIds: [...builder.dailyRateIds] };
  }
  function validateManualProduction(rows) {
    if (!Array.isArray(rows) || rows.length > 366)
      throw Error('每个来源最多保存 366 条手填产量。');
    const seen = new Set();
    return rows.map((entry, index) => {
      if (!keys(entry, ['date', 'process', 'shift', 'quantity']) ||
          typeof entry.date !== 'string' || !entry.date || !date(entry.date) || entry.date.startsWith('0000-') ||
          !text(entry.process, 160) || !entry.process.trim() ||
          !text(entry.shift, 160) || !entry.shift.trim() || entry.shift.trim() === '未归班' ||
          /[\r\n\t]/.test(entry.process + entry.shift) ||
          !Number.isSafeInteger(entry.quantity) || entry.quantity < 0 || entry.quantity > 1e12)
        throw Error(`手填产量第 ${index + 1} 条有误，请核对日期、工序、班次和非负整数产量。`);
      const row = { ...entry, process: entry.process.trim(), shift: entry.shift.trim() };
      const key = JSON.stringify([row.date, row.process, row.shift]);
      if (seen.has(key)) throw Error(`手填产量第 ${index + 1} 条日期、工序和班次重复。`);
      seen.add(key);
      return row;
    });
  }
  function productionBinding(v) {
    if (!keys(v, ['layout', 'fillDown', 'processAliases', 'shiftAliases', 'missingQuantity']) || v.layout !== 'rows' ||
        !Array.isArray(v.fillDown) || v.fillDown.length > 2 ||
        v.fillDown.some((x) => !['date', 'process'].includes(x)) ||
        new Set(v.fillDown).size !== v.fillDown.length) fail();
    const out = { layout: 'rows', fillDown: [...v.fillDown], missingQuantity: v.missingQuantity || 'reject' };
    if (!['reject', 'pending'].includes(out.missingQuantity)) fail();
    for (const key of ['processAliases', 'shiftAliases']) {
      const aliases = v[key];
      if (!object(aliases) || Object.keys(aliases).length > 200) fail();
      out[key] = {};
      for (const [name, target] of Object.entries(aliases)) {
        if (!text(name, 160) || !name.trim() || !text(target, 160) || !target.trim() ||
            ['__proto__', 'constructor', 'prototype'].includes(name.trim()) ||
            Object.hasOwn(out[key], name.trim())) fail();
        out[key][name.trim()] = target.trim();
      }
    }
    return out;
  }
  function productionFilePath(value, confirmed) {
    if (!text(value, 4096)) fail();
    const file = value.trim().replace(/^"(.*)"$/, '$1').trim();
    if (!file && !confirmed) return '';
    if (/^https?:\/\//i.test(file))
      throw Error('这是网页共享链接。请选择资源管理器中可打开的 Excel；若公司仅允许在线查看，请向文件所有者申请获准的产量来源。');
    if (
      !/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/:]+[\\/][^\\/:]+[\\/])/i.test(file) ||
      /^[\\/]{2}[?.][\\/]/.test(file) ||
      /[\u0000-\u001f"*?<>|]|:/u.test(file.slice(/^[a-z]:/i.test(file) ? 2 : 0)) ||
      !/\.xlsx$/i.test(file)
    )
      throw Error('请选择 .xlsx 产量文件，或填写完整的本机、共享盘文件路径。');
    return file;
  }
  function source(v, { allowIncompleteFilePath = false } = {}) {
    if (
      !keys(v, [
        'id',
        'name',
        'kind',
        'folder',
        'filePath',
        'sheet',
        'headerRow',
        'mapping',
        'columns',
        'schema',
        'confirmed',
        'unit',
        'cutoff',
        'auto',
        'dateFromFilename',
        'uniqueColumns',
        'updateMode',
        'coverage',
        'dateFormat',
        'productionBinding',
        'stationColumn',
      ]) ||
      !id(v.id) ||
      !text(v.name, 80) ||
      !v.name.trim() ||
      !['defects', 'production'].includes(v.kind) ||
      !text(v.folder, 4096) ||
      !text(v.sheet, 128) ||
      !Number.isInteger(v.headerRow) ||
      v.headerRow < 0 ||
      v.headerRow > 100 ||
      !keys(v.mapping, roles) ||
      Object.values(v.mapping).some((x) => x !== '' && !/^h_[a-f0-9]{16}$/.test(x)) ||
      !Array.isArray(v.columns) ||
      v.columns.length > 128 ||
      v.columns.some(
        (c) =>
          !keys(c, ['id', 'label', 'type']) ||
          !/^h_[a-f0-9]{16}$/.test(c.id) ||
          !text(c.label, 256) ||
          !['text', 'number', 'date', 'mixed'].includes(c.type),
      ) ||
      !text(v.schema, 64) ||
      typeof v.confirmed !== 'boolean' ||
      !['events', 'units'].includes(v.unit) ||
      !Number.isInteger(v.cutoff) ||
      v.cutoff < 0 ||
      v.cutoff > 23 ||
      typeof v.auto !== 'boolean' ||
      typeof v.dateFromFilename !== 'boolean' ||
      !Array.isArray(v.uniqueColumns) ||
      v.uniqueColumns.length > 8 ||
      v.uniqueColumns.some((x) => !/^h_[a-f0-9]{16}$/.test(x)) ||
      !['replace_dates', 'append'].includes(v.updateMode) ||
      !['rows', 'daily_complete'].includes(v.coverage) ||
      !['auto', 'ymd', 'mdy', 'dmy', 'excel'].includes(v.dateFormat)
    )
      fail();
    const allowed = new Set(v.columns.map((c) => c.id));
    const mapped = Object.values(v.mapping).filter(Boolean);
    if (new Set(mapped).size !== mapped.length)
      throw Error('同一列不能同时映射为不同业务字段；责任员工与报检人必须分开。');
    if (
      new Set(v.columns.map((c) => c.id)).size !== v.columns.length ||
      Object.values(v.mapping).some((x) => x && !allowed.has(x)) ||
      v.uniqueColumns.some((x) => !allowed.has(x))
    )
      fail();
    if (
      v.confirmed &&
      ((!v.mapping.date && !v.dateFromFilename) ||
        (v.kind === 'defects' && !v.mapping.defect) ||
        (v.kind === 'production' &&
          (!v.mapping.quantity || !v.mapping.process || !v.mapping.shift)))
    )
      fail();
    const out = structuredClone(v);
    if (Object.hasOwn(v, 'filePath')) {
      if (v.kind !== 'production' || v.folder !== '') fail();
      if (allowIncompleteFilePath && !v.confirmed) {
        if (!text(v.filePath, 4096) || /[\u0000-\u001f]/.test(v.filePath)) fail();
      } else {
        out.filePath = productionFilePath(v.filePath, v.confirmed);
      }
    }
    if (v.stationColumn !== undefined) {
      if (v.kind !== 'defects' || (v.stationColumn !== '' && !rawField(v.stationColumn))) fail();
      if (!v.stationColumn || !allowed.has(v.stationColumn)) delete out.stationColumn;
    }
    if (v.productionBinding !== undefined) {
      if (v.kind !== 'production') fail();
      out.productionBinding = productionBinding(v.productionBinding);
    }
    return out;
  }
  // A named export-column mapping: which source column fills each of the 25
  // fixed template headers. Empty string means "leave this template column
  // blank". sourceId links the map to the data source it was designed for.
  const TEMPLATE_HEADERS = Object.freeze([
    '容器号', '数量', '状态', '工单', '报告人', '产品', '产品平台', '报告时间', '报告说明',
    '报告异常代码', '产线', '工序', '判定人', '判定异常代码', '报废原因', '判定类型', '判定时间',
    '判定说明', '责任人', '责任工序', '判定原因', '异常原因分类', '处理意见', '报废类型', '工位',
  ]);
  function templateMap(v) {
    if (!keys(v, ['id', 'name', 'sourceId', 'columns'])) fail();
    if (!id(v.id) || !text(v.name, 80) || !v.name.trim() || !text(v.sourceId, 64) || !object(v.columns))
      fail();
    if (Object.keys(v.columns).length > TEMPLATE_HEADERS.length) fail();
    for (const [header, columnId] of Object.entries(v.columns)) {
      if (!TEMPLATE_HEADERS.includes(header) ||
          (columnId !== '' && !/^h_[a-f0-9]{16}$/.test(columnId)))
        fail();
    }
    return structuredClone(v);
  }

  function exportLayout(v, selectedSource) {
    const fields = new Set(['date', 'quantity', ...selectedSource.columns.map((c) => c.id)]);
    if (
      !keys(v, ['columns', 'groupBy']) ||
      !fields.has(v.groupBy) ||
      !Array.isArray(v.columns) ||
      !v.columns.length ||
      v.columns.length > 256
    ) throw Error('请选择有效的汇总字段和至少一列导出表头。');
    const used = new Set(), titles = new Set();
    for (const c of v.columns) {
      if (!keys(c, ['field', 'title']) || !fields.has(c.field) || !text(c.title, 120) || !c.title.trim())
        throw Error('导出列已变更或表头为空，请重新选择。');
      const title = c.title.trim().toLowerCase();
      if (used.has(c.field) || titles.has(title)) throw Error('导出字段和表头名称不能重复。');
      used.add(c.field);
      titles.add(title);
    }
    return { groupBy: v.groupBy, columns: v.columns.map((c) => ({ field: c.field, title: c.title.trim() })) };
  }
  function validate(v) {
    if (
      !keys(v, [
        'version',
        'sources',
        'activeSource',
        'productionSource',
        'tab',
        'views',
        'report',
        'templateMaps',
        'activeTemplateMap',
        'sharedAnalysis',
        'quickExports',
        'quickFilterFields',
        'dailyReports',
      ]) ||
      v.version !== 1 ||
      !Array.isArray(v.sources) ||
      v.sources.length > 12 ||
      !text(v.activeSource, 64) ||
      !text(v.productionSource, 64) ||
      ![...periods, 'sources', 'report'].includes(v.tab) ||
      !object(v.views)
    )
      fail();
    const out = structuredClone(v);
    out.sources = v.sources.map(source);
    const ids = new Set(out.sources.map((x) => x.id));
    // Older configs have no templateMaps; fill it in so callers can rely on it.
    const maps = v.templateMaps === undefined ? [] : v.templateMaps;
    if (!Array.isArray(maps) || maps.length > 24) fail();
    out.templateMaps = maps.map(templateMap);
    if (new Set(out.templateMaps.map((m) => m.id)).size !== out.templateMaps.length ||
        out.templateMaps.some((m) => !ids.has(m.sourceId)))
      fail();
    out.activeTemplateMap = v.activeTemplateMap === undefined ? '' : v.activeTemplateMap;
    if (typeof out.activeTemplateMap !== 'string' || out.activeTemplateMap.length > 64 ||
        (out.activeTemplateMap && !out.templateMaps.some((m) => m.id === out.activeTemplateMap)))
      fail();
    if (
      ids.size !== out.sources.length ||
      (v.activeSource &&
        !out.sources.some((x) => x.id === v.activeSource && x.kind === 'defects')) ||
      (v.productionSource &&
        !out.sources.some((x) => x.id === v.productionSource && x.kind === 'production'))
    )
      fail();
    for (const [key, views] of Object.entries(v.views)) {
      if (!ids.has(key) || !keys(views, periods)) fail();
      for (const row of Object.values(views)) query(row);
    }
    out.quickExports = {};
    if (v.quickExports !== undefined) {
      if (!object(v.quickExports) || Object.keys(v.quickExports).length > 12) fail();
      for (const [key, layout] of Object.entries(v.quickExports)) {
        const match = out.sources.find((s) => s.id === key && s.kind === 'defects');
        if (!match) fail();
        out.quickExports[key] = exportLayout(layout, match);
      }
    }
    out.quickFilterFields = {};
    if (v.quickFilterFields !== undefined) {
      if (!object(v.quickFilterFields) || Object.keys(v.quickFilterFields).length > 12) fail();
      for (const [sourceId, fields] of Object.entries(v.quickFilterFields)) {
        const src = out.sources.find((item) => item.id === sourceId && item.kind === 'defects');
        if (!src) continue;
        if (!Array.isArray(fields) || fields.length > 128 + stationFieldIds.length ||
            fields.some((fieldId) => !rawField(fieldId) && !stationFieldIds.includes(fieldId))) fail();
        const available = new Set([...src.columns.map((column) => column.id), ...stationFieldIds]);
        // Retain explicit empty lists. A missing source key alone enables default pins.
        out.quickFilterFields[sourceId] = [...new Set(fields.filter((fieldId) => available.has(fieldId)))];
      }
    }
    out.dailyReports = {};
    if (v.dailyReports !== undefined) {
      if (!object(v.dailyReports) || Object.keys(v.dailyReports).length > 12) fail();
      for (const [sourceId, settings] of Object.entries(v.dailyReports)) {
        if (!out.sources.some((s) => s.id === sourceId && s.kind === 'defects') ||
            !keys(settings, Object.keys(dailyReportDefaults()))) fail();
        const setting = { ...dailyReportDefaults(), ...settings };
        if (typeof setting.includeRate !== 'boolean' || !text(setting.productionId, 64) ||
            (setting.productionId && !out.sources.some((s) => s.id === setting.productionId && s.kind === 'production')) ||
            !text(setting.rateTitle, 160) || !setting.rateTitle.trim() || !periods.includes(setting.period) ||
            !['same-scope', 'selected-defects'].includes(setting.rateBasis) ||
            !['bound', 'manual'].includes(setting.productionMode) ||
            !['original', 'readable', 'hidden', 'reason-columns'].includes(setting.chartLayout) ||
            !text(setting.templatePath, 4096) ||
            (setting.templatePath && !/\.xlsx$/i.test(setting.templatePath))) fail();
        if (Object.hasOwn(settings, 'manualProduction')) {
          setting.manualProduction = validateManualProduction(settings.manualProduction);
        } else delete setting.manualProduction;
        if (Object.hasOwn(settings, 'reasonGroups')) {
          setting.reasonGroups = validateReasonGroups(settings.reasonGroups);
        } else delete setting.reasonGroups;
        if (Object.hasOwn(settings, 'reasonColumn')) {
          const source = out.sources.find((s) => s.id === sourceId);
          if (!text(setting.reasonColumn, 128) || (setting.reasonColumn &&
              !source.columns.some((c) => c.id === setting.reasonColumn))) fail();
        } else delete setting.reasonColumn;
        if (Object.hasOwn(settings, 'sheetReasons')) {
          if (setting.sheetReasons !== null && (!Array.isArray(setting.sheetReasons) ||
              !setting.sheetReasons.length || setting.sheetReasons.length > 200 ||
              setting.sheetReasons.some((value) => !text(value, 512) || !value.trim()) ||
              new Set(setting.sheetReasons).size !== setting.sheetReasons.length)) fail();
        } else delete setting.sheetReasons;
        if (Object.hasOwn(settings, 'dailyTitle')) {
          if (!text(setting.dailyTitle, 80) || /[\r\n\t]/.test(setting.dailyTitle)) fail();
          setting.dailyTitle = setting.dailyTitle.trim();
        } else delete setting.dailyTitle;
        if (Object.hasOwn(settings, 'rateKeywords')) {
          setting.rateKeywords = validateRateKeywords(settings.rateKeywords);
        } else delete setting.rateKeywords;
        if (Object.hasOwn(settings, 'reportBuilder')) {
          setting.reportBuilder = validateReportBuilder(settings.reportBuilder,
            out.sources.find((source) => source.id === sourceId));
        } else delete setting.reportBuilder;
        if (Object.hasOwn(settings, 'fiveProcessPreset')) {
          if (typeof setting.fiveProcessPreset !== 'boolean') fail();
        } else delete setting.fiveProcessPreset;
        if (settings.usualProcessRules != null) {
          setting.usualProcessRules = validateUsualProcessRules(settings.usualProcessRules);
        } else delete setting.usualProcessRules;
        if (Object.hasOwn(settings, 'excludedProcessKeywords')) {
          const terms = settings.excludedProcessKeywords;
          if (!Array.isArray(terms) || terms.length > 24 || terms.some((word) =>
            !text(word, 80) || !word.trim() || /[\r\n\t]/.test(word)))
            throw Error('排除责任工序最多填写 24 个关键词，每个最多 80 字。');
          setting.excludedProcessKeywords = [...new Set(terms.map((word) => word.trim()))];
          if (!setting.excludedProcessKeywords.length) delete setting.excludedProcessKeywords;
        } else delete setting.excludedProcessKeywords;
        if (settings.usualRuleProfiles?.length || settings.activeUsualProfile) {
          const profiles = settings.usualRuleProfiles;
          if (!Array.isArray(profiles) || profiles.length > 32) fail();
          const names = new Set(), ids = new Set();
          setting.usualRuleProfiles = profiles.map((profile) => {
            if (!keys(profile, ['id','name','rules','excluded']) || !id(profile.id) ||
                !text(profile.name, 60) || !profile.name.trim() || !Array.isArray(profile.rules) ||
                !Array.isArray(profile.excluded) || profile.excluded.length > 24 ||
                profile.excluded.some((word) => !text(word,80) || !word.trim())) fail();
            const name = profile.name.trim();
            if (names.has(name.toLocaleLowerCase()) || ids.has(profile.id)) throw Error('规则方案名称或编号重复。');
            names.add(name.toLocaleLowerCase());
            ids.add(profile.id);
            return { id: profile.id, name, rules: validateUsualProcessRules(profile.rules),
              excluded: [...new Set(profile.excluded.map((word) => word.trim()))] };
          });
          if (!ids.has(settings.activeUsualProfile)) throw Error('请选择已保存的规则方案。');
        } else {
          if (settings.usualRuleProfiles != null && !Array.isArray(settings.usualRuleProfiles)) fail();
          delete setting.usualRuleProfiles;
          delete setting.activeUsualProfile;
        }
        // A read of older settings must not rewrite them in a newer format.
        if (!Object.hasOwn(settings, 'productionMode')) delete setting.productionMode;
        if (!Object.hasOwn(settings, 'chartLayout')) delete setting.chartLayout;
        out.dailyReports[sourceId] = setting;
      }
    }
    out.sharedAnalysis = null;
    if (v.sharedAnalysis != null) {
      const shared = v.sharedAnalysis;
      if (!keys(shared, ['sourceId', 'period', 'query']) ||
          !out.sources.some((s) => s.id === shared.sourceId && s.kind === 'defects') ||
          !periods.includes(shared.period)) fail();
      out.sharedAnalysis = { ...shared, query: query(shared.query) };
    }
    const r = v.report;
    if (
      !keys(r, ['title', 'singlePage', 'margin', 'gap', 'titleSize', 'charts']) ||
      !text(r.title, 160) ||
      typeof r.singlePage !== 'boolean' ||
      !Number.isFinite(r.margin) ||
      r.margin < 5 ||
      r.margin > 20 ||
      !Number.isFinite(r.gap) ||
      r.gap < 2 ||
      r.gap > 12 ||
      !Number.isFinite(r.titleSize) ||
      r.titleSize < 14 ||
      r.titleSize > 36 ||
      !Array.isArray(r.charts) ||
      r.charts.length > 24
    )
      fail();
    for (const chart of r.charts)
      if (
        !keys(chart, [
          'id',
          'sourceId',
          'productionId',
          'period',
          'query',
          'title',
          'type',
          'dimension',
          'metric',
          'defect',
          'localFilters',
          'scopePending',
        ]) ||
        !id(chart.id) ||
        !ids.has(chart.sourceId) ||
        (chart.productionId && !ids.has(chart.productionId)) ||
        !periods.includes(chart.period) ||
        !text(chart.title, 160) ||
        !types.includes(chart.type) ||
        !dimension(chart.dimension) ||
        !['quantity', 'rows', 'rate'].includes(chart.metric) ||
        !text(chart.defect, 512) ||
        (Object.hasOwn(chart, 'scopePending') && (chart.scopePending !== true || !Object.hasOwn(chart, 'localFilters'))) ||
        !query(chart.query)
      )
        fail();
      else if (Object.hasOwn(chart, 'localFilters'))
        query({ ...chart.query, filters: chart.localFilters });
    if (new Set(r.charts.map((c) => c.id)).size !== r.charts.length) fail();
    return out;
  }
  function freshSource(kind = 'defects', value = 'source') {
    return {
      id: value,
      name: kind === 'production' ? '产量数据' : 'BI不良数据',
      kind,
      folder: '',
      sheet: '',
      headerRow: 0,
      mapping: {},
      columns: [],
      schema: '',
      confirmed: false,
      unit: 'events',
      cutoff: 0,
      auto: false,
      dateFromFilename: false,
      uniqueColumns: [],
      updateMode: 'replace_dates',
      coverage: 'rows',
      dateFormat: 'auto',
    };
  }
  function currentView(state, period = state.tab) {
    return structuredClone(state.views[state.activeSource]?.[period] || viewDefaults(period));
  }
  function reconcileMapping(previous, inspection) {
    const valid = new Set(inspection.columns.map((c) => c.id)),
      mapping = {},
      used = new Set();
    for (const [role, id] of Object.entries(previous.mapping || {}))
      if (id && valid.has(id)) {
        mapping[role] = id;
        used.add(id);
      }
    for (const [role, id] of Object.entries(inspection.mapping || {}))
      if (
        !mapping[role] &&
        valid.has(id) &&
        !used.has(id) &&
        !(role === 'date' && previous.dateFromFilename && !previous.mapping?.date)
      ) {
        mapping[role] = id;
        used.add(id);
      }
    return mapping;
  }
  return Object.freeze({
    businessWeek,
    reconcileMapping,
    defaults,
    validate,
    source,
    query,
    freshSource,
    currentView,
    viewDefaults,
    calendarRange,
    calendarRangeEnd,
    dailyReportAnchor,
    periods,
    roles,
    dimensions,
    stationColumn,
    stationFieldIds,
    analysisColumns,
    types,
    labels,
    operators,
    templateHeaders: TEMPLATE_HEADERS,
    exportLayout,
    dailyReport,
    usesBuiltInDaily,
    usualProcessDefaults,
    validateUsualProcessRules,
    applyUsualProfile,
    defaultRateKeywords,
    validateReasonGroups,
    reportSheetName,
  });
});
