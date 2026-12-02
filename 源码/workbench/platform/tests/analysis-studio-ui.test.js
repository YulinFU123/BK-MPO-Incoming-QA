'use strict';
// DOM model checks event wiring and state, not actual Windows visual rendering.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm');
const M = require('../domain/analysis-studio'),
  C = require('../domain/analysis-calendar'),
  P = require('../domain/analysis-panels'),
  A = require('../domain/a4-report'),
  moduleState = require('../domain/module-state'),
  createClient = require('../desktop/app/module-state-client');
function harness(t, options = {}) {
  class Node {
    constructor(tag) {
      this.tagName = tag;
      this.children = [];
      this._text = '';
      this.classList = {
        toggle() {},
        add: (...names) => {
          this.className = [...new Set([...(this.className || '').split(/\s+/).filter(Boolean), ...names])].join(' ');
        },
      };
      this.style = { setProperty(name, value) { this[name] = String(value); } };
      this.value = '';
      this.checked = false;
      this.validity = { valid: true };
    }
    set textContent(v) {
      this._text = String(v);
      this.children = [];
    }
    get textContent() {
      return this._text + this.children.map((c) => c.textContent).join('');
    }
    set inert(value) {
      this._inert = value;
      if (value && this.contains(document.activeElement)) document.activeElement = null;
    }
    get inert() {
      return this._inert;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n.parent) n.remove();
        n.parent = this;
        this.children.push(n);
      }
    }
    before(...nodes) {
      if (!this.parent) return;
      const siblings = this.parent.children;
      nodes.forEach((node) => (node.parent = this.parent));
      siblings.splice(siblings.indexOf(this), 0, ...nodes);
    }
    replaceChildren(...nodes) {
      if (document.activeElement !== this && this.contains(document.activeElement))
        document.activeElement = null;
      this.children.forEach((c) => (c.parent = null));
      this.children = [];
      this._text = '';
      this.append(...nodes);
    }
    setAttribute(key, v) {
      this[key] = v;
    }
    getAttribute(key) {
      return this[key] ?? null;
    }
    hasAttribute(key) {
      return Object.hasOwn(this, key);
    }
    removeAttribute(key) {
      delete this[key];
    }
    contains(node) {
      return node === this || Boolean(node?.parent && this.contains(node.parent));
    }
    querySelector(selector) {
      const period = /^\[data-period="([^"]+)"\]$/.exec(selector)?.[1];
      const walk = (node) => node['data-period'] === period
        ? node : node.children.map(walk).find(Boolean);
      return period ? walk(this) : null;
    }
    querySelectorAll(selector) {
      const attribute = /^\[([\w-]+)\]$/.exec(selector)?.[1];
      const walk = (node) => [
        ...(node.hasAttribute(attribute) ? [node] : []),
        ...node.children.flatMap(walk),
      ];
      return attribute ? this.children.flatMap(walk) : [];
    }
    add(n) {
      this.append(n);
    }
    get lastChild() {
      return this.children.at(-1);
    }
    get firstChild() {
      return this.children[0];
    }
    get isConnected() {
      return this === root || !!this.parent?.isConnected;
    }
    showModal() {
      this.open = true;
    }
    addEventListener(name, fn) { this['on' + name] = fn; }
    close() {
      this.open = false;
      this.onclose?.();
    }
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
      this.parent = null;
    }
    focus() {
      document.activeElement = this;
    }
    scrollIntoView() {}
    set innerHTML(v) {
      this.markup = v;
    }
  }
  const root = new Node('div');
  root.id = 'analysisStudioRoot';
  const all = () => {
    const walk = (n) => [n, ...n.children.flatMap(walk)];
    return walk(root);
  };
  const document = {
    createElement: (tag) => new Node(tag),
    createElementNS: (_, tag) => new Node(tag),
    getElementById: (id) => all().find((n) => n.id === id),
  };
  class Option extends Node {
    constructor(label, value) {
      super('option');
      this.textContent = label;
      this.value = value;
    }
  }
  let config = M.defaults(),
    calendar = C.defaults(),
    reportChartPeriods = {},
    calendarDraft = { sourceId: '', rule: null },
    draft = null;
  const source = M.freshSource('defects', 'bi');
  source.columns = [{ id: 'h_0000000000000001', label: '不良项', type: 'text' }];
  source.columns.push({ id: 'h_0000000000000002', label: '日期', type: 'date' });
  if (options.breakdown) {
    source.columns.push({ id: 'h_0000000000000003', label: '工序', type: 'text' });
    source.mapping.process = 'h_0000000000000003';
    if (options.responsibleHeader) source.columns.at(-1).label = '责任工序';
  }
  if (options.importRun) {
    source.confirmed = true;
    source.mapping.date = source.columns[1].id;
    source.mapping.defect = source.columns[0].id;
  }
  if (options.rowDrilldown) {
    const extra = [
      { id: 'h_0000000000000004', label: '原表数量', type: 'number' },
      { id: 'h_0000000000000005', label: '责任人', type: 'text' },
      { id: 'h_0000000000000006', label: '工单号', type: 'text' },
    ];
    source.columns[1].label = '判定时间';
    source.columns.push(...extra);
    source.mapping.quantity = extra[0].id;
    source.mapping.employee = extra[1].id;
  }
  if (options.mlightGuide) {
    source.sheet = 'container';
    source.columns.push({ id: 'h_0000000000000010', label: '判定原因', type: 'text' });
  }
  if (options.pinColumns)
    source.columns.push({ id: 'h_0000000000000011', label: '楼层', type: 'text' });
  if (options.stationHeader)
    source.columns.push({ id: 'h_0000000000000012', label: options.stationHeader, type: 'text' });
  config.sources = [source];
  if (options.savedDailyQuery) config.views.bi = { day: options.savedDailyQuery };
  if (options.pinSecondSource)
    config.sources.push({ ...structuredClone(source), id: 'second', name: '另一分析来源' });
  config.activeSource = 'bi';
  if (options.dailyProduction) {
    source.unit = 'units';
    for (const [id, label] of [['h_0000000000000004', '不良数量'], ['h_0000000000000005', '班次'], ['h_0000000000000006', '责任员工']])
      source.columns.push({ id, label, type: label === '不良数量' ? 'number' : 'text' });
    source.mapping = { ...source.mapping, quantity: 'h_0000000000000004', shift: 'h_0000000000000005', employee: 'h_0000000000000006' };
    const production = M.freshSource('production', 'production');
    production.name = '生产跟踪表';
    production.columns = source.columns.map((column) => ({ ...column }));
    production.mapping = Object.fromEntries(['date', 'process', 'shift', 'quantity'].filter((role) => source.mapping[role]).map((role) => [role, source.mapping[role]]));
    config.sources.push(production);
    if (options.secondProduction) config.sources.push({ ...structuredClone(production), id: 'production-b', name: '另一产量表' });
    config.dailyReports.bi = { ...M.dailyReport(config, 'bi'), productionId: 'production' };
  }
  if (options.templateMaps) {
    config.templateMaps = options.templateMaps;
    config.activeTemplateMap = options.templateMaps[0]?.id || '';
  }
  if (options.dailySettings)
    config.dailyReports.bi = { ...M.dailyReport(config, 'bi'), ...structuredClone(options.dailySettings) };
  if (options.reportCharts) config.report.charts = structuredClone(options.reportCharts);
  let panelState = P.defaults(config),
    panelSignature = 'initial';
  if (options.a4SavedScheme) {
    const { id, name, query } = options.a4SavedScheme;
    const slot = panelState.sources.bi;
    const scheme = { ...structuredClone(slot.schemes[0]), id, name };
    scheme.periods.week.query = P.portableQuery(query, source);
    slot.schemes.push(scheme);
    panelState = P.validate(panelState);
  }
  if (options.badField)
    panelState.sources.bi.schemes[0].periods.day.query.dimension = { column: 'Missing field' };
  options.setupPanels?.(panelState.sources.bi.schemes[0].periods, source);
  const calls = [],
    saved = [];
  let guideInspectAttempt = 0, templateAttempt = 0;
  async function api(method, body) {
    calls.push({ method, body: structuredClone(body) });
    if (method === 'readModuleState')
      return {
        data:
          body.module === 'analysis-calendar'
            ? structuredClone(body.scope === 'draft' ? calendarDraft : calendar)
            : body.module === 'analysis-studio'
              ? structuredClone(config)
              : body.module === 'analysis-report-charts' ? { sources: structuredClone(reportChartPeriods) }
              : { source: draft },
        revision: 1,
        corrupt: false,
      };
    if (method === 'saveModuleState') {
      if (options.failSave) throw Error('合成保存失败');
      if (body.address.module === 'analysis-calendar') {
        if (body.address.scope === 'draft') calendarDraft = C.draft(body.data);
        else calendar = C.validate(body.data);
      } else if (body.address.module === 'analysis-studio') config = M.validate(body.data);
      else if (body.address.module === 'analysis-report-charts') reportChartPeriods = structuredClone(body.data.sources);
      else draft = moduleState.validate(body.address, body.data).source;
      saved.push(body);
      return { data: body.data, revision: body.expectedRevision + 1 };
    }
    if (method === 'analysisStudio') {
      if (body.action === 'panelsLoad')
        return {
          state: structuredClone(panelState),
          signature: panelSignature,
          file: '合成配置.json',
          writable: true,
          persisted: true,
        };
      if (body.action === 'panelsSave') {
        if (options.failPanelsSave) throw Error('合成板块保存失败');
        assert.equal(body.signature, panelSignature);
        panelState = P.validate(body.panelState);
        panelState.revision++;
        panelSignature = 'revision-' + panelState.revision;
        return {
          state: structuredClone(panelState),
          signature: panelSignature,
          file: '合成配置.json',
          writable: true,
          persisted: true,
        };
      }
      if (body.action === 'panelsExport') return { shared: true, file: '合成分享.json' };
      if (body.action === 'resolveDailyReportDate') {
        if (options.resolveDailyReportDate) return options.resolveDailyReportDate(body);
        return { requestedDate: body.anchor, date: body.anchor, suggestedDate: null,
          weekStart: M.businessWeek(body.anchor).start, weekEnd: body.anchor, recordCount: 2 };
      }
      if (body.action === 'dailyA4Options') return {
        dates: [{ date: '2026-09-20', count: 2 }],
        moreDates: false,
        values: [{ value: '剪线', label: '剪线', count: 1 }, { value: '装管', label: '装管', count: 1 }],
        more: false,
      };
      if (body.action === 'scan' && options.importRun)
        return { files: [{ name: '已就绪.xlsx', status: '待核对' }, { name: '占用.xlsx', status: '待核对' }] };
      if (body.action === 'import' && options.repeatImport)
        return structuredClone(options.repeatImport);
      if (body.action === 'import' && options.importRun)
        return body.names
          ? { importedRows: 2, files: [{ name: '占用.xlsx', status: '已导入', rows: 2 }] }
          : { importedRows: 4, files: [
              { name: '已就绪.xlsx', status: '已导入', rows: 4 },
              {
                name: '占用.xlsx', status: '未导入',
                error: '关闭后重试', rows: 0,
              },
            ] };
      if (options.pastedProduction && body.action === 'previewProductionPaste')
        return structuredClone(options.pastedProduction);
      if (options.pastedProduction && body.action === 'importProductionPaste')
        return { files: [{ name: '粘贴产量.csv', status: '已导入', rows: 1 }], importedRows: 1 };
      if (options.importHistory && body.action === 'importHistory')
        return { sourceId: body.sourceId, revision: options.importHistory.withdrawn ? 2 : 1,
          offset: 0, total: 1, more: false, batches: [{
            batchId: 'session-batch-1', name: '合成误导入.csv', created: '2026-11-19T01:00:00Z',
            rowCount: 2, visibleRows: options.importHistory.withdrawn ? 0 : 2,
            status: options.importHistory.withdrawn ? '已撤销' : '已导入',
            canChange: true, legacy: false, withdrawn: !!options.importHistory.withdrawn,
          }] };
      if (options.importHistory && body.action === 'setImportBatch') {
        options.importHistory.withdrawn = !body.enabled;
        return { changed: true, message: body.enabled ? '已恢复该导入批次。' : '已撤销该导入批次。' };
      }
      if (body.action === 'inspect' && options.inspect) {
        if (options.liveGuide && guideInspectAttempt++ === 0) throw Error('文件被 Excel 占用');
        return structuredClone(typeof options.inspect === 'function' ? options.inspect(body) : options.inspect);
      }
      if (body.action === 'analyze') {
        if (options.emptyMain && body.query.dimension === 'employee')
          return { empty: true, message: '公共条件无数据' };
        if (options.waitAnalyze) await options.waitAnalyze(body);
        const detailPage = body.page ?? 1;
        const detailPageSize = body.query.pageSize;
        return {
          empty: false,
          sourceId: 'bi',
          revision: 1,
          ...(options.breakdown
            ? {
                breakdown: {
                  processField: 'h_0000000000000003',
                  reasonField: options.historyGuide ? 'h_0000000000000010' : 'h_0000000000000001',
                  reasons: [{ key: '装管反', quantity: 5, rows: 1 }],
                  groups: [
                    {
                      key: '装管',
                      quantity: 5,
                      rows: 1,
                      previous: null,
                      change: null,
                      issueCount: 1,
                      issues: [{ key: '装管反', quantity: 5, rows: 1, share: 1 }],
                    },
                  ],
                  totalGroups: 1,
                },
              }
            : {}),
          range: body.query.range === 'yesterday' ? { start: '2026-11-24', end: '2026-11-24' } :
            { start: '2026-09-19', end: '2026-09-20' },
          ...(body.query.range === 'yesterday' ? { coverage: { days: options.yesterdayMissing ? 0 : 1 } } : {}),
          query: body.query,
          period: body.period,
          columns: options.stationHeader ? M.analysisColumns(config.sources.find((entry) => entry.id === body.sourceId)) : source.columns,
          quantity: 5,
          metricLabel: '不良数量',
          recordCount: body.query.range === 'yesterday' && options.yesterdayMissing ? 0 : 2,
          canExportOriginalReport: Boolean(options.originalTemplate || body.templateMap),
          production: null,
          rate: { value: null, reason: '未选择产量数据源' },
          warnings: ['未选择产量数据源'],
          comparison: options.comparison || { change: null },
          categoryCount: 2,
          defects: [
            { label: '装管反', quantity: 2 },
            { label: '断裂', quantity: 3 },
            ...(options.blankChart ? [{ label: '', quantity: 1 }] : []),
          ],
          trend: [
            { label: '09-19', quantity: 2, rate: null },
            { label: '09-20', quantity: 3, rate: null },
          ],
          points: options.chartPoints || [{ label: '张三', quantity: 5, rate: null }],
          details: options.breakdown
            ? [{ file: 'BI.xlsx', row: 42, date: '2026-09-19', quantity: 5, values: {} }]
            : [],
          page: 1,
          pages: 1,
          pageSize: 50,
          ...options.highlightResults,
          ...options.chartAnalysis?.(body),
          ...(options.rowDrilldown && {
            details: options.rowDrilldown.records.slice((detailPage - 1) * detailPageSize, detailPage * detailPageSize),
            recordCount: options.rowDrilldown.records.length,
            page: detailPage,
            pages: Math.ceil(options.rowDrilldown.records.length / detailPageSize),
            pageSize: detailPageSize,
            revision: options.rowDrilldown.revision,
          }),
        };
      }
      if (body.action === 'employeeTrend' && options.employeeAnalysis) {
        const people = [{ employee: '甲员', quantity: 7, share: .7 }, { employee: '乙员', quantity: 2, share: .2 }];
        const selectedEmployee = body.employee || people[0].employee;
        const quantity = people.find((person) => person.employee === selectedEmployee).quantity;
        return {
          revision: 1,
          range: { start: '2026-09-19', end: '2026-09-20' }, period: body.period,
          dateLabel: '判定时间', metricLabel: '不良数量', people, selectedEmployee, unassignedQuantity: 1,
          reasonSummary: options.employeeAnalysis.reasonSummaries?.[selectedEmployee],
          points: [
            { start: '2026-09-19', end: '2026-09-19', label: '09-19', quantity, totalQuantity: 10, share: quantity / 10, recordCount: 1 },
            { start: '2026-09-20', end: '2026-09-20', label: '09-20', quantity: null, totalQuantity: null, share: null, recordCount: 0 },
          ],
        };
      }
      if (body.action === 'employeeDetails' && options.employeeAnalysis) return {
        revision: options.employeeAnalysis.revision ?? 1, recordCount: 1, quantity: 2, page: 1, pages: 1,
        reasonSummary: body.employeeReason === undefined ? options.employeeAnalysis.pointReasonSummary : undefined,
        columns: [
          { id: 'judged', label: '判定时间' }, { id: 'cause', label: '判定原因' }, { id: 'process', label: '责任工序' },
          ...(options.stationHeader ? [
            { id: 'owner', label: '责任人' }, { id: 'reporter', label: '报检人' },
            { id: 'h_0000000000000012', label: options.stationHeader }, { id: 'stationFloor', label: '工位楼层' },
          ] : []),
        ],
        details: [{
          date: '2026-09-19', quantity: 2, file: '内部来源.xlsx', row: 87,
          values: {
            judged: '2026-09-20 06:59:59', cause: body.employeeReason ?? '装管反', process: '装管',
            ...(options.stationHeader ? {
              owner: body.employee, reporter: '丙员', h_0000000000000012: 'HW3-MPO-5F-01', stationFloor: '5F',
            } : {}),
          },
        }],
      };
      if (body.action === 'facets' && options.guidedStaff) {
        const all = body.field === 'process' ? ['剪线', '装管', '并带', '剥线'] : ['并纤反', '装管反'];
        const values = all.filter((value) => value.includes(body.search || ''))
          .map((value) => ({ value, label: value, count: 1 }));
        return { values, total: values.length, rowCount: values.length };
      }
      if (body.action === 'facets' && options.pinColumns && body.field === 'h_0000000000000011') {
        const values = ['BK5F', 'BK6F'].filter((value) => value.includes(body.search || ''))
          .map((value) => ({ label: value, value, count: 1 }));
        return { values, total: values.length, rowCount: values.length, more: false };
      }
      if (body.action === 'facets' && options.stationHeader) {
        const stationValues = {
          stationCampus: ['洪湾'], stationBuilding: ['3栋'], stationLine: ['MPO'],
          stationFloor: ['5F', '6F'], stationNumber: ['01', '10'],
        }[body.field];
        if (stationValues) {
          const values = stationValues.filter((value) => value.includes(body.search || ''))
            .map((value) => ({ label: value, value, count: 1 }));
          return { values, total: values.length, rowCount: values.length, more: false };
        }
      }
      if (body.action === 'facets' && options.responsibleHeader &&
          ['process', 'h_0000000000000003'].includes(body.field)) {
        const values = ['剪线', '装管'].map((value) => ({ label: value, value, count: 1 }));
        return { values, total: values.length, rowCount: values.length, more: false };
      }
      if (body.action === 'facets') {
        const values = [
          { label: '装管反', value: '装管反', count: 1 },
          { label: '断裂', value: '断裂', count: 1 },
          ...(options.mlightGuide ? [{ label: 'CN_MPO_装管反', value: 'CN_MPO_装管反', count: 1 }] : []),
        ].filter(({ label }) => label.includes(body.search || ''));
        return {
          values,
          total: values.length,
          rowCount: values.reduce((sum, value) => sum + value.count, 0),
          more: false,
        };
      }
      if (body.action === 'reportData')
        return {
          title: '合成报告',
          revision: 1,
          signature: 'test',
          charts: config.report.charts.map((c) => ({
            id: c.id,
            title: c.title,
            type: c.type,
            metric: c.metric,
            data: [{ label: '张三', value: 5 }],
          })),
        };
      if (body.action === 'previewDailyRate') {
        if (options.previewGate) await options.previewGate();
        return options.ratePreview || {
        title: '每日不良率趋势', scope: '按已绑定产量核算',
        trend: [{ label: '11-01', quantity: 2, production: 100, rate: .02, rateReason: '' },
          { label: '11-02', quantity: 3, production: 100, rate: .03, rateReason: '' },
          { label: '11-03', quantity: 3, production: null, rate: null, rateReason: '产量待补充' },
          { label: '11-04', quantity: 1, production: 100, rate: .01, rateReason: '' }],
        };
      }
      if (body.action === 'dailyProductionCohorts')
        return { cohorts: structuredClone(options.dailyCohorts || []) };
      if (body.action === 'pickProductionFile')
        return { filePath: options.pickedProductionFile || null };
      if (body.action === 'pick') return options.liveGuide
        ? { folder: 'C:/导入实操测试' }
        : { cancelled: true };
      if (body.action === 'export' && options.liveGuide) return { cancelled: false };
      if (body.action === 'exportQuickReport') return { recordCount: 2, fileName: '测试目标表.xlsx' };
      if (body.action === 'exportWeeklyQualityReport')
        return { recordCount: 2, quantity: 5, fileName: '测试周排行.xlsx', ...options.weeklyExport };
      if (body.action === 'historyComparison' && options.historyGuide) {
        const row = { key: '合成责任人', quantity: 4, previous: 2, change: 2, growth: 1, state: 'increase', highest: true };
        const current = { start: '2026-11-24', end: '2026-11-24', covered: 1, days: 1 };
        const previous = { start: '2026-11-23', end: '2026-11-23', covered: 1, days: 1 };
        const cause = { ...row, key: '装管反' };
        return { current, previous, period: body.period, rows: [row], page: 1, pages: 1,
          selected: { ...row, reasons: { rows: [cause], page: 1, pages: 1 } } };
      }
      if (body.action === 'exportHistoryComparison' && options.historyGuide)
        return { recordCount: 2, fileName: '分项历史对比测试.xlsx' };
      if (body.action === 'chooseOriginalTemplate' && options.pickedReport) return structuredClone(options.pickedReport);
      if (body.action === 'chooseOriginalTemplate' && options.templateGuide) {
        templateAttempt++;
        if (templateAttempt === 1) return { cancelled: true };
        if (templateAttempt === 2) throw Error('模板工作表或表头与原始异常品查询工作簿不符。');
        return { fileName: '目标模板.xlsx', templatePath: 'C:/合成/目标模板.xlsx', sheets: ['总表', '物料穿错-穿反', '并反', '装管反', 'PIN堵', '内断'],
          templateToken: 'template-test' };
      }
      if (body.action === 'exportOriginalReport')
        return options.exportOriginalReport ? options.exportOriginalReport(body) : options.originalExportResult || {
          recordCount: 2, groups: { 装管反: 1 }, uncategorized: 1,
          fileName: '导出结果.xlsx', sheets: ['总表', '物料穿错-穿反', '并反', '装管反', 'PIN堵', '内断'],
        };
      return { cancelled: true };
    }
    throw Error('unexpected ' + method);
  }
  const context = {
    window: {
      AnalysisStudio: { ...M, dailyReportAnchor(mode, end, now) {
        if (now || mode === 'custom' || ['yesterday', 'previousWeek', 'previousMonth'].includes(mode))
          return M.dailyReportAnchor(mode, end, now);
        return '2026-09-20';
      } },
      BIFieldLabels: require('../desktop/app/bi-field-labels'),
      AnalysisCalendar: C,
      AnalysisPanels: P,
      ChartLayout: options.chartLayout,
      A4Report: A,
      createModuleStateClient: createClient,
    },
    document,
    Option,
    structuredClone,
    crypto: require('node:crypto'),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    console,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../desktop/chart-surface.js'), 'utf8'), context);
  const scripts = ['analysis-source-ui.js', 'analysis-panels-ui.js', 'daily-report-builder-ui.js',
    'daily-report-ui.js', 'employee-analysis-ui.js', 'history-comparison-ui.js', 'analysis-studio-ui.js'];
  if (options.realPeriodSwitch) scripts.unshift('period-switch.js');
  for (const name of scripts)
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../desktop/app', name), 'utf8'), context);
  if (options.captureDailyA4) context.window.openDailyProcessA4 = options.captureDailyA4;
  const ui = context.window.createAnalysisStudioUI({
    api,
    unlocked: () => true,
    renderTools: () => {
      const tools = new Node('div');
      tools.className = 'test-bi-tools';
      return tools;
    },
  });
  t.after(() => {
    ui.deactivate();
    ui.clear();
  });
  const button = (text) => {
    const n = all().find((n) => n.tagName === 'button' && n.textContent === text);
    assert.ok(n, 'missing button ' + text);
    return n;
  };
  return {
    ui,
    all,
    calls,
    saved,
    button,
    config: () => config,
    calendar: () => calendar,
    panelState: () => panelState,
    draft: () => draft,
    activeElement: () => document.activeElement,
    root,
    async click(text) {
      return button(text).onclick();
    },
    async saveDatedReport() {
      await new Promise(setImmediate);
      const save = button('保存 Excel');
      assert.equal(Boolean(save.disabled), false, '有效业务日解析后可导出');
      return save.onclick();
    },
    async beginCombinedCondition() {
      await button('组合筛选').onclick();
      await button('添加筛选条件').onclick();
    },
    async applyCombinedCondition() {
      await button('保存此条件').onclick();
      await button('应用全部条件').onclick();
    },
  };
}
test('daily report settings remember rate options and preview the applied query with percentage labels', async (t) => {
  const h = harness(t, { dailyProduction: true, originalTemplate: true });
  await h.ui.openTab('day');
  const applied = h.calls.filter((x) => x.body?.action === 'analyze').at(-1).body;
  await h.click('每日导表配置');
  assert(h.root.textContent.includes('日报规则与表头'));
  assert(h.button('配置原表对应列'));
  const checkbox = h.all().find((node) => node.tagName === 'input' && node.type === 'checkbox' && node.parent.textContent.includes('附加不良率'));
  checkbox.checked = true;
  await checkbox.onchange();
  await h.ui.flush();
  assert.equal(h.config().dailyReports.bi.includeRate, true);
  assert.equal(h.config().dailyReports.bi.productionId, 'production');
  assert.equal(h.config().productionSource, '', 'daily export binding does not replace the homepage analysis denominator');
  await h.click('核对不良率数据与折线图');
  const preview = h.calls.find((x) => x.body?.action === 'previewDailyRate').body;
  assert.deepEqual(preview.query.filters, applied.query.filters);
  assert.equal(preview.query.start, '2026-09-20');
  assert.equal(preview.weekToDate, true);
  assert(h.root.textContent.includes('2.00%'));
  assert(h.root.textContent.includes('产量待补充'));
  await h.click('完成配置');
  await h.click('每日导表配置');
  assert(h.all().some((node) => node.type === 'checkbox' && node.checked));
});

