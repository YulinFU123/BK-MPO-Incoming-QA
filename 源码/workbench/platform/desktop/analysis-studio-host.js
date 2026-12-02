'use strict';
const path = require('node:path'),
  fs = require('node:fs/promises'),
  { randomUUID } = require('node:crypto');
const { startBIWorker } = require('./bi-client');
const model = require('../domain/analysis-studio');
const calendarModel = require('../domain/analysis-calendar');
const a4Report = require('../domain/a4-report');
const { PlatformError } = require('../domain/errors');
const { createAnalysisPanelsHost } = require('./analysis-panels-host');
const panelModel = require('../domain/analysis-panels');
const { runBackgroundReports } = require('./background-reports');
const ADDRESS = Object.freeze({ scope: 'module', module: 'analysis-studio' });
const CALENDAR = Object.freeze({ scope: 'module', module: 'analysis-calendar' });
const HOME_COLUMNS = Object.freeze({ scope: 'module', module: 'home-bi-columns' });
const REPORT_SCOPE = Object.freeze({ scope: 'module', module: 'analysis-report-scope' });
const REPORT_PRODUCTION = Object.freeze({ scope: 'module', module: 'analysis-report-production' });
const REPORT_CHARTS = Object.freeze({ scope: 'module', module: 'analysis-report-charts' });
const USE_REPORT_SCOPE = new Set([
  'analyze', 'facets', 'employeeTrend', 'employeeDetails', 'historyComparison',
  'exportHistoryComparison', 'exportQuickReport', 'exportWeeklyQualityReport', 'exportOriginalReport',
]);
const { homeColumns } = require('../domain/home-source');
function createAnalysisStudioHost({
  controller,
  memory,
  profile,
  python,
  script,
  pickFolder,
  pickProductionFile = async () => null,
  saveFile,
  pickBackup,
  pickScheme = async () => null,
  pickOriginalTemplate = async () => null,
  workerFactory = startBIWorker,
}) {
  let worker = null,
    owner = '',
    pending = false,
    demo = null;
  let chosenTemplate = null;
  const importBatchHandles = new Map();
  const context = () => {
    const c = controller.hostContext();
    if (!c.unlocked) throw new PlatformError('WORKSPACE_LOCKED', '请先打开工作区。');
    return c;
  };
  const check = (c) => {
    const now = context();
    if (now.sessionId !== c.sessionId || now.file !== c.file)
      throw new PlatformError('SESSION_CHANGED', '工作区已变化，本次分析结果未应用。');
  };
  const root = (c) => {
    if (c.mode === 'file') {
      if (/^\\\\|^\/\//.test(c.file))
        throw new PlatformError(
          'ANALYSIS_LOCAL_WORKSPACE',
          '分析数据库需要本机工作区。下载来源可为共享目录，请把工作区放在本机可写目录。',
        );
      return c.file + '.analysis-data';
    }
    return (demo ||= path.join(profile, 'analysis-demo-' + randomUUID()));
  };
  async function readCalendar(c) {
    const row = await memory.readModuleState(CALENDAR);
    check(c);
    if (row.corrupt)
      throw new PlatformError('STATE_CORRUPT', '班次规则损坏，请恢复规则，未用默认班次替代。');
    return calendarModel.validate(row.data);
  }
  async function readUsualSources(c) {
    const row = await memory.readModuleState(REPORT_SCOPE);
    check(c);
    if (row.corrupt) throw new PlatformError('STATE_CORRUPT', '分析口径配置损坏，请恢复配置。');
    return row.data?.sources || [];
  }
  const panels = createAnalysisPanelsHost({
    context,
    check,
    root,
    saveFile,
    pickScheme,
    readConfig: async () => {
      const row = await memory.readModuleState(ADDRESS);
      if (row.corrupt) throw Error('自由分析原配置损坏，请先恢复原配置。');
      return model.validate(row.data);
    },
  });
  async function engine(c) {
    const key = String(c.sessionId) + '|' + root(c);
    if (!worker || owner !== key) {
      worker?.abort();
      worker = workerFactory({ python, script, source: path.dirname(script), data: root(c) });
      owner = key;
    }
    await worker.ready;
    check(c);
    return worker;
  }
  async function inspectTemplate(e, c, template) {
    const info = await e.request({ body: { action: 'inspectOriginalTemplate', template } });
    check(c);
    return info;
  }
  async function reportSettings(c, config, sourceId, productionId) {
    const daily = model.dailyReport(config, sourceId);
    if (daily.productionMode === 'bound' && daily.productionId &&
        (productionId === undefined || productionId === daily.productionId)) {
      const capacity = await memory.readModuleState(REPORT_PRODUCTION);
      check(c);
      if (capacity.corrupt) throw new PlatformError('STATE_CORRUPT', '产量工序匹配配置损坏，请先恢复配置。');
      const saved = capacity.data?.sources?.[sourceId];
      if (saved?.productionId === daily.productionId) {
        daily.totalProductionProcesses = saved.totalProductionProcesses;
        daily.productionProcessMappings = saved.productionProcessMappings;
      }
    }
    return daily;
  }
  async function activeReportScheme(c, config, source) {
    const { state, writable, warning } = await panels.request({ action: 'panelsLoad' }, { createDefaultFile: false });
    check(c);
    if (!writable) throw Error(warning || '当前分析方案需要恢复。');
    panelModel.ensure(state, source, config);
    return panelModel.active(state, source.id);
  }
  async function workbenchCharts(c, config, source, scheme) {
    const saved = await memory.readModuleState(REPORT_CHARTS);
    check(c);
    if (saved.corrupt) throw Error('日报图表配置损坏，请重新确认要沿用的工作台周期。');
    const period = saved.data?.sources?.[source.id] || 'day';
    if (period === 'off') return [];
    scheme ||= await activeReportScheme(c, config, source);
    const view = scheme.periods[period];
    const visible = view.panels.filter(item => item.enabled && ['trend', 'chart'].includes(item.kind));
    if (!visible.length) return [];
    const base = panelModel.periodQuery(scheme, period, source);
    const usual = (await readUsualSources(c)).includes(source.id);
    return visible.map(panel => {
      try {
        const query = panelModel.effective(panel, base, source);
        // The report supplies its own judgment dates, including each day in a batch.
        return { id: panel.id, title: panel.title || (panel.kind === 'trend' ? '变化趋势' : '分类分析'),
          kind: panel.kind, scope: panel.scope, period, productionId: config.productionSource,
          query: { ...query, range: 'all', start: '', end: '', ...(usual ? { useUsualRules: true } : {}) } };
      } catch (error) {
        throw Error('工作台图表「' + (panel.title || panel.id) + '」的筛选未能绑定：' + error.message);
      }
    });
  }
  async function runBackgroundDaily({ sourceId, outputDirectory, onProgress, shouldContinue }) {
    if (pending) return {status:'busy', importedRows:0, reports:[], skippedDays:[]};
    const c = context();
    if (c.mode !== 'file') throw Error('请先打开已保存在本机的 BI 工作区。');
    const stillCurrent = () => {
      check(c);
      if (shouldContinue && !shouldContinue()) throw Error('后台日报已暂停。');
    };
    let activeWorker;
    pending = true;
    try {
      const row = await memory.readModuleState(ADDRESS);
      if (row.corrupt) throw Error('分析来源配置损坏，请先恢复配置。');
      const config = model.validate(row.data);
      const source = config.sources.find(item => item.id === sourceId && item.kind === 'defects' && item.confirmed);
      if (!source) throw Error('请先绑定并确认日报使用的不良数据源。');
      const settings = await reportSettings(c, config, sourceId);
      config.dailyReports[sourceId] = settings;
      const production = settings.productionMode === 'bound' && settings.productionId ?
        config.sources.find(item => item.id === settings.productionId && item.kind === 'production' && item.confirmed) : null;
      if (settings.productionMode === 'bound' && settings.productionId && !production)
        throw Error('日报绑定的产量数据源尚未确认，请核对每日导表配置。');
      const scheme = await activeReportScheme(c, config, source);
      const query = panelModel.periodQuery(scheme, 'day', source);
      const mapping = config.templateMaps.find(item => item.id === config.activeTemplateMap && item.sourceId === sourceId);
      const body = {config, calendar:await readCalendar(c), query:{...query, range:'all', start:'', end:''},
        workbenchCharts: await workbenchCharts(c, config, source, scheme),
        ...(mapping ? {templateMap:mapping.columns} : {})};
      stillCurrent();
      activeWorker = await engine(c);
      return await runBackgroundReports({
        source, production, settings, body, workspaceFile:c.file, databaseDirectory:root(c), outputDirectory,
        onProgress, check:stillCurrent,
        async request(params) {
          stillCurrent();
          const value = await activeWorker.request({body:{config, calendar:body.calendar, ...params}});
          stillCurrent();
          return value;
        },
      });
    } catch (error) {
      if (error.code === 'BI_TIMEOUT' && activeWorker && worker === activeWorker) {
        activeWorker.abort(); worker = null; owner = '';
      }
      throw error;
    } finally { pending = false; }
  }
  async function request(input) {
    if (
      input &&
      ['panelsLoad', 'panelsSave', 'panelsImport', 'panelsExport'].includes(input.action)
    )
      return panels.request(input);
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      Object.keys(input).some(
        (k) =>
          ![
            'action',
            'sourceId',
            'draft',
            'name',
            'names',
            'query',
            'chartGroup',
            'fallbackLatestDay',
            'comparePreviousCoveredDay',
            'period',
            'page',
            'productionId',
            'productionDay',
            'pasteText',
            'field',
            'search',
            'matchOp',
            'caseSensitive',
            'offset',
            'format',
            'snapshot',
            'pages',
            'revision',
            'templateMap',
            'templateToken',
            'useDailyTemplate',
            'weekToDate',
            'dailyA4',
            'useUsualRules',
            'combinedDaily',
            'layout',
            'batchId',
            'enabled',
            'judgmentDay',
            'employee',
            'employeeReason',
            'reasonPage',
            'range',
            'weekStart',
            'anchor',
            'reportScope',
            'dimension',
            'key',
          ].includes(k),
      )
    )
      throw new PlatformError('INVALID_ARGUMENT', '自由分析操作参数无效。');
    const actions = [
      'pick',
      'pickProductionFile',
      'productionByDay',
      'productionProcesses',
      'previewProductionPaste',
      'importProductionPaste',
      'scan',
      'inspect',
      'import',
      'importHistory',
      'setImportBatch',
      'status',
      'analyze',
      'facets',
      'dailyA4Options',
      'resolveDailyReportDate',
      'combinedDailyProcesses',
      'employeeTrend',
      'employeeDetails',
      'historyComparison',
      'exportHistoryComparison',
      'reportData',
      'export',
      'exportOriginalReport',
      'exportDailyReports',
      'previewDailyRate',
      'dailyProductionCohorts',
      'chooseOriginalTemplate',
      'exportQuickReport',
      'exportWeeklyQualityReport',
      'templateHeaders',
      'backup',
      'restore',
      'cancel',
    ];
    if (!actions.includes(input.action))
      throw new PlatformError('INVALID_ARGUMENT', '未找到自由分析操作。');
    if (input.action === 'cancel') {
      chosenTemplate = null;
      importBatchHandles.clear();
      worker?.abort();
      worker = null;
      owner = '';
      return { cancelled: true };
    }
    const c = context();
    if (input.action === 'pick') {
      const folder = await pickFolder();
      check(c);
      return folder ? { folder } : { cancelled: true };
    }
    if (input.action === 'pickProductionFile') {
      const filePath = await pickProductionFile();
      check(c);
      return filePath ? { filePath } : { cancelled: true };
    }
    if (pending) throw new PlatformError('ANALYSIS_BUSY', '正在处理分析任务，请等待完成或取消。');
    pending = true;
    try {
      const row = await memory.readModuleState(ADDRESS);
      check(c);
      if (row.corrupt)
        throw new PlatformError(
          'STATE_CORRUPT',
          '自由分析配置损坏，请从配置备份恢复，业务资料未改变。',
        );
      const config = model.validate(row.data),
        body = { ...input, config, calendar: await readCalendar(c) };
      if (input.action === 'previewProductionPaste' || input.action === 'importProductionPaste') {
        if (typeof input.pasteText !== 'string' || !input.pasteText.trim() || input.pasteText.length > 500000)
          throw new PlatformError('INVALID_ARGUMENT', '请粘贴含表头的产量表，每次最多50万字。');
        if (input.action === 'importProductionPaste' && (!Number.isSafeInteger(input.revision) || input.revision < 0))
          throw new PlatformError('INVALID_ARGUMENT', '请先预览这份产量。');
      } else if (input.pasteText !== undefined) {
        throw new PlatformError('INVALID_ARGUMENT', '当前操作不接受粘贴的产量。');
      }
      if (input.draft) {
        if (!['scan', 'inspect'].includes(input.action))
          throw new PlatformError('INVALID_ARGUMENT', '未确认的来源仅可扫描和预览。');
        const draft = model.source({ ...input.draft, confirmed: false });
        if (draft.id !== input.sourceId)
          throw new PlatformError('INVALID_ARGUMENT', '预览来源不匹配。');
        config.sources = config.sources.filter((s) => s.id !== draft.id).concat(draft);
        delete body.draft;
      }
      if (
        ['scan', 'inspect', 'import', 'importHistory', 'setImportBatch', 'analyze', 'facets', 'dailyA4Options', 'combinedDailyProcesses', 'employeeTrend',
          'employeeDetails', 'historyComparison', 'exportHistoryComparison', 'exportOriginalReport', 'exportQuickReport', 'exportWeeklyQualityReport',
          'previewDailyRate', 'dailyProductionCohorts'].includes(input.action) &&
        !config.sources.some((s) => s.id === input.sourceId)
      )
        throw new PlatformError('INVALID_SOURCE', '请选择有效数据源。');
      if (['productionByDay', 'productionProcesses'].includes(input.action)) {
        if (!config.sources.some((s) => s.id === input.sourceId && s.kind === 'production' && s.confirmed))
          throw new PlatformError('INVALID_SOURCE', '请先确认并导入产量来源。');
        if (input.action === 'productionProcesses' && Object.keys(input).some((key) => !['action', 'sourceId'].includes(key)))
          throw new PlatformError('INVALID_ARGUMENT', '请指定要读取工序的产量来源。');
        if (input.productionDay !== undefined &&
            (typeof input.productionDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.productionDay)))
          throw new PlatformError('INVALID_ARGUMENT', '请选择有效的产量日期。');
      } else if (input.productionDay !== undefined) {
        throw new PlatformError('INVALID_ARGUMENT', '当前操作不接受产量日期。');
      }
      if (input.action === 'setImportBatch') {
        const handle = importBatchHandles.get(input.batchId);
        if (!handle || handle.sourceId !== input.sourceId || handle.sessionId !== c.sessionId || handle.file !== c.file || handle.mode !== c.mode)
          throw new PlatformError('IMPORT_BATCH_EXPIRED', '批次选择已失效，请刷新当前来源的导入历史。');
        if (typeof input.enabled !== 'boolean' || !Number.isSafeInteger(input.revision) || input.revision < 0)
          throw new PlatformError('INVALID_ARGUMENT', '批次操作状态或版本无效。');
        body.batchId = handle.key;
      } else if (input.batchId !== undefined || input.enabled !== undefined) {
        throw new PlatformError('INVALID_ARGUMENT', '当前操作不接受批次参数。');
      }
      if (input.query) body.query = model.query(input.query);
      if (input.fallbackLatestDay !== undefined && (input.fallbackLatestDay !== true ||
          input.action !== 'analyze' || input.period !== 'day' || body.query?.range !== 'calendarDay' ||
          input.chartGroup !== undefined || !config.sources.some((source) =>
            source.id === input.sourceId && source.kind === 'defects')))
        throw new PlatformError('INVALID_ARGUMENT', '只有每日默认分析可以查找最近有记录的业务日。');
      if (input.chartGroup !== undefined && (input.action !== 'analyze' || !body.query ||
          typeof input.chartGroup !== 'string' || input.chartGroup.length > 262144))
        throw new PlatformError('INVALID_ARGUMENT', '明细分类无效，请重新查询图表。');
      if (input.weekStart !== undefined && input.action !== 'exportWeeklyQualityReport')
        throw new PlatformError('INVALID_ARGUMENT', '当前操作不接受周排行日期。');
      if (input.action === 'exportWeeklyQualityReport') {
        if (!body.query || !Number.isSafeInteger(input.revision) || input.revision < 0)
          throw new PlatformError('INVALID_ARGUMENT', '请先查询当前筛选结果。');
        if (!config.sources.some((s) => s.id === input.sourceId && s.kind === 'defects' && s.confirmed))
          throw new PlatformError('INVALID_SOURCE', '请选择已确认的不良明细来源。');
        const week = model.businessWeek(input.weekStart);
        if (week.start !== input.weekStart)
          throw new PlatformError('INVALID_ARGUMENT', '周排行从周一开始，请重新选择日期。');
        body.query = model.query({ ...body.query, range: 'custom', start: week.start, end: week.end });
        body.period = 'week';
      }
      const dailyBatch = input.action === 'exportDailyReports';
      if (dailyBatch) {
        const query = body.query;
        const days = query?.range === 'custom' && query.start && query.end
          ? (Date.parse(query.end) - Date.parse(query.start)) / 86400000 + 1 : 0;
        if (!Number.isInteger(days) || days < 1 || days > 31 ||
            !Number.isSafeInteger(input.revision) || input.revision < 0)
          throw new PlatformError('INVALID_ARGUMENT', '请选择有效的开始和结束日期，一次最多导出 31 个业务日。');
        if (!config.sources.some((source) => source.id === input.sourceId && source.kind === 'defects' && source.confirmed))
          throw new PlatformError('INVALID_SOURCE', '请选择已确认的不良数据源。');
      }
      const historyAction = input.action === 'historyComparison';
      const historyExport = input.action === 'exportHistoryComparison';
      if (input.comparePreviousCoveredDay !== undefined &&
          (input.comparePreviousCoveredDay !== true || !(historyAction || historyExport) ||
           body.query?.range !== 'custom' || !body.query.start || body.query.start !== body.query.end ||
           body.query.end !== input.anchor))
        throw new PlatformError('INVALID_ARGUMENT', '请先查询已回查的业务日。');
      if (input.action === 'resolveDailyReportDate') {
        if (!body.query || typeof input.anchor !== 'string' ||
            !['daily', 'combined', 'a4', 'usualA4'].includes(input.reportScope) ||
            Object.keys(input).some((key) => !['action', 'sourceId', 'revision', 'query', 'anchor', 'reportScope', 'templateMap'].includes(key)))
          throw new PlatformError('INVALID_ARGUMENT', '请选择日报筛选方案与有效起始日期。');
        model.query({ ...body.query, range: 'custom', start: input.anchor, end: input.anchor });
      } else if (input.reportScope !== undefined) {
        throw new PlatformError('INVALID_ARGUMENT', '当前操作不接受日报查找范围。');
      } else if (historyAction || historyExport) {
        if (!body.query || !Number.isSafeInteger(input.revision) || input.revision < 0 ||
            typeof input.anchor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.anchor))
          throw new PlatformError('INVALID_ARGUMENT', '请先查询日期，再选择要比较的周期和分类。');
        if (historyAction && (!model.periods.includes(input.period) || !['employee', 'process', 'reason'].includes(input.dimension) ||
            (input.key !== undefined && (typeof input.key !== 'string' || input.key.length > 32767))))
          throw new PlatformError('INVALID_ARGUMENT', '请先查询日期，再选择要比较的周期和分类。');
        if (historyExport && ['period', 'dimension', 'key', 'search', 'page', 'reasonPage'].some((key) => input[key] !== undefined))
          throw new PlatformError('INVALID_ARGUMENT', '历史对比 Excel 沿用页面已应用的筛选，并导出全部时段和分组。');
        if (!config.sources.some((s) => s.id === input.sourceId && s.kind === 'defects' && s.confirmed))
          throw new PlatformError('INVALID_SOURCE', '请选择已确认的不良明细来源。');
      } else if (input.anchor !== undefined || input.dimension !== undefined || input.key !== undefined) {
        throw new PlatformError('INVALID_ARGUMENT', '当前操作不接受历史对比参数。');
      }
      const employeeAction = ['employeeTrend', 'employeeDetails'].includes(input.action);
      const employeeDetail = input.action === 'employeeDetails';
      const validEmployee = typeof input.employee === 'string' && input.employee.trim() &&
        input.employee.length <= 512 && !/[\u0000-\u001f]/.test(input.employee);
      if (employeeAction) {
        if (!body.query || !Number.isSafeInteger(input.revision) || input.revision < 0 ||
            ((employeeDetail || input.employee !== undefined) && !validEmployee))
          throw new PlatformError('INVALID_ARGUMENT', '请先查询当前筛选条件，并选择有效责任人。');
        if (employeeDetail) {
          const range = input.range;
          if (!range || Object.keys(range).length !== 2 ||
              ![range.start, range.end].every(day => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)) ||
              range.start > range.end)
            throw new PlatformError('INVALID_ARGUMENT', '请先点击有效的责任人折线节点。');
        }
      }
      if ((!employeeAction && input.employee !== undefined) || (!employeeDetail && input.range !== undefined))
        throw new PlatformError('INVALID_ARGUMENT', '当前操作不接受责任人或节点日期范围。');
      if (input.employeeReason !== undefined &&
          (!employeeDetail || typeof input.employeeReason !== 'string' || input.employeeReason.length > 32767))
        throw new PlatformError('INVALID_ARGUMENT', '不良分类选项无效。');
      if (input.reasonPage !== undefined &&
          (!(employeeAction || historyAction) || !Number.isInteger(input.reasonPage) || input.reasonPage < 1 || input.reasonPage > 100000))
        throw new PlatformError('INVALID_ARGUMENT', '不良分类页码无效。');
      if (input.judgmentDay !== undefined && (input.action !== 'facets' || input.judgmentDay !== true ||
          !body.query || !Number.isSafeInteger(input.revision) || input.revision < 0))
        throw new PlatformError('INVALID_ARGUMENT', '请先应用日报日期范围及筛选。');
      if (input.period && !model.periods.includes(input.period))
        throw new PlatformError('INVALID_ARGUMENT', '分析周期无效。');
      if (
        input.names &&
        (!Array.isArray(input.names) ||
          input.names.length > 500 ||
          input.names.some((x) => typeof x !== 'string' || x.length > 256))
      )
        throw new PlatformError('INVALID_ARGUMENT', '文件列表无效。');
      if (input.name !== undefined && (typeof input.name !== 'string' || input.name.length > 256))
        throw new PlatformError('INVALID_ARGUMENT', '文件名无效。');
      if (
        input.search !== undefined &&
        (typeof input.search !== 'string' || input.search.length > 512)
      )
        throw new PlatformError('INVALID_ARGUMENT', '筛选搜索过长。');
      if (
        input.matchOp !== undefined &&
        (input.action !== 'facets' || !['contains', 'notContains', 'startsWith', 'endsWith'].includes(input.matchOp))
      )
        throw new PlatformError('INVALID_ARGUMENT', '文字预览规则无效。');
      if (input.caseSensitive !== undefined && typeof input.caseSensitive !== 'boolean')
        throw new PlatformError('INVALID_ARGUMENT', '筛选大小写选项无效。');
      if (input.field !== undefined && (typeof input.field !== 'string' || input.field.length > 80))
        throw new PlatformError('INVALID_ARGUMENT', '筛选字段无效。');
      if (input.templateMap !== undefined) {
        const invalid = !input.templateMap || typeof input.templateMap !== 'object' ||
          Array.isArray(input.templateMap) || Object.keys(input.templateMap).length > 32 ||
          Object.entries(input.templateMap).some(([key, value]) =>
            typeof key !== 'string' || key.length > 32 ||
            typeof value !== 'string' || (value !== '' && !/^h_[a-f0-9]{16}$/.test(value)));
        if (invalid)
          throw new PlatformError('INVALID_ARGUMENT', '导出列映射格式无效。');
      }
      if (input.useDailyTemplate !== undefined &&
          (input.action !== 'exportOriginalReport' || input.useDailyTemplate !== true))
        throw new PlatformError('INVALID_ARGUMENT', '仅每日导表可选择模板排版。');
      const dailyA4Options = input.action === 'dailyA4Options';
      if (input.useUsualRules !== undefined && (!dailyA4Options || input.useUsualRules !== true))
        throw new PlatformError('INVALID_ARGUMENT', '常用工序规则参数无效。');
      if (dailyA4Options) {
        const query = body.query;
        const dates = query?.range === 'all' && !query.start && !query.end && !input.search;
        const oneDay = query?.range === 'custom' && query.start && query.start === query.end &&
          !query.start.startsWith('0000');
        if ((!dates && !oneDay) || !Number.isSafeInteger(input.revision) || input.revision < 0 ||
            Object.keys(input).some((key) => ![
              'action', 'sourceId', 'query', 'revision', 'templateMap', 'useUsualRules', 'search', 'offset',
            ].includes(key)))
          throw new PlatformError('INVALID_ARGUMENT', '请先查询并选择要读取的判定业务日或日期列表。');
        if (!config.sources.some((s) => s.id === input.sourceId && s.kind === 'defects' && s.confirmed))
          throw new PlatformError('INVALID_SOURCE', '请选择已确认的不良明细来源。');
      }
      const combinedDaily = input.combinedDaily !== undefined;
      if (input.weekToDate !== undefined &&
          (input.weekToDate !== true || !['exportOriginalReport', 'previewDailyRate', 'dailyProductionCohorts'].includes(input.action) ||
           combinedDaily || input.dailyA4 || body.query?.range !== 'custom' || !body.query.start ||
           body.query.start !== body.query.end))
        throw new PlatformError('INVALID_ARGUMENT', '按本周导出不良率时，请明确选择一个判定业务日。');
      if (combinedDaily || input.dailyA4 !== undefined) {
        const selection = combinedDaily ? input.combinedDaily : input.dailyA4;
        const { date, processValues } = selection || {};
        if (input.action !== 'exportOriginalReport' || input.templateToken !== undefined || input.useDailyTemplate ||
            (combinedDaily && input.dailyA4 !== undefined) ||
            !selection || typeof selection !== 'object' || Array.isArray(selection) ||
            Object.keys(selection).some((key) => !['date', 'processValues'].includes(key) &&
              !(combinedDaily && key === 'totalProduction') &&
              !(combinedDaily && key === 'weekToDate' && selection.weekToDate === true &&
                body.query?.start === date && body.query?.end === date) &&
              !(!combinedDaily && key === 'useUsualRules' && selection.useUsualRules === true)) ||
            !body.query || body.query.range !== 'custom' || typeof date !== 'string' || date.startsWith('0000') ||
            !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < body.query.start || date > body.query.end ||
            !Array.isArray(processValues) || !processValues.length || processValues.length > 24 ||
            processValues.some((value) => typeof value !== 'string' || !value || value !== value.trim() || value.length > 512) ||
            new Set(processValues).size !== processValues.length)
          throw new PlatformError('INVALID_ARGUMENT', '请选择当前分析范围内的日期和有效的责任工序。');
        model.query({ ...body.query, start: date, end: date });
        if (combinedDaily && selection.totalProduction !== undefined) {
          const values = selection.totalProduction;
          const totalStart = selection.weekToDate ? model.businessWeek(date).start : body.query.start;
          if (!Array.isArray(values) || values.length > 366 ||
              values.some((item) => !item || typeof item !== 'object' || Array.isArray(item) ||
                Object.keys(item).length !== 2 || typeof item.date !== 'string' ||
                !/^\d{4}-\d{2}-\d{2}$/.test(item.date) || item.date < totalStart || item.date > body.query.end ||
                !Number.isSafeInteger(item.quantity) || item.quantity < 0 || item.quantity > 1e12) ||
              new Set(values.map((item) => item.date)).size !== values.length)
            throw new PlatformError('INVALID_ARGUMENT', '手填总产量需填写当前范围内不重复的日期和有效数量。');
          for (const { date } of values) model.query({ ...body.query, start: date, end: date });
        }
        if (combinedDaily && input.productionId !== undefined && !config.sources.some((source) =>
          source.id === input.productionId && source.kind === 'production' && source.confirmed))
          throw new PlatformError('INVALID_SOURCE', '所选产量来源不可用，请重新确认产量来源。');
      }
      if (
        input.page !== undefined &&
        (!Number.isInteger(input.page) || input.page < 1 || input.page > 100000)
      )
        throw new PlatformError('INVALID_ARGUMENT', '页码无效。');
      if (
        input.offset !== undefined &&
        (!Number.isInteger(input.offset) || input.offset < 0 || input.offset > 500000)
      )
        throw new PlatformError('INVALID_ARGUMENT', '选项位置无效。');
      const e = await engine(c);
      if (input.action === 'chooseOriginalTemplate') {
        const template = await pickOriginalTemplate();
        check(c);
        if (!template) return { cancelled: true };
        const info = await inspectTemplate(e, c, template);
        chosenTemplate = {
          template, layoutOnly: info.layoutOnly === true, token: randomUUID(), sessionId: c.sessionId, file: c.file,
        };
        return { ...info, templateToken: chosenTemplate.token, templatePath: template };
      }
      let daily;
      if (dailyBatch || ['previewDailyRate', 'dailyProductionCohorts', 'dailyA4Options', 'combinedDailyProcesses', 'resolveDailyReportDate', 'exportOriginalReport'].includes(input.action)) {
        if (!Number.isInteger(input.revision) || input.revision < 0 || !input.query)
          throw new PlatformError('INVALID_ARGUMENT', '请先查询当前筛选结果。');
        if (!config.sources.some((source) => source.id === input.sourceId && source.kind === 'defects'))
          throw new PlatformError('INVALID_SOURCE', '请选择有效的不良数据源。');
        daily = await reportSettings(c, config, input.sourceId, input.productionId);
        body.config = { ...config, dailyReports: { ...config.dailyReports, [input.sourceId]: daily } };
      }
      if (dailyBatch || input.action === 'exportOriginalReport') {
        const source = config.sources.find(item => item.id === input.sourceId);
        body.workbenchCharts = await workbenchCharts(c, config, source);
      }
      if (dailyBatch) {
        const preview = await e.request({ body: { ...body, action: 'previewDailyReports' } });
        check(c);
        if (!preview.reports.length) return preview;
        const { start, end } = body.query;
        const output = await saveFile('zip', `逐日日报_${start}_至_${end}`);
        check(c);
        if (!output) return { cancelled: true };
        if (path.extname(output).toLowerCase() !== '.zip')
          throw new PlatformError('INVALID_ARGUMENT', '请将逐日日报保存为 ZIP。');
        const staging = await fs.mkdtemp(path.join(path.dirname(output), '.daily-reports-'));
        try {
          check(c);
          const staged = path.join(staging, path.basename(output));
          const result = await e.request({ body: { ...body, output: staged } });
          check(c);
          if (result.reports.length) await fs.rename(staged, output);
          return result;
        } catch (error) {
          if (error.code === 'BI_TIMEOUT') {
            e.abort();
            if (worker === e) { worker = null; owner = ''; }
          }
          throw error;
        } finally {
          await fs.rm(staging, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 });
        }
      } else if (input.action === 'export') {
        if (
          !['pdf', 'png', 'xlsx'].includes(input.format) ||
          !Array.isArray(input.pages) ||
          input.pages.length < 1 ||
          input.pages.length > 24 ||
          !input.snapshot ||
          typeof input.snapshot.signature !== 'string' ||
          !Number.isInteger(input.snapshot.revision)
        )
          throw new PlatformError('INVALID_ARGUMENT', '请先预览有效的A4报告。');
        const current = await e.request({
          body: { action: 'reportData', config, calendar: body.calendar },
        });
        check(c);
        if (
          current.revision !== input.snapshot.revision ||
          current.signature !== input.snapshot.signature
        )
          throw new PlatformError('STALE_REPORT', '数据或设置已更新，请重新预览报告。');
        // Rebuild from verified data and the same shared layout engine. Client
        // vector commands never become an independent source of report values.
        body.pages = a4Report.compose(current.charts, config.report, {
          title: current.title,
          subtitle: '不良数量与筛选范围以各图配置为准',
        }).pages;
        const extension = input.format === 'png' && input.pages.length > 1 ? 'zip' : input.format;
        const output = await saveFile(extension, '报告');
        check(c);
        if (!output) return { cancelled: true };
        body.output = output;
      } else if (input.action === 'exportWeeklyQualityReport') {
        const output = await saveFile('xlsx', '一周不良排行_' + input.weekStart);
        check(c);
        if (!output) return { cancelled: true };
        body.output = output;
      } else if (historyExport) {
        const output = await saveFile('xlsx', '分项历史对比_' + input.anchor);
        check(c);
        if (!output) return { cancelled: true };
        body.output = output;
      } else if (input.action === 'exportQuickReport') {
        if (!Number.isInteger(input.revision) || input.revision < 0 || !input.query)
          throw new PlatformError('INVALID_ARGUMENT', '请先查询当前筛选结果。');
        body.layout = model.exportLayout(input.layout, config.sources.find((s) => s.id === input.sourceId));
        const day = body.query?.range === 'custom' && body.query.start === body.query.end
          ? '_' + body.query.start : '';
        const output = await saveFile('xlsx', '不良分析目标表' + day);
        check(c);
        if (!output) return { cancelled: true };
        body.output = output;
      } else if (input.action === 'exportOriginalReport' && (combinedDaily || input.dailyA4)) {
        const label = combinedDaily ? '综合不良日报_' + input.combinedDaily.date : '工序A4日报_' + input.dailyA4.date;
        const output = await saveFile('xlsx', label);
        check(c);
        if (!output) return { cancelled: true };
        body.output = output;
      } else if (input.action === 'exportOriginalReport') {
        let template, layoutOnly;
        const builtinDaily = model.usesBuiltInDaily(daily) &&
          !input.useDailyTemplate && input.templateToken === undefined;
        if (input.templateToken !== undefined) {
          if (typeof input.templateToken !== 'string' || !chosenTemplate ||
              chosenTemplate.token !== input.templateToken ||
              chosenTemplate.sessionId !== c.sessionId || chosenTemplate.file !== c.file)
            throw new PlatformError('TEMPLATE_EXPIRED', '模板选择已失效，请返回重新选择目标模板。');
          ({ template, layoutOnly } = chosenTemplate);
        } else if (!builtinDaily && daily.templatePath) {
          // Only a saved source-scoped setting may supply a reusable path. The
          // renderer still cannot pass an arbitrary template path per request.
          template = daily.templatePath;
          layoutOnly = (await inspectTemplate(e, c, template)).layoutOnly === true;
        } else if (!builtinDaily) {
          template = await pickOriginalTemplate();
          check(c);
          if (!template) return { cancelled: true };
          layoutOnly = (await inspectTemplate(e, c, template)).layoutOnly === true;
        }
        if (layoutOnly || builtinDaily)
          body.config.dailyReports[input.sourceId] = { ...daily, chartLayout: 'reason-columns' };
        if (!layoutOnly && !builtinDaily && !model.usesBuiltInDaily(daily) && daily.includeRate) {
          if (daily.productionMode === 'manual' && !daily.manualProduction.length)
            throw new PlatformError('PRODUCTION_REQUIRED', '请先在每日导表配置中填写并保存实际产量，或取消附加不良率表。');
          if (daily.productionMode === 'bound' && !config.sources.some((s) =>
            s.id === daily.productionId && s.kind === 'production' && s.confirmed))
            throw new PlatformError('PRODUCTION_REQUIRED', '请在每日导表配置中绑定已确认的产量来源，或取消附加不良率表。');
        }
        const day = body.query?.range === 'custom' && body.query.start === body.query.end
          ? '_' + body.query.start : '';
        const periodName = { week: '周报', month: '月报' }[body.period];
        const suffix = day || (body.query?.start && body.query.end ? '_' + body.query.start + '至' + body.query.end : '');
        const output = await saveFile('xlsx', (daily.fiveProcessPreset ? '常用工序' + (periodName || '日报') : '异常品分析表') + suffix);
        check(c);
        if (!output) return { cancelled: true };
        body.template = template ?? null;
        body.output = output;
      } else if (input.action === 'backup') {
        const output = await saveFile('labpack', '分析资料备份（明文）');
        check(c);
        if (!output) return { cancelled: true };
        body.output = output;
      } else if (input.action === 'restore') {
        if (config.sources.length)
          throw new PlatformError(
            'RESTORE_REQUIRES_EMPTY',
            '请在新建的空工作区恢复分析资料，原资料不会覆盖。',
          );
        const backup = await pickBackup();
        check(c);
        if (!backup) return { cancelled: true };
        body.input = backup;
        const peek = await e.request({ body: { ...body, action: 'inspectBackup' } });
        check(c);
        body.approvedConfig = JSON.stringify(model.validate(peek.config));
        body.approvedCalendar = JSON.stringify(
          calendarModel.validate(peek.calendar || calendarModel.defaults()),
        );
      }
      if (body.query && USE_REPORT_SCOPE.has(input.action) && (await readUsualSources(c)).includes(input.sourceId))
        body.query.useUsualRules = true;
      const result = await e.request({ body });
      check(c);
      if (input.action === 'importHistory') {
        for (const [token, handle] of importBatchHandles) {
          if (handle.sourceId === input.sourceId || handle.sessionId !== c.sessionId || handle.file !== c.file)
            importBatchHandles.delete(token);
        }
        return { ...result, batches: result.batches.map((batch) => {
          const token = randomUUID();
          importBatchHandles.set(token, { key: batch.batchId, sourceId: input.sourceId, sessionId: c.sessionId, file: c.file, mode: c.mode });
          return { ...batch, batchId: token };
        }) };
      }
      if (input.action === 'restore') {
        const restored = model.validate(result.config);
        try {
          const calendarRow = await memory.readModuleState(CALENDAR);
          check(c);
          if (calendarRow.corrupt) throw Error('班次配置损坏，未确认恢复。');
          await memory.saveModuleState({
            address: CALENDAR,
            data: calendarModel.validate(result.calendar || calendarModel.defaults()),
            expectedRevision: calendarRow.revision,
          });
          check(c);
          await memory.saveModuleState({
            address: ADDRESS,
            data: restored,
            expectedRevision: row.revision,
          });
          check(c);
        } catch (error) {
          // This DB was verified empty before restore. Compensate only the exact
          // restored revision; never erase later imports or another workspace.
          try {
            await e.request({ body: { action: 'rollbackRestore', revision: result.revision } });
          } catch {}
          throw new PlatformError(
            'ANALYSIS_RESTORE_CONFIG',
            '恢复配置未可靠保存，未确认恢复成功。原备份保留；请重新打开工作区后检查并重试。',
          );
        }
      }
      return result;
    } finally {
      pending = false;
    }
  }
  async function close() {
    chosenTemplate = null;
    importBatchHandles.clear();
    panels.clear();
    worker?.abort();
    worker = null;
    owner = '';
    if (demo) {
      const target = path.resolve(demo);
      demo = null;
      if (
        path.dirname(target) !== path.resolve(profile) ||
        !path.basename(target).startsWith('analysis-demo-')
      )
        throw Error('示例分析目录越界');
      await fs.rm(target, { recursive: true, force: true });
    }
  }
  return Object.freeze({
    async home(input) {
      const c = context();
      if (c.mode !== 'file')
        return { state: 'empty', channel: 'studio', message: '示例工作区未导入BI文件。' };
      try {
        await fs.access(path.join(root(c), 'analysis-v1.sqlite'));
      } catch (e) {
        if (e.code === 'ENOENT')
          return { state: 'empty', channel: 'studio', message: '此工作区尚未导入BI自由分析数据。' };
        throw e;
      }
      const row = await memory.readModuleState(ADDRESS);
      check(c);
      if (row.corrupt) throw Error('BI来源配置损坏，未按零数据处理。');
      const columns = await memory.readModuleState(HOME_COLUMNS);
      check(c);
      if (columns.corrupt) throw Error('首页分析表头配置损坏，请从备份恢复。');
      const config = model.validate(row.data),
        e = await engine(c);
      const result = await e.request({
        body: { ...input, action: 'home', config, calendar: await readCalendar(c), usualSources: await readUsualSources(c),
          homeColumns: homeColumns(columns.data).sources },
      });
      check(c);
      return result;
    },
    request,
    runBackgroundDaily,
    abort: () => {
      chosenTemplate = null;
      importBatchHandles.clear();
      worker?.abort();
      worker = null;
      owner = '';
    },
    close,
  });
}
module.exports = { createAnalysisStudioHost, ADDRESS };