test('daily export keeps a source-specific live chart period and shows only active charts', async (t) => {
  const h = harness(t, { originalTemplate: true, setupPanels(periods) {
    periods.week.panels[0].title = '整周责任人趋势';
    periods.week.panels[1].enabled = false;
    periods.month.panels = [];
  } });
  const choice = () => h.all().find(n => n.tagName === 'select' && n.parent._text === '日报引用的工作台图表');
  const change = async value => {
    const node = choice();
    node.value = value;
    await node.onchange();
    await h.ui.flush();
  };
  await h.ui.openTab('day');
  await h.click('每日导表配置');
  assert.equal(choice().value, 'day');
  await change('week');
  const section = () => h.all().find(node => node.className === 'lab-daily-charts');
  assert.match(section().textContent, /1 张图.*整周责任人趋势/);
  assert.match(section().textContent, /日期按所导日报/);
  const saved = () => h.calls.findLast(x =>
    x.method === 'saveModuleState' && x.body.address.module === 'analysis-report-charts').body.data.sources;
  assert.deepEqual(saved(), {bi: 'week'});
  assert.equal(h.config().dailyReports.bi?.workbenchChartPeriod, undefined);
  await h.click('完成配置');
  await h.ui.reload();
  await h.click('每日导表配置');
  assert.equal(choice().value, 'week');
  await change('month');
  assert.match(section().textContent, /没有启用的趋势图或分类图/);
  await change('off');
  assert.deepEqual(saved(), {bi: 'off'});
  await change('day');
  assert.deepEqual(saved(), {});
});

test('one click in daily settings keeps the export date dialog after the native close event', async (t) => {
  const h = harness(t, { originalTemplate: true, importRun: true, dailySettings: {fiveProcessPreset: true} });
  await h.ui.openTab('day');
  await h.click('每日导表配置');
  const settings = h.all().find(n => n.className === 'lab-dialog lab-daily-dialog');
  // Chromium fires close in a later task, after close() has returned.
  settings.close = () => { settings.open = false; setImmediate(() => settings.onclose()); };
  const submit = h.all().find(n => settings.contains(n) && n.tagName === 'button' && n.textContent === '导出常用工序日报');
  await submit.onclick();
  await new Promise(setImmediate);
  assert.equal(settings.isConnected, false);
  assert.ok(h.all().some(n => n.tagName === 'dialog' && n.open && n.className.includes('lab-daily-a4-dialog')));
  await h.saveDatedReport();
  assert.equal(h.calls.filter(({body}) => body?.action === 'exportOriginalReport').length, 1);
});

test('daily report titles and keyword groups save without replacing exact groups or production rules', async (t) => {
  const original = {
    chartLayout: 'reason-columns', includeRate: true,
    reasonGroups: [{ name: '已选分表', reasons: ['CN_MPO_并纤反'] }],
    manualProduction: [{ date: '2026-09-19', process: '装管', shift: '白班', quantity: 180 }],
  };
  const h = harness(t, { dailyProduction: true, originalTemplate: true, dailySettings: original });
  await h.ui.openTab('day');
  await h.click('每日导表配置');
  const detail = () => h.all().find((node) => node.className === 'lab-daily-keywords');
  const editField = (label, value) => {
    const input = h.all().find((node) => node['aria-label'] === label ||
      (node.tagName === 'input' && node.parent._text === label));
    assert(input, label);
    input.value = value;
    input.oninput();
  };
  assert.equal(detail().open, false);
  detail().open = true;
  detail().ontoggle();
  assert.match(detail().textContent, /07:00.*使用示例报表的默认项目/);
  await h.click('编辑日报标题与关键词');
  if (M.defaultRateKeywords?.().length) {
    await h.click('载入示例项目');
    assert.equal(h.all().filter((node) => /^项目名称（规则 /.test(node['aria-label'] || '')).length,
      M.defaultRateKeywords().length);
    await h.click('改用默认项目');
  }
  editField('日报标题后缀', '装管人员对照');
  await h.click('添加项目规则');
  editField('项目名称（规则 1）', 'MPO并纤反');
  editField('关键词（规则 1）', 'MPO "并纤 反"');
  await h.click('添加项目规则');
  editField('项目名称（规则 2）', 'MPO并纤反');
  editField('关键词（规则 2）', 'MMC "错码');
  await h.click('保存日报标题与关键词');
  assert.match(detail().textContent, /第 2 行：请为带空格的关键词配对使用双引号/);
  await h.click('导出每日目标 Excel');
  await h.click('核对不良率数据与折线图');
  assert(!h.calls.some(({ body }) => ['exportOriginalReport', 'previewDailyRate'].includes(body?.action)));
  editField('关键词（规则 2）', 'MPO 并反');
  await h.click('保存日报标题与关键词');
  const asSaved = h.config().dailyReports.bi;
  assert.equal(asSaved.dailyTitle, '装管人员对照');
  assert.deepEqual(asSaved.rateKeywords, [
    { label: 'MPO并纤反', keywords: ['MPO', '并纤 反'] },
    { label: 'MPO并纤反', keywords: ['MPO', '并反'] },
  ]);
  assert.deepEqual(asSaved.reasonGroups, original.reasonGroups);
  assert.deepEqual(asSaved.manualProduction, original.manualProduction);
  assert.equal(asSaved.productionId, 'production');
  await h.click('完成配置');
  await h.click('每日导表配置');
  assert.equal(detail().open, false);
  detail().open = true;
  detail().ontoggle();
  assert.match(detail().textContent, /装管人员对照.*自定义 2 条规则/);
  await h.click('编辑日报标题与关键词');
  const remove = h.all().find((node) => node['aria-label'] === '移除第 2 条项目规则');
  await remove.onclick();
  assert(!h.all().some((node) => node['aria-label'] === '项目名称（规则 2）'));
  await h.click('取消关键词编辑');
  assert.deepEqual(h.config().dailyReports.bi.rateKeywords, asSaved.rateKeywords);
  await h.click('导出每日目标 Excel');
  await h.saveDatedReport();
  assert(h.calls.some(({ body }) => body?.action === 'exportOriginalReport'));
});

test('decision-reason report previews missing production without enabling automatic fill', async (t) => {
  const scope = '判定时间按 07:00 划分业务日；产量未填写，可在导出的 Excel 中填写。';
  const h = harness(t, { originalTemplate: true,
    dailySettings: { chartLayout: 'reason-columns', includeRate: false },
    ratePreview: { title: '日报不良率', scope, trend: [
      { label: '2026-09-19', quantity: 2, production: null, rate: null, rateReason: '产量未填写' },
      { label: '2026-09-20', quantity: 3, production: null, rate: null, rateReason: '产量未填写' },
    ] },
  });
  await h.ui.openTab('day');
  const query = h.calls.findLast(({ body }) => body?.action === 'analyze').body.query;
  await h.click('每日导表配置');
  assert.equal(h.config().dailyReports.bi?.includeRate, false);
  assert(!h.all().some((node) => node.tagName === 'select' && node.parent._text === '折线图汇总周期'));
  await h.click('核对不良率数据与折线图');
  const request = h.calls.findLast(({ body }) => body?.action === 'previewDailyRate').body;
  assert.deepEqual(request.query.filters, query.filters);
  assert.equal(request.query.start, '2026-09-20');
  assert.equal(request.weekToDate, true);
  const preview = h.all().find((node) => node.id === 'labDailyRatePreview');
  assert.match(preview.textContent, /判定时间按 07:00.*产量未填写/);
  assert.match(preview.textContent, /先核对下方不良数和产量说明/);
  assert(preview.children.some((node) => node.className === 'lab-table-scroll'));
  assert(!preview.textContent.includes('0.00%'), 'missing denominator is never represented as zero');
  const enable = h.all().find((node) => node.type === 'checkbox' && node.parent.textContent.includes('用已确认的产量'));
  enable.checked = true;
  await enable.onchange();
  assert(h.all().some((node) => node.tagName === 'select' && node.parent._text === '自动产量匹配口径'));
  assert(!h.all().some((node) => node.tagName === 'input' && node.parent._text === '折线图标题'));
});

test('daily manual production suggestions remain blank and saved values stay separate from source binding', async (t) => {
  const farDate = { date: '2026-09-18', process: '装管', shift: '白班', quantity: 180 };
  const h = harness(t, {
    dailyProduction: true,
    originalTemplate: true,
    dailySettings: { includeRate: true, manualProduction: [farDate] },
    dailyCohorts: [{ date: '2026-09-20', process: '装管', shift: '晚班', quantity: 5 }],
  });
  await h.ui.openTab('day');
  const applied = h.calls.filter((x) => x.body?.action === 'analyze').at(-1).body;
  await h.click('每日导表配置');
  const mode = h.all().find((n) => n.tagName === 'select' && n.parent._text === '产量录入方式');
  mode.value = 'manual';
  await mode.onchange();
  assert(h.root.textContent.includes('另有 1 行不在当前范围'));
  await h.click('按当前筛选带出日期和班次');
  const request = h.calls.find((x) => x.body?.action === 'dailyProductionCohorts').body;
  assert.deepEqual(request.query.filters, applied.query.filters);
  assert.equal(request.query.end, '2026-09-20');
  const input = h.all().find((n) => n['aria-label'] === '实际产量（第 1 行）');
  assert.equal(input.value, '', 'defect amount must remain a reference');
  await h.click('按当前筛选带出日期和班次');
  assert.equal(h.all().filter((n) => n['aria-label']?.startsWith('实际产量（')).length, 1);
  const edit = h.all().find((n) => n['aria-label'] === '实际产量（第 1 行）');
  edit.value = '120';
  edit.oninput();
  await h.click('导出每日目标 Excel');
  assert.equal(h.calls.some((x) => x.body?.action === 'exportOriginalReport'), false);
  await h.click('保存手填产量');
  assert.deepEqual(h.config().dailyReports.bi.manualProduction, [farDate,
    { date: '2026-09-20', process: '装管', shift: '晚班', quantity: 120 }]);
  assert.equal(h.config().dailyReports.bi.productionId, 'production');
  assert.equal(h.config().productionSource, '');
  const layout = h.all().find((n) => n.tagName === 'select' && n.parent._text === '总表图表排版');
  assert.equal(layout.value, 'readable');
  layout.value = 'hidden';
  await layout.onchange();
  await h.click('导出每日目标 Excel');
  await h.saveDatedReport();
  assert.equal(h.calls.some((x) => x.body?.action === 'exportOriginalReport'), true);
  assert.equal(h.config().dailyReports.bi.chartLayout, 'hidden');
});

test('decision-reason column layout remembers the setting and exports the applied reason filter', async (t) => {
  const h = harness(t, {
    mlightGuide: true, originalTemplate: true, importRun: true,
    originalExportResult: { recordCount: 2, chartLayout: 'reason-columns' },
  });
  const filters = [{ field: 'h_0000000000000010', op: 'in', values: ['CN_物料少穿/多穿', 'CN_MPO_装管反'], caseSensitive: false }];
  const query = { ...M.viewDefaults('day'), filters };
  await h.ui.openTab('day', { sourceId: 'bi', query, drill: true });
  await h.click('每日导表配置');
  const layout = () => h.all().find((n) => n.tagName === 'select' && n.parent._text === '总表图表排版');
  assert(layout().children.some((option) => option.value === 'reason-columns' && /按判定原因分表/.test(option.textContent)));
  layout().value = 'reason-columns';
  await layout().onchange();
  assert.match(h.root.textContent, /可把指定原因合到一张分类表/);
  assert.match(h.root.textContent, /每张分类表在总表对应一张完整簇状柱形图，包含全部姓名和独立系列/);
  assert.match(h.root.textContent, /人员日报每组一图/);
  assert.match(h.root.textContent, /总表含不良率折线，图表按横向 A4 排版/);
  await h.click('完成配置');
  await h.click('每日导表配置');
  assert.equal(layout().value, 'reason-columns');
  await h.click('导出每日目标 Excel');
  await h.saveDatedReport();
  const request = h.calls.findLast(({ body }) => body.action === 'exportOriginalReport').body;
  assert.deepEqual(request.query.filters, filters);
  assert.equal(h.config().dailyReports.bi.chartLayout, 'reason-columns');
  assert.match(h.root.textContent, /已导出总表 2 条。 已按判定原因分表/);
});

test('daily reason groups use the applied mapped reason column, preserve earlier groups and save exact assignments', async (t) => {
  const rawReasonColumn = 'h_0000000000000010';
  const earlier = { name: '历史分组', reasons: ['旧不良'] };
  const h = harness(t, {
    mlightGuide: true, originalTemplate: true, importRun: true,
    templateMaps: [{ id: 'reason-map', name: '按判定原因',
      sourceId: 'bi', columns: { 判定原因: rawReasonColumn } }],
    dailySettings: { chartLayout: 'reason-columns', reasonGroups: [earlier] },
  });
  const filters = [{ field: rawReasonColumn, op: 'in',
    values: ['CN_MPO_装管反', '断裂'], caseSensitive: false }];
  const query = { ...M.viewDefaults('day'), filters };
  await h.ui.openTab('day', { sourceId: 'bi', query, drill: true });
  await h.click('每日导表配置');
  const details = () => h.all().find((n) => n.className === 'lab-daily-reason-groups');
  assert.equal(details().open, false);
  assert.equal(h.calls.some(({ body }) => body.action === 'facets'), false);
  details().open = true;
  details().ontoggle();
  const button = (label) => h.all().find((n) => n.tagName === 'button' && n['aria-label'] === label);
  const option = (label) => h.all().find((n) => n.className === 'lab-check' && n.textContent === label)?.children[0];

  await button('编辑历史分组').onclick();
  assert.equal(option('旧不良').checked, true);
  await h.click('取消编辑');

  await h.click('添加分组');
  const request = h.calls.findLast(({ body }) => body.action === 'facets').body;
  assert.equal(request.field, rawReasonColumn);
  assert.equal(request.matchOp, 'contains');
  assert.equal(request.query.range, 'custom');
  assert.deepEqual(request.query.filters, filters);
  const name = h.all().find((n) => n._text === '工作表名称').children[0];
  name.value = '装管和断裂';
  name.oninput();
  for (const reason of filters[0].values) {
    const checkbox = option(reason);
    checkbox.checked = true;
    await checkbox.onchange();
  }
  await h.click('导出每日目标 Excel');
  assert.equal(h.calls.some(({ body }) => body.action === 'exportOriginalReport'), false);
  await h.click('保存分组');
  const next = { name: '装管和断裂', reasons: filters[0].values };
  assert.deepEqual(h.config().dailyReports.bi.reasonGroups, [earlier, next]);
  assert.equal(details().open, true);

  await h.click('添加分组');
  assert.equal(option('断裂（已在装管和断裂）').disabled, true);
  assert.equal(option('CN_MPO_装管反（已在装管和断裂）').disabled, true);
  await h.click('取消编辑');
  await button('移除历史分组').onclick();
  await h.click('完成配置');
  await h.click('每日导表配置');
  assert.equal(details().open, false);
  assert.deepEqual(h.config().dailyReports.bi.reasonGroups, [next]);
  await h.click('导出每日目标 Excel');
  await h.saveDatedReport();
  assert.deepEqual(h.calls.findLast(({ body }) => body.action === 'exportOriginalReport').body.query.filters, filters);
});

test('daily report manual reason binding and selected reasons persist after reopening the renderer settings', async (t) => {
  const column = 'h_0000000000000001';
  const h = harness(t, { mlightGuide: true, originalTemplate: true, importRun: true,
    dailySettings: { chartLayout: 'reason-columns', sheetReasons: ['CN_MPO_装管反'],
      reasonGroups: [{ name: '旧列分组', reasons: ['CN_MPO_装管反'] }] },
  });
  const filters = [{ field: column, op: 'in', values: ['断裂', '装管反'], caseSensitive: false }];
  await h.ui.openTab('day', { sourceId: 'bi', query: { ...M.viewDefaults('day'), filters }, drill: true });
  await h.click('每日导表配置');
  const bound = () => h.all().find((node) => node.tagName === 'select' && node.parent._text === '判定原因列');
  bound().value = column;
  await bound().onchange();
  await h.click('保存判定原因列');
  assert.equal(h.config().dailyReports.bi.reasonColumn, column);
  assert.equal(h.config().dailyReports.bi.sheetReasons, null);
  assert.deepEqual(h.config().dailyReports.bi.reasonGroups, []);
  await h.click('选择要分表的原因');
  await new Promise(setImmediate);
  const request = h.calls.findLast(({ body }) => body?.action === 'facets').body;
  assert.equal(request.field, column, 'the explicit column overrides the automatic 判定原因 match');
  assert.deepEqual(request.query.filters, filters);
  const option = (label) => h.all().find((node) =>
    node.className === 'lab-check' && node.textContent === label + '（1 条）')?.children[0];
  for (const value of ['断裂', '装管反']) {
    const checkbox = option(value);
    assert(checkbox, value);
    checkbox.checked = true;
    await checkbox.onchange();
  }
  await h.click('保存分表选择');
  assert.deepEqual(h.config().dailyReports.bi.sheetReasons, ['断裂', '装管反']);
  await h.click('完成配置');
  await h.click('每日导表配置');
  assert.equal(bound().value, column);
  assert.match(h.root.textContent, /已指定 2 项分表/);
  await h.click('选择要分表的原因');
  await new Promise(setImmediate);
  assert.equal(option('断裂').checked, true);
  assert.equal(option('装管反').checked, true);
  assert.equal(option('CN_MPO_装管反').checked, false);
  await h.click('取消');
  await h.click('导出每日目标 Excel');
  await h.saveDatedReport();
  assert.deepEqual(h.calls.findLast(({ body }) => body?.action === 'exportOriginalReport').body.query.filters, filters);
});

test('choosing an exported workbook in daily settings remembers its format for the selected source', async (t) => {
  const templatePath = 'C:/合成/旧分析报表.xlsx';
  const h = harness(t, { originalTemplate: true,
    pickedReport: { layoutOnly: true, fileName: '旧分析报表.xlsx', templatePath } });
  await h.ui.openTab('day');
  await h.click('每日导表配置');
  await h.click('选择目标模板');
  assert.equal(h.config().dailyReports.bi.templatePath, templatePath);
  assert.equal(h.config().dailyReports.bi.chartLayout, 'reason-columns');
  assert.match(h.root.textContent, /已记住模板：旧分析报表.xlsx/);
  await h.click('完成配置');
  await h.click('每日导表配置');
  const layout = h.all().find((n) => n.tagName === 'select' && n.parent._text === '总表图表排版');
  assert.equal(layout.value, 'reason-columns');
});

test('manual production reports duplicate rows and retains draft on closing', async (t) => {
  const h = harness(t, { originalTemplate: true, dailySettings: {
    productionMode: 'manual',
    manualProduction: [{ date: '2026-09-20', process: '装管', shift: '晚班', quantity: 12 }],
  } });
  await h.ui.openTab('day');
  await h.click('每日导表配置');
  await h.click('添加一行');
  for (const [label, value] of [['工序', '装管'], ['班次', '晚班'], ['实际产量', '0']]) {
    const input = h.all().find((n) => n['aria-label'] === `${label}（第 2 行）`);
    input.value = value;
    input.oninput();
  }
  await h.click('保存手填产量');
  assert(h.root.textContent.includes('重复，请合并为一行'));
  assert.equal(h.config().dailyReports.bi.manualProduction.length, 1);
  await h.click('完成配置');
  assert(h.root.textContent.includes('请先保存手填产量'));
  const remove = h.all().find((n) => n['aria-label'] === '移除第 1 行手填产量');
  await remove.onclick();
  await h.click('保存手填产量');
  assert.equal(h.config().dailyReports.bi.manualProduction[0].quantity, 0);
  await h.click('完成配置');
  assert.equal(h.all().some((n) => n.tagName === 'dialog'), false);
});

test('export mapping presents actual template header names and isolates schemes to the source', async (t) => {
  const h = harness(t);
  await h.ui.openTab('day');
  await h.click('配置导出列映射');
  assert(h.all().some((node) => node.tagName === 'td' && node.textContent === '判定原因'));
  assert(h.root.textContent.includes('当前数据源的列'));
});

test('daily rate preview discards a response after its settings change', async (t) => {
  let release, started;
  const pending = new Promise((resolve) => { release = resolve; });
  const entered = new Promise((resolve) => { started = resolve; });
  const h = harness(t, { dailyProduction: true, originalTemplate: true,
    previewGate: async () => { started(); await pending; } });
  await h.ui.openTab('day');
  await h.click('每日导表配置');
  const enable = h.all().find((n) => n.type === 'checkbox' && n.parent.textContent.includes('附加不良率'));
  enable.checked = true;
  await enable.onchange();
  const task = h.click('核对不良率数据与折线图');
  await entered;
  const title = h.all().find((n) => n.tagName === 'input' && n.parent.textContent.includes('折线图标题'));
  title.value = '修改后的标题';
  await title.onchange();
  release();
  await task;
  assert.equal(h.all().find((n) => n.id === 'labDailyRatePreview').textContent, '');
  assert(h.root.textContent.includes('配置已改变，请重新核对'));
});

test('switching production sources cancels a pending daily-only binding', async (t) => {
  const h = harness(t, { dailyProduction: true, secondProduction: true, importRun: true, breakdown: true });
  await h.ui.openTab('day');
  await h.click('每日导表配置');
  await h.click('核对产量表头与数值');
  await h.click('另一产量表 · 产量');
  const confirm = h.all().find((n) => n.type === 'checkbox' && n.parent.textContent.includes('已核对字段'));
  confirm.checked = true;
  await confirm.onchange();
  await h.click('确认映射并保存来源');
  await h.ui.flush();
  assert.equal(h.config().dailyReports.bi.productionId, 'production');
  assert.equal(h.config().productionSource, 'production-b');
});

test('BI homepage shortcuts open source/report tabs directly and keep period navigation valid', async (t) => {
  const h = harness(t);
  await h.ui.openTab('sources');
  assert.equal(h.button('数据源与导入')['aria-current'], 'true');
  const bar = h.all().find((n) => n.className === 'lab-workbench-bar');
  assert.equal(bar.children[1].className, 'test-bi-tools');
  await h.ui.flush();
  assert.equal(h.config().tab, 'sources');
  assert.equal(
    h.calls.filter((x) => x.body?.action === 'analyze').length,
    0,
    'opening import must not first analyze the previous tab',
  );
  await h.ui.openTab('report');
  await h.ui.flush();
  assert.equal(h.config().tab, 'report');
  await h.ui.openTab('analysis');
  await h.ui.flush();
  assert(['day', 'week', 'month'].includes(h.config().tab));
  assert(h.calls.some((x) => x.body?.action === 'analyze'));
  await h.click('每周');
  await h.click('横向A4报告');
  await h.click('分析与筛选');
  await h.ui.flush();
  assert.equal(h.config().tab, 'week');
  assert.equal(h.button('每周')['aria-current'], 'true');
  assert.equal(h.button('重试保存').hidden, true);
  assert.equal(h.all().find((n) => n.id === 'labSaveFeedback').hidden, true);
  assert.equal(
    h.all().find((n) => n.tagName === 'details' && n.children[0]?._text === '详细配置').open,
    false,
  );
});

function openGuidedAnalysisFilters(pointer) {
  assert.equal(pointer.tagName, 'summary');
  assert.equal(pointer['aria-label'], '筛选条件');
  const filters = pointer.parent;
  assert.equal(filters.open, false);
  filters.open = true;
  filters.ontoggle();
}

test('yesterday is a real query that preserves filters and gaps are shown as missing', async (t) => {
  const h = harness(t, { breakdown: true, yesterdayMissing: true });
  await h.ui.openTab('day');
  const before = h.calls.findLast(({ body }) => body?.action === 'analyze').body;
  assert.equal(before.query.range, 'calendarDay');
  await h.click('上一日');
  const after = h.calls.findLast(({ body }) => body?.action === 'analyze').body;
  assert.equal(after.query.range, 'yesterday');
  assert.deepEqual(after.query.filters, before.query.filters);
  assert.match(h.root.textContent, /2026-11-24 没有已导入的数据/);
  const quantity = h.all().find((node) => node['data-metric'] === 'quantity');
  assert.match(quantity?.textContent || '', /所选日期缺少已导入的数据/);
});

test('daily navigation keeps calendar dates while comparison can use an earlier available day', async (t) => {
  const h = harness(t, { chartAnalysis({ query }) {
    if (query.range === 'custom')
      return { range: { start: query.start, end: query.end }, coverage: { days: 0 }, quantity: 0, recordCount: 0 };
    const priorNavigation = query.range === 'yesterday';
    const day = priorNavigation ? '2026-11-26' : '2026-11-27';
    return {
      range: { start: day, end: day },
      coverage: { days: priorNavigation ? 0 : 1 },
      comparison: { start: '2026-11-25', end: '2026-11-25', quantity: 2, change: priorNavigation ? null : 3 },
    };
  } });
  const shownDate = () => h.all().find((node) => node.id === 'labPeriodContext')?.textContent;
  await h.ui.openTab('day');
  assert.equal(shownDate(), '2026-11-27');
  assert.match(h.root.textContent, /较2026-11-25 \+3/);
  assert.equal(h.config().sharedAnalysis.query.range, 'calendarDay');
  await h.click('上一日');
  assert.equal(shownDate(), '2026-11-26');
  assert.match(h.root.textContent, /2026-11-26 没有已导入的数据/);
  assert.match(h.root.textContent, /对比日 2026-11-25 2/);
  assert.equal(h.config().sharedAnalysis.query.range, 'yesterday');
  await h.click('返回本日');
  assert.equal(shownDate(), '2026-11-27');
  await h.ui.openTab('day', { sourceId: 'bi', query: {
    ...M.viewDefaults('day'), range: 'custom', start: '2026-11-26', end: '2026-11-26',
  }, drill: true });
  assert.equal(shownDate(), '2026-11-26');
  assert.doesNotMatch(h.root.textContent, /对比日 2026-11-25/);
});

test('daily fallback keeps the target business day and requires explicit confirmation for an older Excel', async (t) => {
  const day = '2026-11-22';
  const target = '2026-11-25';
  const displayed = { start: day, end: day };
  const h = harness(t, {
    originalTemplate: true,
    importRun: true,
    historyGuide: true,
    chartAnalysis({ query }) {
      return query.range === 'calendarDay'
        ? { range: displayed, dateFallback: { requestedDate: target, date: day }, coverage: { days: 1 } }
        : { range: { start: query.start, end: query.end }, coverage: { days: 0 }, recordCount: 0 };
    },
  });
  const request = (action) => h.calls.findLast(({ body }) => body?.action === action).body;
  await h.ui.openTab('day');
  assert.equal(request('analyze').fallbackLatestDay, true);
  assert.equal(h.config().sharedAnalysis.query.range, 'calendarDay');
  const applied = { ...request('analyze').query, range: 'custom', ...displayed };
  assert.equal(h.all().find((node) => node.id === 'labPeriodContext').textContent, day + '（已回查）');

  const history = h.all().find((node) => node.id === 'labHistorySummary').parent;
  history.open = true;
  await history.ontoggle();
  assert.deepEqual(request('historyComparison').query, applied);
  assert.equal(request('historyComparison').comparePreviousCoveredDay, true);

  await h.click('按原表导出 Excel');
  const confirmation = h.all().find((node) => node['aria-label'] === '确认导出业务日');
  assert.match(confirmation.textContent, /2026-11-25.*2026-11-22/);
  assert.equal(h.calls.some(({ body }) => body?.action === 'exportOriginalReport'), false);
  await h.click('导出 ' + day);
  assert.deepEqual(request('exportOriginalReport').query, applied);
  await h.click('快捷导出 Excel');
  assert.equal(h.calls.some(({ body }) => body?.action === 'exportQuickReport'), false);
  await h.click('导出 ' + day);
  assert.deepEqual(request('exportQuickReport').query, applied);
  await h.click('导出一周不良排行');
  assert.match(h.root.textContent, /2026-11-23 至 2026-11-29/);
  await h.click('取消');
  await h.click('批量导出每日日报');
  assert.equal(h.all().find((node) => node['aria-label'] === '开始业务日').value, '2026-11-23');
  assert.equal(h.all().find((node) => node['aria-label'] === '结束业务日').value, '2026-11-29');
  await h.click('关闭');
  await h.click('查看目标日');
  assert.equal(request('analyze').query.start, target);
  assert.equal(request('analyze').fallbackLatestDay, undefined);
  assert.equal(h.all().find((node) => node.id === 'labPeriodContext').textContent, target);
});

test('saved date ranges stay in place and the previous button changes only the date selection', async (t) => {
  const filters = [{ field: 'process', op: 'in', values: ['装管'], caseSensitive: false }];
  const h = harness(t, { breakdown: true, savedDailyQuery: { ...M.viewDefaults('day'),
    range: 'recent14', filters } });
  await h.ui.openTab('day');
  assert.deepEqual(h.calls.findLast(({ body }) => body?.action === 'analyze').body.query,
    { ...M.viewDefaults('day'), range: 'recent14', filters });
  await h.click('上一日');
  assert.deepEqual(h.calls.findLast(({ body }) => body?.action === 'analyze').body.query,
    { ...M.viewDefaults('day'), range: 'yesterday', filters });
  await h.click('每日');
  assert.deepEqual(h.calls.findLast(({ body }) => body?.action === 'analyze').body.query,
    { ...M.viewDefaults('day'), filters });
  await h.click('每周');
  await h.click('上一周');
  await h.click('返回本周');
  await h.click('每月');
  await h.click('上一月');
  await h.click('返回本月');
  assert.deepEqual(h.calls.filter(({ body }) => body?.action === 'analyze').slice(-8).map(({ body }) => body.query.range),
    ['yesterday', 'calendarDay', 'calendarWeek', 'previousWeek', 'calendarWeek', 'calendarMonth', 'previousMonth', 'calendarMonth']);
});

test('reopening BI preserves the selected previous range and its filters', async (t) => {
  const filters = [{ field: 'defect', op: 'in', values: ['装管反'], caseSensitive: false }];
  const h = harness(t, { savedDailyQuery: { ...M.viewDefaults('day'), range: 'yesterday', filters } });
  await h.ui.openTab('day');
  assert.deepEqual(h.calls.findLast(({ body }) => body?.action === 'analyze').body.query,
    { ...M.viewDefaults('day'), range: 'yesterday', filters });
  assert.equal(h.button('返回本日')['aria-pressed'], 'true');
});

test('rapid period changes keep the latest range and finish before the homepage reads the shared scope', async (t) => {
  let releaseWeekly;
  let startedWeekly;
  const weeklyStarted = new Promise((resolve) => { startedWeekly = resolve; });
  const h = harness(t, { async waitAnalyze(body) {
    if (body.query.range !== 'calendarWeek') return;
    await new Promise((resolve) => {
      releaseWeekly = resolve;
      startedWeekly();
    });
  } });
  await h.ui.openTab('day');
  const weekly = h.click('每周');
  await weeklyStarted;
  const node = (id) => h.all().find((element) => element.id === id);
  let priorWeekly, monthly, readyAtHome;
  try {
    assert.equal(node('labBody').inert, false);
    assert.equal(node('labAnalysisContent').inert, true);
    assert.equal(node('labAnalysisSource').inert, true);
    priorWeekly = h.click('上一周');
    monthly = h.click('每月');
    await Promise.resolve();
    assert.equal(node('labPeriodContext').textContent, '等待切换至每月…');
    h.ui.deactivate();
    readyAtHome = h.ui.whenScopeReady().then(() => h.config().sharedAnalysis);
  } finally {
    releaseWeekly();
  }

  await Promise.all([weekly, priorWeekly, monthly]);
  assert.deepEqual(h.calls.filter(({ body }) => body?.action === 'analyze')
    .map(({ body }) => body.query.range), ['calendarDay', 'calendarWeek', 'calendarMonth']);
  const shared = await readyAtHome;
  assert.equal(shared.period, 'month');
  assert.equal(shared.query.range, 'calendarMonth');
  assert.equal(h.saved.some(({ data }) => data.sharedAnalysis?.period === 'week'), false);
  assert.equal(node('labAnalysisContent').inert, false);
});

test('expiry after a workspace clears discards queued period switches', async (t) => {
  let started;
  let release;
  const startedQuery = new Promise((resolve) => { started = resolve; });
  const h = harness(t, { async waitAnalyze(body) {
    if (body.query.range !== 'calendarWeek') return;
    await new Promise((resolve) => {
      release = resolve;
      started();
    });
  } });
  await h.ui.openTab('day');
  const weekly = h.click('每周');
  await startedQuery;
  const monthly = h.click('每月');
  await Promise.resolve();
  h.ui.clear();
  release();
  await Promise.all([weekly, monthly]);
  assert.deepEqual(h.calls.filter(({ body }) => body?.action === 'analyze')
    .map(({ body }) => body.query.range), ['calendarDay', 'calendarWeek']);
  assert.equal(h.root.children.length, 0);
});

test('keyboard-selected period and previous-period buttons retain focus when results arrive', async (t) => {
  const h = harness(t, { realPeriodSwitch: true });
  await h.ui.openTab('day');
  const daily = h.button('每日');
  daily.focus();
  daily.onkeydown({ key: 'ArrowRight', preventDefault() {} });
  await h.ui.whenScopeReady();
  assert.equal(h.activeElement(), h.button('每周'));
  const previous = h.button('上一周');
  previous.focus();
  await previous.onclick({ detail: 0 });
  assert.equal(h.activeElement(), h.button('返回本周'));
});

test('quantity shows the matched comparison dates or the reason a comparison is unavailable', async (t) => {
  const comparison = { start: '2026-08-01', end: '2026-08-19', change: 2 };
  const h = harness(t, { comparison });
  await h.ui.openTab('day');
  const quantity = () => h.all().find((node) => node['data-metric'] === 'quantity').textContent;
  assert.match(quantity(), /较2026-08-01 至 2026-08-19 \+2/);
  comparison.change = null;
  comparison.reason = '对比区间缺少判定记录';
  await h.click('每日');
  assert.match(quantity(), /对比区间缺少判定记录/);
});

test('homepage changes are published without reopening BI and keep source, period, filters and date', async (t) => {
  const filters = [{ field: 'defect', op: 'in', values: ['装管反'], caseSensitive: false }];
  const h = harness(t, { savedDailyQuery: { ...M.viewDefaults('day'), filters } });
  assert.equal(await h.ui.syncFromHome('day', { range: 'yesterday' }), true);
  assert.equal(h.calls.filter(({ body }) => body?.action === 'analyze').length, 0);
  assert.deepEqual(h.config().sharedAnalysis, {
    sourceId: 'bi', period: 'day', query: { ...M.viewDefaults('day'), range: 'yesterday', filters },
  });
  await h.ui.openTab('analysis');
  const mostRecentQuery = () => h.calls.findLast(({ body }) => body?.action === 'analyze').body.query;
  assert.deepEqual(mostRecentQuery(), h.config().sharedAnalysis.query);
  h.ui.deactivate();
  await h.ui.syncFromHome('month', { range: 'previousMonth' });
  await h.ui.openTab('analysis');
  assert.equal(mostRecentQuery().range, 'previousMonth');
  assert.equal(h.config().sharedAnalysis.period, 'month');
  assert.equal(h.button('返回本月')['aria-pressed'], 'true');
});

test('history walkthrough points to the real query, filters and comparison without clicking them', async (t) => {
  const h = harness(t, { mlightGuide: true, breakdown: true, responsibleHeader: true, historyGuide: true });
  const pointer = () => h.all().find((node) => node['data-guide-cursor'] === '');
  await h.ui.openTab('day');
  const requests = h.calls.length;
  await h.click('查昨天与对比变化引导');
  assert.equal(h.calls.length, requests);
  assert.equal(pointer()?.id, 'labFindYesterday');
  await pointer().onclick();
  assert.equal(h.calls.findLast(({ body }) => body?.action === 'analyze').body.query.range, 'yesterday');
  openGuidedAnalysisFilters(pointer());
  assert.equal(pointer()?.['aria-label'], '筛选 责任工序');
  await h.click('跳过工序筛选');
  assert.equal(pointer()?.['aria-label'], '筛选 判定原因');
  await h.click('跳过不良项筛选');
  assert.equal(pointer()?.id, 'labHistorySummary');
  assert.ok(!h.calls.some(({ body }) => body?.action === 'historyComparison'));
  const section = pointer().parent;
  section.open = true;
  await section.ontoggle();
  assert.equal(pointer()?.id, 'labHistoryDay');
  await pointer().onclick();
  assert.equal(pointer()?.id, 'labHistoryEmployee');
  await pointer().onclick();
  assert.equal(pointer()?.id, 'labHistoryFirstDetails');
  await pointer().onclick();
  assert.equal(pointer()?.id, 'labHistoryExport');
  assert.ok(!h.calls.some(({ body }) => body?.action === 'exportHistoryComparison'));
  await pointer().onclick();
  const scope = h.calls.findLast(({ body }) => body?.action === 'exportHistoryComparison').body;
  const analyzed = h.calls.findLast(({ body }) => body?.action === 'analyze').body;
  assert.equal(scope.anchor, '2026-11-24');
  assert.deepEqual(scope.query, analyzed.query);
  assert.equal(scope.dimension, undefined);
  assert.equal(scope.period, undefined);
  assert.match(h.root.textContent, /对比 Excel 已保存/);
});

test('BI shows matching metrics and charts before expanded controls, keeping selected filters readable', async (t) => {
  const h = harness(t, { breakdown: true });
  const filters = () => h.all().find((node) => node.className === 'lab-analysis-filters');
  const chartGrid = () => h.all().find((node) => node.className === 'lab-custom-panels');
  const metrics = () => h.all().find((node) => node.className === 'lab-metrics lab-analysis-metrics');
  await h.ui.openTab('day');
  assert.equal(filters().open, false);
  assert.equal(filters().firstChild['aria-describedby'], 'labSelectedFilters');
  assert.equal(h.button('查询').parent.parent.parent, filters());
  const content = metrics().parent.children;
  assert(content.indexOf(metrics()) < content.indexOf(chartGrid()));
  assert(content.indexOf(chartGrid()) <
    content.findIndex((node) => node.className === 'lab-advanced'));
  assert(content.indexOf(chartGrid()) <
    content.findIndex((node) => node.className === 'lab-panel lab-breakdown'));
  filters().open = true;
  filters().ontoggle();
  await h.beginCombinedCondition();
  const option = h.all().find((node) => node.tagName === 'input' && node.type === 'checkbox' &&
    node.parent.textContent.includes('装管反'));
  assert(option);
  option.checked = true;
  await option.onchange();
  await h.applyCombinedCondition();
  assert.equal(filters().open, true);
  assert.match(filters().firstChild.textContent, /装管反/);
  filters().open = false;
  filters().ontoggle();
  await h.click('每周');
  assert.equal(filters().open, false);
  assert.doesNotMatch(filters().firstChild.textContent, /装管反/);
});

test('virtual cursor follows real import and export controls; failure keeps the current step', async (t) => {
  const columns = [
    { id: 'h_0000000000000001', label: '报告异常代码', type: 'text' },
    { id: 'h_0000000000000002', label: '报告时间', type: 'date' },
  ];
  const h = harness(t, { liveGuide: true, importRun: true, inspect: {
    name: '测试.xlsx', sheet: 'container', sheets: ['container'], headerRow: 1, rowCount: 2,
    schema: 'guide', confidence: {}, preview: [], columns,
    mapping: { defect: columns[0].id, date: columns[1].id },
  } });
  const target = (text) => {
    const nodes = h.all().filter((node) => node['data-guide-cursor'] === '');
    assert.equal(nodes.length, 1);
    assert.ok(nodes[0].textContent.includes(text), nodes[0].textContent);
    return nodes[0];
  };
  const submitted = () => h.calls.filter(({ body }) =>
    ['pick', 'inspect', 'scan', 'import', 'export'].includes(body?.action));
  await h.ui.openTab('day');
  const requests = h.calls.length;
  await h.click('从导入开始');
  target('数据源与导入');
  assert.equal(h.config().tab, 'day');
  assert.equal(h.calls.length, requests);
  await h.click('数据源与导入');
  target('添加BI文件夹');
  assert.equal(submitted().length, 0);
  await h.click('BI不良数据 · 不良');
  target('选择文件夹');
  await h.click('选择文件夹');
  target('识别最新文件表头');
  await h.click('识别最新文件表头');
  assert.match(h.root.textContent, /文件被 Excel 占用/);
  target('识别最新文件表头');
  await h.click('识别最新文件表头');
  target('导入列');
  await h.click('确认映射并保存来源');
  target('导入列');
  const confirm = h.all().find(
    (node) => node.tagName === 'input' && node.type === 'checkbox' &&
      node.parent.textContent.includes('已核对字段'),
  );
  confirm.checked = true;
  await confirm.onchange();
  target('确认映射并保存来源');
  await h.click('确认映射并保存来源');
  target('扫描文件');
  await h.click('扫描文件');
  target('导入目录内符合映射的文件');
  await h.click('导入目录内符合映射的文件');
  target('重试此文件');
  await h.click('重试此文件');
  target('分析与筛选');
  await h.click('分析与筛选');
  openGuidedAnalysisFilters(target('筛选条件'));
  target('查询');
  await h.click('查询');
  const reason = target('全部 ▾');
  await reason.onclick();
  assert.equal(target('').className, 'lab-filter-guide-search');
  const option = h.all().find(
    (node) => node.tagName === 'input' && node.type === 'checkbox' &&
      node.parent.textContent.includes('装管反'),
  );
  option.checked = true;
  await option.onchange();
  target('应用筛选');
  await h.click('应用筛选');
  const reports = target('报表与导出').parent;
  assert.equal(reports.open, false);
  reports.open = true;
  reports.ontoggle();
  target('加入当前图表到报告');
  await h.click('加入当前图表到报告');
  target('横向A4报告');
  await h.click('横向A4报告');
  target('预览横向A4');
  await h.click('预览横向A4');
  const formats = target('导出报告').parent;
  assert.equal(formats.open, false);
  formats.open = true;
  formats.ontoggle();
  target('导出Excel');
  await h.click('导出Excel');
  assert.match(h.root.textContent, /导出文件已保存/);
  await h.click('关闭引导');
  assert(!h.all().some((node) => node['data-guide-cursor'] === ''));
});

test('retry selects only the failed file and preserves other import results', async (t) => {
  const h = harness(t, { importRun: true });
  await h.ui.activate();
  await h.ui.openTab('sources');
  await h.click('BI不良数据 · 不良');
  await h.click('扫描文件');
  await h.click('导入目录内符合映射的文件');
  assert.match(h.root.textContent, /1 个文件未导入/);
  await h.click('重试此文件');
  const last = h.calls.filter(({ body }) => body?.action === 'import').at(-1).body;
  assert.deepEqual(last.names, ['占用.xlsx']);
  assert.match(h.root.textContent, /已就绪.xlsx已导入4 行/);
  assert.match(h.root.textContent, /占用.xlsx已导入2 行/);
});

test('import shows a renamed duplicate file and cross-batch row overlap separately', async (t) => {
  const h = harness(t, { importRun: true, repeatImport: {
    importedRows: 3, duplicateFiles: 1, duplicateRows: 2, matchingKeyRows: 0, files: [
      { name: '改名文件.xlsx', rows: 0, status: '跳过重复文件', warning: '文件内容与已导入的「原文件.xlsx」相同，未再次登记。' },
      { name: '部分重叠.xlsx', rows: 3, status: '已导入', warning: '有 2 行与已生效批次的记录重复，分析只计算一次。' },
    ],
  } });
  await h.ui.activate();
  await h.ui.openTab('sources');
  await h.click('BI不良数据 · 不良');
  await h.click('扫描文件');
  await h.click('导入目录内符合映射的文件');
  assert.match(h.root.textContent, /本次接收 3 行。跳过 1 个内容相同的文件。2 行与已有记录重复，分析未重复计入。/);
  assert.match(h.root.textContent, /改名文件.xlsx跳过重复文件文件内容与已导入的「原文件.xlsx」相同/);
  assert.match(h.root.textContent, /部分重叠.xlsx已导入3 行。有 2 行/);
});

test('a chart split on empty defects applies an empty filter', async (t) => {
  const h = harness(t, { blankChart: true });
  await h.ui.activate();
  await h.click('按不良项拆分加入报告');
  const blank = h.all().find(
    (n) => n.tagName === 'input' && n.type === 'checkbox' && n.parent.textContent.includes('（空白）'),
  );
  assert(blank);
  blank.checked = true;
  await blank.onchange();
  await h.click('加入报告');
  await h.ui.flush();
  assert.deepEqual(h.config().report.charts[0].query.filters.at(-1),
    { field: 'defect', op: 'empty', values: [], caseSensitive: false });
});

test('native Excel export freezes the currently displayed BI date range and query', async (t) => {
  const h = harness(t, { originalTemplate: true });
  await h.ui.activate();
  const analyzed = h.calls.filter(({ body }) => body?.action === 'analyze').at(-1).body;
  await h.click('按原表导出 Excel');
  const request = h.calls.find(({ body }) => body?.action === 'exportOriginalReport').body;
  assert.equal(request.sourceId, analyzed.sourceId);
  assert.equal(request.revision, 1);
  assert.deepEqual(request.query, {
    ...analyzed.query, range: 'custom', start: '2026-09-19', end: '2026-09-20',
  });
  assert.match(h.root.textContent, /已导出总表 2 条/);
});

test('a source without template columns offers A4 export through the report', async (t) => {
  const h = harness(t);
  await h.ui.activate();
  assert(h.button('加入当前图表到报告'));
  assert(!h.all().some((n) => n.tagName === 'button' && n.textContent === '按原表导出 Excel'));
});

test('BI keeps one import guide, groups export actions and puts the A4 preview directly after its toolbar', async (t) => {
  const h = harness(t, { importRun: true, originalTemplate: true, liveGuide: true });
  await h.ui.openTab('sources');
  assert(h.button('从导入开始'));
  assert(!h.all().some((node) => node.tagName === 'button' && node.textContent === '导入实操引导'));
  await h.ui.openTab('day');
  const groups = h.all().find((node) => node.className === 'lab-export-groups');
  assert.equal(groups.children[0].children[0].textContent, 'Excel 表格');
  assert.match(groups.children[0].textContent, /按原表导出 Excel/);
  assert.equal(groups.children[1].children[0].textContent, '横向 A4 图表');
  assert.match(groups.children[1].textContent, /加入当前图表到报告/);
  await h.click('每日导表配置');
  assert(!h.all().some((node) => node.tagName === 'button' && node.textContent === '选择明细导出列'));
  assert(h.button('配置原表对应列'));
  await h.click('完成配置');
  await h.click('加入当前图表到报告');
  await h.ui.openTab('report');
  await h.click('预览横向A4');
  const preview = h.all().find((node) => node.id === 'labReportPreview');
  assert.equal(preview['aria-label'], '横向 A4 预览');
  const sequence = preview.parent.children;
  assert.equal(sequence[sequence.indexOf(preview) + 1].className, 'lab-report-list');
  await h.click('导出PDF');
  assert.match(h.root.textContent, /PDF 报告已导出/);
});

test('a filter applied from a table column pins it and single-page pagination is disabled', async (t) => {
  const h = harness(t, { pinColumns: true });
  const raw = 'h_0000000000000011';
  await h.ui.openTab('day');
  assert(h.button('上一页').disabled && h.button('下一页').disabled);
  assert(!h.all().some((node) => node['data-filter-field'] === raw));
  const button = h.all().find((node) => node['aria-label'] === '筛选列 楼层');
  await button.onclick();
  const value = h.all().find((node) => node.type === 'checkbox' && node.parent.textContent.includes('BK5F'));
  value.checked = true;
  await value.onchange();
  await h.click('应用筛选');
  assert(h.all().some((node) => node['data-filter-field'] === raw));
  assert(h.config().quickFilterFields.bi.includes(raw));
});

test('A4 charts default to quantity and support independently mixed metrics', async (t) => {
  const h = harness(t);
  await h.ui.activate();
  const controls = (label) =>
    h.all().filter((n) => n.tagName === 'select' && n.parent?._text === label);
  const set = async (control, value) => {
    assert.ok(control);
    control.value = value;
    await control.onchange();
  };
  await set(controls('指标')[0], 'rate');
  await h.click('加入当前图表到报告');
  await h.ui.openTab('report');
  await h.ui.flush();
  assert.equal(h.config().report.charts[0].metric, 'quantity');
  await h.click('复制图表');
  await set(controls('图表指标')[1], 'rows');
  await set(controls('图表维度')[1], 'date');
  await h.ui.flush();
  assert.deepEqual(
    h.config().report.charts.map((chart) => chart.metric),
    ['quantity', 'rows'],
  );
  assert.equal(h.config().report.charts[1].dimension, 'date');
  await set(controls('图表指标')[0], 'rate');
  await h.click('将报告中的不良率图改为数量图');
  await h.ui.flush();
  assert.deepEqual(
    h.config().report.charts.map((chart) => chart.metric),
    ['quantity', 'rows'],
  );
});

test('BI group drill shows source values in rows and keeps the date and filters when paging', async (t) => {
  const sourceRecords = Array.from({ length: 26 }, (_, index) => ({
    file: '内部明细源.xlsx',
    row: 42 + index,
    date: index ? '2026-09-19' : '2026-09-20',
    quantity: index ? 0 : 5,
    values: {
      h_0000000000000001: '装管反',
      h_0000000000000002: index ? '2026-09-20 06:59:59' : '2026-09-20 08:30:00',
      h_0000000000000003: '装管',
      h_0000000000000004: index ? 0 : 5,
      h_0000000000000005: index === 1 ? '' : '甲员',
      h_0000000000000006: `WO-${String(index + 1).padStart(3, '0')}`,
    },
  }));
  const rowDrilldown = { revision: 1, records: sourceRecords };
  const h = harness(t, { breakdown: true, responsibleHeader: true, importRun: true, rowDrilldown });
  const request = () => h.calls.findLast(({ body }) => body?.action === 'analyze').body;
  const drawer = () => h.all().find((node) => node['aria-label'] === '来源明细');
  const children = (node) => [node, ...node.children.flatMap(children)];
  const table = () => children(drawer()).find((node) => node.tagName === 'table');
  const records = () => table().children.find((node) => node.tagName === 'tbody').children;
  const text = (node) => node.children.map((cell) => cell.textContent);
  await h.ui.activate();
  assert(h.button('责任工序 · 全部 ▾'));
  const rankings = h.all().filter((node) => node.className === 'lab-ranking-panel');
  assert.deepEqual(rankings.map((node) => node['aria-label']), ['责任工序排行', '判定原因排行']);
  assert.deepEqual(rankings.map((node) => node.children[1].tabIndex), [0, 0]);
  assert.match(rankings[0].textContent, /装管 · 1 类不良.*查明细/);
  assert.match(rankings[1].textContent, /装管反/);
  await h.click('5 · 查明细');
  const firstRequest = request();
  assert.deepEqual(firstRequest.query.filters[0].values, ['装管']);
  assert.equal(firstRequest.query.filters[0].field, 'h_0000000000000003');
  assert.equal(firstRequest.query.start, '2026-09-19');
  assert.equal(firstRequest.query.end, '2026-09-20');
  assert.equal(firstRequest.query.pageSize, 25);
  assert.equal(firstRequest.page, 1);
  assert.ok(table(), 'the source details drawer renders a table');
  const headings = text(table().children.find((node) => node.tagName === 'thead').children[0]);
  for (const label of ['业务日期', '判定时间', '责任工序', '不良项', '责任人', '不良数量', '工单号'])
    assert(headings.includes(label), 'missing column ' + label);
  assert(!headings.includes('原表数量'), 'the mapped quantity is only displayed once');
  assert.match(drawer().textContent, /26\s*条记录.*5\s*不良数量/);
  assert.doesNotMatch(drawer().textContent, /内部明细源\.xlsx|来源文件/);
  assert(!children(drawer()).some((node) => node.tagName === 'details'));
  assert.equal(records().length, 25);
  const value = (row, label) => text(row)[headings.indexOf(label)];
  assert.equal(value(records()[0], '业务日期'), '2026-09-20');
  assert.equal(value(records()[0], '判定时间'), '2026-09-20 08:30:00');
  assert.equal(value(records()[0], '责任工序'), '装管');
  assert.equal(value(records()[0], '不良项'), '装管反');
  assert.equal(value(records()[0], '责任人'), '甲员');
  assert.equal(value(records()[0], '工单号'), 'WO-001');
  assert.equal(value(records()[1], '业务日期'), '2026-09-19');
  assert.equal(value(records()[1], '判定时间'), '2026-09-20 06:59:59');
  assert.equal(value(records()[1], '不良数量'), '0');
  assert.equal(value(records()[1], '责任人'), '—');

  await h.click('明细下一页');
  assert.deepEqual(request(), { ...firstRequest, page: 2 });
  assert.equal(records().length, 1);
  assert.equal(value(records()[0], '工单号'), 'WO-026');
  rowDrilldown.revision = 2;
  await h.click('明细上一页');
  assert.deepEqual(request(), firstRequest);
  assert.match(drawer().textContent, /数据已更新/);
  assert.equal(table(), undefined);
  assert.equal(h.panelState().sources.bi.schemes[0].periods.day.query.filters.length, 0);

  await h.click('关闭明细');
  const previousRequest = request();
  await h.click('查看');
  assert.equal(request(), previousRequest, 'a row already available to the UI does not need another query');
  assert.equal(records().length, 1);
  assert.equal(value(records()[0], '工单号'), 'WO-001');
  assert.doesNotMatch(drawer().textContent, /内部明细源\.xlsx|来源文件/);
});

test('BI layout changes save to the displayed period, undo, and leave the analysis query alone', async (t) => {
  let attached;
  const h = harness(t, { breakdown: true, importRun: true, chartLayout: {
    attach(options) { attached = options; return { destroy() {} }; },
  } });
  await h.ui.openTab('week', { sourceId: 'bi', query: M.viewDefaults('week') });
  const analyses = () => h.calls.filter(({ body }) => body.action === 'analyze').length;
  const before = analyses();
  await h.click('调整布局');
  const geometry = () => Array.from(attached.items, ({ id, width, height }) => ({ id, width, height }));
  const edits = [
    { id: 'ranking', width: 2, height: 600 }, { id: 'trend', width: 1, height: 220 },
  ];
  assert.equal(attached.editing, true);
  attached.onChange(edits);
  assert.deepEqual(geometry(), edits);
  await h.click('完成布局');
  assert.equal(attached.editing, false);
  const views = h.panelState().sources.bi.schemes[0].periods;
  assert.deepEqual(views.week.panels.map(({ id, width, height }) => ({ id, width, height })), edits);
  assert.equal(views.day.panels[0].id, 'trend');
  await h.click('调整布局');
  attached.onChange([{ ...edits[0], height: 860 }, edits[1]]);
  await h.click('撤销本次调整');
  assert.deepEqual(geometry(), edits);
  assert.equal(analyses(), before);
});

test('chart marks drill through the displayed filters and exact business period', async (t) => {
  const days = { start: '2026-09-19', end: '2026-09-20' };
  const panelDays = { start: '2026-09-18', end: '2026-09-20' };
  const defect = { field: 'defect', op: 'in', values: ['装管反'], caseSensitive: true };
  const process = { field: 'process', op: 'in', values: ['装管'], caseSensitive: true };
  const templateMap = { 判定时间: 'h_0000000000000002' };
  const h = harness(t, {
    breakdown: true, responsibleHeader: true, importRun: true,
    templateMaps: [{ id: 'chart-map', name: '图表字段', sourceId: 'bi', columns: templateMap }],
    setupPanels(periods, source) {
      const category = periods.month.panels.find((panel) => panel.kind === 'chart');
      category.scope = 'independent';
      category.query = P.portableQuery({ ...M.viewDefaults('month'), ...panelDays, range: 'custom',
        chartType: 'bar', dimension: 'defect', filters: [process] }, source);
    },
    chartAnalysis(body) {
      if (body.query.start === panelDays.start) return {
        range: panelDays,
        points: [
          { label: '装管反', key: 'CN_MMC_装管反', quantity: 5, rows: 1 },
          { label: '（空白）', key: '', quantity: 1, rows: 1 },
          { label: '其他（3类）', key: null, quantity: 2, rows: 2, other: true },
        ],
      };
      return {
        range: days,
        trend: [{ label: '2026-09', ...days, quantity: 5, rows: 2 }],
        panelTrendPeriod: 'day',
        panelTrend: [
          { label: '09-19', start: days.start, end: days.start, quantity: 2, rows: 1 },
          { label: '09-20', start: days.end, end: days.end, quantity: 3, rows: 1 },
        ],
      };
    },
  });
  const request = () => h.calls.findLast(({ body }) => body.action === 'analyze').body;
  const drawer = () => h.all().find((node) => node['aria-label'] === '来源明细');
  const panels = () => h.all().filter((node) => node.hasAttribute('data-panel-id'));
  const rank = () => h.all().filter((node) => node.className === 'lab-rank-row');
  await h.ui.openTab('month', { sourceId: 'bi', query: { ...M.viewDefaults('month'),
    ...days, range: 'custom', filters: [defect] }, drill: true });
  await new Promise((resolve) => setImmediate(resolve));
  const [trend, category] = panels();
  assert.match(trend.textContent, /按日/);
  const addTrendToReport = h.all().find((node) =>
    trend.contains(node) && node.tagName === 'button' && node.textContent === '将本板块加入报告');
  await addTrendToReport.onclick();
  await h.ui.flush();
  const savedTrend = h.config().report.charts.at(-1);
  assert.equal(savedTrend.period, 'month');
  assert.equal(savedTrend.dimension, 'date');
  assert.equal(savedTrend.query.dimension, 'date');
  assert.deepEqual(savedTrend.query.filters, [defect]);
  const marks = h.all().filter((node) => trend.contains(node) && node.hasAttribute('data-chart-mark'));
  assert.equal(marks.length, 2, trend.textContent);
  await marks[1].onclick();
  assert.ok(drawer());
  assert.equal(request().sourceId, 'bi');
  assert.equal(request().query.start, days.end);
  assert.equal(request().query.end, days.end);
  assert.deepEqual(request().query.filters, [defect]);
  assert.deepEqual(request().templateMap, templateMap);
  assert.equal(request().chartGroup, undefined);
  await h.click('关闭明细');

  assert.match(category.textContent, /独立日期/);
  assert.equal(rank().length, 2);
  const remainder = h.all().find((node) => node.className === 'lab-chart-remainder');
  assert.ok(remainder);
  assert.equal(remainder.onclick, undefined);
  await rank()[0].onclick();
  assert.ok(drawer());
  assert.equal(request().query.start, panelDays.start);
  assert.equal(request().query.end, panelDays.end);
  assert.deepEqual(request().query.filters, [defect, process]);
  assert.deepEqual(request().templateMap, templateMap);
  assert.equal(request().chartGroup, 'CN_MMC_装管反');
  await h.click('关闭明细');
  await rank()[1].onclick();
  assert.ok(drawer());
  assert.equal(request().chartGroup, '');
});

test('daily trend explorer reuses applied filters, supports exact responsibility values and drills down by day', async (t) => {
  const dates = { start: '2026-09-19', end: '2026-09-20' };
  const employee = 'h_0000000000000005';
  const reason = 'h_0000000000000001';
  const process = 'h_0000000000000003';
  const excluded = { field: process, op: 'notContains', values: ['返修'], caseSensitive: false };
  const h = harness(t, {
    breakdown: true, importRun: true, responsibleHeader: true,
    rowDrilldown: { revision: 1, records: [{ date: dates.end, quantity: 3, values: {} }] },
    chartAnalysis: ({ period }) => period === 'day' ? {
      trend: [
        { label: dates.start, start: dates.start, end: dates.start, quantity: null, rows: null },
        { label: dates.end, start: dates.end, end: dates.end, quantity: 3, rows: 1 },
      ],
    } : { breakdown: { groups: [], reasons: [], employeeField: employee, processField: process, reasonField: reason } },
  });
  const last = (action) => h.calls.findLast(({ body }) => body?.action === action).body;
  await h.ui.openTab('week', { sourceId: 'bi', drill: true, query: {
    ...M.viewDefaults('week'), range: 'custom', ...dates, filters: [excluded],
  } });
  await h.click('按日看趋势');
  assert.equal(last('analyze').period, 'day');
  assert.deepEqual(last('analyze').query.filters, [excluded]);
  const modal = h.all().find((node) => node['aria-label'] === '按日不良趋势');
  const field = (label) => h.all().find((node) => modal.contains(node) && node['aria-label'] === label);
  assert.ok(modal);
  for (const [role, fieldId] of [['employee', employee], ['process', process], ['reason', reason]]) {
    const selector = field('趋势对象');
    selector.value = role;
    await selector.onchange();
    assert.equal(last('facets').field, fieldId, modal.textContent);
    assert.equal(last('facets').matchOp, 'contains');
    assert.deepEqual(last('facets').query.filters, [excluded]);
  }
  const answer = field('选定对象');
  answer.value = '装管反';
  await answer.onchange();
  const exact = { field: reason, op: 'equals', values: ['装管反'], caseSensitive: true };
  assert.deepEqual(last('analyze').query.filters, [excluded, exact]);
  assert.equal(last('analyze').query.metric, 'quantity');
  const marks = h.all().filter((node) => modal.contains(node) && node.hasAttribute('data-chart-mark'));
  assert.equal(marks.length, 1);
  await marks[0].onclick();
  assert.ok(h.all().some((node) => node['aria-label'] === '来源明细'));
  assert.equal(last('analyze').query.start, dates.end);
  assert.equal(last('analyze').query.end, dates.end);
  assert.deepEqual(last('analyze').query.filters, [excluded, exact]);
  await h.click('关闭明细');
  await h.click('关闭趋势');
});

test('dense trend values stay attached to their dates and show exact values on active nodes', async (t) => {
  const days = { start: '2026-11-01', end: '2026-11-27' };
  const values = [null, 225, 176, 178, 155, 117, null, 39, 172, 172, 200, 265, 232, 234, 67, null, 0];
  const panelTrend = Array.from({ length: 27 }, (_, index) => {
    const date = '2026-11-' + String(index + 1).padStart(2, '0');
    return {
      label: date, start: date, end: date,
      quantity: values[index] ?? null, rows: values[index] ? 1 : 0,
    };
  });
  const h = harness(t, { chartAnalysis: () => ({ range: days, panelTrendPeriod: 'day', panelTrend }) });
  await h.ui.openTab('month', { sourceId: 'bi', query: { ...M.viewDefaults('month'),
    ...days, range: 'custom' }, drill: true });
  await new Promise((resolve) => setImmediate(resolve));
  const chart = h.all().find((node) => node.getAttribute('class') === 'chart-surface-svg');
  assert.ok(chart);
  const inChart = (name) => h.all().filter((node) => chart.contains(node) && node.getAttribute('class') === name);
  const marks = new Map(chart.querySelectorAll('[data-chart-mark]').map((node) =>
    [Number(node.getAttribute('data-period')), node]));
  assert.equal(marks.size, values.filter(Number.isFinite).length);
  const ticks = inChart('cs-axis').map((node) => Number(node.getAttribute('data-period')));
  const staticValues = inChart('cs-value');
  assert(staticValues.some((node) => !ticks.includes(Number(node.getAttribute('data-period')))),
    'sparse date ticks must not hide arbitrary value labels');
  for (const label of staticValues) {
    const index = Number(label.getAttribute('data-period'));
    assert.equal(label.textContent, String(values[index]));
    assert.equal(label.getAttribute('x'), marks.get(index).getAttribute('cx'));
  }
  assert.deepEqual(inChart('cs-gap-run').map((line) =>
    [line.getAttribute('data-start'), line.getAttribute('data-end')]),
  [['0', '0'], ['6', '6'], ['15', '15'], ['17', '26']]);
  const active = inChart('cs-active-guide')[0];
  for (const [index, mark] of marks) {
    mark.onpointerenter();
    assert.equal(inChart('cs-active-value')[0].textContent, String(values[index]));
    assert.equal(inChart('cs-active-date')[0].textContent, panelTrend[index].label.slice(5));
    assert.equal(inChart('cs-active-ring')[0].getAttribute('cx'), mark.getAttribute('cx'));
    const shown = chart.querySelectorAll('[data-chart-annotation]').filter((node) =>
      node.getAttribute('data-period') === String(index));
    assert(shown.every((node) => node.getAttribute('visibility') === 'hidden'));
    mark.onpointerleave();
    assert.equal(active.getAttribute('display'), 'none');
    assert(shown.every((node) => !node.hasAttribute('visibility')));
  }
  const zero = marks.get(16);
  zero.onkeydown({ key: 'Enter', preventDefault() {} });
  assert.equal(inChart('cs-active-value')[0].textContent, '0');
  assert.equal(zero.getAttribute('aria-pressed'), 'true');
  assert(!h.all().some((node) => node.getAttribute('aria-label') === '来源明细'));
});

test('horizontal rank keeps exact counts, native selection and the remaining categories below the plot', async (t) => {
  const h = harness(t, {
    chartPoints: [
      { label: '测试责任人 001', quantity: 84, rate: .0023 },
      { label: '测试责任人 002', quantity: 43, rate: .0014 },
      { label: '其他（411类）', quantity: 1857, rate: .0011, other: true },
    ],
  });
  await h.ui.openTab('analysis');
  const rankGrid = h.all().find((node) => node.className === 'lab-rank-grid');
  assert.ok(rankGrid, 'category ranking uses readable HTML rows');
  const rows = h.all().filter((node) => node.className === 'lab-rank-row' && rankGrid.contains(node));
  assert.equal(rows.length, 2);
  const values = rows.map((row) => row.children.find((node) => node.className === 'lab-rank-value').textContent);
  assert.deepEqual(values, ['84', '43']);
  assert.match(rankGrid.textContent, /100/, 'named categories determine the plot scale');
  assert.doesNotMatch(rankGrid.textContent, /1,857|其他（411类）/);
  const remainder = h.all().find((node) => node.className === 'lab-chart-remainder');
  assert.equal(remainder.textContent, '其他（411类）不良数量 1,857');

  const [first, second] = rows;
  const readout = h.all().find((node) => node.hasAttribute('data-chart-readout') && node.parent === rankGrid.parent);
  assert.ok(readout, 'the ranking exposes its own selection status');
  assert.equal(first.tagName, 'button');
  assert.equal(second.tagName, 'button');
  assert.equal(first.getAttribute('aria-pressed'), 'false');
  assert.equal(first.onkeydown, undefined, 'native keyboard activation uses the button click');
  first.onpointerenter();
  assert.match(readout.textContent, /测试责任人 001.*84/);
  first.onclick();
  first.onpointerleave();
  assert.equal(first.getAttribute('aria-pressed'), 'true');
  assert.match(readout.textContent, /^已选中.*测试责任人 001.*84/);
  second.onfocus();
  assert.match(readout.textContent, /测试责任人 002.*43/);
  second.onclick();
  second.onblur();
  assert.equal(first.getAttribute('aria-pressed'), 'false');
  assert.equal(first.hasAttribute('data-chart-selected'), false);
  assert.equal(second.getAttribute('aria-pressed'), 'true');
  assert.match(readout.textContent, /^已选中.*测试责任人 002.*43/);
});

test('horizontal rank provides full names and large values as separate visible text', async (t) => {
  const name = '贵司生产质量处第二厂区责任人员确认名称 GX-2026-00000008214';
  const h = harness(t, { chartPoints: [{ label: name, quantity: 1234567, rate: .0023 }] });
  await h.ui.openTab('analysis');
  const row = h.all().find((node) => node.className === 'lab-rank-row');
  assert.ok(row);
  const label = row.children.find((node) => node.className === 'lab-rank-label');
  const value = row.children.find((node) => node.className === 'lab-rank-value');
  assert.equal(label?.textContent, name);
  assert.equal(value?.textContent, '1,234,567');
  assert.ok(row.getAttribute('aria-label')?.includes(name));
});

test('facet search previews choices before applying and clears a no-match keyword', async (t) => {
  const h = harness(t);
  await h.ui.activate();
  await h.beginCombinedCondition();
  const search = h.all().find((n) => n['aria-label'] === '搜索筛选值');
  const choices = () =>
    h.all().filter((n) => n.className === 'lab-check' && n.parent.className === 'lab-facet-list');
  assert.equal(choices().length, 2);
  search.value = '并';
  search.oninput({ isComposing: true });
  assert.equal(choices().length, 2);
  search.oncompositionend();
  assert.equal(h.button('全选当前页').disabled, true);
  await search.onkeydown({ key: 'Enter', preventDefault() {} });
  assert.equal(choices().length, 0);
  assert(h.all().some((n) => n._text.includes('没有匹配此关键词')));
  await h.click('清除搜索');
  assert.equal(choices().length, 2);
  assert.equal(h.button('全选当前页').disabled, false);
  assert.equal(h.panelState().sources.bi.schemes[0].periods.day.query.filters.length, 0);
});

test('a chosen real header stays in the toolbar while its filters change or clear', async (t) => {
  const raw = 'h_0000000000000011';
  const h = harness(t, { pinColumns: true, breakdown: true, pinSecondSource: true });
  const shortcut = () => h.all().find((node) => node['data-filter-field'] === raw);
  const query = () => h.calls.findLast(({ body }) => body?.action === 'analyze').body.query;
  const manager = h => h.all().find((node) => node.tagName === 'dialog' && node.open);
  const checkbox = (container, label) => {
    const find = (node) => {
      if (node.tagName === 'input' && node.type === 'checkbox' &&
          node.parent.textContent.includes(label)) return node;
      for (const child of node.children) {
        const target = find(child);
        if (target) return target;
      }
    };
    const input = find(container);
    assert.ok(input, 'missing checkbox ' + label);
    return input;
  };
  const change = async (input, checked) => {
    input.checked = checked;
    await input.onchange();
  };
  const choosePin = async (checked) => {
    await h.click('添加表头');
    assert.match(manager(h).textContent, /常用筛选表头/);
    await change(checkbox(manager(h), '楼层'), checked);
    await h.click('保存表头');
    await h.ui.flush();
  };

  await h.ui.openTab('day');
  assert.equal(shortcut(), undefined);
  await choosePin(true);
  assert.match(shortcut().textContent, /楼层.*全部/);
  await shortcut().onclick();
  await change(checkbox(manager(h), 'BK5F'), true);
  await h.click('应用筛选');
  assert.deepEqual(query().filters.map((rule) => [rule.field, rule.values]), [[raw, ['BK5F']]]);

  await shortcut().onclick();
  const original = checkbox(manager(h), 'BK5F');
  assert.equal(original.checked, true);
  await change(original, false);
  await change(checkbox(manager(h), 'BK6F'), true);
  await h.click('应用筛选');
  assert.deepEqual(query().filters.map((rule) => [rule.field, rule.values]), [[raw, ['BK6F']]]);

  await h.ui.flush();
  await h.ui.reload();
  assert.ok(shortcut());
  assert.deepEqual(query().filters.map((rule) => rule.values), [['BK6F']]);
  const savedQuery = query();
  await h.ui.openTab('day', { sourceId: 'second', query: M.viewDefaults('day'), drill: true });
  assert.equal(shortcut(), undefined, 'the same column ID in another source is not pinned');
  await h.ui.openTab('day', { sourceId: 'bi', query: savedQuery, drill: true });
  assert.ok(shortcut());
  await h.ui.openTab('week');
  assert.match(shortcut().textContent, /全部/);
  assert.deepEqual(query().filters, []);
  await h.ui.openTab('day');
  await shortcut().onclick();
  await h.click('清除此列筛选');
  assert.match(shortcut().textContent, /全部/);
  assert.deepEqual(query().filters, []);

  await shortcut().onclick();
  await change(checkbox(manager(h), 'BK5F'), true);
  await h.click('应用筛选');
  await choosePin(false);
  assert.equal(shortcut(), undefined);
  assert.deepEqual(query().filters.map((rule) => rule.values), [['BK5F']]);
  await h.ui.reload();
  assert.equal(shortcut(), undefined);
  assert.match(h.root.textContent, /楼层.*BK5F/);
});

test('a raw responsibility-process condition reuses the mapped toolbar entry and value picker', async (t) => {
  const raw = 'h_0000000000000003';
  const h = harness(t, { breakdown: true, responsibleHeader: true });
  const filter = { field: raw, op: 'in', values: ['装管'], caseSensitive: false };
  await h.ui.openTab('day', {
    sourceId: 'bi', query: { ...M.viewDefaults('day'), filters: [filter] }, drill: true,
  });
  const controls = h.all().filter((node) => node['data-filter-field'] === raw);
  assert.equal(controls.length, 1);
  assert.equal(controls[0].textContent, '责任工序 · 已选 1 项 ▾');
  assert(!h.all().some((node) => node.tagName === 'button' && node.textContent === '工序 · 全部 ▾'));
  assert(!h.all().some((node) => node.className === 'lab-filter-chip'));
  await controls[0].onclick();
  const dialog = h.all().find((node) => node.tagName === 'dialog' && node.open);
  assert.match(dialog.textContent, /筛选 责任工序/);
  const value = h.all().find((node) => node.type === 'checkbox' && node.parent.textContent.includes('装管'));
  assert.equal(value.checked, true);
  assert.equal(h.calls.findLast(({ body }) => body?.action === 'facets').body.field, raw);
  await h.click('应用筛选');
  assert.deepEqual(h.calls.findLast(({ body }) => body?.action === 'analyze').body.query.filters, [filter]);
});

test('clearing a migrated custom filter records its inferred shortcut', async (t) => {
  const raw = 'h_0000000000000011';
  const h = harness(t, { pinColumns: true });
  const filter = { field: raw, op: 'in', values: ['BK5F'], caseSensitive: false };
  await h.ui.openTab('day', {
    sourceId: 'bi', query: { ...M.viewDefaults('day'), filters: [filter] }, drill: true,
  });
  const shortcut = () => h.all().find((node) => node['data-filter-field'] === raw);
  assert.ok(shortcut());
  await shortcut().onclick();
  await h.click('清除此列筛选');
  await h.ui.flush();
  assert.match(shortcut().textContent, /楼层.*全部/);
  assert(h.config().quickFilterFields.bi.includes(raw));
});

test('station headers can be pinned and combined with the original responsibility process', async (t) => {
  const h = harness(t, {
    stationHeader: '工位', breakdown: true, responsibleHeader: true, importRun: true, employeeAnalysis: {},
  });
  const control = (id) => h.all().find((node) => node['data-filter-field'] === id);
  const call = (action) => h.calls.findLast(({ body }) => body?.action === action).body;
  const setCheck = async (text) => {
    const check = h.all().find((node) => node.type === 'checkbox' && node.parent.textContent.startsWith(text));
    assert.ok(check, text);
    check.checked = true;
    await check.onchange();
  };
  await h.ui.openTab('day');
  await h.click('添加表头');
  const manager = h.all().find((node) => node.tagName === 'dialog' && node.open);
  for (const label of ['工位园区', '工位楼栋', '工位产线', '工位楼层', '工位编号'])
    assert.ok(manager.textContent.includes(label), label);
  await setCheck('工位楼层');
  await setCheck('工位编号');
  await h.click('保存表头');
  assert.equal(control('stationFloor')['aria-label'], '筛选 工位楼层');

  await control('stationFloor').onclick();
  await setCheck('5F');
  await h.click('应用筛选');
  await control('stationNumber').onclick();
  await setCheck('01');
  await h.click('应用筛选');
  await control('h_0000000000000003').onclick();
  await setCheck('装管');
  await h.click('应用筛选');
  const filters = call('analyze').query.filters;
  assert.deepEqual(filters.map(({ field, values }) => [field, values]), [
    ['stationFloor', ['5F']], ['stationNumber', ['01']], ['process', ['装管']],
  ]);

  await h.ui.flush();
  await h.ui.reload();
  assert.match(control('stationFloor').textContent, /已选 1 项/);
  assert.deepEqual(call('analyze').query.filters, filters);
  await h.click('责任人分析');
  const point = h.all().find((node) => node.class === 'lab-employee-point');
  assert.ok(point);
  await point.onclick();
  assert.deepEqual(call('employeeDetails').query.filters, filters);
  const dialog = h.all().find((node) => node.className === 'lab-dialog lab-employee-dialog');
  for (const text of ['责任人', '甲员', '报检人', '丙员', 'HW3-MPO-5F-01', '工位楼层', '5F'])
    assert.ok(dialog.textContent.includes(text), text);
});

test('an explicitly bound raw station column enables derived headers without reimport', async (t) => {
  const raw = 'h_0000000000000012';
  const h = harness(t, { stationHeader: '自定义设备位置列', importRun: true });
  await h.ui.openTab('day');
  await h.click('添加表头');
  const manager = () => h.all().find((node) => node.tagName === 'dialog' && node.open);
  assert.doesNotMatch(manager().textContent, /工位楼层/);
  await h.click('取消');
  const picker = h.all().find((node) => node.tagName === 'label' && node._text === '工位编码列')?.lastChild;
  assert.ok(picker?.children.some((option) => option.value === raw));
  picker.value = raw;
  await picker.onchange();
  await h.ui.flush();
  assert.equal(h.config().sources[0].stationColumn, raw);
  assert.equal(h.calls.filter(({ body }) => body?.action === 'import').length, 0);
  await h.ui.reload();
  await h.click('添加表头');
  assert.match(manager().textContent, /工位楼层/);
});

test('weekly export selects Monday to Sunday without resetting applied filters', async (t) => {
  const h = harness(t, { breakdown: true });
  await h.ui.openTab('analysis');
  await h.click('导出一周不良排行');
  assert.match(h.root.textContent, /2026-09-14 至 2026-09-20/);
  const day = h.all().find((node) => node['aria-label'] === '选这一周中的任意一天');
  day.value = '2026-01-01';
  await day.onchange();
  assert.match(h.root.textContent, /2025-12-29 至 2026-01-04/);
  const analyzed = h.calls.filter(({ body }) => body?.action === 'analyze').at(-1).body;
  await h.click('导出 Excel');
  const request = h.calls.find(({ body }) => body?.action === 'exportWeeklyQualityReport').body;
  assert.equal(request.weekStart, '2025-12-29');
  assert.deepEqual(request.query.filters, analyzed.query.filters);
  assert.equal(request.revision, 1);
  assert.match(h.root.textContent, /已导出周排行.*测试周排行.xlsx/);
});

test('analysis highlights valid rate periods and the named process with the highest quantity', async (t) => {
  const trend = [
    { label: '11-16', start: '2026-11-16', end: '2026-11-16', quantity: 3, rate: .03, production: 100 },
    { label: '11-17', start: '2026-11-17', end: '2026-11-17', quantity: 8, rate: .08, production: 100 },
    { label: '11-18', start: '2026-11-18', end: '2026-11-18', quantity: 20, rate: .20, production: 100, partial: true },
    { label: '11-19', start: '2026-11-19', end: '2026-11-19', quantity: 9, rate: null, production: null },
  ];
  const groups = [
    { key: '', quantity: 20 },
    { key: '装管', quantity: 14 },
    { key: '并带', quantity: 6 },
  ].map((group) => ({ ...group, rows: 1, issueCount: 0, issues: [] }));
  const h = harness(t, {
    highlightResults: {
      range: { start: '2026-11-16', end: '2026-11-19' }, trend,
      breakdown: { groups, comparable: false, totalGroups: groups.length,
        processField: 'h_0000000000000003', reasonField: 'h_0000000000000001' },
    },
  });
  await h.ui.openTab('analysis');
  const highlights = h.all().find((node) => node.className === 'lab-analysis-highlights');
  assert.match(highlights.textContent, /不良率最高.*8\.00%.*11-17/);
  assert.match(highlights.textContent, /不良数量最多.*14.*装管/);
  assert.doesNotMatch(highlights.textContent, /20\.00%|11-18|11-19/);
  assert.equal(h.all().filter((node) => node.className === 'lab-peak-cell rate').length, 1);
  await h.click('11-17');
  const drill = h.calls.filter(({ body }) => body?.action === 'analyze').at(-1).body.query;
  assert.equal(drill.range, 'custom');
  assert.equal(drill.start, '2026-11-17');
  assert.equal(drill.end, '2026-11-17');
});

test('real analysis UI isolates three panels, remembers filters and freezes report dates', async (t) => {
  const h = harness(t);
  await h.ui.activate();
  await h.beginCombinedCondition();
  const checkbox = h
    .all()
    .find(
      (n) =>
        n.tagName === 'input' && n.type === 'checkbox' && n.parent.textContent.includes('装管反'),
    );
  assert.ok(checkbox);
  checkbox.checked = true;
  await checkbox.onchange();
  await h.applyCombinedCondition();
  await h.ui.flush();
  assert.equal(
    h.panelState().sources.bi.schemes[0].periods.day.query.filters[0].values[0],
    '装管反',
  );
  await h.click('加入当前图表到报告');
  await h.ui.flush();
  const c = h.config().report.charts[0];
  assert.equal(c.query.range, 'custom');
  assert.equal(c.query.start, '2026-09-19');
  assert.equal(c.query.filters[0].values[0], '装管反');
  await h.click('每周');
  await h.ui.flush();
  assert.equal(h.calls.filter((c) => c.body?.action === 'analyze').at(-1).body.period, 'week');
  assert.deepEqual(h.panelState().sources.bi.schemes[0].periods.week.query.filters, []);
  await h.click('每日');
  await h.ui.flush();
  assert.equal(
    h.calls.filter((c) => c.body?.action === 'analyze').at(-1).body.query.filters[0].values[0],
    '装管反',
  );
  await h.click('横向A4报告');
  const title = h.all().find((n) => n.tagName === 'input' && n.parent._text === '图表标题');
  title.value = '第一次标题';
  await title.onchange();
  title.value = '连续编辑后的标题';
  await title.onchange();
  await h.ui.flush();
  assert.equal(h.config().report.charts[0].title, '连续编辑后的标题');
  await h.click('预览横向A4');
  await h.click('导出PDF');
  assert.equal(h.calls.filter((c) => c.body?.action === 'export').length, 1);
});

test('a combined multi-header edit commits once to analysis, linked A4 charts and daily export', async (t) => {
  const h = harness(t, { originalTemplate: true, breakdown: true, responsibleHeader: true, importRun: true });
  await h.ui.openTab('day');
  await h.click('加入当前图表到报告');
  await h.ui.flush();
  const chart = h.config().report.charts[0];
  const applied = () => h.calls.filter(({ body }) => body?.action === 'analyze');
  const before = applied().length;
  const conditionDialog = () => h.all().find((node) => node['aria-labelledby'] === 'labFilterTitle');
  const checkValue = async (value) => {
    const item = h.all().find((node) => node.type === 'checkbox' && node.parent.textContent.startsWith(value + ' ('));
    assert.ok(item, 'missing staged value ' + value);
    item.checked = true;
    await item.onchange();
  };
  const process = 'h_0000000000000003';
  await h.beginCombinedCondition();
  const field = conditionDialog().children[1].children[0].lastChild;
  field.value = process;
  await field.onchange();
  await checkValue('剪线');
  await checkValue('装管');
  await h.click('保存此条件');
  await h.click('添加筛选条件');
  await checkValue('装管反');
  await h.click('保存此条件');
  assert.equal(applied().length, before);
  assert.deepEqual(h.panelState().sources.bi.schemes[0].periods.day.query.filters, []);
  await h.click('应用全部条件');
  await h.ui.flush();
  const filters = [
    { field: process, op: 'in', values: ['剪线', '装管'], caseSensitive: false },
    { field: 'defect', op: 'in', values: ['装管反'], caseSensitive: false },
  ];
  assert.equal(applied().length, before + 1);
  assert.deepEqual(applied().at(-1).body.query.filters, filters);
  const linked = h.config().report.charts[0];
  assert.deepEqual(linked.query.filters, filters);
  assert.deepEqual([linked.query.start, linked.query.end, linked.metric], [chart.query.start, chart.query.end, chart.metric]);
  assert.match(h.root.textContent, /责任工序 所属|责任工序 属于所选值/);
  await h.click('按原表导出 Excel');
  assert.deepEqual(h.calls.findLast(({ body }) => body?.action === 'exportOriginalReport').body.query.filters, filters);
  await h.beginCombinedCondition();
  await checkValue('断裂');
  await h.click('保存此条件');
  await h.click('取消组合');
  assert.equal(applied().length, before + 1);
  assert.deepEqual(h.panelState().sources.bi.schemes[0].periods.day.query.filters.map(({ values }) => values),
    [['剪线', '装管'], ['装管反']]);
});

test('default chart adds several header and keyword rules without changing the page and retains them in A4', async (t) => {
  const process = 'h_0000000000000003';
  const rule = (field, op, values) => ({ field, op, values, caseSensitive: false });
  const pageCondition = rule(process, 'notContains', ['返修']);
  const processCondition = rule(process, 'contains', ['剪线', '装管', '并带']);
  const reasonCondition = rule('defect', 'contains', ['装管反', '内断']);
  const h = harness(t, { breakdown: true, responsibleHeader: true,
    savedDailyQuery: { ...M.viewDefaults('day'), filters: [pageCondition] } });
  await h.ui.openTab('day');
  const card = () => h.all().find((node) => node['data-panel-id'] === 'ranking');
  const open = () => h.all().find((node) => node['data-panel-filter'] === 'ranking').onclick();
  const dialog = () => h.all().find((node) => node['aria-labelledby'] === 'labFilterTitle');
  const control = (label) => h.all().find((node) => dialog().contains(node) && node['aria-label'] === label);
  const change = async (label, value) => {
    const node = control(label); node.value = value; await node.onchange();
  };
  const keyword = async (field, text) => {
    await h.click('添加筛选条件');
    await change('字段', field);
    await change('规则', 'containsAny');
    const input = control('规则内容'); input.value = text;
    await input.onkeydown({ key: 'Enter', preventDefault() {} });
  };
  const facets = () => h.calls.findLast(({ body }) => body?.action === 'facets').body;
  await open();
  assert.match(h.root.textContent, /跟随页面的条件.*返修/);
  await keyword(process, ' 剪线、装管，并带、剪线 ');
  assert.deepEqual(facets().query.filters, [pageCondition, processCondition]);
  await h.click('保存此条件');
  await keyword('defect', '装管反、内断');
  assert.deepEqual(facets().query.filters, [processCondition, pageCondition, reasonCondition]);
  await h.click('保存此条件');
  await h.click('添加筛选条件');
  await change('字段', process);
  assert.deepEqual(facets().query.filters, [processCondition, reasonCondition, pageCondition]);
  assert.equal(facets().matchOp, 'contains', 'list preview retains same-header include and exclude peers');
  await h.click('取消');
  await h.click('应用到此图');
  await h.ui.flush();
  const day = () => h.panelState().sources.bi.schemes[0].periods.day;
  assert.deepEqual(P.bindQuery(day().query, h.config().sources[0]).filters, [pageCondition]);
  assert.equal(day().panels.find((p) => p.id === 'trend').scope, 'page');
  assert.equal(day().panels.find((p) => p.id === 'ranking').scope, 'filters');
  const query = h.calls.findLast(({ body }) => body?.action === 'analyze').body.query;
  assert.deepEqual(query.filters, [pageCondition, processCondition, reasonCondition]);
  const summary = h.all().find(node => card().contains(node) && node.className === 'lab-panel-filter-summary');
  assert.match(summary.children[0].textContent, /此图条件.*剪线、装管.*装管反、内断/);
  assert.match(summary.textContent, /页面.*返修.*此图.*并带/);
  const addReport = h.all().find((node) => card().contains(node) && node.tagName === 'button' && node.textContent === '将本板块加入报告');
  await addReport.onclick();
  await h.ui.flush();
  assert.deepEqual(h.config().report.charts[0].query.filters, query.filters);
  assert.deepEqual(h.config().report.charts[0].localFilters, [processCondition, reasonCondition]);
  await h.ui.reload();
  await open();
  await h.click('责任工序 · 包含任一关键词 · 剪线、装管、并带');
  assert.equal(control('规则').value, 'containsAny');
  await change('规则', 'in');
  assert.deepEqual(facets().query.filters, [reasonCondition, pageCondition]);
  assert.equal(facets().matchOp, 'contains');
  await h.click('取消');
  await h.click('取消组合');
});

test('old inactive chart conditions can be recovered explicitly, cancelled or confirmed', async (t) => {
  const saved = { field: 'employee', op: 'contains', values: ['李'], caseSensitive: false };
  const page = { field: 'process', op: 'equals', values: ['装管'], caseSensitive: false };
  const h = harness(t, { savedDailyQuery: { ...M.viewDefaults('day'), filters: [page] },
    setupPanels(periods) { periods.day.panels[1].query.filters = [page, saved]; } });
  await h.ui.openTab('day');
  const open = () => h.all().find((node) => node['data-panel-filter'] === 'ranking').onclick();
  const last = () => h.calls.findLast(({ body }) => body?.action === 'analyze').body.query.filters;
  assert.deepEqual(last(), [page]);
  await open();
  await h.click('取回旧条件');
  await h.click('取消组合');
  assert.deepEqual(last(), [page]);
  await open();
  await h.click('取回旧条件');
  await h.click('应用到此图');
  await h.ui.flush();
  assert.deepEqual(last(), [page, saved]);
  const ranking = h.panelState().sources.bi.schemes[0].periods.day.panels[1];
  assert.deepEqual(ranking.query.filters, [saved], 'matching page conditions stay inherited');
});

test('responsible process exclusion words can be revised without replacing included processes or reasons', async (t) => {
  const field = 'h_0000000000000003';
  const include = { field, op: 'contains', values: ['并带'], caseSensitive: false };
  const reason = { field: 'defect', op: 'equals', values: ['并纤反'], caseSensitive: false };
  const h = harness(t, { breakdown: true, responsibleHeader: true, originalTemplate: true, importRun: true,
    savedDailyQuery: { ...M.viewDefaults('day'), filters: [include, reason] } });
  const last = (action) => h.calls.findLast((entry) => entry.body?.action === action).body;
  const keywords = () => h.all().find((node) => node.tagName === 'input' && node['aria-label'] === '排除责任工序关键词');
  await h.ui.openTab('day');
  await h.click('组合筛选');
  keywords().value = '返修、 返工，返修';
  await h.click('应用全部条件');
  const expected = [include, reason, ...['返修', '返工'].map((word) =>
    ({ field, op: 'notContains', values: [word], caseSensitive: false }))];
  assert.deepEqual(last('analyze').query.filters, expected);
  await h.click('按原表导出 Excel');
  assert.deepEqual(last('exportOriginalReport').query.filters, expected);
  for (const tab of ['每周', '每月']) {
    await h.click(tab);
    const reference = h.all().find((node) => node.tagName === 'select' && node['aria-label'] === '引用筛选');
    reference.value = 'day';
    await reference.onchange();
    assert.deepEqual(last('analyze').query.filters, expected);
  }
  await h.click('每日');
  await h.click('组合筛选');
  assert.equal(keywords().value, '返修、返工');
  keywords().value = '';
  await h.click('取消组合');
  await h.click('组合筛选');
  assert.equal(keywords().value, '返修、返工');
  keywords().value = '';
  await h.click('应用全部条件');
  assert.deepEqual(last('analyze').query.filters, [include, reason]);
});

test('legacy report charts only replace prior conditions through the explicit same-source linking action', async (t) => {
  const newFilter = { field: 'defect', op: 'in', values: ['装管反'], caseSensitive: false };
  const oldFilter = { field: 'defect', op: 'in', values: ['断裂'], caseSensitive: false };
  const chart = { id: 'existing-chart', sourceId: 'bi', productionId: '', period: 'day',
    title: '保留旧标题', type: 'bar', dimension: 'employee', metric: 'rows', defect: '',
    query: { ...M.viewDefaults('day'), range: 'custom', start: '2026-08-01', end: '2026-08-01',
      filters: [oldFilter] },
  };
  const h = harness(t, { pinSecondSource: true,
    reportCharts: [chart, { ...chart, id: 'other-chart', sourceId: 'second' }],
    savedDailyQuery: { ...M.viewDefaults('day'), filters: [newFilter] } });
  await h.ui.openTab('day');
  await h.click('横向A4报告');
  assert.deepEqual(h.config().report.charts[0], chart);
  await h.click('旧图套用当前组合筛选');
  await h.ui.flush();
  const [current, other] = h.config().report.charts;
  assert.deepEqual(current, { ...chart, localFilters: [], query: { ...chart.query, filters: [newFilter] } });
  assert.deepEqual(other, { ...chart, id: 'other-chart', sourceId: 'second' });
});

test('an overflowing linked report chart cannot block analysis or export its stale filters', async (t) => {
  const filters = Array.from({ length: 20 }, (_, index) => ({
    field: 'defect', op: 'notEquals', values: ['排除' + index], caseSensitive: false,
  }));
  const local = { field: 'process', op: 'contains', values: ['装管'], caseSensitive: false };
  const chart = { id: 'linked-chart', sourceId: 'bi', productionId: '', period: 'day',
    title: '本图条件', type: 'bar', dimension: 'employee', metric: 'quantity', defect: '',
    localFilters: [local], query: { ...M.viewDefaults('day'), range: 'custom',
      start: '2026-08-01', end: '2026-08-01', filters: [local] } };
  const h = harness(t, { reportCharts: [chart], savedDailyQuery: { ...M.viewDefaults('day'), filters } });
  await h.ui.openTab('day');
  await h.ui.flush();
  assert.deepEqual(h.calls.findLast(({ body }) => body.action === 'analyze').body.query.filters, filters);
  assert.match(h.root.textContent, /记录条数/);
  assert.equal(h.config().report.charts[0].scopePending, true);
  await h.click('横向A4报告');
  assert.equal(h.button('预览横向A4').disabled, true);
  assert.match(h.root.textContent, /超过20条/);
  assert(!h.calls.some(({ body }) => body.action === 'reportData'));
  await h.click('分析与筛选');
  await h.click('重置本面板');
  await h.ui.flush();
  assert(!Object.hasOwn(h.config().report.charts[0], 'scopePending'));
  assert.deepEqual(h.config().report.charts[0].query.filters, [local]);
  await h.click('横向A4报告');
  assert.equal(h.button('预览横向A4').disabled, false);
});

test('standalone A4 picker reads responsibility facets and exports against the complete applied filter set', async (t) => {
  let picker;
  const filters = [
    { field: 'defect', op: 'contains', values: ['装管反'], caseSensitive: false },
    { field: 'process', op: 'in', values: ['剪线', '装管'], caseSensitive: false },
  ];
  const h = harness(t, { breakdown: true, responsibleHeader: true, importRun: true,
    savedDailyQuery: { ...M.viewDefaults('day'), filters }, captureDailyA4: (options) => { picker = options; } });
  await h.ui.openTab('day');
  await h.click('自选工序 A4 日报');
  assert.equal(picker.mount, h.root);
  assert.equal(picker.scopes[0].id, 'current');
  assert.match(picker.scopes[0].summary, /装管反.*剪线、装管/);
  assert.deepEqual((await picker.loadDates({ scopeId: 'current' })).dates, [{ date: '2026-09-20', count: 2 }]);
  const dates = h.calls.findLast(({ body }) => body?.action === 'dailyA4Options').body;
  assert.equal(dates.query.range, 'all');
  assert.deepEqual(dates.query.filters, filters);
  await picker.loadOptions({ date: '2026-09-20', search: '装管', offset: 0 });
  const facets = h.calls.findLast(({ body }) => body?.action === 'dailyA4Options').body;
  assert.equal(facets.query.start, '2026-09-20');
  assert.equal(facets.query.end, '2026-09-20');
  assert.deepEqual(facets.query.filters, filters);
  assert.equal(facets.search, '装管');
  const dailyA4 = { date: '2026-09-20', processValues: ['剪线', '装管'] };
  assert.equal(await picker.exportReport(dailyA4), true);
  const exported = h.calls.findLast(({ body }) => body?.action === 'exportOriginalReport').body;
  assert.deepEqual(exported.dailyA4, dailyA4);
  assert.deepEqual(exported.query.filters, filters);
  assert.equal(exported.query.start, dailyA4.date);
  assert.equal(exported.query.end, dailyA4.date);
  assert.equal(exported.revision, 1);
  assert(!Object.hasOwn(exported, 'templateToken'));
});

test('standalone A4 reuses a saved scheme without changing it and exports the chosen day outside the analysis range', async (t) => {
  let picker;
  const current = [{ field: 'defect', op: 'contains', values: ['装管反'], caseSensitive: false }];
  const referenced = [{ field: 'process', op: 'in', values: ['剪线'], caseSensitive: false }];
  const h = harness(t, { breakdown: true, responsibleHeader: true, importRun: true,
    savedDailyQuery: { ...M.viewDefaults('day'), filters: current },
    a4SavedScheme: { id: 'saved-cutting', name: '剪线方案',
      query: { ...M.viewDefaults('week'), filters: referenced } },
    captureDailyA4: (options) => { picker = options; } });
  await h.ui.openTab('day');
  await h.click('自选工序 A4 日报');
  await h.ui.flush();
  const before = structuredClone(h.panelState());
  const originalConfig = structuredClone(h.config());
  const scopeId = 'saved-cutting/week';
  const reference = picker.scopes.find((scope) => scope.id === scopeId);
  assert.match(reference.label, /剪线方案/);
  assert.match(reference.summary, /剪线/);
  const request = (action) => h.calls.findLast(({ body }) => body?.action === action).body;
  await picker.loadDates({ scopeId });
  assert.equal(request('dailyA4Options').query.range, 'all');
  assert.deepEqual(request('dailyA4Options').query.filters, referenced);
  const selection = { date: '2026-08-30', processValues: ['剪线'] };
  await picker.loadOptions({ scopeId, date: selection.date, search: '剪线', offset: 0 });
  const choices = request('dailyA4Options');
  assert.deepEqual(choices.query.filters, referenced);
  assert.deepEqual([choices.query.start, choices.query.end], [selection.date, selection.date]);
  assert.equal(await picker.exportReport(selection, scopeId), true);
  const exported = request('exportOriginalReport');
  assert.deepEqual(exported.dailyA4, selection);
  assert.equal(exported.query.range, 'custom');
  assert.deepEqual([exported.query.start, exported.query.end], [selection.date, selection.date]);
  assert.deepEqual(exported.query.filters, referenced);
  assert.deepEqual(h.panelState(), before);
  assert.deepEqual(h.config(), originalConfig);
  const beforeRead = h.calls.filter(({ body }) => body?.action === 'dailyA4Options').length;
  await assert.rejects(picker.loadDates({ scopeId: 'missing/week' }));
  assert.equal(h.calls.filter(({ body }) => body?.action === 'dailyA4Options').length, beforeRead,
    'an unavailable reference must not fetch the current or an unfiltered scope');
});

test('standalone A4 frequently used processes send paired-rule mode consistently for dates, choices and export', async (t) => {
  let picker;
  const filters = [{ field: 'defect', op: 'contains', values: ['断裂'], caseSensitive: false }];
  const h = harness(t, { breakdown: true, responsibleHeader: true, importRun: true,
    savedDailyQuery: { ...M.viewDefaults('day'), filters },
    dailySettings: { fiveProcessPreset: true, usualProcessRules: M.usualProcessDefaults() },
    captureDailyA4: (options) => { picker = options; } });
  await h.ui.openTab('day');
  await h.click('自选工序 A4 日报');
  assert.ok(picker.scopes.some(({ id }) => id === 'usual'));
  const scopeId = 'usual';
  const request = (action) => h.calls.findLast(({ body }) => body?.action === action).body;
  await picker.loadDates({ scopeId });
  assert.equal(request('dailyA4Options').useUsualRules, true);
  assert.deepEqual(request('dailyA4Options').query.filters, []);
  const selection = { date: '2026-08-30', processValues: ['剪线'] };
  await picker.loadOptions({ scopeId, date: selection.date, search: '', offset: 0 });
  assert.equal(request('dailyA4Options').useUsualRules, true);
  assert.deepEqual(request('dailyA4Options').query.filters, []);
  assert.equal(await picker.exportReport(selection, scopeId), true);
  const exported = request('exportOriginalReport');
  assert.deepEqual(exported.dailyA4, { ...selection, useUsualRules: true });
  assert.deepEqual(exported.query.filters, []);
  assert.deepEqual(h.panelState().sources.bi.schemes[0].periods.day.query.filters, filters);
});

test('combined daily export uses the resolved single day and carries all analysis filters into its weekly rates', async (t) => {
  let picker;
  const filters = [
    { field: 'defect', op: 'contains', values: ['装管反'], caseSensitive: false },
    { field: 'process', op: 'in', values: ['剪线', '装管'], caseSensitive: false },
  ];
  const h = harness(t, { breakdown: true, responsibleHeader: true, importRun: true,
    dailySettings: { productionMode: 'manual' }, savedDailyQuery: { ...M.viewDefaults('day'), filters },
    captureDailyA4: (options) => { picker = options; } });
  await h.ui.openTab('day');
  await h.click('导出综合日报 Excel');
  assert.equal(picker.combined, true);
  assert.ok(!picker.scopes?.length);
  assert.equal(picker.productionLabel, '日报配置中的手填产量');
  assert.equal(picker.pairedRules.length, 5);
  await picker.loadOptions({ date: '2026-09-20', search: '', offset: 0 });
  const choices = h.calls.findLast(({ body }) => body?.action === 'combinedDailyProcesses').body;
  assert.deepEqual(choices.query.filters, filters);
  assert.equal(choices.query.start, '2026-09-20');
  assert.equal(choices.query.end, '2026-09-20');
  assert(!Object.hasOwn(choices, 'field'));
  const selection = { date: '2026-09-20', processValues: ['装管'] };
  assert.equal(await picker.exportReport(selection), true);
  const exported = h.calls.findLast(({ body }) => body?.action === 'exportOriginalReport').body;
  assert.deepEqual(exported.combinedDaily, { ...selection, weekToDate: true });
  assert.deepEqual(exported.query.filters, filters);
  assert.deepEqual([exported.query.start, exported.query.end], [selection.date, selection.date]);
  assert.equal(exported.revision, 1);
  for (const key of ['templateToken', 'useDailyTemplate', 'dailyA4', 'productionId'])
    assert(!Object.hasOwn(exported, key), key);
});

test('on Monday the report anchor is Saturday while normal calendar analysis still ends on Sunday', () => {
  for (const [today, previous, anchor] of [
    [new Date(2026, 10, 30, 4), '2026-11-29', '2026-11-28'],
    [new Date(2026, 11, 1, 4), '2026-11-30', '2026-11-30'],
    [new Date(2027, 1, 1, 18), '2027-01-31', '2027-01-30'],
    [new Date(2026, 10, 29, 18), '2026-11-28', '2026-11-28'],
  ]) {
    assert.equal(M.calendarRangeEnd('calendarDay', today), previous);
    for (const mode of ['calendarDay', 'calendarWeek', 'calendarMonth'])
      assert.equal(M.dailyReportAnchor(mode, previous, today), anchor);
    assert.equal(M.dailyReportAnchor('custom', '2026-11-02', today), '2026-11-02');
  }
});

test('an empty target in the dated report requires explicitly selecting the suggested date', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 30, 10) });
  const query = { ...M.viewDefaults('day'), range: 'custom', start: '2026-11-28', end: '2026-11-28',
    filters: [{ field: 'process', op: 'contains', values: ['并带'], caseSensitive: false }] };
  const h = harness(t, { importRun: true, dailySettings: { fiveProcessPreset: true },
    chartAnalysis: () => ({ empty: true, range: undefined, breakdown: undefined, recordCount: 0 }),
    savedDailyQuery: query, resolveDailyReportDate: (body) => {
      assert.equal(body.reportScope, 'daily');
      assert.deepEqual(body.query.filters, query.filters);
      return body.anchor === '2026-11-28'
        ? { requestedDate: body.anchor, date: null, suggestedDate: '2026-11-20', recordCount: 0 }
        : { requestedDate: body.anchor, date: '2026-11-20', weekStart: '2026-11-16', weekEnd: '2026-11-20', recordCount: 4 };
    } });
  await h.ui.openTab('day');
  assert.ok(h.button('导出综合日报 Excel'));
  assert.ok(h.button('自选工序 A4 日报'));
  await h.click('导出常用工序日报');
  await new Promise(setImmediate);
  assert.equal(h.button('保存 Excel').disabled, true);
  assert.equal(h.calls.some(({ body }) => body?.action === 'exportOriginalReport'), false);
  await h.click('改选 2026-11-20');
  await new Promise(setImmediate);
  assert.match(h.root.textContent, /实际业务日 2026-11-20 · 不良率 2026-11-16 至 2026-11-20/);
  await h.click('导出 2026-11-20 Excel');
  const request = h.calls.findLast(({ body }) => body?.action === 'exportOriginalReport').body;
  assert.deepEqual([request.query.start, request.query.end], ['2026-11-20', '2026-11-20']);
  assert.deepEqual(request.query.filters, query.filters);
  assert.equal(request.weekToDate, true);
});

test('daily export shows its work during a pending save and ignores a second click after leaving BI', async (t) => {
  let settleExport, signalStart;
  const started = new Promise((resolve) => { signalStart = resolve; });
  const h = harness(t, { originalTemplate: true, exportOriginalReport: () => {
    const pending = new Promise((resolve) => { settleExport = resolve; });
    signalStart();
    return pending;
  } });
  await h.ui.openTab('day');
  const saved = h.click('按原表导出 Excel');
  await started;
  const node = (id) => h.all().find((item) => item.id === id);
  assert.equal(node('labExportProgress').hidden, false);
  assert.match(node('labExportProgress').textContent, /正在导出日报 Excel/);
  assert.equal(node('labBody').inert, true);
  assert.equal(node('labCancel').hidden, true);
  h.ui.deactivate();
  await h.click('按原表导出 Excel');
  assert.equal(h.calls.filter(({ body }) => body?.action === 'exportOriginalReport').length, 1);
  assert.equal(node('labExportProgress').hidden, false);
  settleExport({ cancelled: true });
  await saved;
  assert.equal(node('labExportProgress').hidden, true);
  assert.equal(node('labBody').inert, false);
  assert.equal(node('labMessage').textContent, '已取消导出。');
  await h.ui.openTab('day');
  assert.equal(node('labExportProgress').hidden, true);
});

test('combined daily uses dialog progress, keeps failed attempts retryable and clears the indicator', async (t) => {
  let picker, rejectExport, signalStart, attempts = 0;
  const started = new Promise((resolve) => { signalStart = resolve; });
  const h = harness(t, { breakdown: true, responsibleHeader: true, importRun: true,
    dailySettings: { productionMode: 'manual' }, captureDailyA4: (options) => { picker = options; },
    exportOriginalReport: () => {
      if (++attempts > 1) return { recordCount: 2, fileName: '综合日报.xlsx' };
      const pending = new Promise((resolve, reject) => { rejectExport = reject; });
      signalStart();
      return pending;
    },
  });
  await h.ui.openTab('day');
  await h.click('导出综合日报 Excel');
  const statusNode = { isConnected: true, hidden: true, textContent: '' };
  const errors = [];
  const selection = { date: '2026-09-20', processValues: ['装管'] };
  const options = { statusNode, onError: (error) => errors.push(error.message) };
  const pending = picker.exportReport(selection, 'current', options);
  await started;
  assert.equal(statusNode.hidden, false);
  assert.equal(statusNode.textContent, '正在导出综合日报 Excel…');
  assert.equal(h.all().find((item) => item.id === 'labExportProgress').hidden, true);
  assert.equal(await picker.exportReport(selection, 'current', options), undefined);
  assert.equal(attempts, 1);
  rejectExport(Error('工作簿正在被占用'));
  assert.equal(await pending, undefined);
  assert.equal(statusNode.hidden, true);
  assert.deepEqual(errors, ['工作簿正在被占用']);
  assert.equal(await picker.exportReport(selection, 'current', options), true);
  assert.equal(statusNode.hidden, true);
  assert.match(h.root.textContent, /已保存 综合日报.xlsx/);
});

test('period filter references stay live, combine with local rules, and drive exports', async (t) => {
  const h = harness(t, { breakdown: true, responsibleHeader: true, importRun: true });
  const request = (action) => h.calls.findLast(({ body }) => body?.action === action).body;
  const currentQuery = () => request('analyze').query;
  const view = (period) => h.panelState().sources.bi.schemes[0].periods[period];
  const control = (label) => {
    const select = h.all().find((node) =>
      node.tagName === 'select' && (node['aria-label'] === label || node.parent._text === label));
    assert.ok(select, 'missing select ' + label);
    return select;
  };
  const choose = async (label, value) => {
    const select = control(label);
    assert.ok(select.children.some((option) => option.value === value && !option.disabled),
      'missing available option ' + value + ' for ' + label);
    select.value = value;
    await select.onchange();
  };
  const filterControl = (label) => {
    const button = h.all().find((node) => node.tagName === 'button' && node['aria-label'] === '筛选 ' + label);
    assert.ok(button, 'missing filter ' + label);
    return button;
  };
  const option = (value) => {
    const checkbox = h.all().find((node) => node.tagName === 'input' && node.type === 'checkbox' &&
      node.parent.className === 'lab-check' && node.parent.textContent.includes(value));
    assert.ok(checkbox, 'missing filter value ' + value);
    return checkbox;
  };
  const check = async (value, checked = true) => {
    const checkbox = option(value);
    checkbox.checked = checked;
    await checkbox.onchange();
  };
  const matches = (value) => value.filters.flatMap((rule) => rule.values).sort();

  await h.ui.openTab('day');
  await choose('时间范围', 'latest');
  await filterControl('责任工序').onclick();
  await check('剪线');
  await h.click('应用筛选');
  assert.equal(currentQuery().range, 'latest');
  assert.deepEqual(matches(currentQuery()), ['剪线']);

  await h.click('每周');
  await choose('时间范围', 'recent30');
  await choose('分析维度', 'date');
  await h.beginCombinedCondition();
  await check('断裂');
  await h.applyCombinedCondition();
  await choose('引用筛选', 'day');
  await h.ui.flush();
  assert.equal(request('analyze').period, 'week');
  assert.equal(currentQuery().range, 'recent30');
  assert.equal(currentQuery().dimension, 'date');
  assert.deepEqual(matches(currentQuery()), ['剪线', '断裂']);
  assert.equal(view('week').filterSource, 'day');
  assert.deepEqual(matches(view('week').query), ['断裂']);
  assert.equal(view('day').query.range, 'latest');
  assert.deepEqual(matches(view('day').query), ['剪线']);

  await h.beginCombinedCondition();
  assert.ok(matches(request('facets').query).includes('剪线'));
  await h.click('取消');
  await h.click('取消组合');
  await h.click('快捷导出 Excel');
  assert.deepEqual(matches(request('exportQuickReport').query), ['剪线', '断裂']);
  await h.click('加入当前图表到报告');
  await h.ui.flush();
  assert.deepEqual(matches(h.config().report.charts.at(-1).query), ['剪线', '断裂']);

  await h.click('每日');
  assert.ok(!control('引用筛选').children.some((entry) => entry.value === 'week' && !entry.disabled),
    'a source cannot quote one of its dependents');
  await filterControl('责任工序').onclick();
  assert.equal(option('剪线').checked, true);
  await check('剪线', false);
  await check('装管');
  await h.click('应用筛选');

  await h.click('每月');
  await choose('引用筛选', 'day');
  assert.equal(request('analyze').period, 'month');
  assert.equal(currentQuery().range, 'calendarMonth');
  assert.deepEqual(matches(currentQuery()), ['装管']);
  assert.equal(view('month').filterSource, 'day');
  assert.deepEqual(view('month').query.filters, []);

  await h.click('每周');
  await h.ui.flush();
  await h.ui.reload();
  assert.equal(control('引用筛选').value, 'day');
  assert.deepEqual(matches(currentQuery()), ['断裂', '装管']);
  await choose('时间范围', 'week');
  await h.click('查询');
  await h.ui.flush();
  assert.equal(currentQuery().range, 'week');
  assert.deepEqual(matches(view('week').query), ['断裂']);
  await choose('引用筛选', '');
  await h.ui.flush();
  assert.equal(view('week').filterSource, undefined);
  assert.deepEqual(matches(currentQuery()), ['断裂']);
  assert.deepEqual(matches(view('day').query), ['装管']);
});

async function addProductionFolder(h) {
  await h.click('添加产量来源');
  await h.click('手动设置');
  const type = h.all().find((node) => node['aria-label'] === '产量来源类型');
  type.value = 'folder';
  await type.onchange();
}

test('pasted production previews before saving and accepts further days on the same source', async (t) => {
  const columns = ['日期', '在制工序', '班次', '实际产量'].map((label, index) => ({
    id: 'h_' + String(index + 1).padStart(16, '0'), label, type: index === 3 ? 'number' : 'text',
  }));
  const mapping = Object.fromEntries(['date', 'process', 'shift', 'quantity'].map((role, i) => [role, columns[i].id]));
  const h = harness(t, { pastedProduction: { columns, mapping, schema: 'from-paste', revision: 1, changed: 0,
    rows: [['2026-11-12', '打3D', '白班', 17196]] } });
  await h.ui.activate();
  await h.click('数据源与导入');
  await h.click('添加产量来源');
  const before = h.config().sources.length;
  const input = h.all().find((node) => node['aria-label'] === '产量表文字');
  input.value = '日期\t在制工序\t班次\t当日产能\n2026/11/12\t打3D\t白班\t17196';
  input.oninput();
  assert.equal(h.button('确认导入粘贴产量').disabled, true);
  await h.click('识别并预览');
  assert.equal(h.config().sources.length, before);
  assert.equal(h.button('确认导入粘贴产量').disabled, false);
  input.oninput();
  assert.equal(h.button('确认导入粘贴产量').disabled, true);
  await h.click('识别并预览');
  await h.click('确认导入粘贴产量');
  const source = h.config().sources.find((s) => s.sheet === '粘贴产量');
  assert.ok(source?.confirmed);
  assert.equal(source.updateMode, 'append');
  assert.equal(source.id, h.config().productionSource);
  assert.equal(h.calls.find(({body}) => body?.action === 'importProductionPaste').body.pasteText, input.value);
  assert.ok(h.all().some((node) => node['aria-label'] === '产量表文字'));
  assert.ok(h.all().some((node) => node.textContent === '按日核对工序产量'));
});

test('source drafts persist without becoming confirmed sources and cancelled folder pick retains edits', async (t) => {
  const h = harness(t);
  await h.ui.activate();
  await h.click('数据源与导入');
  await addProductionFolder(h);
  const name = h.all().find((n) => n.tagName === 'input' && n.parent._text === '名称');
  name.value = '车间产量';
  name.onchange();
  await h.ui.flush();
  assert.equal(h.draft().name, '车间产量');
  assert.equal(h.config().sources.length, 1);
  await h.click('选择文件夹');
  assert.equal(h.draft().name, '车间产量');
});
function monthlyProductionInspection() {
  const labels = ['日期', '日期', '在制工序', '在制工序', '当日产能目标', '班次',
    '当日产能 （有公式）', '差异', '不良头数', '良品头数'];
  const columns = labels.map((label, index) => ({
    id: 'h_' + (index + 1).toString(16).padStart(16, '0'), index, label,
    type: index < 2 ? 'date' : index >= 4 && index !== 5 ? 'number' : 'text',
    examples: index === 1 ? ['2026-11-01'] : index === 3 ? ['合成工序'] :
      index === 5 ? ['白班', '晚班'] : index === 6 ? ['120', '0'] : [],
  }));
  const actual = { date: columns[1].id, process: columns[3].id, shift: columns[5].id, quantity: columns[6].id };
  return { name: '产量合成样表.xlsx', sheets: ['汇总', '11月生产跟踪表'],
    sheet: '11月生产跟踪表', headerRow: 1, rowCount: 2, schema: 'monthly-production-synthetic',
    columns, preview: [['', '2026-11-01', '', '合成工序', 200, '白班', 120, -80, 1, 119],
      ['', '2026-11-01', '', '合成工序', 200, '晚班', 0, -200, '', '']],
    // Represents older bindings which selected the sparse and target columns.
    mapping: { date: columns[0].id, process: columns[2].id, shift: columns[5].id, quantity: columns[4].id },
    productionHints: { quantityNote: '实际数量取G列，目标与差异不作为产量。',
      formulaNote: '公式为零但原始数量未填写视为待补。',
      monthlyTracking: { recognized: true, sheet: '11月生产跟踪表',
        dateColumn: actual.date, processColumn: actual.process, shiftColumn: actual.shift, quantityColumn: actual.quantity,
        formulaBlankRows: 1, emptyQuantityRows: 1 } },
  };
}
test('production workbook asks for a sheet before offering field confirmation', async (t) => {
  const inspection = monthlyProductionInspection();
  const h = harness(t, { inspect: { ...inspection, productionHints: undefined } });
  await h.ui.openTab('sources');
  await h.click('添加产量来源');
  await h.click('手动设置');
  const pathInput = h.all().find((node) => node['aria-label'] === 'Excel 文件完整路径');
  pathInput.value = 'C:\\合成产量.xlsx';
  pathInput.oninput();
  await h.click('识别文件表头');
  const confirmation = () => h.all().find((node) => node.type === 'checkbox' &&
    node.parent.textContent.includes('已核对字段、日期、班次与数量口径'));
  assert.equal(h.all().find((node) => node['aria-label'] === '工作表').value, '');
  assert(!confirmation() || confirmation().disabled, 'provisional sheet must not offer an enabled confirmation');
  await h.ui.flush();
  h.ui.clear();
  await h.ui.openTab('sources');
  assert(!confirmation() || confirmation().disabled, 'reopening the draft must not enable provisional confirmation');
  assert(!h.config().sources.some((entry) => entry.kind === 'production'));
});

test('choosing a different production sheet detects its own header and allows recovery from a failed sheet choice', async (t) => {
  const summary = monthlyProductionInspection();
  const fileName = '已就绪.xlsx';
  const sheetName = '实际产量';
  const failedSheet = '没有数据';
  const sheetNames = ['汇总', failedSheet, sheetName];
  const provisional = { ...summary, name: fileName, sheet: '汇总', sheets: sheetNames, headerRow: 2,
    productionHints: undefined };
  const target = { ...summary, sheet: sheetName, sheets: sheetNames, headerRow: 5,
    name: fileName, schema: 'target-sheet-schema', productionHints: undefined,
    mapping: {
      date: summary.columns[1].id, process: summary.columns[3].id,
      shift: summary.columns[5].id, quantity: summary.columns[6].id,
    } };
  const h = harness(t, {
    importRun: true,
    inspect: ({ draft }) => {
      if (draft.sheet === failedSheet) throw Error('所选工作表没有可识别的表头');
      return draft.sheet === sheetName ? target : provisional;
    },
  });
  const picker = () => h.all().find((node) => node['aria-label'] === '工作表');
  const choose = async (name) => {
    const field = picker();
    field.value = name;
    await field.onchange();
    await h.ui.flush();
  };
  await h.ui.openTab('sources');
  await addProductionFolder(h);
  const folder = h.all().find((node) => node['aria-label'] === '文件夹路径（可直接粘贴）');
  folder.value = 'C:/合成产量';
  await folder.onchange();
  await h.click('扫描文件');
  const fileRow = h.all().find((node) => node.tagName === 'tr' && node.firstChild.textContent === fileName);
  await fileRow.lastChild.firstChild.onclick();
  await choose(failedSheet);
  const requests = () => h.calls.filter(({ body }) => body?.action === 'inspect')
    .map(({ body }) => [body.name, body.draft.sheet, body.draft.headerRow]);
  assert.deepEqual(requests(), [[fileName, '', 0], [fileName, failedSheet, 0]]);
  assert.match(h.root.textContent, /所选工作表没有可识别的表头/);
  assert.deepEqual(picker().children.map(({ value }) => value).filter(Boolean), sheetNames);
  assert(!h.config().sources.some((entry) => entry.kind === 'production'));
  await choose(sheetName);
  assert.deepEqual(requests(), [[fileName, '', 0], [fileName, failedSheet, 0], [fileName, sheetName, 0]]);
  assert.equal(h.draft().headerRow, target.headerRow);
  assert.deepEqual(h.draft().mapping, target.mapping);
  const confirmation = h.all().find((node) => node.type === 'checkbox' &&
    node.parent.textContent.includes('已核对字段、日期、班次与数量口径'));
  assert.equal(confirmation.checked, false);
  confirmation.checked = true;
  await confirmation.onchange();
  await h.click('确认映射并保存来源');
  const saved = h.config().sources.find((entry) => entry.kind === 'production');
  assert.equal(saved.sheet, sheetName);
  assert.equal(saved.headerRow, target.headerRow);
  assert.deepEqual(saved.mapping, target.mapping);
  assert(!h.calls.some(({ body }) => body?.action === 'import'));
  await h.click(saved.name + ' · 产量');
  assert.equal(picker().value, sheetName);
});

test('reviewed monthly production binding requires confirmation and restores the exact sheet and B/D/F/G after reopening', async (t) => {
  const inspection = monthlyProductionInspection(), h = harness(t, { inspect: inspection });
  await h.ui.openTab('sources');
  await addProductionFolder(h);
  const folder = h.all().find((node) => node.tagName === 'input' && node['aria-label'] === '文件夹路径（可直接粘贴）');
  folder.value = 'C:/合成产量';
  await folder.onchange();
  await h.click('识别最新文件表头');
  await h.ui.flush();
  assert.equal(h.draft().sheet, '', 'inspection alone must not pin an automatically picked worksheet');
  assert.match(h.root.textContent, /B列 · 日期/);
  assert.match(h.root.textContent, /D列 · 在制工序/);
  assert.match(h.root.textContent, /F列 · 班次/);
  assert.match(h.root.textContent, /G列 · 当日产能/);
  assert.match(h.root.textContent, /白班、晚班/);
  assert.match(h.root.textContent, /不能视为已确认的实际零产量/);
  await h.click('应用 B/D/F/G 绑定并固定工作表');
  await h.ui.flush();
  const expected = { date: inspection.columns[1].id, process: inspection.columns[3].id,
    shift: inspection.columns[5].id, quantity: inspection.columns[6].id };
  assert.equal(h.draft().sheet, '11月生产跟踪表');
  assert.equal(h.draft().headerRow, 1);
  assert.deepEqual(h.draft().mapping, expected);
  assert.equal(h.draft().confirmed, false);
  assert.equal(h.draft().productionBinding?.missingQuantity || 'reject', 'reject',
    'applying columns does not silently allow missing production');
  assert.equal(h.config().sources.filter((source) => source.kind === 'production').length, 0);
  assert(!h.calls.some(({ body }) => body?.action === 'import'));
  const missing = h.all().find((node) => node.tagName === 'select' && node['aria-label'] === '实际产量未填写时');
  missing.value = 'pending';
  await missing.onchange();
  const confirm = h.all().find((node) => node.type === 'checkbox' &&
    node.parent.textContent.includes('已核对字段、日期、班次与数量口径'));
  assert.equal(confirm.checked, false);
  confirm.checked = true;
  await confirm.onchange();
  await h.click('确认映射并保存来源');
  const saved = h.config().sources.find((source) => source.kind === 'production');
  assert(saved);
  assert.deepEqual(saved.mapping, expected);
  assert.equal(saved.sheet, '11月生产跟踪表');
  assert.equal(saved.headerRow, 1);
  assert.equal(saved.productionBinding.missingQuantity, 'pending');
  await h.click(saved.name + ' · 产量');
  assert.deepEqual(h.draft().mapping, expected);
  assert.equal(h.all().find((node) => node.tagName === 'select' && node['aria-label'] === '工作表').value, saved.sheet);
  for (const [label, id] of [['日期 *', expected.date], ['工序 *', expected.process],
    ['班次 *', expected.shift], ['实际产量数值 *', expected.quantity]])
    assert.equal(h.all().find((node) => node.tagName === 'select' && node['aria-label'] === label).value, id);
  assert.match(h.root.textContent, /缺少该表时会提示，不会自动读取其他表/);
});

test('monthly binding follows the selected month and positions in a compact sheet', async (t) => {
  const inspection = monthlyProductionInspection();
  const title = '12月生产跟踪表';
  const hint = inspection.productionHints.monthlyTracking;
  inspection.sheet = hint.sheet = title;
  inspection.sheets = ['汇总', title];
  inspection.headerRow = 2;
  inspection.columns = inspection.columns.filter((column) => column.index !== 0 && column.index !== 2)
    .map((column, index) => ({ ...column, index }));
  const h = harness(t, { inspect: inspection });
  await h.ui.openTab('sources');
  await addProductionFolder(h);
  const folder = h.all().find((node) => node['aria-label'] === '文件夹路径（可直接粘贴）');
  folder.value = 'C:/产量新月份';
  await folder.onchange();
  await h.click('识别最新文件表头');
  assert.match(h.root.textContent, /核对「12月生产跟踪表」/);
  await h.click('应用 A/B/D/E 绑定并固定工作表');
  await h.ui.flush();
  assert.equal(h.draft().sheet, title);
  assert.equal(h.draft().headerRow, 2);
  assert.equal(h.draft().mapping.quantity, hint.quantityColumn);
});

test('bind a shared production workbook by pasting its path, pin its sheet, and refresh only that file', async (t) => {
  const inspection = monthlyProductionInspection();
  const newPath = 'Z:\\产量\\第二份.xlsx';
  const h = harness(t, {
    inspect: ({ draft }) => {
      if (draft.filePath !== newPath) return inspection;
      assert.equal(draft.sheet, '');
      assert.equal(draft.headerRow, 0);
      return { name: '第二份.xlsx', sheets: ['新的产量表'], sheet: '', headerRow: 0,
        columns: [], mapping: {}, schema: '', needsWorksheet: true };
    },
    repeatImport: { importedRows: 2, files: [{ name: '产量.xlsx', rows: 2, status: '已导入' }] },
  });
  await h.ui.openTab('sources');
  await h.click('添加产量来源');
  await h.click('手动设置');
  assert.equal(h.all().find((node) => node['aria-label'] === '产量来源类型').value, 'file');
  const pathInput = h.all().find((node) => node['aria-label'] === 'Excel 文件完整路径');
  pathInput.value = 'https://company.sharepoint.com/shared.xlsx';
  pathInput.oninput();
  await h.click('识别文件表头');
  assert.match(h.root.textContent, /这是网页共享链接.*资源管理器.*文件所有者/);
  assert(!h.calls.some(({ body }) => body?.action === 'inspect'));
  await h.ui.flush();
  assert.equal(h.draft().filePath, pathInput.value, 'an unfinished or invalid location does not block draft persistence');

  const sharedPath = String.raw`\\server\share\产量.xlsx`;
  pathInput.value = '"' + sharedPath + '"';
  pathInput.oninput();
  await h.click('选择 Excel');
  await h.ui.flush();
  assert.equal(h.draft().filePath, sharedPath, 'cancelling the picker keeps the pasted location');
  await h.click('识别文件表头');
  const request = h.calls.find(({ body }) => body?.action === 'inspect').body;
  assert.equal(request.draft.filePath, sharedPath);
  assert.equal(request.draft.folder, '');
  await h.click('应用 B/D/F/G 绑定并固定工作表');
  const confirm = h.all().find((node) => node.type === 'checkbox' &&
    node.parent.textContent.includes('已核对字段、日期、班次与数量口径'));
  confirm.checked = true;
  await confirm.onchange();
  await h.click('确认映射并保存来源');
  const saved = h.config().sources.find((source) => source.kind === 'production');
  assert.equal(saved.filePath, sharedPath);
  assert.equal(saved.sheet, inspection.sheet);
  await h.click('导入或刷新此 Excel');
  assert(h.calls.some(({ body }) => body?.action === 'import' && body.sourceId === saved.id));
  assert(!h.calls.some(({ body }) => body?.action === 'scan'));
  const location = h.all().find((node) => node['aria-label'] === 'Excel 文件完整路径');
  assert.equal(location.value, sharedPath);
  const identify = h.button('识别文件表头');
  location.value = newPath;
  location.oninput();
  assert.equal(h.button('识别文件表头'), identify, 'editing must not replace a pending click');
  assert(!h.all().some((node) => node.textContent === '导入或刷新此 Excel'));
  await h.ui.flush();
  assert.equal(h.draft().confirmed, false);
  assert.equal(h.draft().sheet, '');
  assert.equal(h.draft().headerRow, 0);
  assert.equal(h.draft().filePath, location.value);
  assert.equal(h.config().sources.find((source) => source.id === saved.id).filePath, sharedPath,
    'changing a draft path must not modify the saved source');
  await h.click('横向A4报告');
  await h.click('数据源与导入');
  assert.equal(h.all().find((node) => node['aria-label'] === 'Excel 文件完整路径').value, location.value);
  await h.click('识别文件表头');
  const newWorksheet = h.all().find((node) => node['aria-label'] === '工作表');
  assert.equal(newWorksheet.value, '');
  assert.deepEqual(newWorksheet.children.map(({ value }) => value).filter(Boolean), ['新的产量表']);
  assert(h.calls.filter(({ body }) => body?.action === 'import').length === 1);
  await h.click(saved.name + ' · 产量');
  await h.click('手动设置');
  assert.equal(h.all().find((node) => node['aria-label'] === 'Excel 文件完整路径').value, sharedPath);
});

test('guided production accepts a pasted UNC path and explicitly confirms even one worksheet', async (t) => {
  const inspection = monthlyProductionInspection();
  const sharedPath = '\\\\server\\share\\产量.xlsx';
  const h = harness(t, {
    inspect: ({ draft }) => {
      assert.equal(draft.filePath, sharedPath);
      return draft.sheet
        ? { ...inspection, sheets: [inspection.sheet] }
        : { name: inspection.name, sheets: [inspection.sheet], sheet: '', headerRow: 0,
          columns: [], mapping: {}, schema: '', needsWorksheet: true };
    },
    repeatImport: { importedRows: 2, files: [{ name: inspection.name, rows: 2, status: '已导入' }] },
  });
  await h.ui.openTab('sources');
  await h.click('添加产量来源');
  assert(h.all().some((node) => node.tagName === 'summary' && node.textContent === '粘贴共享文件路径'));
  assert(h.button('读取文件').disabled);
  const path = h.all().find((node) => node['aria-label'] === 'Excel 文件完整路径');
  path.value = ' "' + sharedPath + '" ';
  path.oninput();
  await h.click('读取文件');
  assert(!h.calls.some(({ body }) => body?.action === 'pickProductionFile'));
  assert.match(h.root.textContent, /第 2 步/);
  const worksheet = h.all().find((node) => node['aria-label'] === '工作表');
  assert.equal(worksheet.value, '');
  assert(h.button('使用这张工作表').disabled);
  assert(!h.config().sources.some((source) => source.kind === 'production'));
  worksheet.value = inspection.sheet;
  worksheet.onchange();
  await h.click('使用这张工作表');
  assert.match(h.root.textContent, /第 3 步/);
  assert.match(h.root.textContent, /G列 · 当日产能/);
  await h.click('导入已填写的产量');
  const saved = h.config().sources.find((source) => source.kind === 'production');
  assert.equal(saved.filePath, sharedPath);
  assert.equal(saved.sheet, inspection.sheet);
  assert(h.calls.some(({ body }) => body?.action === 'import' && body.sourceId === saved.id));
});

test('browser-only production can open existing daily manual settings without importing the link', async (t) => {
  const h = harness(t, { importRun: true });
  await h.ui.openTab('sources');
  await h.click('添加产量来源');
  const location = h.all().find((node) => node['aria-label'] === 'Excel 文件完整路径');
  location.value = 'https://company.sharepoint.com/browser-only.xlsx';
  location.oninput();
  await h.click('读取文件');
  assert.match(h.root.textContent, /这是网页共享链接.*文件所有者/);
  assert(!h.calls.some(({ body }) => body?.action === 'inspect'));
  await h.ui.flush();
  assert.equal(h.draft().filePath, '');
  await h.click('打开每日导表配置');
  const mode = h.all().find((node) => node['aria-label'] === '产量录入方式');
  assert.equal(mode.value, 'bound');
  mode.value = 'manual';
  await mode.onchange();
  assert(h.button('保存手填产量'));
  assert.equal(h.config().productionSource, '');
  assert(!h.calls.some(({ body }) => body?.action === 'import'));
});

test('choosing a single production workbook uses the Excel picker and preserves folder choice for existing sources', async (t) => {
  const pickedProductionFile = 'C:/OneDrive - 公司/产量.xlsx';
  const h = harness(t, { dailyProduction: true, pickedProductionFile });
  await h.ui.openTab('sources');
  await h.click('生产跟踪表 · 产量');
  assert.equal(h.all().find((node) => node['aria-label'] === '产量来源类型').value, 'folder');
  await h.click('添加产量来源');
  await h.click('手动设置');
  await h.click('选择 Excel');
  assert(h.calls.some(({ body }) => body?.action === 'pickProductionFile'));
  assert.equal(h.all().find((node) => node['aria-label'] === 'Excel 文件完整路径').value, pickedProductionFile);
  await h.ui.flush();
  assert.equal(h.draft().filePath, pickedProductionFile);
});

test('guided production confirms the exact workbook sheet before import and remembers it for refresh', async (t) => {
  const inspection = monthlyProductionInspection();
  const pickedProductionFile = 'Z:\\共享\\产量合成样表.xlsx';
  const h = harness(t, {
    inspect: inspection,
    pickedProductionFile,
    repeatImport: { importedRows: 2, files: [{ name: inspection.name, rows: 2, status: '已导入' }] },
  });
  await h.ui.openTab('sources');
  await h.click('添加产量来源');
  assert.match(h.root.textContent, /第 1 步/);
  assert(!h.all().some((node) => node['aria-label'] === '表头行，0自动'));
  await h.click('选择产量 Excel');
  assert.match(h.root.textContent, /第 2 步/);
  assert(h.button('使用这张工作表').disabled);
  const worksheet = h.all().find((node) => node['aria-label'] === '工作表');
  worksheet.value = inspection.sheet;
  await worksheet.onchange();
  await h.click('使用这张工作表');
  assert.match(h.root.textContent, /第 3 步/);
  assert.match(h.root.textContent, /G列 · 当日产能/);
  assert.match(h.root.textContent, /2 行产量未填写/);
  assert(!h.config().sources.some((item) => item.kind === 'production'));
  assert(!h.calls.some(({ body }) => body?.action === 'import'));

  await h.ui.flush();
  h.ui.clear();
  await h.ui.openTab('sources');
  await h.click('继续读取产量文件');
  assert.match(h.root.textContent, /G列 · 当日产能/);
  await h.click('导入已填写的产量');
  const saved = h.config().sources.find((item) => item.kind === 'production');
  assert.equal(saved.filePath, pickedProductionFile);
  assert.equal(saved.sheet, inspection.sheet);
  assert.equal(saved.mapping.quantity, inspection.columns[6].id);
  assert.equal(saved.productionBinding.missingQuantity, 'pending');
  assert.equal(h.config().productionSource, saved.id);
  await h.click('刷新产量');
  assert.deepEqual(h.calls.filter(({ body }) => body?.action === 'import').map(({ body }) => body.sourceId),
    [saved.id, saved.id]);
});

test('guided production will not confirm a target quantity column', async (t) => {
  const inspection = monthlyProductionInspection();
  const h = harness(t, {
    pickedProductionFile: 'C:\\合成.xlsx',
    inspect: { ...inspection, sheets: [inspection.sheet], productionHints: undefined },
  });
  await h.ui.openTab('sources');
  await h.click('添加产量来源');
  await h.click('选择产量 Excel');
  assert.match(h.root.textContent, /没找到/);
  assert(h.button('确认并导入').disabled);
  await h.click('手动设置');
  assert(h.all().some((node) => node['aria-label'] === '实际产量数值 *'));
  assert(!h.calls.some(({ body }) => body?.action === 'import'));
});

test('an unreviewed worksheet or inconsistent physical column metadata stays manual and unpinned', async (t) => {
  for (const scenario of ['wrong-sheet', 'moved-column']) {
    await t.test(scenario, async (t) => {
      const inspection = monthlyProductionInspection();
      if (scenario === 'wrong-sheet') inspection.sheet = '汇总';
      else inspection.columns[6].index = 7;
      const h = harness(t, { inspect: inspection });
      await h.ui.openTab('sources');
      await addProductionFolder(h);
      await h.click('识别最新文件表头');
      await h.ui.flush();
      assert(!h.all().some((node) => node.tagName === 'button' && /绑定并固定工作表/.test(node.textContent)));
      assert.equal(h.draft().sheet, '');
      assert.equal(h.draft().confirmed, false);
      assert.equal(h.config().sources.filter((source) => source.kind === 'production').length, 0);
    });
  }
});

test('sequential field mapping edits preserve each other before confirmation', async (t) => {
  const h = harness(t);
  await h.ui.activate();
  await h.click('数据源与导入');
  await h.click('BI不良数据 · 不良');
  const date = h.all().find((n) => n.tagName === 'select' && n.parent._text === '日期 *');
  date.value = 'h_0000000000000002';
  await date.onchange();
  const defect = h.all().find((n) => n.tagName === 'select' && n.parent._text === '不良项 *');
  defect.value = 'h_0000000000000001';
  await defect.onchange();
  await h.ui.flush();
  assert.equal(h.draft().mapping.date, 'h_0000000000000002');
  assert.equal(h.draft().mapping.defect, 'h_0000000000000001');
  assert.equal(h.config().sources[0].confirmed, false);
});
test('import column choices persist through preview and can be restored', async (t) => {
  const columns = [
    { id: 'h_0000000000000001', label: '不良项', type: 'text' },
    { id: 'h_0000000000000002', label: '日期', type: 'date' },
    { id: 'h_0000000000000003', label: '责任人', type: 'text' },
    { id: 'h_0000000000000004', label: '备用日期', type: 'date' },
  ];
  const h = harness(t, { inspect: {
    name: '导入.xlsx', sheet: 'container', sheets: ['container'], headerRow: 1, rowCount: 1,
    schema: 'columns-test', confidence: {}, preview: [], columns,
    mapping: { defect: columns[0].id, date: columns[1].id, employee: columns[2].id },
  } });
  await h.ui.activate();
  await h.ui.openTab('sources');
  await h.click('BI不良数据 · 不良');
  await h.click('识别最新文件表头');
  const control = (index) => h.all().find((n) => n.id === `lab-import-${columns[index].id}`);
  assert.equal(control(0).disabled, true);
  assert.equal(control(2).checked, true);
  control(2).checked = false;
  await control(2).onchange();
  await h.ui.flush();
  assert.equal(h.draft().mapping.employee, undefined);
  assert.deepEqual(h.draft().columns.map((column) => column.id), [columns[0].id, columns[1].id, columns[3].id]);
  await h.click('识别最新文件表头');
  assert.equal(control(2).checked, false);
  await h.click('全选列');
  await h.ui.flush();
  assert.equal(control(2).checked, true);
  assert.equal(h.draft().columns.length, 4);
  const dateField = h.all().find((n) => n.tagName === 'select' && n.parent._text === '日期 *');
  dateField.value = columns[3].id;
  await dateField.onchange();
  assert.equal(control(1).disabled, false);
  assert.equal(control(3).disabled, true);
});

test('actual source editor reinspection keeps the selected date column and shows its sample', async (t) => {
  const inspection = {
    name: 'BI.xlsx',
    sheet: 'Data',
    headerRow: 1,
    rowCount: 1,
    sheets: ['Data'],
    schema: 'test',
    confidence: { date: 'review' },
    columns: [
      { id: 'h_0000000000000001', label: '不良项', type: 'text', examples: ['装管反'] },
      { id: 'h_0000000000000002', label: '日期', type: 'date', examples: ['2026-09-19'] },
      { id: 'h_0000000000000003', label: 'Work Date', type: 'date', examples: ['2026-11-01'] },
    ],
    mapping: { date: 'h_0000000000000003', defect: 'h_0000000000000001' },
    preview: [['装管反', '2026-09-19', '2026-11-01']],
  };
  const h = harness(t, { inspect: inspection });
  await h.ui.activate();
  await h.click('数据源与导入');
  await h.click('BI不良数据 · 不良');
  const select = h.all().find((n) => n.tagName === 'select' && n.parent._text === '日期 *');
  select.value = 'h_0000000000000002';
  await select.onchange();
  await h.click('识别最新文件表头');
  await h.ui.flush();
  assert.equal(h.draft().mapping.date, 'h_0000000000000002');
  assert.ok(
    h
      .all()
      .some(
        (n) =>
          n.className === 'lab-date-mapping-note' &&
          n.textContent.includes('统计日期使用：日期；样例：2026-09-19'),
      ),
  );
});
test('recommended BI mapping is explicit, previews workflow semantics and persists independent Check Date rules', async (t) => {
  const inspection = {
    name: 'BI.xlsx',
    sheet: 'Data',
    sheets: ['Data'],
    headerRow: 1,
    rowCount: 1,
    schema: 'test',
    confidence: {},
    columns: [
      { id: 'h_0000000000000001', label: '不良项', type: 'text', examples: ['装管反'] },
      { id: 'h_0000000000000002', label: 'Work Date', type: 'date', examples: ['2026-10-16'] },
      {
        id: 'h_0000000000000003',
        label: 'Check Date',
        type: 'date',
        examples: ['2026-10-17 02:30:00'],
      },
      {
        id: 'h_0000000000000004',
        label: 'Workflow Step in Charge',
        type: 'text',
        examples: ['CN-MPO-装管'],
      },
    ],
    mapping: {
      date: 'h_0000000000000003',
      defect: 'h_0000000000000001',
      process: 'h_0000000000000004',
    },
    preview: [],
  };
  const h = harness(t, { inspect: inspection });
  await h.ui.activate();
  await h.click('数据源与导入');
  await h.click('BI不良数据 · 不良');
  await h.click('识别最新文件表头');
  await h.click('应用推荐字段与Check Date班次口径');
  assert.ok(h.root.textContent.includes('责任工序'));
  assert.ok(h.root.textContent.includes('08:00–18:40'));
  const advanced = h
    .all()
    .find((n) => n.tagName === 'details' && n.textContent.includes('调整班次时间与名称'));
  advanced.open = true;
  const clock = h.all().find((n) => n.tagName === 'input' && n.parent._text === '白班开始');
  clock.value = '08:10';
  await clock.onchange();
  assert.ok(
    h.all().includes(advanced),
    'editing a clock must not rebuild or close advanced controls',
  );
  assert.equal(advanced.open, true);
  clock.value = '08:00';
  await clock.onchange();
  assert.equal(
    h.calendar().sources.bi,
    undefined,
    'recommendation remains a draft until confirmation',
  );
  const check = h
    .all()
    .find(
      (n) =>
        n.tagName === 'input' &&
        n.type === 'checkbox' &&
        n.parent.textContent.includes('已核对字段'),
    );
  check.checked = true;
  await check.onchange();
  await h.click('确认映射并保存来源');
  await h.ui.flush();
  assert.equal(h.calendar().sources.bi.timeColumn, 'h_0000000000000003');
  assert.equal(h.config().sources[0].mapping.process, 'h_0000000000000004');
  await h.ui.reload();
  assert.equal(h.calendar().sources.bi.mode, 'check-time');
});

test('recommendation preserves Work Date for business dates when Check Date is incomplete', async (t) => {
  const workDate = 'h_0000000000000002';
  const checkDate = 'h_0000000000000003';
  const h = harness(t, {
    inspect: {
      name: 'BI.xlsx', sheet: 'Data', sheets: ['Data'], headerRow: 1, rowCount: 2,
      schema: 'test', confidence: {}, preview: [],
      dateFallback: { missingCheckDates: 1 },
      columns: [
        { id: 'h_0000000000000001', label: '不良项', type: 'text' },
        { id: workDate, label: 'Work Date', type: 'date' },
        { id: checkDate, label: 'Check Date', type: 'date' },
      ],
      mapping: { date: workDate, defect: 'h_0000000000000001' },
    },
  });
  await h.ui.activate();
  await h.click('数据源与导入');
  await h.click('BI不良数据 · 不良');
  await h.click('识别最新文件表头');
  assert.match(h.root.textContent, /Check Date 有 1 行为空/);
  await h.click('应用 Work Date 与班次设置');
  await h.ui.flush();
  assert.equal(h.draft().mapping.date, workDate);
  const confirm = h.all().find(
    (n) => n.tagName === 'input' && n.type === 'checkbox' && n.parent.textContent.includes('已核对字段'),
  );
  confirm.checked = true;
  await confirm.onchange();
  await h.click('确认映射并保存来源');
  await h.ui.flush();
  assert.equal(h.config().sources[0].mapping.date, workDate);
  assert.equal(h.calendar().sources.bi.timeColumn, checkDate);
  assert.equal(h.calendar().sources.bi.dateBasis, 'mapped');
});

test('existing report-time source can switch to judgment time and keeps the night shift date rule', async (t) => {
  const defect = 'h_0000000000000001';
  const report = 'h_0000000000000002';
  const judgment = 'h_0000000000000003';
  const h = harness(t, { importRun: true, inspect: {
    name: '异常品.xlsx', sheet: 'container', sheets: ['container'], headerRow: 1, rowCount: 2,
    schema: 'test', confidence: {}, preview: [], decisionDateColumn: judgment,
    columns: [{ id: defect, label: '不良项', type: 'text' },
      { id: report, label: '报告时间', type: 'date' },
      { id: judgment, label: '判定时间', type: 'date' }],
    mapping: { date: judgment, defect },
  } });
  await h.ui.openTab('sources');
  await h.click('BI不良数据 · 不良');
  await h.click('识别最新文件表头');
  assert.match(h.root.textContent, /报告时间/);
  await h.click('改用判定时间');
  assert.match(h.root.textContent, /判定时间的归班日期/);
  const confirm = h.all().find((n) => n.type === 'checkbox' && n.parent.textContent.includes('已核对字段'));
  confirm.checked = true;
  await confirm.onchange();
  await h.click('确认映射并保存来源');
  assert.equal(h.config().sources[0].mapping.date, judgment);
  assert.equal(h.calendar().sources.bi.timeColumn, judgment);
  assert.equal(h.calendar().sources.bi.dateBasis, 'start');
  assert.match(h.root.textContent, /重新导入|扫描并导入/);
});
test('late analysis replies cannot repopulate a cleared workspace', async (t) => {
  let release;
  const h = harness(t, { waitAnalyze: () => new Promise((r) => (release = r)) });
  const opening = h.ui.activate();
  for (let i = 0; i < 20 && !release; i++) await new Promise((r) => setImmediate(r));
  assert.ok(release);
  h.ui.clear();
  release();
  await opening;
  assert.equal(h.root.children.length, 0);
});

test('new chart editor stages multiple filters including process exclusions until the chart is saved', async (t) => {
  const h = harness(t, { breakdown: true, responsibleHeader: true, importRun: true });
  const cards = () => h.panelState().sources.bi.schemes[0].periods.day.panels;
  await h.ui.openTab('day');
  await h.click('新增板块');
  await h.click('设置此图筛选');
  const exclude = h.all().find(n => n['aria-label'] === '排除责任工序关键词');
  exclude.value = '返修、返工';
  await h.click('添加筛选条件');
  const dialog = () => h.all().find(n => n['aria-labelledby'] === 'labFilterTitle');
  const input = label => h.all().find(n => dialog().contains(n) && n['aria-label'] === label);
  const field = input('字段');
  field.value = 'defect';
  await field.onchange();
  const op = input('规则');
  op.value = 'containsAny';
  await op.onchange();
  input('规则内容').value = '内断、无纤';
  await input('规则内容').onkeydown({ key: 'Enter', preventDefault() {} });
  await h.click('保存此条件');
  await h.click('使用这些条件');
  assert.equal(cards().length, 2);
  await h.click('完成并自动保存');
  await h.ui.flush();
  const chart = cards().at(-1);
  const filters = P.bindQuery(chart.query, h.config().sources[0]).filters;
  assert.deepEqual(filters.map(f => [f.op, f.values]), [
    ['contains', ['内断','无纤']], ['notContains', ['返修']], ['notContains', ['返工']],
  ]);
  assert.equal(cards().filter(p => p.scope === 'page').length, 2);
});

test('custom panels can be added, copied, moved, deleted, and recovered on reload without changing records', async (t) => {
  const h = harness(t);
  await h.ui.activate();
  await h.click('新增板块');
  const title = h.all().find((n) => n.tagName === 'input' && n.parent._text === '板块标题');
  title.value = '装管班次分析';
  await title.onchange();
  const dimension = h
    .all()
    .find(
      (n) =>
        n.tagName === 'select' &&
        n.parent._text === '分析维度' &&
        n.parent.parent.className === 'lab-panel-form',
    );
  dimension.value = 'shift';
  await dimension.onchange();
  await h.click('完成并自动保存');
  await h.ui.flush();
  const day = () => h.panelState().sources.bi.schemes[0].periods.day;
  assert.equal(day().panels.length, 3);
  assert.equal(day().panels[2].query.dimension, 'shift');
  const custom = () => h.all().find((n) => n['data-panel-id'] === day().panels[2].id);
  const menu = h.all().find((n) => custom().contains(n) &&
    n.tagName === 'details' && n.children[0]?._text === '板块操作');
  assert.ok(menu);
  assert.ok(!menu.open);
  menu.open = true;
  const copy = menu.children
    .flatMap((n) => n.children)
    .find((n) => n.tagName === 'button' && n.textContent === '复制');
  assert.ok(copy);
  await copy.onclick();
  await h.ui.flush();
  assert.equal(day().panels.length, 4);
  assert.equal(day().panels[3].title, '装管班次分析 副本');
  await h.ui.reload();
  assert.equal(day().panels.length, 4);
  assert.ok(h.root.textContent.includes('装管班次分析'));
  assert.equal(h.config().report.charts.length, 0);
});

test('quick-add opens a short choice list, follows live page filters, and reuses an existing preset', async (t) => {
  const h = harness(t, { breakdown: true, responsibleHeader: true, importRun: true, mlightGuide: true });
  await h.ui.activate();
  const pending = h.all().find((n) => n.type === 'checkbox' && n.parent.textContent.includes('忽略未判定且原因空白'));
  assert.ok(pending);
  pending.checked = false;
  await pending.onchange();
  await h.beginCombinedCondition();
  const filter = h.all().find((n) => n.type === 'checkbox' && n.parent.textContent.includes('装管反'));
  filter.checked = true;
  await filter.onchange();
  await h.applyCombinedCondition();
  await h.click('添加分析内容');
  assert.equal(h.button('看匹配产量').disabled, true);
  assert.equal(h.button('看不良率变化').disabled, true);
  assert.ok(!h.all().some((n) => n.tagName === 'input' && n.parent._text === '板块标题'));
  await h.click('找不良最多的责任工序');
  await h.ui.flush();
  const day = () => h.panelState().sources.bi.schemes[0].periods.day;
  const preset = day().panels.at(-1);
  assert.equal(preset.title, '责任工序不良排行');
  assert.equal(preset.scope, 'filters');
  assert.deepEqual(preset.query.dimension, { column: '责任工序' });
  assert.equal(preset.query.metric, 'quantity');
  assert.deepEqual(preset.query.filters, []);
  assert(h.calls.some(({ body }) => body?.action === 'analyze' && body.query.dimension === 'h_0000000000000003' &&
    body.query.ignorePendingDecisions === false &&
    body.query.filters.some((condition) => condition.values.includes('装管反'))));
  await h.click('添加分析内容');
  await h.click('找不良最多的责任工序');
  await h.ui.flush();
  assert.equal(day().panels.length, 3);
  assert.match(h.root.textContent, /这个分析内容已经添加/);
  await h.ui.reload();
  assert.equal(day().panels.at(-1).id, preset.id);
});

test('quick-add uses the selected production source for a rate trend and offers quantity for A4', async (t) => {
  const h = harness(t, { breakdown: true, importRun: true, dailyProduction: true });
  await h.ui.activate();
  const production = h.all().find((n) => n.tagName === 'select' && n['aria-label'] === '产量数据源');
  assert.ok(production);
  production.value = 'production';
  await production.onchange();
  await h.click('添加分析内容');
  assert.equal(h.button('看不良率变化').disabled, false);
  await h.click('看不良率变化');
  await h.ui.flush();
  const preset = h.panelState().sources.bi.schemes[0].periods.day.panels.at(-1);
  assert.equal(preset.kind, 'trend');
  assert.equal(preset.query.metric, 'rate');
  assert(h.calls.some(({ body }) => body?.action === 'analyze' && body.productionId === 'production' &&
    body.query.metric === 'rate'));
  await h.click('将本板块的数量加入报告');
  await h.ui.flush();
  assert.equal(h.config().report.charts.at(-1).metric, 'quantity');
});

test('sharing is wired to a scheme export and day/month panel edits stay isolated', async (t) => {
  const h = harness(t);
  await h.ui.activate();
  await h.click('管理与分享');
  await h.click('分享当前方案');
  assert.equal(h.calls.filter((c) => c.body?.action === 'panelsExport').length, 1);
  await h.click('完成');
  await h.click('每月');
  await h.click('新增板块');
  await h.click('完成并自动保存');
  await h.ui.flush();
  const s = h.panelState().sources.bi.schemes[0];
  assert.equal(s.periods.month.panels.length, 3);
  assert.equal(s.periods.day.panels.length, 2);
});

test('independent dimension panels still render when the public query has no rows', async (t) => {
  const h = harness(t, { emptyMain: true });
  await h.ui.activate();
  await h.click('新增板块');
  const dimension = h
    .all()
    .find(
      (n) =>
        n.tagName === 'select' &&
        n.parent._text === '分析维度' &&
        n.parent.parent.className === 'lab-panel-form',
    );
  dimension.value = 'shift';
  await dimension.onchange();
  await h.click('完成并自动保存');
  await h.ui.flush();
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  assert.ok(
    h.calls.some((c) => c.body?.action === 'analyze' && c.body.query.dimension === 'shift'),
  );
  assert.ok(h.root.textContent.includes('张三') || h.all().some((n) => n.markup?.includes('张三')));
});
test('a missing shared field blocks analysis while keeping reset controls usable', async (t) => {
  const h = harness(t, { badField: true });
  await h.ui.activate();
  assert.equal(h.calls.filter((c) => c.body?.action === 'analyze').length, 0);
  assert.ok(h.root.textContent.includes('Missing field'));
  await h.click('重置本面板');
  assert.ok(h.calls.some((c) => c.body?.action === 'analyze'));
});

test('configured export map is sent with analyze and export, enabling the native template', async (t) => {
  const columns = { '容器号': 'h_0000000000000001', '数量': 'h_0000000000000002', '判定原因': 'h_0000000000000003' };
  const h = harness(t, {
    templateMaps: [{ id: 'map1', name: 'BI转异常品', sourceId: 'bi', columns }],
  });
  await h.ui.activate();
  await h.ui.openTab('analysis');
  await h.ui.flush();
  const analyzed = h.calls.filter(({ body }) => body?.action === 'analyze').at(-1).body;
  assert.deepEqual(analyzed.templateMap, columns, 'analyze carries the active map');
  // The mapping makes the export button available even for a foreign source.
  await h.click('按原表导出 Excel');
  const request = h.calls.filter(({ body }) => body?.action === 'exportOriginalReport').at(-1).body;
  assert.deepEqual(request.templateMap, columns, 'export carries the same map');
});

test('export mapping editor is offered and can be opened for a foreign source', async (t) => {
  const h = harness(t);
  await h.ui.activate();
  await h.ui.openTab('analysis');
  await h.ui.flush();
  assert(h.button('配置导出列映射'), 'mapping editor entry is shown without a native template');
  await h.click('配置导出列映射');
  const dialog = h.all().find((n) => n.tagName === 'dialog');
  assert(dialog, 'mapping dialog opens');
  const selects = h.all().filter((n) => n.tagName === 'select');
  // One scheme selector + one source-column selector per 25 template header.
  assert.ok(selects.length >= 26, `expected 26 selects, got ${selects.length}`);
});

test('mLight virtual cursor waits for a real query and filter, opens the real export menu', async (t) => {
  const h = harness(t, { mlightGuide: true, originalTemplate: true, importRun: true });
  const pointer = () => h.all().find((n) => n['data-guide-cursor'] === '');
  await h.ui.openTab('analysis');
  const requests = h.calls.length;
  await h.click('筛选导出引导');
  assert.equal(h.calls.length, requests);
  openGuidedAnalysisFilters(pointer());
  assert.equal(pointer().textContent, '查询');
  assert.ok(!h.all().some((n) => n.textContent === '用全部日期查询'));
  await h.click('查询');
  assert.match(pointer().textContent, /^判定原因/);
  await pointer().onclick();
  await h.click('取消');
  assert.match(pointer().textContent, /^判定原因/);
  await pointer().onclick();
  const search = h.all().find((n) => n['aria-label'] === '搜索筛选值');
  assert.equal(pointer().children[0], search);
  search.value = '装管反';
  await search.onkeydown({ key: 'Enter', preventDefault() {} });
  assert.equal(pointer().className, 'lab-facet-list');
  for (const label of pointer().children) {
    const box = label.children[0];
    box.checked = true;
    await box.onchange();
  }
  assert.equal(pointer().textContent, '应用筛选');
  await h.click('应用筛选');
  assert.equal(pointer().textContent, '报表与导出');
  const exports = pointer().parent;
  assert.equal(exports.open, false);
  exports.open = true;
  exports.ontoggle();
  assert.equal(pointer().textContent, '按原表导出 Excel');
  await h.click('按原表导出 Excel');
  const request = h.calls.findLast((x) => x.body.action === 'exportOriginalReport').body;
  assert.equal(request.query.range, 'custom');
  assert.deepEqual(request.query.filters, [{
    field: 'h_0000000000000010', op: 'in', values: ['装管反', 'CN_MPO_装管反'], caseSensitive: false,
  }]);
  assert.match(h.root.textContent, /导出文件已保存/);
});

test('quick report uses the applied query and remembers custom headers for this source', async (t) => {
  const h = harness(t, { mlightGuide: true, importRun: true });
  await h.ui.openTab('day');
  const first = h.config().sharedAnalysis;
  assert.equal(first.period, 'day');
  assert.equal(first.query.range, 'calendarDay');
  await h.click('编辑导出表头');
  const title = h.all().find((n) => n['aria-label'] === '导出表头 判定原因');
  title.value = '判定分类';
  title.oninput();
  await h.click('保存并导出');
  const request = h.calls.findLast((x) => x.body.action === 'exportQuickReport').body;
  assert.equal(request.sourceId, first.sourceId);
  assert.deepEqual(request.query, { ...first.query, range: 'custom', start: '2026-09-19', end: '2026-09-20' });
  assert.deepEqual(request.layout, h.config().quickExports[first.sourceId]);
  assert.ok(request.layout.columns.some((c) => c.title === '判定分类'));
  await h.click('快捷导出 Excel');
  assert.deepEqual(h.calls.findLast((x) => x.body.action === 'exportQuickReport').body.layout, request.layout);
});

test('staff guide points to compound filtering, the real owner and a point with rows', async (t) => {
  const h = harness(t, { mlightGuide: true, importRun: true, breakdown: true, employeeAnalysis: {}, guidedStaff: true });
  const target = () => {
    const matches = h.all().filter((n) => n['data-guide-cursor'] === '');
    assert.equal(matches.length, 1);
    return matches[0];
  };
  await h.ui.openTab('day');
  const requests = h.calls.length;
  await h.click('责任人分析引导');
  assert.equal(h.calls.length, requests);
  openGuidedAnalysisFilters(target());
  assert.equal(target().textContent, '查询');
  await target().onclick();
  assert.match(target().textContent, /工序/);
  await target().onclick();
  const apply = async (choices) => {
    for (const label of choices) {
      const check = h.all().find((n) => n.tagName === 'input' && n.type === 'checkbox' && n.parent.textContent.startsWith(label + ' ('));
      assert.ok(check, label);
      check.checked = true;
      await check.onchange();
    }
    assert.equal(target().textContent, '应用筛选');
    await target().onclick();
  };
  await apply(['剪线', '装管', '并带', '剥线']);
  assert.match(target().textContent, /^判定原因/);
  await target().onclick();
  await apply(['并纤反', '装管反']);
  assert.equal(target().textContent, '责任人分析');
  await target().onclick();
  assert.match(target()['aria-label'], /^甲员/);
  await target().onclick();
  assert.match(target()['aria-label'], /查看09-19/);
  await target().onclick();
  const detail = h.calls.findLast(({ body }) => body?.action === 'employeeDetails').body;
  assert.equal(detail.employee, '甲员');
  assert.deepEqual(detail.range, { start: '2026-09-19', end: '2026-09-19' });
  assert.deepEqual(detail.query.filters.map((filter) => filter.values), [
    ['剪线', '装管', '并带', '剥线'], ['并纤反', '装管反'],
  ]);
  assert.match(h.root.textContent, /2026-09-20 06:59:59/);
  assert.ok(!h.all().some((n) => n['data-guide-cursor'] === ''));
});

async function selectTemplateGuideFilter(h, pointer) {
  await h.ui.openTab('analysis');
  await h.click('模板导出教程');
  openGuidedAnalysisFilters(pointer());
  assert.equal(pointer().textContent, '查询');
  await h.click('查询');
  assert.match(pointer().textContent, /^判定原因/);
  await pointer().onclick();
  const search = h.all().find((n) => n['aria-label'] === '搜索筛选值');
  search.value = '装管反';
  await search.onkeydown({ key: 'Enter', preventDefault() {} });
  const selected = pointer().children[0].children[0];
  selected.checked = true;
  await selected.onchange();
  assert.equal(pointer().textContent, '应用筛选');
  await h.click('应用筛选');
  assert.equal(pointer().textContent, '每日导表配置');
  await h.click('每日导表配置');
  assert.equal(pointer().textContent, '选择目标模板');
}
function expandGuidedExport(pointer) {
  assert.equal(pointer().textContent, '报表与导出');
  const section = pointer().parent;
  assert.equal(section.open, false);
  section.open = true;
  section.ontoggle();
  assert.equal(pointer().textContent, '按原表导出 Excel');
}

test('template tutorial uses real daily settings and does not advance on canceled or invalid template', async (t) => {
  const h = harness(t, { mlightGuide: true, originalTemplate: true, importRun: true, templateGuide: true });
  const pointer = () => h.all().find((n) => n['data-guide-cursor'] === '');
  await selectTemplateGuideFilter(h, pointer);
  await h.click('选择目标模板');
  assert.equal(pointer().textContent, '选择目标模板');
  await h.click('选择目标模板');
  assert.match(h.root.textContent, /模板工作表或表头/);
  assert.equal(pointer().textContent, '选择目标模板');
  await h.click('选择目标模板');
  assert.ok(h.config().dailyReports.bi.templatePath.endsWith('目标模板.xlsx'));
  assert.equal(pointer().textContent, '完成配置');
  await h.click('完成配置');
  expandGuidedExport(pointer);
  await h.click('按原表导出 Excel');
  const action = h.calls.findLast(({ body }) => body.action === 'exportOriginalReport').body;
  assert.equal(action.query.filters[0].field, 'h_0000000000000010');
  assert.equal(h.calls.some(({body}) => body.action === 'exportQuickReport'), false);
  assert.match(h.root.textContent, /已完成.*导出结果.xlsx.*2 条/);
  await h.click('关闭引导');
  assert.equal(pointer(), undefined);
});

test('template guide remembers an analysis workbook through the normal template setting', async (t) => {
  const templatePath = 'C:/合成/旧分析报表.xlsx';
  const h = harness(t, { mlightGuide: true, originalTemplate: true, importRun: true,
    pickedReport: { layoutOnly: true, fileName: '旧分析报表.xlsx', templatePath,
      templateToken: 'analyzed-template', sheets: ['总表', '旧判定原因'] } });
  const pointer = () => h.all().find((n) => n['data-guide-cursor'] === '');
  await selectTemplateGuideFilter(h, pointer);
  await h.click('选择目标模板');
  assert.equal(h.config().dailyReports.bi.templatePath, templatePath);
  assert.equal(h.config().dailyReports.bi.chartLayout, 'reason-columns');
  assert.match(h.root.textContent, /已记住模板：旧分析报表.xlsx/);
  await h.click('完成配置');
  expandGuidedExport(pointer);
  await h.click('按原表导出 Excel');
  assert.equal(h.calls.filter(({body}) => body.action === 'chooseOriginalTemplate').length, 1);
});

test('homepage detail opens with its exact query without replacing the published homepage query', async (t) => {
  const h = harness(t, { mlightGuide: true, importRun: true });
  await h.ui.openTab('day');
  const shared = h.config().sharedAnalysis;
  const query = { ...shared.query, start: '2026-09-19', end: '2026-09-19',
    filters: [{ field: 'defect', op: 'in', values: ['装管反'], caseSensitive: true }] };
  await h.ui.openTab('day', { sourceId: shared.sourceId, query, drill: true });
  const body = h.calls.findLast((x) => x.body.action === 'analyze').body;
  assert.equal(body.sourceId, shared.sourceId);
  assert.deepEqual(body.query, query);
  assert.deepEqual(h.config().sharedAnalysis, shared);
});

test('homepage filters stay temporary when opening linked periods and their source', async (t) => {
  const h = harness(t, { breakdown: true, responsibleHeader: true });
  const analysisQuery = () => h.calls.findLast(({ body }) => body?.action === 'analyze').body.query;
  const periods = () => h.panelState().sources.bi.schemes[0].periods;
  const configured = {
    ...M.viewDefaults('day'),
    filters: [{ field: 'process', op: 'in', values: ['剪线'], caseSensitive: false }],
  };
  await h.ui.openTab('day', { sourceId: 'bi', query: configured });
  await h.click('每周');
  const reference = h.all().find((node) => node.tagName === 'select' &&
    (node['aria-label'] === '引用筛选' || node.parent._text === '引用筛选'));
  assert.ok(reference, 'missing select 引用筛选');
  reference.value = 'day';
  await reference.onchange();
  await h.ui.flush();
  const saved = structuredClone(periods());
  const shared = structuredClone(h.config().sharedAnalysis);
  const drill = {
    ...shared.query,
    range: 'custom', start: '2026-09-19', end: '2026-09-19',
    filters: [{ field: 'defect', op: 'in', values: ['装管反'], caseSensitive: true }],
  };
  const home = { sourceId: 'bi', query: drill };

  await h.ui.openTab('week', home);
  assert.equal(analysisQuery().range, 'calendarWeek');
  assert.deepEqual(analysisQuery().filters, configured.filters);
  await h.ui.openTab('week', { ...home, drill: true });
  assert.deepEqual(analysisQuery(), drill);
  assert.match(h.root.textContent, /首页明细筛选/);
  await h.ui.flush();
  assert.deepEqual(periods(), saved);
  assert.deepEqual(h.config().sharedAnalysis, shared);
  await h.click('返回周期筛选');
  assert.equal(analysisQuery().range, 'calendarWeek');
  assert.deepEqual(analysisQuery().filters, configured.filters);

  await h.ui.openTab('day', { ...home, drill: true });
  assert.deepEqual(analysisQuery(), drill);
  await h.click('每周');
  await h.ui.flush();
  assert.deepEqual(analysisQuery().filters, configured.filters);
  assert.deepEqual(periods(), saved);
});

test('import history confirms reversible changes and refreshes the source-bound batch revision', async (t) => {
  const h = harness(t, { importHistory: {}, importRun: true });
  await h.ui.openTab('sources');
  await h.click('BI不良数据 · 不良');
  await h.click('查看导入历史');
  assert(h.root.textContent.includes('合成误导入.csv'));
  await h.click('撤销此批次');
  assert(h.all().some((node) => node.tagName === 'dialog' && node.open));
  assert.equal(h.calls.some(({ body }) => body.action === 'setImportBatch'), false);
  await h.click('取消');
  assert.equal(h.calls.some(({ body }) => body.action === 'setImportBatch'), false);
  await h.click('撤销此批次');
  const confirm = h.all().findLast((node) => node.tagName === 'button' && node.textContent === '撤销此批次');
  await confirm.onclick();
  const withdrawal = h.calls.findLast(({ body }) => body.action === 'setImportBatch').body;
  assert.deepEqual({ ...withdrawal }, {
    action: 'setImportBatch', sourceId: 'bi', batchId: 'session-batch-1', enabled: false, revision: 1,
  });
  assert(h.root.textContent.includes('已撤销'));
  await h.click('恢复此批次');
  await h.all().findLast((node) => node.tagName === 'button' && node.textContent === '恢复此批次').onclick();
  const restoration = h.calls.findLast(({ body }) => body.action === 'setImportBatch').body;
  assert.equal(restoration.enabled, true);
  assert.equal(restoration.revision, 2);
  h.ui.clear();
  await h.ui.openTab('sources');
  await h.click('BI不良数据 · 不良');
  assert(h.button('查看导入历史'));
  assert(!h.root.textContent.includes('合成误导入.csv'));
});

test('contains previews a live rule, then reopens the same keyword for editing', async (t) => {
  const h = harness(t, { mlightGuide: true, importRun: true });
  await h.ui.openTab('day');
  await h.beginCombinedCondition();
  const dialog = () => h.all().find((n) => n.tagName === 'dialog' && n['aria-labelledby'] === 'labFilterTitle');
  const rule = () => dialog().children[1].children.find((n) => n._text === '规则').lastChild;
  const keyword = () => dialog().children[1].children.find((n) => n._text === '规则内容').lastChild;
  rule().value = 'contains';
  await rule().onchange();
  keyword().value = ' 装管反 ';
  await keyword().onkeydown({ key: 'Enter', preventDefault() {} });
  const preview = h.calls.findLast(({ body }) => body?.action === 'facets').body;
  assert.equal(preview.search, '装管反');
  assert.equal(preview.matchOp, 'contains');
  assert.match(dialog().textContent, /命中 2 条记录 · 2 个不同值/);
  await h.applyCombinedCondition();
  const applied = h.calls.findLast(({ body }) => body?.action === 'analyze').body.query.filters;
  assert.deepEqual(applied, [{ field: 'defect', op: 'contains', values: ['装管反'], caseSensitive: false }]);
  await h.click('不良项 · 包含文字 · 装管反');
  assert.equal(rule().value, 'contains');
  assert.equal(keyword().value, '装管反');
  assert.deepEqual(h.calls.findLast(({ body }) => body?.action === 'facets').body.query.filters, []);
});

test('named rule sets round trip raw header conditions and keep the original rules', async (t) => {
  const h = harness(t, { mlightGuide: true, originalTemplate: true, importRun: true, stationHeader: '工单号' });
  await h.ui.openTab('week');
  await h.click('每日导表配置');
  await h.click('新建方案');
  const change = async (label, value) => {
    const control = h.all().find(node => node['aria-label'] === label);
    assert.ok(control, label);
    control.value = value;
    await control.onchange();
  };
  await change('新方案名称', '工单筛选');
  await change('项目名称 1', '指定工单');
  await h.click('添加表头条件');
  await change('筛选表头', 'h_0000000000000012');
  await change('筛选值', 'WO2、WO3');
  await h.click('保存为新方案');
  const report = () => h.config().dailyReports.bi;
  assert.deepEqual(report().usualRuleProfiles.map(p => p.name), ['原有方案', '工单筛选']);
  const active = report().activeUsualProfile;
  await change('当前规则方案', 'initial');
  assert.equal(report().usualProcessRules.length, 5);
  await change('当前规则方案', active);
  assert.deepEqual(report().usualProcessRules[0].filters[0].values, ['WO2', 'WO3']);
  await h.click('完成配置');
  await h.click('导出常用工序周报');
  const request = h.calls.findLast(({ body }) => body?.action === 'exportOriginalReport').body;
  assert.equal(request.period, 'week');
  assert.ok(request.query.end >= request.query.start);
  assert.equal(request.weekToDate, undefined);
});

test('usual process report stores editable rules and exports without a template selection', async (t) => {
  const h = harness(t, { mlightGuide: true, originalTemplate: true, importRun: true });
  await h.ui.openTab('day');
  await h.click('每日导表配置');
  await h.click('启用常用日报');
  const saved = h.config().dailyReports.bi;
  assert.equal(saved.fiveProcessPreset, true);
  assert.equal(saved.includeRate, true);
  assert.equal(saved.productionMode, 'bound');
  assert.match(h.root.textContent, /剪线 · 物料穿错/);
  assert.match(h.root.textContent, /装管 · 内断、插芯内部断纤/);
  assert.match(h.root.textContent, /常用工序日报规则决定不良数/);
  await h.click('编辑日报筛选规则');
  const setField = async (label, value) => {
    const field = h.all().find((node) => node['aria-label'] === label);
    assert.ok(field, label);
    field.value = value;
    await field.onchange();
  };
  await setField('项目名称 1', '剪线穿料');
  await setField('排除责任工序关键词', '返修、 rework 、返修');
  await setField('判定原因关键词 1', '，');
  await setField('责任工序 1', '');
  await h.click('保存并启用');
  assert.match(h.root.textContent, /第 1 条请填写项目名称和至少一个筛选条件/);
  assert.equal(h.config().dailyReports.bi.usualProcessRules, saved.usualProcessRules);
  await setField('责任工序 1', '剪线');
  await setField('判定原因关键词 1', '物料多穿少穿、物料穿反');
  await h.click('删除第 5 条');
  await h.click('添加规则');
  await setField('项目名称 5', '来料项目');
  await setField('责任工序 5', '装管，来料检查');
  await setField('判定原因关键词 5', '端子错位、漏装');
  await h.click('保存并启用');
  const savedRules = h.config().dailyReports.bi.usualProcessRules;
  assert.deepEqual(h.config().dailyReports.bi.excludedProcessKeywords, ['返修', 'rework']);
  assert.equal(savedRules.length, 5);
  assert.deepEqual(savedRules[0],
    { id: 'material', label: '剪线穿料', processKeywords: ['剪线'], reasonKeywords: ['物料多穿少穿', '物料穿反'] });
  assert.deepEqual(savedRules.at(-1).processKeywords, ['装管', '来料检查']);
  assert.deepEqual(savedRules.at(-1).reasonKeywords, ['端子错位', '漏装']);
  await h.click('完成配置');
  await h.click('每日导表配置');
  assert.match(h.root.textContent, /常用工序日报 · 已启用/);
  assert.match(h.root.textContent, /剪线穿料 · 剪线 · 物料多穿少穿、物料穿反/);
  assert.match(h.root.textContent, /来料项目 · 装管、来料检查/);
  assert.match(h.root.textContent, /排除责任工序含有 返修、rework/);
  const exports = h.all().filter((node) => node.tagName === 'button' && node.textContent === '导出常用工序日报');
  assert.equal(exports.length, 2, 'also appears in the main report actions');
  await exports.at(-1).onclick();
  await h.saveDatedReport();
  const request = h.calls.findLast(({ body }) => body?.action === 'exportOriginalReport').body;
  assert.equal(request.useDailyTemplate, undefined);
  assert.equal(h.calls.some(({ body }) => body?.action === 'chooseOriginalTemplate'), false);
  await h.click('每日导表配置');
  await h.click('停用常用日报');
  assert.equal(h.config().dailyReports.bi.fiveProcessPreset, false);
  assert.equal(h.config().dailyReports.bi.reportBuilder, saved.reportBuilder);
  assert.deepEqual(h.config().dailyReports.bi.usualProcessRules, savedRules);
});

test('responsibility trend keeps both filters, opens exact business date details and rejects stale snapshots', async (t) => {
  const employeeAnalysis = {};
  const h = harness(t, { importRun: true, breakdown: true, employeeAnalysis });
  await h.ui.openTab('day');
  const shared = h.config().sharedAnalysis;
  const filters = [
    { field: 'process', op: 'in', values: ['剪线', '装管', '并带', '剥线'], caseSensitive: true },
    { field: 'defect', op: 'in', values: ['并纤反', '装管反'], caseSensitive: true },
  ];
  await h.ui.openTab('day', { sourceId: shared.sourceId, query: { ...shared.query, filters }, drill: true });
  await h.click('责任人分析');
  assert.deepEqual(h.calls.findLast(({ body }) => body.action === 'employeeTrend').body.query.filters, filters);
  const find = (predicate) => h.all().find(predicate);
  const dialog = find((n) => n.className === 'lab-dialog lab-employee-dialog');
  assert.ok(dialog.open);
  assert.match(dialog.textContent, /判定时间 07:00 划分业务日/);
  assert.match(dialog.textContent, /剪线、装管、并带、剥线/);
  await find((n) => n['aria-label'] === '乙员，不良数量 2').onclick();
  assert.match(dialog.textContent, /区间占比 20\.00%/);
  const chartButtons = h.all().filter((n) => n.class === 'lab-employee-point');
  assert.equal(chartButtons.length, 1);
  assert.match(chartButtons[0]['aria-label'], /09-19.*占比 20\.00%/);
  await chartButtons[0].onclick();
  const request = h.calls.findLast(({ body }) => body.action === 'employeeDetails').body;
  assert.equal(request.employee, '乙员');
  assert.equal(request.revision, 1);
  assert.deepEqual(request.range, { start: '2026-09-19', end: '2026-09-19' });
  assert.deepEqual(request.query.filters, filters);
  assert.match(dialog.textContent, /乙员 · 不良明细/);
  assert.match(dialog.textContent, /2026-09-20 06:59:59/);
  assert.doesNotMatch(dialog.textContent, /内部来源\.xlsx/);
  employeeAnalysis.revision = 2;
  await chartButtons[0].onclick();
  assert.match(dialog.textContent, /数据已更新/);
  assert.doesNotMatch(dialog.textContent, /2026-09-20 06:59:59/);
  assert.deepEqual(h.config().sharedAnalysis, shared);
});

test('responsibility person shows ranked categories and opens only the selected category and period', async (t) => {
  const summary = (items) => ({ items, page: 1, pages: 1, highestQuantity: items[0].quantity });
  const h = harness(t, { importRun: true, breakdown: true, employeeAnalysis: {
    reasonSummaries: {
      甲员: summary([{ reason: 'PIN孔堵', quantity: 5, recordCount: 1 }, { reason: '并纤反', quantity: 2, recordCount: 2 }]),
    },
    pointReasonSummary: summary([{ reason: 'PIN孔堵', quantity: 2, recordCount: 1 }]),
  } });
  await h.ui.openTab('day');
  await h.click('责任人分析');
  const categories = () => h.all().filter((node) => node.className === 'lab-employee-reason');
  const lastRequest = () => h.calls.findLast(({ body }) => body.action === 'employeeDetails').body;
  assert(h.all().some((node) => node['aria-label'] === '甲员，不良数量 7，数量最多'));
  assert.deepEqual(categories().map((node) => node['aria-label']),
    ['查看PIN孔堵明细，不良数量 5，数量最多', '查看并纤反明细，不良数量 2']);
  await categories()[1].onclick();
  assert.deepEqual(lastRequest().range, { start: '2026-09-19', end: '2026-09-20' });
  assert.equal(lastRequest().employeeReason, '并纤反');
  assert.equal(lastRequest().employee, '甲员');
  assert.match(h.root.textContent, /甲员 · 并纤反明细/);
  await h.all().find((node) => node.class === 'lab-employee-point').onclick();
  assert.match(h.root.textContent, /09-19 · 不良分类/);
  assert.equal(categories().length, 1);
  await categories()[0].onclick();
  assert.deepEqual(lastRequest().range, { start: '2026-09-19', end: '2026-09-19' });
  assert.equal(lastRequest().employeeReason, 'PIN孔堵');
  await h.click('查看整个区间');
  assert.equal(categories().length, 2);
});

