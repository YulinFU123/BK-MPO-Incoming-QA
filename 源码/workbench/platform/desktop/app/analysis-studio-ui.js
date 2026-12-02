'use strict';
window.createAnalysisStudioUI = ({ api, unlocked, renderTools = null }) => {
  const M = window.AnalysisStudio,
    C = window.AnalysisCalendar,
    A = window.A4Report;
  const ADDRESS = { scope: 'module', module: 'analysis-studio' },
    REPORT_SCOPE = { scope: 'module', module: 'analysis-report-scope' },
    REPORT_PRODUCTION = { scope: 'module', module: 'analysis-report-production' },
    REPORT_CHARTS = { scope: 'module', module: 'analysis-report-charts' },
    DRAFT = { scope: 'draft', module: 'analysis-source' },
    CALENDAR = { scope: 'module', module: 'analysis-calendar' },
    CALENDAR_DRAFT = { scope: 'draft', module: 'analysis-calendar' };
  const root = () => document.getElementById('analysisStudioRoot');
  const el = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text !== undefined) n.textContent = String(text);
    if (cls) n.className = cls;
    return n;
  };
  const btn = (text, fn, primary = false) => {
    const n = el('button', text, 'button ' + (primary ? 'primary' : 'secondary'));
    n.type = 'button';
    n.onclick = () => Promise.resolve().then(fn).catch(fail);
    return n;
  };
  const field = (label, value, fn, type = 'text') => {
    const n = el('label', label, 'lab-field'),
      input = el('input');
    input.type = type;
    input.setAttribute('aria-label', label);
    input.value = value;
    input.onchange = () =>
      Promise.resolve(fn(type === 'number' ? Number(input.value) : input.value)).catch(fail);
    n.append(input);
    return n;
  };
  const select = (label, options, value, fn) => {
    const n = el('label', label, 'lab-field'),
      input = el('select');
    input.setAttribute('aria-label', label);
    options.forEach(([id, text]) => input.add(new Option(text, id)));
    input.value = value;
    input.onchange = () => Promise.resolve(fn(input.value)).catch(fail);
    n.append(input);
    return n;
  };
  const check = (label, value, fn) => {
    const n = el('label', undefined, 'lab-check'),
      input = el('input');
    input.type = 'checkbox';
    input.checked = value;
    input.onchange = () => Promise.resolve(fn(input.checked)).catch(fail);
    n.append(input, el('span', label));
    return n;
  };
  const fmt = (v) =>
    v === null || v === undefined
      ? '—'
      : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  const pct = (v) => (v === null || v === undefined ? '—' : (v * 100).toFixed(2) + '%');
  const types = [
    ['bar', '条形图'],
    ['column', '柱形图'],
    ['pie', '饼图'],
    ['line', '折线图'],
  ];
  const periods = { day: '每日', week: '每周', month: '每月' };
  const usualExportLabel = () => '导出常用工序' + ({ day: '日报', week: '周报', month: '月报' }[period()]);
  const operatorLabels = {
    in: '属于所选值',
    notIn: '排除所选值',
    equals: '等于',
    notEquals: '不等于',
    contains: '包含文字',
    notContains: '不包含文字',
    containsAny: '包含任一关键词',
    notContainsAny: '排除任一关键词',
    startsWith: '开头是',
    endsWith: '结尾是',
    gte: '大于或等于',
    lte: '小于或等于',
    between: '介于两者之间',
    empty: '为空',
    notEmpty: '不为空',
  };
  const manyWords = { containsAny: 'contains', notContainsAny: 'notContains' };
  const textOperators = ['contains', 'notContains', 'startsWith', 'endsWith', ...Object.keys(manyWords)];
  const keywordSeparators = /[、,，;；\r\n]+/;
  const splitKeywords = (text) => [...new Set(text.split(keywordSeparators).map((w) => w.trim()).filter(Boolean))];
  const listOperators = ['in', 'notIn'];
  const guideSteps = {
    sourceTab: ['打开数据源', '点击箭头指向的「数据源与导入」。'],
    source: ['选择不良数据源', '添加文件夹，也可以选左侧已绑定的不良数据源。'],
    folder: ['选择文件夹', '选择存放 Excel 或 CSV 的文件夹，也可在路径框粘贴目录。'],
    inspect: ['识别表头', '点击「识别最新文件表头」。需要检查某份文件时，可先扫描再查看该文件的表头。'],
    columns: ['核对导入列', '勾选要导入的列，核对日期、工序、不良项和责任人。调整完毕后勾选下方的核对项。'],
    mapping: ['保存字段映射', '检查所选字段和日期口径后，点击「确认映射并保存来源」。'],
    scan: ['扫描文件', '点击「扫描文件」。找到文件后，光标会指向实际导入按钮。'],
    import: ['导入文件', '点击导入按钮。若有失败文件，先根据提示处理，再重试该文件。'],
    analysis: ['打开分析', '点击「分析与筛选」。'],
    analysisSource: ['选择刚导入的数据源', '在「分析来源」中选刚导入的数据源，再核对日期。'],
    dates: ['查询日期', '在「筛选条件」中选定业务日期，再点「查询」。需要查看所有已导入日期时，选择「全部」。'],
    process: ['筛选责任工序', '打开责任工序筛选，勾选所有要纳入的工序，例如剪线、装管、并带和剥线，然后应用。'],
    reason: ['筛选判定原因', '打开判定原因筛选，勾选要统计的不良，例如并纤反和装管反，然后应用。'],
    staffAnalysis: ['打开责任人分析', '核对筛选结果，点击箭头所指的「责任人分析」。'],
    staffOwner: ['选择责任人', '点击排名中的责任人，查看所选范围内的占比趋势。'],
    staffPoint: ['查看不良详情', '点击有数据的折线节点，查看该人这一天的具体不良记录。'],
    staffDone: ['已打开不良明细', '可继续切换责任人或查看其他日期。'],
    historyYesterday: ['1. 选择日期', '点周期旁的上一期按钮。每日显示上一日，每周显示上一周，每月显示上一月。'],
    historyCompare: ['4. 打开历史对比', '点「分项历史对比」。这里沿用你选好的工序和不良项。'],
    historyPeriod: ['5. 选一个时间对比', '点「较前一天」先看一天。也可以点「较上周同期」或「较上月同期」，表上会显示两段实际日期。'],
    historyDimension: ['6. 选你想看什么', '点「责任人」看谁的数量变了。点「责任工序」看哪道工序，点「不良项」看哪种不良变化最大。'],
    historyGroup: ['7. 看是哪种不良变了', '点一行中的名称，就能看到具体判定原因和两期数量。红色「增加」表示比上期多。'],
    historyExport: ['8. 导出对比 Excel', '点「导出对比 Excel」并选择保存位置。一个文件里会有三种时段、三类汇总，沿用刚才应用的筛选。在 Excel 点判定原因可以跳到对应明细。'],
    historyExported: ['对比 Excel 已保存', '打开工作簿，在「分项历史对比」点击判定原因，可跳到该项实际纳入统计的记录。'],
    historyNoMatches: ['这次没有符合的记录', '可以先清空搜索，或者打开「筛选条件」少选几个条件，再查一次。两段日期的导入情况写在上方。'],
    templateSettings: ['打开每日导表配置', '点击箭头指向的配置，选择本数据源要使用的目标模板。'],
    templateFile: ['绑定目标模板', '点击实际的模板选择按钮。校验通过后可重复使用该文件。'],
    templateReady: ['模板已绑定', '点击「完成配置」，返回当前筛选结果。'],
    filterReview: ['核对并导出', '核对命中的记录，然后按箭头打开实际导出入口。'],
    export: ['编排当前图表', '打开「报表与导出」，点击「加入当前图表到报告」。'],
    report: ['打开横向 A4 报告', '点击顶部的「横向 A4 报告」，查看加入的图表。'],
    preview: ['预览报告', '点击「预览横向A4」，核对图表、筛选条件和页数。'],
    saveReport: ['保存报告', '打开「导出报告」，再选择 Excel、PDF 或图片。'],
    complete: ['已完成', '导出文件已保存。'],
  };
  let guideStep = null;
  let guideMode = null;
  let guideOutput = null;
  let guideTarget = null;
  let guideHintNode = null;
  let revealGuideTarget = false;

  function pointGuide(node) {
    if (guideTarget === node) return;
    guideTarget?.removeAttribute('data-guide-cursor');
    guideTarget = node;
    guideTarget?.setAttribute('data-guide-cursor', '');
  }

  function setGuideStep(step) {
    if (guideStep === step) return;
    guideStep = step;
    if (!step) {
      guideMode = null;
      guideOutput = null;
    }
    pointGuide(null);
    revealGuideTarget = Boolean(step);
  }

  function advanceGuide(from, to) {
    if (guideStep === from) setGuideStep(to);
  }

  function guideSourceStep() {
    if (draft?.kind !== 'defects') return 'source';
    if (draft.confirmed && draft.folder.trim()) return 'scan';
    return draft.folder.trim() ? 'inspect' : 'folder';
  }

  function markGuide(node, step) {
    if (guideStep === step && !guideTarget) {
      pointGuide(node);
    }
    return node;
  }

  function markGuideDisclosure(section, step, control) {
    if (guideStep !== step || !control) return;
    const summary = section.children[0];
    markGuide(section.open ? control : summary, step);
    const toggle = section.ontoggle;
    section.ontoggle = () => {
      toggle();
      if (guideStep === step && section.isConnected)
        pointGuide(section.open ? control : summary);
    };
  }

  function filterGuideColumn() {
    const current = source();
    if (!current) return null;
    const bound = M.dailyReport(config, current.id).reasonColumn;
    return current.columns.find((column) => column.id === bound) ||
      current.columns.find((column) => column.label.trim() === '判定原因') || null;
  }

  function filterColumn(field, current = source()) {
    // A derived shift is a separate facet from the unprocessed Excel column.
    if (field === 'shift' && calendar.sources[current.id]?.mode === 'check-time') return field;
    return current.mapping[field] || field;
  }
  function guideFilterColumns(current) {
    return {
      process: current.columns.find((column) => column.label.trim() === '责任工序')?.id || current.mapping.process,
      reason: filterGuideColumn()?.id || current.mapping.defect,
    };
  }
  function quickFilterFields(current, query = view()) {
    const configured = config.quickFilterFields || {};
    const fields = Object.hasOwn(configured, current.id)
      ? configured[current.id]
      : [...Object.values(guideFilterColumns(current)), ...query.filters.map((rule) => filterColumn(rule.field, current))];
    const available = new Set(M.analysisColumns(current).map((column) => column.id));
    return [...new Set(fields)].filter((field) => available.has(field));
  }
  function saveQuickFilterFields(sourceId, fields) {
    config.quickFilterFields = { ...config.quickFilterFields, [sourceId]: fields };
    save();
  }
  function editQuickFilterFields(invoker) {
    const current = source();
    const originals = quickFilterFields(current);
    const selected = new Set(originals);
    const dialog = el('dialog', undefined, 'lab-dialog lab-filter-dialog lab-pin-dialog');
    const title = el('h3', '常用筛选表头');
    const hint = el('p', '勾选要留在筛选栏的表头。', 'lab-muted');
    title.id = 'labPinTitle';
    dialog.setAttribute('aria-labelledby', title.id);
    const search = el('input');
    search.type = 'search';
    search.placeholder = '搜索表头';
    search.setAttribute('aria-label', '搜索表头');
    const list = el('div', undefined, 'lab-facet-list lab-pin-list');
    const foot = el('div', undefined, 'lab-toolbar lab-filter-footer');
    const saveFields = btn('保存表头', () => run(async () => {
      if (source()?.id !== current.id) throw Error('数据源已切换，请重新打开表头设置。');
      const fields = [...selected];
      saveQuickFilterFields(current.id, fields);
      await client.flush();
      dialog.close();
      render();
      const added = fields.find((id) => !originals.includes(id));
      const focus = added && root().querySelector?.('[data-filter-field="' + added + '"]');
      (focus || root().querySelector?.('[data-filter-pin-settings]'))?.focus();
    }, ''), true);
    const renderItems = () => {
      const key = search.value.trim().toLocaleLowerCase();
      const items = M.analysisColumns(current).filter((column) => column.label.toLocaleLowerCase().includes(key));
      list.replaceChildren(...items.map((column) => check(column.label, selected.has(column.id), (checked) => {
        if (checked) selected.add(column.id);
        else selected.delete(column.id);
      })));
      if (!items.length) list.append(el('p', '没有匹配的表头。', 'lab-muted'));
    };
    search.oninput = renderItems;
    foot.append(btn('取消', () => dialog.close()), saveFields);
    dialog.append(title, hint, search, list, foot);
    dialog.onclose = () => {
      dialog.remove();
      if (invoker.isConnected) invoker.focus();
    };
    root().append(dialog);
    dialog.showModal();
    renderItems();
    search.focus();
  }

  function startGuide(mode) {
    if (!ready || busy || !unlocked()) return;
    guideMode = mode;
    guideOutput = null;
    if (mode === 'history') history.reset();
    if (mode !== 'import' && source())
      setGuideStep(M.periods.includes(config.tab) ? (mode === 'history' ? 'historyYesterday' : 'dates') : 'analysis');
    else
      setGuideStep(config.tab === 'sources' ? guideSourceStep() : 'sourceTab');
    revealGuideTarget = true;
    render();
  }

  async function rememberReportTemplate(sourceId, picked) {
    if (!picked.templatePath) throw Error('模板路径未返回，请重新选择。');
    config.dailyReports[sourceId] = {
      ...M.dailyReport(config, sourceId),
      templatePath: picked.templatePath,
      ...(picked.layoutOnly === true ? { chartLayout: 'reason-columns' } : {}),
    };
    save();
    await flush();
  }

  function renderGuideText(text) {
    const [title, instruction] = guideSteps[guideStep];
    let message = guideStep === 'filterReview' && result?.recordCount > 0
      ? `命中 ${fmt(result.recordCount)} 条。${instruction}`
      : instruction;
    let heading = title;
    if (guideMode === 'history' && ['process', 'reason'].includes(guideStep)) {
      const process = guideStep === 'process';
      heading = process ? '2. 选责任工序' : '3. 选判定原因';
      const count = result ? `当前查到 ${fmt(result.recordCount)} 条。` : '';
      message = count + (process
        ? '点「筛选条件」，再点「责任工序」。勾选装管、剪线等工序后点「应用筛选」，下方就只显示这些工序。'
        : '点「判定原因」，勾选装管反、并纤反等不良，再点「应用筛选」，结果只留下前面工序中这些不良。');
    }
    if (guideStep === 'historyYesterday' && result?.query?.range === M.calendarRange(period(), true) && !result.coverage?.days)
      message = '这期没有已导入的数据。可先导入对应明细，或点「用最新数据练习」。';
    text.replaceChildren(el('strong', heading), el('p', message));
    if (guideOutput)
      text.append(el('p', `${guideOutput.fileName} · ${fmt(guideOutput.recordCount)} 条`));
  }

  function renderImportGuide() {
    const panel = el('aside', undefined, 'lab-live-guide');
    panel.setAttribute('aria-label', '光标操作引导');
    guideHintNode = el('div');
    guideHintNode.setAttribute('role', 'status');
    renderGuideText(guideHintNode);
    panel.append(guideHintNode);
    const done = ['complete', 'staffDone', 'historyExported', 'historyNoMatches'].includes(guideStep);
    if (guideMode === 'history' && ['process', 'reason'].includes(guideStep)) {
      panel.append(btn(guideStep === 'process' ? '跳过工序筛选' : '跳过不良项筛选', () => {
        setGuideStep(guideStep === 'process' ? 'reason' : 'historyCompare');
        render();
      }));
    }
    const exit = btn(done ? '关闭引导' : '退出引导', () => {
      setGuideStep(null);
      render();
    });
    exit.id = 'labGuideExit';
    panel.append(exit);
    return panel;
  }
  function historyGuide(event, node) {
    if (guideMode !== 'history') return;
    const next = {
      open: ['historyCompare', 'historyPeriod'],
      period: ['historyPeriod', 'historyDimension'],
      dimension: ['historyDimension', 'historyGroup'],
      reasonDimension: ['historyDimension', 'historyExport'],
      emptyDimension: ['historyDimension', 'historyNoMatches'],
      group: ['historyGroup', 'historyExport'],
    }[event];
    if (next && guideStep === next[0]) {
      setGuideStep(next[1]);
      if (guideHintNode) renderGuideText(guideHintNode);
    }
    const expected = {
      entry: 'historyCompare', open: 'historyPeriod', periodTarget: 'historyPeriod',
      period: 'historyDimension', dimensionTarget: 'historyDimension', dimension: 'historyGroup',
      groupTarget: 'historyGroup', exportTarget: 'historyExport',
      emptyDimension: 'historyNoMatches',
    }[event];
    if (expected && guideStep === expected && node) {
      pointGuide(node);
      if (next || revealGuideTarget) node.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
      revealGuideTarget = false;
    }
  }
  let config = M.defaults(),
    usualSources = [],
    reportProduction = {},
    reportChartPeriods = {},
    calendar = C.defaults(),
    draftCalendar = C.ruleDefaults(),
    lastValid = M.defaults(),
    draft = null,
    inspection = null,
    productionWorkbook = null,
    files = [],
    importHistoryState = null,
    result = null,
    snapshot = null,
    plan = null;
  let ready = false,
    active = false,
    busy = false,
    exportTask = null,
    readingAnalysis = false,
    pendingPeriod = null,
    epoch = 0,
    page = 1,
    timer = null,
    panelTimer = null,
    transport = Promise.resolve(),
    runSettled = Promise.resolve(),
    homeSync = Promise.resolve(),
    message = '',
    error = false,
    saveState = 'saved',
    dailyProductionOwner = null,
    advancedProduction = false;
  const client = window.createModuleStateClient({
    api,
    onStatus: (value) => {
      saveState = value;
      status();
    },
    onError: (e) => fail(e),
  });
  const panels = window.createAnalysisPanelsUI({
    call,
    getConfig: () => config,
    getSource: source,
    getGrouping: () => result?.grouping,
    getBreakdown: () => result?.breakdown,
    getTemplateMap: () => activeTemplateMap()?.columns,
    peakRatePeriods,
    getPeriod: period,
    el,
    btn,
    field,
    select,
    check,
    drawChart: chart,
    openChartRows: openRows,
    filterCaption,
    openCombinedFilters,
    notice,
    fail,
    report: (panel, query, data) => {
      if (config.report.charts.length >= 24) throw Error('报告最多24张图，请先移除不需要的图表。');
      const dimension =
        panel.kind === 'trend'
          ? { day: 'date', week: 'week', month: 'month' }[data.panelTrendPeriod || period()]
          : query.dimension;
      config.report.charts.push({
        id: crypto.randomUUID(),
        sourceId: config.activeSource,
        productionId: config.productionSource,
        period: period(),
        title: query.metric === 'rate'
          ? panel.kind === 'trend' ? '{日期}不良数量趋势' : '{维度}不良数量'
          : panel.title,
        type: panel.kind === 'trend' ? 'line' : query.chartType,
        dimension,
        metric: 'quantity',
        defect: '',
        ...(!drillQuery ? { localFilters: panel.scope === 'page' ? [] :
          window.AnalysisPanels.bindQuery(panel.query, source()).filters } : {}),
        query: M.query({
          ...query,
          dimension,
          range: 'custom',
          start: data.range.start,
          end: data.range.end,
        }),
      });
      save();
      notice('已将本板块的具体范围加入横向A4报告。');
    },
    invalidate: () => {
      snapshot = null;
      plan = null;
    },
    refresh: async (requery) => {
      panels.invalidate();
      if (requery) result = null;
      render();
      if (requery && M.periods.includes(config.tab)) await run(analyze);
    },
  });
  function status() {
    const node = document.getElementById('labMessage');
    if (node) {
      if (node.textContent !== message) node.textContent = message;
      node.classList.toggle('lab-error', error);
    }
    const localProgress = exportTask?.statusNode?.isConnected;
    showExportProgress(document.getElementById('labExportProgress'), localProgress ? '' : exportTask?.label || '');
    if (localProgress) showExportProgress(exportTask.statusNode, exportTask.label);
    const retry = document.getElementById('labRetrySave');
    const dailyMessage = document.getElementById('labDailyMessage');
    if (dailyMessage) {
      dailyMessage.textContent = error ? message : busy ? '正在核对…' : {
        saved: '配置已保存', pending: '配置待保存', saving: '正在保存配置', failed: '配置未保存，请关闭面板后重试保存',
      }[saveState];
      dailyMessage.classList.toggle('lab-error', error || saveState === 'failed');
    }
    if (retry) retry.hidden = saveState !== 'failed';
    const feedback = document.getElementById('labFeedback');
    if (feedback) feedback.hidden = !message && !(busy && !exportTask) && saveState === 'saved';
    const saveFeedback = document.getElementById('labSaveFeedback');
    if (saveFeedback) saveFeedback.hidden = saveState === 'saved';
    const saved = document.getElementById('labSaved');
    if (saved)
      saved.textContent = {
        saved: '配置已保存',
        pending: '配置待保存',
        saving: '正在保存配置',
        failed: '配置未保存，请重试',
      }[saveState];
  }
  function showExportProgress(node, label) {
    if (!node) return;
    node.hidden = !label;
    if (node.textContent !== label) node.textContent = label;
  }
  function fail(e) {
    message = e?.message || '操作未完成，请重试。';
    error = true;
    status();
  }
  function notice(text) {
    message = text;
    error = false;
    status();
  }
  function save() {
    try {
      lastValid = M.validate(config);
    } catch (e) {
      config = structuredClone(lastValid);
      render();
      throw e;
    }
    snapshot = null;
    plan = null;
    document.getElementById('labReportPreview')?.remove();
    document.getElementById('labReportExports')?.remove();
    if (!client.change(ADDRESS, config)) throw Error('配置尚未就绪。');
  }
  function rememberDraft() {
    client.change(DRAFT, { source: draft });
    client.change(CALENDAR_DRAFT, {
      sourceId: draft?.id || '',
      rule: draft ? draftCalendar : null,
    });
  }
  async function flush() {
    if (draft) {
      rememberDraft();
    }
    await panels.flush();
    return client.flush();
  }
  async function call(action, body = {}) {
    const payload = { action, ...structuredClone(body) };
    if (action === 'cancel' || action.startsWith('panels')) return api('analysisStudio', payload);
    const task = transport.catch(() => {}).then(() => api('analysisStudio', payload));
    transport = task.catch(() => {});
    return task;
  }
  async function run(fn, label = '正在处理…', { keepPeriodsActive = false, exportProgress = null, onError } = {}) {
    if (busy) return;
    busy = true;
    exportTask = exportProgress;
    readingAnalysis = keepPeriodsActive;
    let settle;
    runSettled = new Promise((resolve) => { settle = resolve; });
    const token = epoch;
    if (label || exportTask) notice(label || '');
    setBusy();
    try {
      let task = fn;
      while (task && token === epoch) {
        try {
          await task(token);
        } catch (e) {
          if (token === epoch && !pendingPeriod) {
            fail(e);
            onError?.(e);
          }
        }
        if (token !== epoch) break;
        const next = pendingPeriod;
        pendingPeriod = null;
        task = next ? () => applyTab(next) : null;
      }
    } finally {
      showExportProgress(exportProgress?.statusNode, '');
      settle();
      if (token === epoch) {
        busy = false;
        exportTask = null;
        readingAnalysis = false;
        setBusy();
      }
    }
  }
  async function runExport(label, operation, { statusNode, onError } = {}) {
    let outcome;
    await run(async (token) => { outcome = await operation(token); }, null, {
      exportProgress: { label, statusNode }, onError,
    });
    return outcome;
  }
  function setBusy() {
    const body = document.getElementById('labBody');
    if (body) body.inert = busy && !readingAnalysis;
    const content = document.getElementById('labAnalysisContent');
    if (content) content.inert = busy;
    const sourceControl = document.getElementById('labAnalysisSource');
    if (sourceControl) sourceControl.inert = busy;
    const b = document.getElementById('labCancel');
    if (b) b.hidden = !busy || Boolean(exportTask);
    status();
    root()?.setAttribute('aria-busy', String(busy && !exportTask));
    body?.setAttribute('aria-busy', String(busy));
  }
  function source() {
    return config.sources.find((s) => s.id === config.activeSource);
  }
  // The currently selected export-column mapping, scoped to the active source.
  function activeTemplateMap() {
    return (config.templateMaps || []).find(
      (m) => m.id === config.activeTemplateMap && m.sourceId === config.activeSource,
    ) || null;
  }
  function period() {
    return M.periods.includes(config.tab) ? config.tab : 'day';
  }
  let drillQuery = null;
  function requestedRange(report) {
    const day = report?.dateFallback?.requestedDate;
    return day ? { start: day, end: day } : report?.range;
  }
  function dailyReportAnchor(report) {
    const target = report.dateFallback?.requestedDate;
    if (!target) return M.dailyReportAnchor(report.query.range, report.range?.end);
    const anchorClock = new Date(target + 'T12:00:00');
    anchorClock.setDate(anchorClock.getDate() + 1);
    return M.dailyReportAnchor('calendarDay', target, anchorClock);
  }
  function readExactDay(day) {
    return run(async () => {
      updateView({ range: 'custom', start: day, end: day });
      await analyze();
    });
  }
  function confirmDisplayedDay(report, exportDay) {
    const { requestedDate, date } = report.dateFallback;
    const dialog = el('dialog', undefined, 'lab-dialog');
    const title = '确认导出业务日';
    dialog.setAttribute('aria-label', title);
    const actions = el('div', undefined, 'lab-chart-actions');
    actions.append(
      btn('取消', () => dialog.close()),
      btn('查看目标日 ' + requestedDate, () => {
        dialog.close();
        if (result === report) return readExactDay(requestedDate);
      }),
      btn('导出 ' + date, () => {
        dialog.close();
        if (result === report) return exportDay(date);
      }, true),
    );
    dialog.append(el('h3', title),
      el('p', requestedDate + ' 没有已导入的判定记录。当前显示的是 ' + date + '，共 ' +
        fmt(report.recordCount) + ' 条。'), actions);
    dialog.onclose = () => dialog.remove();
    root().append(dialog);
    dialog.showModal();
    actions.firstChild.focus();
  }
  function historyScope(report) {
    return {
      sourceId: report.sourceId,
      revision: report.revision,
      query: report.query,
      anchor: report.range.end,
      ...(report.dateFallback ? { comparePreviousCoveredDay: true } : {}),
      ...(activeTemplateMap() ? { templateMap: activeTemplateMap().columns } : {}),
    };
  }
  async function exportHistoryComparison(report, confirmedDay) {
    if (result !== report) return;
    if (report.dateFallback && confirmedDay !== report.dateFallback.date)
      return confirmDisplayedDay(report, (day) => exportHistoryComparison(report, day));
    const scope = historyScope(report);
    return runExport('正在导出分项历史对比 Excel…', async (token) => {
      await flush();
      if (token !== epoch) return;
      const response = await call('exportHistoryComparison', scope);
      if (token !== epoch) return;
      if (response.cancelled) {
        notice('已取消保存对比 Excel。');
        return;
      }
      notice('已保存 ' + response.fileName + '，明细共 ' + fmt(response.recordCount) + ' 条原始记录。');
      if (guideMode === 'history') {
        guideOutput = response;
        setGuideStep('historyExported');
        if (guideHintNode) renderGuideText(guideHintNode);
        const close = document.getElementById('labGuideExit');
        if (close) close.textContent = '关闭引导';
      }
      return response;
    });
  }
  const history = window.BIHistoryComparison.create({
    el,
    btn,
    load: (selection) => call('historyComparison', {
      ...historyScope(result),
      ...selection,
    }),
    exportExcel: exportHistoryComparison,
    onGuide: historyGuide,
  });
  function view() {
    return drillQuery || panels.localQuery();
  }
  function inheritedFilters() {
    return drillQuery ? [] : panels.inheritedFilters();
  }
  function updateView(patch) {
    if (guideStep === 'filterReview' || guideStep === 'staffAnalysis') setGuideStep('dates');
    const next = M.query({ ...view(), ...patch });
    if (drillQuery) drillQuery = next;
    else if (!panels.setQuery(next)) {
      config.views[config.activeSource] ??= {};
      config.views[config.activeSource][period()] = next;
      save();
    }
    page = 1;
    panels.invalidate();
    snapshot = null;
    plan = null;
  }
  function publishScope(query) {
    const shared = { sourceId: config.activeSource, period: period(), query: M.query(query) };
    const charts = reportChartsWithPageScope(shared);
    if (charts === config.report.charts && JSON.stringify(shared) === JSON.stringify(config.sharedAnalysis))
      return false;
    config.sharedAnalysis = shared;
    config.report.charts = charts;
    save();
    return true;
  }
  function reportChartsWithPageScope(scope, linkLegacy = false) {
    let changed = false;
    const charts = config.report.charts.map((chart) => {
      if (chart.sourceId !== scope.sourceId || (!linkLegacy && !Object.hasOwn(chart, 'localFilters')))
        return chart;
      const localFilters = chart.localFilters ?? (chart.title === '{日期}不良项空白{维度}' ?
        [{ field: 'defect', op: 'empty', values: [], caseSensitive: false }] : []);
      let filters;
      try {
        filters = window.AnalysisPanels.mergeFilters(scope.query.filters, localFilters);
      } catch {
        if (chart.scopePending) return chart;
        changed = true;
        return { ...chart, localFilters, scopePending: true };
      }
      const query = M.query({
        ...chart.query,
        ignorePendingDecisions: scope.query.ignorePendingDecisions !== false,
        filters,
      });
      if (!chart.scopePending && Object.hasOwn(chart, 'localFilters') &&
          JSON.stringify(query) === JSON.stringify(chart.query))
        return chart;
      changed = true;
      const refreshed = { ...chart, localFilters, query };
      delete refreshed.scopePending;
      return refreshed;
    });
    return changed ? charts : config.report.charts;
  }
  async function analyze({ publish = true, guideQuery = false } = {}) {
    const token = epoch;
    if (!source()) {
      result = null;
      render();
      return;
    }
    readingAnalysis = true;
    panels.invalidate();
    result = null;
    render();
    const query = drillQuery || panels.assertValid();
    const shouldPublish = publish && !drillQuery;
    await flush();
    if (token !== epoch || pendingPeriod) return;
    const data = await call('analyze', {
      sourceId: config.activeSource,
      productionId: config.productionSource,
      period: period(),
      query,
      ...(period() === 'day' && query.range === 'calendarDay' && !drillQuery ? { fallbackLatestDay: true } : {}),
      page,
      ...(activeTemplateMap() ? { templateMap: activeTemplateMap().columns } : {}),
    });
    if (token !== epoch || pendingPeriod) return;
    if (shouldPublish && data.range && publishScope(data.query || query)) {
      await client.flush();
      if (token !== epoch || pendingPeriod) return;
    }
    const appliedQuery = data.query || query;
    result = {
      ...data,
      sourceId: data.sourceId || config.activeSource,
      query: data.dateFallback ? { ...appliedQuery, range: 'custom', ...data.range } : appliedQuery,
    };
    page = data.page || 1;
    if (guideStep === 'historyYesterday' && guideQuery && data.coverage?.days)
      advanceGuide('historyYesterday', 'process');
    if (guideQuery && data.recordCount > 0)
      advanceGuide('dates', guideMode === 'staff' ? 'process' : 'reason');
    render();
    const selected = source();
    const dateRule = calendar.sources[selected?.id];
    const dateId = dateRule?.mode === 'check-time' && dateRule.dateBasis !== 'mapped'
      ? dateRule.timeColumn : selected?.mapping.date;
    const dateLabel = data.dateLabel || selected?.columns.find((c) => c.id === dateId)?.label || '统计日期';
    const calendarRange = M.calendarRangeEnd(query.range);
    const selectedRange = data.range?.start === data.range?.end
      ? data.range?.start : `${data.range?.start} 至 ${data.range?.end}`;
    notice(
      data.empty
        ? data.message
        : data.dateFallback
          ? `${data.dateFallback.requestedDate} 没有已导入的判定记录，已回查到 ${selectedRange} · ${fmt(data.recordCount)} 条记录`
          : (calendarRange || data.range.start === data.range.end) && data.coverage?.days === 0
            ? `${selectedRange} 没有已导入的数据。可导入该范围的文件，或另选日期。`
            : `${dateLabel} · ${data.range.start} 至 ${data.range.end} · ${data.recordCount ? fmt(data.recordCount) + '条记录' : '已有数据，当前筛选无匹配记录'}` +
              (data.coverage?.open ? ' · 业务日尚未结束，显示已导入的数据' : ''),
    );
  }
  function rankedBars(target, chart, metricLabel, surface, pointAction, motionKey) {
    const wrapper = el('div', undefined, 'lab-horizontal-chart');
    const grid = el('div', undefined, 'lab-rank-grid');
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', chart.title + '，' + metricLabel);
    const hints = surface.feedback({ prompt: pointAction ? '点击分类查看对应明细。' : '点击一行保持高亮。' });
    const values = chart.data.map((point) => point.value);
    const integer = chart.metric !== 'rate' && values.filter(Number.isFinite).every(Number.isInteger);
    const { max, ticks } = surface.scale(values, integer);
    for (const [index, point] of chart.data.entries()) {
      const row = el('button', undefined, 'lab-rank-row');
      row.type = 'button';
      const track = el('span', undefined, 'lab-rank-track');
      track.setAttribute('aria-hidden', 'true');
      const fill = el('span', undefined, 'lab-rank-fill');
      if (Number.isFinite(point.value)) fill.style.width = (Math.max(0, point.value) / max) * 100 + '%';
      track.append(fill);
      const value = A.fmt(point.value, chart.metric);
      row.append(el('span', point.label, 'lab-rank-label'), track, el('strong', value, 'lab-rank-value'));
      hints.bind(row, point.label + '，' + metricLabel + ' ' + value, pointAction?.(index));
      grid.append(row);
    }
    const axis = el('div', undefined, 'lab-rank-axis');
    const labels = el('div', undefined, 'lab-rank-scale');
    for (const value of ticks.filter((tick) => tick === 0 || tick === max / 2 || tick === max)) {
      labels.append(el('span', A.fmt(value, chart.metric)));
    }
    axis.append(labels);
    grid.append(axis);
    wrapper.append(hints.readout, grid);
    target.append(wrapper);
    surface.animateUpdate(grid, motionKey, chart);
  }
  function chart(target, data, options) {
    if (!data.data.length) {
      target.append(el('p', '当前条件没有数据。', 'lab-empty'));
      return;
    }
    const isBar = data.type === 'bar';
    const remainder = isBar && options?.inspect && data.data.some((point) => !point.other)
      ? data.data.find((point) => point.other) : null;
    const display = remainder ? { ...data, data: data.data.filter((point) => !point.other) } : data;
    const surface = window.ChartSurface;
    const pointAction = options?.pointAction && (remainder
      ? (index) => options.pointAction(index < data.data.indexOf(remainder) ? index : index + 1)
      : options.pointAction);
    if (display.data.every((p) => p.value === null)) {
      target.append(
        el(
          'p',
          data.metric === 'rate'
            ? '该范围没有可计算的不良率，请核对产量和统计口径。'
            : '该范围没有已导入的数据。',
          'lab-empty',
        ),
      );
    } else if (isBar && options?.inspect && surface) {
      rankedBars(target, display, options.inspect, surface, pointAction, options.motionKey);
    } else if (display.type === 'line' && options?.inspect && surface?.createFitted) {
      const fullLabels = display.data.map((point) => point.label);
      const labels = fullLabels.map((label) => /^\d{4}-\d{2}-\d{2}$/.test(label) ? label.slice(5) : label);
      target.classList.add('lab-fitted-trend');
      target.append(surface.createFitted({
        labels,
        fullLabels,
        values: display.data.map((point) => point.value),
        title: display.title,
        metricLabel: options.inspect,
        percent: display.metric === 'rate',
        bridgeMissing: options.bridgeMissing,
        motionKey: options.motionKey,
        pointAction,
        isPeak: (index) => display.data[index].highlight === 'rate',
      }));
    } else {
      const scroll = el('div', undefined, isBar ? 'lab-chart-scroll lab-horizontal-chart' : 'lab-chart-scroll');
      try {
        scroll.innerHTML = A.chartSvg(display, options);
      } catch (e) {
        scroll.textContent = e.message;
      }
      target.append(scroll);
      if (options?.inspect) surface?.inspect(scroll, display, options.inspect, pointAction);
      if (options?.inspect) surface?.animateUpdate(scroll, options.motionKey, display);
    }
    if (remainder) {
      const note = el('p', undefined, 'lab-chart-remainder');
      note.append(el('span', remainder.label), el('strong', options.inspect + ' ' + A.fmt(remainder.value, data.metric)));
      target.append(note);
    }
  }
  const openSections = new Set();
  let lastAnalysisPeriod = 'day';
  function disclosure(title, className = 'lab-options') {
    const section = el('details', undefined, className);
    const summary = el('summary', title);
    function remember(isOpen) {
      if (isOpen) openSections.add(title);
      else openSections.delete(title);
    }
    section.open = openSections.has(title);
    // Capture the click before a pending result can replace this disclosure.
    summary.onclick = () => remember(!section.open);
    section.ontoggle = () => {
      if (section.isConnected) remember(section.open);
    };
    section.append(summary);
    return section;
  }
  function configurationGroup(title, description, ...controls) {
    const group = el('section', undefined, 'lab-config-group');
    group.append(el('h4', title), el('p', description, 'lab-muted'), ...controls);
    return group;
  }
  async function applyTab({ id, range, guideQuery }) {
    if (config.tab === id && !range) return;
    drillQuery = null;
    if (id !== 'sources') dailyProductionOwner = null;
    config.tab = id;
    if (id === 'sources') advanceGuide('sourceTab', guideSourceStep());
    if (id === 'report') advanceGuide('report', 'preview');
    if (M.periods.includes(id)) {
      const otherSource = draft?.kind === 'defects' && draft.id !== config.activeSource;
      advanceGuide('analysis', guideMode === 'history' ? 'historyYesterday' :
        guideMode === 'import' && otherSource ? 'analysisSource' : 'dates');
    }
    page = 1;
    if (range && source()) updateView({ range, start: '', end: '' });
    save();
    result = snapshot = plan = null;
    notice('');
    if (M.periods.includes(id)) await analyze({ guideQuery });
    else render();
  }
  function switchTab(id, range = '', guideQuery = false) {
    const request = { id, range, guideQuery };
    if (range && readingAnalysis) {
      pendingPeriod = request;
      const context = document.getElementById('labPeriodContext');
      if (context) context.textContent = `等待切换至${periods[id]}…`;
      return runSettled;
    }
    return run(() => applyTab(request), null, { keepPeriodsActive: Boolean(range) });
  }
  function render() {
    if (!root() || !ready) return;
    const focused = document.activeElement;
    const hadPeriodFocus = root().contains?.(focused);
    const focusedPeriod = hadPeriodFocus && focused?.getAttribute?.('data-period');
    pointGuide(null);
    guideHintNode = null;
    if (M.periods.includes(config.tab)) lastAnalysisPeriod = config.tab;
    root().replaceChildren();
    const header = el('div', undefined, 'lab-workbench-bar');
    const actions = el('div', undefined, 'lab-toolbar');
    actions.id = 'labSaveFeedback';
    const retry = btn('重试保存', () => run(flush));
    retry.id = 'labRetrySave';
    actions.append(retry, el('span', undefined, 'lab-muted'));
    actions.lastChild.id = 'labSaved';
    const tabs = el('nav', undefined, 'lab-tabs lab-workbench-tabs');
    tabs.setAttribute('aria-label', 'BI 工作流程');
    for (const [id, label] of [
      ['sources', '数据源与导入'],
      [lastAnalysisPeriod, '分析与筛选'],
      ['report', '横向A4报告'],
    ]) {
      const b = btn(label, () => switchTab(id));
      b.setAttribute('aria-current', String(config.tab === id));
      if (id === 'sources') markGuide(b, 'sourceTab');
      if (id === 'report') markGuide(b, 'report');
      if (M.periods.includes(id) && !M.periods.includes(config.tab)) markGuide(b, 'analysis');
      tabs.append(b);
    }
    header.append(tabs);
    if (renderTools) header.append(renderTools());
    const guides = disclosure('操作引导', 'lab-workbench-guides');
    guides.append(btn('从导入开始', () => startGuide('import')),
      btn('查昨天与对比变化引导', () => startGuide('history')),
      btn('责任人分析引导', () => startGuide('staff')),
      btn('筛选导出引导', () => startGuide('filter')),
      btn('模板导出教程', () => startGuide('template')));
    header.append(guides);
    const feedback = el('div', undefined, 'lab-feedback');
    feedback.id = 'labFeedback';
    feedback.setAttribute('role', 'status');
    const msg = el('span');
    msg.id = 'labMessage';
    const cancel = btn('取消任务', async () => {
      if (exportTask) return;
      epoch++;
      busy = false;
      readingAnalysis = false;
      pendingPeriod = null;
      await call('cancel');
      render();
      notice('任务已取消；已完成导入的文件保留。');
    });
    cancel.id = 'labCancel';
    feedback.append(msg, cancel, actions);
    const body = el('div');
    body.id = 'labBody';
    const exportProgress = el('p', undefined, 'lab-export-progress lab-export-indicator');
    exportProgress.id = 'labExportProgress';
    exportProgress.setAttribute('role', 'status');
    exportProgress.hidden = true;
    root().append(header);
    if (guideStep) root().append(renderImportGuide());
    root().append(feedback, body, exportProgress);
    if (config.tab === 'sources') renderSources(body);
    else if (config.tab === 'report') renderReport(body);
    else renderAnalysis(body);
    if (config.tab === 'sources')
      body.append(
        el(
          'p',
          '本机分析库和导出文件为明文。可在「备份与恢复」中单独备份分析资料。',
          'lab-footnote',
        ),
      );
    setBusy();
    if (hadPeriodFocus && focused?.id === 'labFindYesterday')
      document.getElementById('labFindYesterday')?.focus({ preventScroll: true });
    else if (M.periods.includes(focusedPeriod))
      root().querySelector?.(`[data-period="${focusedPeriod}"]`)?.focus({ preventScroll: true });
    if (revealGuideTarget && guideTarget) {
      revealGuideTarget = false;
      guideTarget.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
    }
  }
  function makeSourceDraft(kind) {
    const source = M.freshSource(kind, 's-' + crypto.randomUUID());
    return kind === 'production' ? { ...source, filePath: '' } : source;
  }
  function resetSourcePreview(next) {
    draft = { ...next, columns: [], mapping: {}, schema: '', uniqueColumns: [], confirmed: false };
    inspection = null;
    files = [];
    importHistoryState = null;
    if (guideStep) setGuideStep(guideSourceStep());
  }
  function updateFileLocation(filePath) {
    if (filePath === draft.filePath) return;
    productionWorkbook = null;
    resetSourcePreview({ ...draft, filePath, sheet: '', headerRow: 0 });
    rememberDraft();
  }
  function requireExcelPath() {
    if (!Object.hasOwn(draft, 'filePath')) return;
    if (!draft.filePath) throw Error('请先选择 Excel，或粘贴文件完整路径。');
    M.source({ ...draft, confirmed: false });
  }
  function currentProductionWorkbook() {
    if (draft?.kind === 'production' && productionWorkbook?.sourceId === draft.id &&
        productionWorkbook.location === (draft.filePath ?? draft.folder)) return productionWorkbook;
    return null;
  }
  function isPastedProduction() {
    return draft?.kind === 'production' && draft.sheet === '粘贴产量' && !draft.folder && !Object.hasOwn(draft, 'filePath');
  }
  function isSimpleProduction() {
    return isPastedProduction() || (draft?.kind === 'production' && Object.hasOwn(draft, 'filePath') && !advancedProduction);
  }
  async function inspectSource(token, name) {
    requireExcelPath();
    await flush();
    if (token !== epoch) return;
    const data = await call('inspect', { sourceId: draft.id, draft, name });
    if (token !== epoch) return;
    inspection = data;
    if (draft.kind === 'production') {
      productionWorkbook = {
        sourceId: draft.id,
        location: draft.filePath ?? draft.folder,
        name: data.name,
        sheets: data.sheets || [],
      };
      if (data.needsWorksheet) {
        resetSourcePreview({ ...draft, sheet: '', headerRow: 0 });
        rememberDraft();
        render();
        notice('请选择要读取的产量工作表。');
        document.getElementById('labProductionSheet')?.focus({ preventScroll: true });
        return;
      }
    }
    const previousColumns = new Set(draft.columns.map((column) => column.id));
    const retained = data.columns.filter((column) => previousColumns.has(column.id));
    const recognized = draft.schema && retained.length ? retained : data.columns;
    if (!config.sources.some((s) => s.id === draft.id))
      draftCalendar = C.suggested(draft, { ...data, columns: recognized }).rule;
    const awaitProductionSheet = draft.kind === 'production' && !draft.sheet &&
      (data.sheets?.length > 1 || data.productionHints?.monthlyTracking?.recognized);
    draft = {
      ...draft,
      sheet: awaitProductionSheet ? '' : data.sheet,
      headerRow: awaitProductionSheet ? draft.headerRow : data.headerRow,
      columns: recognized.map(({ id, label, type }) => ({ id, label, type })),
      schema: data.schema,
      mapping: M.reconcileMapping(draft, { ...data, columns: recognized }),
      uniqueColumns: draft.uniqueColumns.filter((id) => recognized.some((column) => column.id === id)),
      confirmed: false,
    };
    rememberDraft();
    if (guideStep && draft.kind === 'defects') setGuideStep('columns');
    render();
    if (awaitProductionSheet) {
      notice('请在「工作表」中选中要读取的产量表。选中后会自动识别表头。');
      document.getElementById('labProductionSheet')?.focus({ preventScroll: true });
    } else {
      notice(draft.kind === 'production'
        ? '已识别表头。请核对工作表、日期、实际产量、工序和班次，再确认保存。'
        : '已识别表头；请核对日期、数量、责任员工及报检人，再确认保存。');
    }
  }
  async function chooseProductionSheet(token, sheet) {
    const name = currentProductionWorkbook()?.name || '';
    resetSourcePreview({ ...draft, sheet, headerRow: 0 });
    rememberDraft();
    render();
    if (sheet) await inspectSource(token, name);
  }
  function productionReview() {
    const monthly = inspection?.productionHints?.monthlyTracking;
    const exactMonthly = monthly?.recognized === true && monthly.sheet === draft.sheet;
    const roles = [['date', '日期'], ['process', '工序'], ['shift', '班次'], ['quantity', '实际产量']];
    const fields = roles.map(([role, label]) => {
      const id = exactMonthly ? monthly[role + 'Column'] : draft.mapping[role];
      const field = draft.columns.find((column) => column.id === id);
      const sample = inspection?.columns.find((column) => column.id === id);
      const suspectQuantity = role === 'quantity' && !exactMonthly &&
        /目标|计划|差异|良率|金额|\b(?:target|plan|rate|amount|variance)\b/i.test(field?.label || '');
      let index = (sample?.index ?? -1) + 1, letter = '';
      while (index > 0) {
        index--;
        letter = String.fromCharCode(65 + index % 26) + letter;
        index = Math.floor(index / 26);
      }
      const column = !field || suspectQuantity ? '' : (letter ? letter + '列 · ' : '') + field.label;
      return { role, id, label, column, example: sample?.examples?.find(Boolean) || '' };
    });
    for (const field of fields) {
      if (fields.some((other) => other !== field && other.id === field.id))
        field.column = field.example = '';
    }
    const gaps = exactMonthly ? (monthly.emptyQuantityRows || 0) + (monthly.formulaBlankRows || 0) : null;
    return { fields, identified: fields.every((field) => field.column), gaps, exactMonthly };
  }
  function simpleProductionControls() {
    if (!isSimpleProduction()) return undefined;
    const workbook = currentProductionWorkbook();
    const step = draft.confirmed ? 'refresh' : draft.sheet && draft.schema && inspection?.sheet === draft.sheet
      ? 'review' : workbook?.sheets.length ? 'chooseSheet' : 'chooseFile';
    const review = step === 'review' ? productionReview() : null;
    const last = files[0];
    return {
      step,
      sheet: draft.sheet,
      sheets: workbook?.sheets || [],
      location: draft.filePath,
      fileName: (draft.filePath || '').split(/[\\/]/).at(-1),
      pasted: isPastedProduction(),
      previewPaste: (text) => call('previewProductionPaste', { sourceId: draft.id, pasteText: text }),
      importPaste: (text, preview) => run(async (token) => {
        if (!isPastedProduction()) {
          const { filePath, ...base } = draft;
          draft = { ...base, folder: '', sheet: '粘贴产量', headerRow: 1, mapping: preview.mapping,
            schema: preview.schema, columns: preview.columns, uniqueColumns: [], updateMode: 'append',
            dateFromFilename: false, cutoff: 0, name: '粘贴产量', confirmed: false,
            productionBinding: { layout: 'rows', fillDown: [], processAliases: {}, shiftAliases: {}, missingQuantity: 'pending' } };
          draftCalendar = C.ruleDefaults();
          if (!(await commitSource(token))) return;
        }
        await importSource(draft.id, token, undefined, { pasteText: text, revision: preview.revision });
      }, '正在导入粘贴的产量…'),
      mapping: review?.fields || [],
      gaps: review?.gaps ?? null,
      importStatus: last && !last.error
        ? last.warning || '可到「分析与筛选」使用这份产量。' : '',
      resume: /\.xlsx$/i.test(draft.filePath) && !/^https?:/i.test(draft.filePath)
        ? () => run((token) => inspectSource(token, ''), '正在读取产量文件…') : null,
      readPath: (path) => run(async (token) => {
        const filePath = path.trim().replace(/^"(.*)"$/, '$1').trim();
        M.source({ ...draft, filePath, confirmed: false });
        updateFileLocation(filePath);
        await inspectSource(token, '');
      }, '正在读取产量文件…'),
      openDailyProduction: source()?.confirmed ? () => dailyReportDialog(true) : null,
      chooseFile: () => run(async (token) => {
        const response = await call('pickProductionFile');
        if (token !== epoch || !response.filePath) return;
        const name = response.filePath.split(/[\\/]/).at(-1);
        const next = { ...draft, filePath: response.filePath, sheet: '', headerRow: 0 };
        if (next.name === '产量数据') next.name = name.replace(/\.xlsx$/i, '').slice(0, 80) || next.name;
        productionWorkbook = null;
        resetSourcePreview(next);
        rememberDraft();
        render();
        await inspectSource(token, '');
      }, '正在读取产量文件…'),
      chooseSheet: (sheet) => run((token) => chooseProductionSheet(token, sheet), '正在读取所选工作表…'),
      changeSheet: () => run(async (token) => {
        resetSourcePreview({ ...draft, sheet: '', headerRow: 0 });
        rememberDraft();
        render();
        if (!currentProductionWorkbook()?.sheets.length) await inspectSource(token, '');
        else notice('请选择要读取的工作表。');
      }),
      next: (allowPending = false) => run(async (token) => {
        if (!draft.confirmed) {
          const current = productionReview();
          if (!current.identified) throw Error('请在「手动设置」核对这四项对应的表格列。');
          const mapping = { ...draft.mapping };
          for (const { role, id } of current.fields) {
            for (const key of Object.keys(mapping)) if (mapping[key] === id) delete mapping[key];
            mapping[role] = id;
          }
          draft = { ...draft, mapping, dateFromFilename: false };
          if (current.exactMonthly) {
            draft.cutoff = 0;
            draftCalendar = C.ruleDefaults();
          }
          if (allowPending && current.gaps > 0) {
            const binding = draft.productionBinding || { layout: 'rows', fillDown: [], processAliases: {}, shiftAliases: {} };
            draft.productionBinding = { ...binding, missingQuantity: 'pending' };
          }
          if (!(await commitSource(token))) return;
        }
        await importSource(draft.id, token);
      }, '正在导入产量…'),
    };
  }
  async function commitSource(token) {
    requireExcelPath();
    if (draft.kind === 'production' && !draft.sheet &&
        (Object.hasOwn(draft, 'filePath') || (currentProductionWorkbook()?.sheets.length || 0) > 1 ||
         inspection?.productionHints?.monthlyTracking?.recognized))
      throw Error('请在上方「工作表」下拉框中选表。选中后会自动识别表头。');
    const s = M.source({ ...draft, confirmed: true });
    const rule = C.rule(draftCalendar);
    if (s.kind === 'defects' && s.columns.some((c) => c.id === s.mapping.date && c.label.trim() === '判定时间') &&
        rule.mode === 'check-time' && rule.dateBasis !== 'mapped' && rule.timeColumn !== s.mapping.date)
      throw Error('请点击「改用判定时间」统一统计日期和班次时间，再保存来源。');
    if (rule.mode === 'check-time' && !s.columns.some((c) => c.id === rule.timeColumn))
      throw Error('请选择当前文件中的Check Date时间列。');
    calendar = C.validate({ ...calendar, sources: { ...calendar.sources, [s.id]: rule } });
    if (!client.change(CALENDAR, calendar)) throw Error('班次规则尚未就绪，未保存来源。');
    const builder = config.dailyReports[s.id]?.reportBuilder;
    if (builder) {
      const ids = new Set(s.columns.map((c) => c.id));
      if (builder.sheets.some((item) => !ids.has(item.field)) ||
          (builder.processField && !ids.has(builder.processField))) {
        throw Error('本次表头变更会让已保存的报表方案失去绑定。请先在每日导表配置中改绑或停用方案。');
      }
    }
    config.sources = config.sources.filter((x) => x.id !== s.id).concat(s);
    if (config.sharedAnalysis?.sourceId === s.id) config.sharedAnalysis = null;
    if (config.quickExports[s.id]) {
      try {
        M.exportLayout(config.quickExports[s.id], s);
      } catch {
        delete config.quickExports[s.id];
      }
    }
    if (s.kind === 'defects') {
      const prior = config.dailyReports[s.id];
      if (prior?.reasonColumn && !s.columns.some((column) => column.id === prior.reasonColumn)) {
        config.dailyReports[s.id] = { ...prior, reasonColumn: '', sheetReasons: null, reasonGroups: [] };
      }
      config.activeSource = s.id;
    }
    else {
      if (dailyProductionOwner?.draftId === s.id) {
        const owner = dailyProductionOwner.sourceId;
        config.dailyReports[owner] = {
          ...M.dailyReport(config, owner), productionId: s.id,
        };
      } else config.productionSource = s.id;
    }
    dailyProductionOwner = null;
    draft = s;
    save();
    rememberDraft();
    await flush();
    if (token !== epoch) return null;
    advanceGuide('mapping', files.length ? 'import' : 'scan');
    render();
    if (!isSimpleProduction()) notice(Object.hasOwn(s, 'filePath')
      ? '来源配置已保存。点击「导入或刷新此 Excel」读取最新产量。'
      : '来源配置已保存。请扫描并导入原文件，更新已导入的统计日期。');
    return s;
  }
  function renderSources(body) {
    window.renderBackgroundReports?.(body, {
      api, el, btn, disclosure, flush, sources: config.sources, activeSource: config.activeSource,
    });
    const sourceArea = el('div');
    body.append(sourceArea);
    window.renderAnalysisSources(sourceArea, {
      config,
      draft,
      inspection,
      simpleProduction: simpleProductionControls(),
      loadProductionDay: (sourceId, day) => call('productionByDay', {
        sourceId, ...(day ? { productionDay: day } : {}),
      }),
      showAdvancedProduction: () => { advancedProduction = true; render(); },
      showSimpleProduction: () => { advancedProduction = false; render(); },
      productionSheets: currentProductionWorkbook()?.sheets,
      files,
      importHistory: importHistoryState?.sourceId === draft?.id ? importHistoryState : null,
      loadImportHistory: (offset = 0) => run((token) => loadImportHistory(draft.id, offset, token)),
      changeImportBatch: (batch) => confirmImportBatchChange(draft.id, batch),
      markGuide,
      onMappingConfirmed: (saveButton, confirmed, confirmation) => {
        if (confirmed) advanceGuide('columns', 'mapping');
        if (guideStep !== 'mapping') return;
        pointGuide(confirmed ? saveButton : confirmation);
        renderGuideText(guideHintNode);
      },
      calendarRule: draftCalendar,
      updateCalendar: (key, value) => {
        draftCalendar = { ...draftCalendar, [key]: value };
        draft = { ...draft, confirmed: false };
        rememberDraft();
        if (key === 'mode') render();
      },
      useJudgmentDate: (column) => {
        const columns = draft.columns.some((c) => c.id === column.id)
          ? draft.columns : [...draft.columns, { id: column.id, label: column.label, type: column.type }];
        const mapping = Object.fromEntries(Object.entries(draft.mapping).filter(([, id]) => id !== column.id));
        draft = { ...draft, columns, mapping: { ...mapping, date: column.id },
          cutoff: 0, dateFromFilename: false, confirmed: false };
        draftCalendar = C.judgmentRule(draftCalendar, column.id);
        rememberDraft();
        render();
        notice('已选判定时间。请核对并保存来源，再重新导入原文件。');
      },
      applyProductionMapping: (review) => {
        const monthly = inspection?.productionHints?.monthlyTracking;
        const mapping = { date: monthly?.dateColumn, process: monthly?.processColumn,
          shift: monthly?.shiftColumn, quantity: monthly?.quantityColumn };
        if (draft?.kind !== 'production' || !monthly?.recognized ||
            review.sheet !== inspection.sheet || review.sheet !== monthly.sheet ||
            review.headerRow !== inspection.headerRow || Object.entries(mapping).some(([role, id]) =>
              !id || id !== review.mapping?.[role] || !inspection.columns.some((c) => c.id === id))) {
          fail(Error('当前表头预览已改变，请重新识别目标工作表。'));
          return;
        }
        const retained = new Set([...draft.columns.map((c) => c.id), ...Object.values(mapping)]);
        const columns = inspection.columns.filter((c) => retained.has(c.id))
          .map(({ id, label, type }) => ({ id, label, type }));
        const confirmedMappings = Object.fromEntries(Object.entries(draft.mapping || {}).filter(([role, id]) =>
          !Object.hasOwn(mapping, role) && !Object.values(mapping).includes(id)));
        const next = { ...draft, sheet: review.sheet, headerRow: review.headerRow, schema: inspection.schema,
          columns, mapping: { ...confirmedMappings, ...mapping }, cutoff: 0, dateFromFilename: false, confirmed: false };
        draft = M.source(next);
        draftCalendar = C.ruleDefaults();
        rememberDraft();
        render();
        notice('已选定「' + review.sheet + '」的日期、工序、班次和实际产量。请核对后保存来源。');
      },
      recommend: () => {
        if (!inspection) return fail(Error('请先识别当前文件表头。'));
        const selected = new Set(draft.columns.map((column) => column.id));
        const available = {
          ...inspection,
          columns: inspection.columns.filter((column) => selected.has(column.id)),
          mapping: Object.fromEntries(Object.entries(inspection.mapping).filter(([, id]) => selected.has(id))),
        };
        const proposed = C.suggested(draft, available);
        const mapping = M.reconcileMapping({ ...draft, mapping: proposed.mapping },
          { ...available, mapping: draft.mapping });
        draft = { ...draft, mapping, confirmed: false };
        draftCalendar = proposed.rule;
        rememberDraft();
        render();
        notice(inspection.dateFallback && mapping.date === inspection.mapping.date && proposed.rule.mode === 'check-time'
          ? '已将统计日期设为 Work Date，班次按 Check Date 划分。请核对后保存。'
          : '已应用所选列的推荐设置。请核对后保存并重新导入。');
      },
      updateColumns: (ids, focusId) => {
        const kept = new Set(ids);
        const columns = inspection.columns.filter((column) => kept.has(column.id))
          .map(({ id, label, type }) => ({ id, label, type }));
        const mapping = Object.fromEntries(Object.entries(draft.mapping).filter(([, id]) => kept.has(id)));
        draft = { ...draft, columns, mapping, confirmed: false };
        rememberDraft();
        render();
        document.getElementById(focusId)?.focus({ preventScroll: true });
      },
      update: (key, value) => {
        if (key === 'filePath') return updateFileLocation(value);
        if (key === 'sheet' && draft.kind === 'production') {
          if (draft.sheet === value) return;
          return run((token) => chooseProductionSheet(token, value), '正在识别所选工作表…');
        }
        draft = { ...draft, [key]: value, confirmed: false };
        rememberDraft();
        if (['folder', 'sheet', 'headerRow'].includes(key)) {
          if (key === 'folder') {
            productionWorkbook = null;
            if (guideStep) setGuideStep(guideSourceStep());
          }
          inspection = null;
          draft.columns = [];
          draft.mapping = {};
          draft.schema = '';
          draft.uniqueColumns = [];
          rememberDraft();
          render();
        }
      },
      changeProductionMode: (mode) => {
        if (draft?.kind !== 'production' || (mode === 'file') === Object.hasOwn(draft, 'filePath')) return;
        const next = { ...draft, folder: '' };
        if (mode === 'file') next.filePath = '';
        else delete next.filePath;
        productionWorkbook = null;
        resetSourcePreview(next);
        rememberDraft();
        render();
      },
      newSource: (kind) =>
        run(async () => {
          await flush();
          dailyProductionOwner = null;
          advancedProduction = false;
          draft = makeSourceDraft(kind);
          draftCalendar = C.ruleDefaults();
          if (guideStep) setGuideStep(guideSourceStep());
          inspection = null;
          files = [];
          rememberDraft();
          render();
        }),
      select: (id) =>
        run(async () => {
          await flush();
          dailyProductionOwner = null;
          advancedProduction = false;
          draft = structuredClone(config.sources.find((s) => s.id === id));
          draftCalendar = structuredClone(calendar.sources[id] || C.ruleDefaults());
          if (guideStep) setGuideStep(guideSourceStep());
          inspection = null;
          files = [];
          rememberDraft();
          render();
        }),
      pick: () =>
        run(async (token) => {
          const singleFile = Object.hasOwn(draft, 'filePath');
          const response = await call(singleFile ? 'pickProductionFile' : 'pick');
          if (token !== epoch || response.cancelled) return;
          if (singleFile) {
            if (!response.filePath) return;
            updateFileLocation(response.filePath);
          } else {
            resetSourcePreview({ ...draft, folder: response.folder });
            rememberDraft();
          }
          render();
        }),
      scan: () =>
        run(async (token) => {
          await flush();
          const data = await call('scan', { sourceId: draft.id, draft });
          if (token !== epoch) return;
          files = data.files;
          if (files.length) advanceGuide('scan', 'import');
          render();
          notice(`找到${files.length}个文件；先核对表头。`);
        }),
      inspect: (name) =>
        run((token) => inspectSource(token, name || (draft.kind === 'production' && draft.sheet
          ? currentProductionWorkbook()?.name || '' : ''))),
      save: (confirmed) => run(async (token) => {
        if (!confirmed) throw Error('请先勾选已核对表头与数量口径。');
        await commitSource(token);
      }),
      importFiles: (name) =>
        run(async (token) => {
          await importSource(draft.id, token, name);
        }),
      backup: () =>
        run(async () => {
          await flush();
          const r = await call('backup');
          if (!r.cancelled) notice('分析资料备份已生成。此备份为明文，请妥善保管。');
        }),
      restore: () =>
        run(async (token) => {
          await flush();
          const r = await call('restore');
          if (r.cancelled || token !== epoch) return;
          const row = await client.open(ADDRESS);
          config = M.validate(row.data);
          lastValid = structuredClone(config);
          const calendarRow = await client.open(CALENDAR);
          if (calendarRow.corrupt) throw Error(calendarRow.warning);
          calendar = C.validate(calendarRow.data);
          draftCalendar = C.ruleDefaults();
          draft = null;
          rememberDraft();
          files = [];
          inspection = null;
          render();
          notice('分析资料已恢复，自动读取暂时关闭，请核对来源路径。');
        }),
    });
  }
  function importRepeatNote(results) {
    const sum = (key) => results.reduce((count, item) => count + (item[key] || 0), 0);
    const duplicateFiles = sum('duplicateFiles');
    const duplicateRows = sum('duplicateRows');
    const matchingKeys = sum('matchingKeyRows');
    return [
      duplicateFiles && `跳过 ${fmt(duplicateFiles)} 个内容相同的文件。`,
      duplicateRows && `${fmt(duplicateRows)} 行与已有记录重复，分析未重复计入。`,
      matchingKeys && `${fmt(matchingKeys)} 行业务键相同，取最新批次。`,
    ].filter(Boolean).join('');
  }
  async function importSource(id, token = epoch, name, pasted) {
    const saved = config.sources.find((s) => s.id === id);
    if (!saved?.confirmed) throw Error('请先核对并保存当前来源。');
    if (draft?.id === id && JSON.stringify(draft) !== JSON.stringify(saved))
      throw Error('来源还有修改，请核对并保存后再导入。');
    await flush();
    const r = await call(pasted ? 'importProductionPaste' : 'import', {
      sourceId: id,
      ...(name ? { names: [name] } : {}),
      ...pasted,
    });
    if (token !== epoch) return;
    const batch = r.files || r.results || [];
    files = name ? files.map((file) => batch.find((item) => item.name === file.name) || file) : batch;
    importHistoryState = null;
    result = null;
    panels.invalidate();
    snapshot = null;
    plan = null;
    const imported = r.importedRows ?? r.rows ?? r.total ?? 0;
    const repeats = importRepeatNote([r]);
    const failed = batch.filter((file) => file.error).length;
    if (!files.some((file) => file.error) && (imported > 0 || batch.some((file) => file.status === '跳过重复文件')))
      advanceGuide('import', 'analysis');
    render();
    if (isSimpleProduction() && draft.id === id && failed) {
      fail(Error(batch.find((file) => file.error).error));
    } else if (isSimpleProduction() && draft.id === id) {
      notice(repeats || '产量已导入。');
    } else if (failed) {
      fail(Error(`本次接收 ${imported} 行，${failed} 个文件未导入。${repeats}请查看下方的文件提示和可用操作。`));
    } else {
      const unassigned = batch.reduce((n, f) => n + (f.unassignedRows || 0), 0);
      const blanks = batch.reduce((n, f) => n + (f.blankDefectRows || 0), 0);
      notice(`本次接收 ${imported} 行。${repeats}${unassigned ? `${unassigned} 行未归班。` : ''}${
        blanks ? `保留 ${blanks} 条不良项为空的记录。` : ''
      }逐文件结果见下方。`);
    }
  }
  async function loadImportHistory(sourceId, offset, token) {
    const saved = config.sources.find((item) => item.id === sourceId);
    if (!saved?.confirmed) throw Error('请先保存并确认当前来源，再查看已导入批次。');
    if (draft?.id === sourceId && JSON.stringify(draft) !== JSON.stringify(saved))
      throw Error('来源还有修改，请先保存或重新选择已保存的来源，再处理导入批次。');
    await flush();
    const data = await call('importHistory', { sourceId, offset });
    if (token !== epoch || draft?.id !== sourceId) return;
    importHistoryState = { ...data, sourceId };
    render();
  }
  function confirmImportBatchChange(sourceId, batch) {
    const state = importHistoryState;
    if (!state || state.sourceId !== sourceId || !batch.canChange) return;
    const enabled = batch.withdrawn;
    const dialog = el('dialog', undefined, 'lab-dialog');
    const verb = enabled ? '恢复' : '撤销';
    dialog.append(el('h3', verb + '导入批次'));
    dialog.append(el('p', `${config.sources.find((item) => item.id === sourceId)?.name || '当前来源'} · ${batch.name}`));
    dialog.append(el('p', `本批次 ${batch.rowCount} 行，导入于 ${new Date(batch.created).toLocaleString('zh-CN')}。`));
    dialog.append(el('p', enabled
      ? '恢复后会按仍有效的修订关系参与分析。'
      : '撤销后本批次退出分析，可从导入历史中恢复。原 Excel 文件保留。'));
    if (batch.legacy && !enabled)
      dialog.append(el('p', '旧批次缺少覆盖历史，不自动还原更早记录。需要的正确数据可从原档重新导入。'));
    const actions = el('div', undefined, 'lab-chart-actions');
    actions.append(btn('取消', () => dialog.close()), btn(verb + '此批次', () => {
      dialog.close();
      return run(async (token) => {
        if (draft?.id !== sourceId || importHistoryState !== state)
          throw Error('来源或批次列表已变化，请重新核对。');
        await flush();
        const changed = await call('setImportBatch', {
          sourceId, batchId: batch.batchId, enabled, revision: state.revision,
        });
        if (token !== epoch) return;
        result = null;
        snapshot = null;
        plan = null;
        panels.invalidate();
        page = 1;
        files = [];
        await loadImportHistory(sourceId, state.offset, token);
        notice(changed.message);
      });
    }, true));
    dialog.append(actions);
    dialog.onclose = () => dialog.remove();
    root().append(dialog);
    dialog.showModal();
  }
  // Map the current source's columns onto the fixed 25-column 异常品 template.
  // Maps are named and saved in config so they can be reused/switched later.
  function templateMapDialog() {
    const src = source();
    if (!src) throw Error('请先选择不良数据源。');
    const headers = M.templateHeaders || [];
    const sourceColumns = src.columns || [];
    const columnOptions = [['', '（留空）'], ...sourceColumns.map((c) => [c.id, c.label])];
    let maps = structuredClone(config.templateMaps || []);
    let current = maps.find((m) => m.id === config.activeTemplateMap && m.sourceId === src.id) || null;

    const dialog = el('dialog', undefined, 'lab-dialog'),
      title = el('h3', '配置导出列映射'),
      intro = el('p',
        '把当前数据源的列一一指到异常品模板的 25 列。对不上的列留空即可；容器号/SN 必须指定，导出时会跳过该列为空的记录。匹配方案会保存，以后可在下拉里切换。',
        'lab-muted'),
      content = el('div');
    dialog.append(title, intro, content);

    const redraw = () => {
      content.replaceChildren();
      const draftColumns = current ? { ...current.columns } : {};
      const bar = el('div', undefined, 'lab-chart-actions');
      const mapSelect = el('select');
      mapSelect.add(new Option('（新建方案）', ''));
      for (const m of maps.filter((m) => m.sourceId === src.id)) mapSelect.add(new Option(m.name, m.id));
      mapSelect.value = current ? current.id : '';
      mapSelect.onchange = () => {
        current = maps.find((m) => m.id === mapSelect.value) || null;
        redraw();
      };
      bar.append(el('label', '匹配方案 ', 'lab-field'), mapSelect);
      const nameInput = el('input');
      nameInput.type = 'text';
      nameInput.placeholder = current ? current.name : '方案名称，如「BI表导出」';
      nameInput.value = current ? current.name : '';
      nameInput.setAttribute('style', 'max-width:220px');
      bar.append(nameInput);
      bar.append(btn('保存', () => run(async (token) => {
        const name = nameInput.value.trim();
        if (!name) throw Error('请先填写方案名称。');
        const columns = structuredClone(draftColumns);
        if (!columns['容器号']) throw Error('「容器号/SN」必须指定一列，导出才能生成有效记录。');
        if (!current) {
          current = { id: 'tm_' + Math.random().toString(36).slice(2, 10), name, sourceId: src.id, columns };
          maps.push(current);
        } else {
          current.name = name;
          current.columns = columns;
        }
        config.templateMaps = maps;
        config.activeTemplateMap = current.id;
        save();
        dialog.close();
        await analyze();
        if (token === epoch && !pendingPeriod) notice(`已保存导出列映射「${name}」，可直接按原表导出。`);
      }, null), true));
      if (current) {
        bar.append(btn('删除此方案', () => run(async () => {
          maps = maps.filter((m) => m.id !== current.id);
          config.templateMaps = maps;
          config.activeTemplateMap = '';
          save();
          current = null;
          redraw();
          await analyze();
        }, null)));
      }
      bar.append(btn('取消', () => dialog.close()));
      content.append(bar);

      const table = el('table', undefined, 't');
      const thead = el('thead');
      const headRow = el('tr');
      ['异常品模板列', '对应当前数据源列'].forEach((x) => headRow.append(el('th', x)));
      thead.append(headRow);
      const tbody = el('tbody');
      for (const header of headers) {
        const row = el('tr');
        row.append(el('td', header));
        const sel = el('select');
        for (const [id, text] of columnOptions) sel.add(new Option(text, id));
        sel.value = draftColumns[header] || '';
        if (header === '容器号') sel.setAttribute('aria-label', '容器号/SN 对应列（必填）');
        sel.onchange = () => {
          draftColumns[header] = sel.value;
          if (!sel.value) delete draftColumns[header];
        };
        const cell = el('td');
        cell.append(sel);
        if (header === '容器号') cell.append(el('span', ' 必填', 'lab-muted'));
        row.append(cell);
        tbody.append(row);
      }
      table.append(thead, tbody);
      const scroll = el('div', undefined, 'scroll');
      scroll.setAttribute('style', 'max-height:60vh');
      scroll.append(table);
      content.append(scroll);
    };
    redraw();
    root().append(dialog);
    dialog.onclose = () => dialog.remove();
    dialog.showModal();
  }
  function quickFields(current) {
    return [
      { id: 'date', label: '业务日期' },
      { id: 'quantity', label: '不良数量' },
      ...current.columns,
    ];
  }
  function quickLayout(current) {
    if (config.quickExports[current.id]) return structuredClone(config.quickExports[current.id]);
    const issue = filterGuideColumn()?.id || current.mapping.defect;
    const preferred = ['date', current.mapping.process, issue, 'quantity', current.mapping.employee,
      current.mapping.shift, current.mapping.serial].filter(Boolean);
    const fields = quickFields(current);
    const used = new Set();
    const columns = [...new Set(preferred)].flatMap((id) => {
      const match = fields.find((c) => c.id === id);
      if (!match || used.has(match.label.toLowerCase())) return [];
      used.add(match.label.toLowerCase());
      return [{ field: id, title: match.label }];
    });
    return { columns, groupBy: fields.some((c) => c.id === issue) ? issue : 'date' };
  }
  function exportQuick(layout, confirmedDay) {
    const applied = result;
    if (applied?.dateFallback && confirmedDay !== applied.dateFallback.date)
      return confirmDisplayedDay(applied, (day) => exportQuick(layout, day));
    return runExport('正在导出筛选结果 Excel…', async (token) => {
      const current = result;
      if (!current?.recordCount) throw Error('请先查询有结果的筛选范围。');
      await flush();
      if (token !== epoch) return;
      const response = await call('exportQuickReport', {
        sourceId: current.sourceId,
        query: { ...current.query, range: 'custom', ...current.range },
        revision: current.revision,
        layout,
      });
      if (token !== epoch) return;
      if (response.cancelled) return notice('已取消导出。');
      if (guideStep === 'filterReview') {
        setGuideStep('complete');
        render();
      }
      notice('已导出 ' + fmt(response.recordCount) + ' 条，文件为 ' + response.fileName + '。');
    });
  }
  function weeklyQualityDialog() {
    const current = result;
    const target = requestedRange(current)?.end;
    if (!target) return fail(Error('请先查询不良记录。'));
    const mapping = activeTemplateMap();
    const dialog = el('dialog', undefined, 'lab-dialog lab-weekly-export');
    const dateLabel = '选这一周中的任意一天';
    let week = M.businessWeek(target);
    const periodText = el('strong');
    periodText.setAttribute('role', 'status');
    const status = el('p', undefined, 'lab-muted');
    status.setAttribute('role', 'status');
    const progress = el('p', undefined, 'lab-export-progress');
    progress.setAttribute('role', 'status');
    progress.hidden = true;
    let sending = false;
    const cancel = btn('取消', () => dialog.close());
    const submit = btn('导出 Excel', () => runExport('正在导出一周不良排行…', async (token) => {
      if (!week || current !== result) throw Error('查询结果已变，请重新打开周排行。');
      sending = true;
      submit.disabled = cancel.disabled = dateField.lastChild.disabled = true;
      status.textContent = '';
      try {
        await flush();
        if (token !== epoch || !dialog.isConnected) return;
        const response = await call('exportWeeklyQualityReport', {
          sourceId: current.sourceId,
          query: current.query,
          revision: current.revision,
          weekStart: week.start,
          ...(mapping ? { templateMap: mapping.columns } : {}),
        });
        if (token !== epoch || !dialog.isConnected) return;
        if (response.cancelled) {
          status.textContent = '已取消保存，可以继续选日期。';
          notice('已取消保存周排行。');
          return;
        }
        dialog.close();
        notice('已导出周排行 ' + fmt(response.quantity) + ' 个不良，' + fmt(response.recordCount) +
          ' 条记录。文件为 ' + response.fileName + '。');
      } finally {
        sending = false;
        cancel.disabled = dateField.lastChild.disabled = false;
        if (dialog.isConnected) submit.disabled = !week;
      }
    }, { statusNode: progress, onError: (error) => {
      if (dialog.isConnected) status.textContent = error.message;
    } }), true);
    const updateWeek = (day) => {
      try {
        week = M.businessWeek(day);
        periodText.textContent = week.start + ' 至 ' + week.end + '（周一至周日）';
        status.textContent = '';
      } catch (error) {
        week = null;
        periodText.textContent = '';
        status.textContent = error.message;
      }
      submit.disabled = !week;
    };
    updateWeek(target);
    const dateField = field(dateLabel, target, updateWeek, 'date');
    dialog.setAttribute('aria-label', '导出一周不良排行');
    dialog.append(el('h3', '导出一周不良排行'), dateField, periodText,
      el('p', '按判定时间 07:00 划分业务日，沿用当前的工序、判定原因等筛选。', 'lab-muted'),
      el('p', 'Excel 包含责任人看原因、判定原因看责任人、责任工序看原因三个排行。', 'lab-muted'),
      status);
    const actions = el('div', undefined, 'lab-chart-actions');
    actions.append(progress, submit, cancel);
    dialog.append(actions);
    dialog.oncancel = (event) => { if (sending) event.preventDefault(); };
    dialog.onclose = () => dialog.remove();
    root().append(dialog);
    dialog.showModal();
  }
  function dailyReportsDialog() {
    const applied = result;
    if (!applied?.range?.end || !source()?.confirmed) return fail(Error('请先确认不良数据来源。'));
    const requested = requestedRange(applied);
    const range = requested.start === requested.end ? M.businessWeek(requested.end) : requested;
    const dialog = el('dialog', undefined, 'lab-dialog');
    const title = '批量导出每日日报';
    dialog.setAttribute('aria-label', title);
    const feedback = el('p', undefined, 'lab-export-progress');
    feedback.hidden = true;
    feedback.setAttribute('role', 'status');
    const receipt = el('div');
    const hint = el('p', '', 'lab-muted');
    hint.setAttribute('role', 'status');
    let running = false;
    const from = field('开始业务日', range.start, validate, 'date');
    const to = field('结束业务日', range.end, validate, 'date');
    const dates = el('div', undefined, 'lab-fields');
    dates.append(from, to);
    const inputs = [from.lastChild, to.lastChild];
    const cancel = btn('关闭', () => dialog.close());
    const save = btn('导出日报 ZIP', async () => {
      const requested = validate();
      if (!requested || running || result !== applied) return;
      running = true;
      for (const control of [...inputs, cancel, save]) control.disabled = true;
      try {
        await runExport('正在按天生成常用工序日报…', async (token) => {
          await flush();
          if (token !== epoch || result !== applied) return;
          const mapping = activeTemplateMap();
          const response = await call('exportDailyReports', {
            sourceId: applied.sourceId, revision: applied.revision,
            query: { ...applied.query, range: 'custom', ...requested },
            ...(mapping ? { templateMap: mapping.columns } : {}),
          });
          if (token !== epoch || !dialog.isConnected) return;
          if (response.cancelled) {
            receipt.textContent = '已取消保存。';
            return;
          }
          const reports = response.reports || [];
          const skipped = response.skipped || [];
          const noticeText = reports.length
            ? '已保存 ' + response.fileName + '，共 ' + fmt(reports.length) + ' 份日报。'
            : '所选日期没有符合规则的不良，未生成日报。';
          receipt.replaceChildren(el('p', noticeText));
          if (skipped.length) {
            const list = el('ul');
            for (const item of skipped) list.append(el('li', item.date + ' ' + item.reason));
            const details = el('details');
            details.append(el('summary', '未生成 ' + fmt(skipped.length) + ' 天'), list);
            details.open = !reports.length;
            receipt.append(details);
          }
          notice(noticeText);
        }, { statusNode: feedback, onError: (error) => { receipt.textContent = error.message; } });
      } finally {
        running = false;
        for (const control of [...inputs, cancel, save]) control.disabled = false;
        validate();
      }
    }, true);
    function validate() {
      const [start, end] = inputs.map((input) => input.value);
      const days = (Date.parse(end) - Date.parse(start)) / 86400000 + 1;
      const valid = Number.isFinite(days) && days >= 1 && days <= 31;
      hint.textContent = valid ? '所选范围共 ' + fmt(days) + ' 天。' : '请选择有序的开始和结束业务日，每次最多 31 天。';
      save.disabled = running || !valid;
      return valid ? { start, end } : null;
    }
    for (const input of inputs) input.addEventListener('input', () => {
      receipt.replaceChildren();
      validate();
    });
    const actions = el('div', undefined, 'lab-chart-actions');
    actions.append(cancel, save);
    dialog.append(el('h3', title), dates, hint,
      el('p', '沿用当前筛选和常用工序规则。按判定时间 07:00 划分业务日，有匹配记录的每一天生成一份 Excel。', 'lab-muted'),
      feedback, receipt, actions);
    dialog.oncancel = (event) => { if (running) event.preventDefault(); };
    dialog.onclose = () => dialog.remove();
    root().append(dialog);
    validate();
    dialog.showModal();
  }
  function editQuickLayout() {
    const current = source(), layout = quickLayout(current);
    const fields = quickFields(current);
    const dialog = el('dialog', undefined, 'lab-dialog lab-export-layout');
    const columns = el('div', undefined, 'lab-export-columns');
    const feedback = el('p', undefined, 'lab-muted');
    feedback.setAttribute('role', 'status');
    const renderColumns = () => {
      columns.replaceChildren();
      const ids = new Set(layout.columns.map((c) => c.field));
      for (const id of [...ids, ...fields.filter((c) => !ids.has(c.id)).map((c) => c.id)]) {
        const info = fields.find((c) => c.id === id);
        const index = layout.columns.findIndex((c) => c.field === id);
        const active = layout.columns[index];
        const row = el('div', undefined, 'lab-export-column');
        row.append(check(info.label, Boolean(active), (checked) => {
          if (checked) layout.columns.push({ field: id, title: info.label });
          else layout.columns.splice(index, 1);
          renderColumns();
        }));
        if (active) {
          const title = el('input');
          title.value = active.title;
          title.maxLength = 120;
          title.setAttribute('aria-label', '导出表头 ' + info.label);
          title.oninput = () => { active.title = title.value; };
          row.append(title);
          for (const [label, offset] of [['上移', -1], ['下移', 1]]) {
            const dest = index + offset;
            const move = btn(label, () => {
              [layout.columns[dest], layout.columns[index]] = [layout.columns[index], layout.columns[dest]];
              renderColumns();
            });
            move.disabled = dest < 0 || dest >= layout.columns.length;
            move.setAttribute('aria-label', label + ' ' + info.label);
            row.append(move);
          }
        }
        columns.append(row);
      }
    };
    const saveLayout = (exportNow) => {
      try {
        const valid = M.exportLayout(layout, current);
        config.quickExports[current.id] = valid;
        save();
        dialog.close();
        if (exportNow) return exportQuick(valid);
        notice('已为此来源保存导出表头。');
      } catch (e) {
        feedback.textContent = e.message;
      }
    };
    const actions = el('div', undefined, 'lab-toolbar');
    actions.append(btn('取消', () => dialog.close()), btn('保存表头', () => saveLayout(false)),
      btn('保存并导出', () => saveLayout(true), true));
    dialog.append(el('h3', '导出表头'), select('汇总分组', fields.map((c) => [c.id, c.label]), layout.groupBy,
      (id) => { layout.groupBy = id; }), columns, feedback, actions);
    dialog.onclose = () => dialog.remove();
    renderColumns();
    root().append(dialog);
    dialog.showModal();
  }
  function openEmployeeAnalysis() {
    const report = result;
    if (!report?.range || !report.recordCount) return;
    const scope = {
      sourceId: report.sourceId, period: report.period || period(), revision: report.revision,
      query: M.query({ ...report.query, range: 'custom', ...report.range }),
      ...(activeTemplateMap() ? { templateMap: activeTemplateMap().columns } : {}),
    };
    const filterText = scope.query.filters.map((filter) => {
      const label = window.BIFieldLabels.field(report, filter.field,
        M.labels[filter.field] || source().columns.find((column) => column.id === filter.field)?.label || filter.field);
      const examples = filter.values.slice(0, 4).map((value) => value || '空白').join('、');
      const overflow = filter.values.length > 4 ? ' 等 ' + filter.values.length + ' 项' : '';
      return [label, operatorLabels[filter.op], examples + overflow].filter(Boolean).join(' ');
    }).join('；');
    const guide = guideStep === 'staffAnalysis' ? {
      opened: () => advanceGuide('staffAnalysis', 'staffOwner'),
      point: (node, step) => {
        if (guideStep !== step || !node) return;
        pointGuide(node);
        node.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      },
      ownerSelected: () => advanceGuide('staffOwner', 'staffPoint'),
      detailOpened: () => advanceGuide('staffPoint', 'staffDone'),
      exit: () => { setGuideStep(null); document.querySelector?.('.lab-live-guide')?.remove(); },
      restore: () => {
        if (['staffOwner', 'staffPoint', 'staffDone'].includes(guideStep)) {
          setGuideStep(guideStep === 'staffDone' ? null : 'staffAnalysis');
          render();
        }
      },
    } : undefined;
    return window.openEmployeeAnalysis({
      host: root(), request: (action, input) => call(action, { ...scope, ...input }),
      report: { ...report, period: scope.period }, filterText, el, btn, guide,
    });
  }
  function renderAnalysis(body) {
    body.className = 'lab-analysis-page';
    if (!source()) {
      body.append(
        el('h3', '先导入 BI 数据'),
        el('p', '添加下载文件夹并确认字段后，就能按日、周、月查看结果。', 'lab-empty'),
        btn('添加数据源', () => switchTab('sources'), true),
      );
      return;
    }
    const top = el('div', undefined, 'lab-analysis-top');
    const periodWrap = el('div', undefined, 'period-switch-wrap');
    const selectPeriod = (id) => switchTab(id, M.calendarRange(id));
    const periodTabs = window.PeriodSwitch?.create({
      label: '汇总周期', selected: period(), onSelect: selectPeriod, motionKey: 'bi',
    });
    if (periodTabs) periodWrap.append(periodTabs);
    else {
      const fallback = el('nav', undefined, 'lab-tabs lab-periods');
      fallback.setAttribute('aria-label', '汇总周期');
      for (const [id, label] of Object.entries(periods)) {
        const b = btn(label, () => selectPeriod(id));
        b.setAttribute('data-period', id);
        b.setAttribute('aria-current', String(period() === id));
        fallback.append(b);
      }
      periodWrap.append(fallback);
    }
    const previousRange = M.calendarRange(period(), true);
    const isPrevious = view().range === previousRange;
    const [priorLabel, currentLabel] = {
      day: ['上一日', '本日'], week: ['上一周', '本周'], month: ['上一月', '本月'],
    }[period()];
    const missingRange = result?.range && result.coverage?.days === 0 &&
      (result.range.start === result.range.end || M.calendarRangeEnd(result.query?.range));
    const practiceLatest = missingRange && result.query.range === previousRange && guideStep === 'historyYesterday';
    const previousButtonRange = practiceLatest ? 'latest' : isPrevious ? M.calendarRange(period()) : previousRange;
    const dayButton = btn(practiceLatest ? '用最新数据练习' : isPrevious ? '返回' + currentLabel : priorLabel,
      () => switchTab(period(), previousButtonRange, true));
    dayButton.id = 'labFindYesterday';
    dayButton.className += ' period-previous';
    dayButton.setAttribute('aria-pressed', String(isPrevious && !practiceLatest));
    periodWrap.append(markGuide(dayButton, 'historyYesterday'));
    const span = result?.range;
    const fallback = result?.dateFallback;
    const context = el('span', span ? (span.start === span.end ? span.start : span.start + ' 至 ' + span.end) +
      (fallback ? '（已回查）' : '') :
      readingAnalysis ? '正在查询…' : '', 'period-switch-context');
    context.id = 'labPeriodContext';
    periodWrap.append(context);
    if (fallback) {
      const target = btn('查看目标日', () => readExactDay(fallback.requestedDate));
      target.title = '按选择的业务日查询 ' + fallback.requestedDate;
      periodWrap.append(target);
    }
    if (result?.range && period() !== 'day') {
      const latest = result.latestMatchingDay;
      const covered = result.latestCoveredDay;
      if (latest) {
        const report = result;
        const day = btn('最近有记录 ' + latest, () => openRows(report, latest, [], { start: latest, end: latest }));
        day.title = '查看该业务日符合当前筛选的逐条记录';
        periodWrap.append(day);
      } else if (covered) {
        periodWrap.append(el('span', '最近已导入 ' + covered, 'period-switch-context'));
      }
    }
    const usual = btn('常用工序规则', () => run(async () => {
      const id = config.activeSource;
      const next = usualSources.includes(id) ? usualSources.filter((sourceId) => sourceId !== id) :
        [...usualSources.filter((sourceId) => config.sources.some((item) => item.id === sourceId)), id];
      if (!client.change(REPORT_SCOPE, { sources: next })) throw Error('常用工序规则尚未就绪。');
      usualSources = next;
      page = 1;
      await analyze();
    }));
    usual.classList.add('period-rule-toggle');
    usual.setAttribute('aria-pressed', String(usualSources.includes(config.activeSource)));
    usual.title = '将每日导表的责任工序和判定原因配对应用到日、周、月分析';
    periodWrap.append(usual);
    const sourceBar = el('div', undefined, 'lab-source-context');
    sourceBar.id = 'labAnalysisSource';
    sourceBar.append(markGuide(select(
      '分析来源',
      config.sources.filter((s) => s.kind === 'defects').map((s) => [s.id, s.name]),
      config.activeSource,
      (id) => run(async () => {
        drillQuery = null;
        config.activeSource = id;
        if (guideStep === 'analysisSource' && id === draft?.id) setGuideStep('dates');
        else if (guideStep && ['filter', 'template', 'staff'].includes(guideMode)) setGuideStep('dates');
        save();
        await analyze();
      }),
    ), 'analysisSource'));
    top.append(periodWrap, sourceBar);
    const content = el('div');
    content.id = 'labAnalysisContent';
    body.append(top, content);
    body = content;
    const advanced = disclosure('详细配置', 'lab-advanced');
    const toolbar = el('div', undefined, 'lab-filterbar');
    toolbar.append(
      select(
        '产量数据源',
        [
          ['', '不计算不良率'],
          ...config.sources.filter((s) => s.kind === 'production').map((s) => [s.id, s.name]),
        ],
        config.productionSource,
        (id) =>
          run(async () => {
            config.productionSource = id;
            save();
            await analyze();
          }),
      ),
    );
    const sourceTools = el('div', undefined, 'lab-config-actions');
    sourceTools.append(
      btn(
        '刷新数据',
        () =>
          run(async (token) => {
            const imports = [];
            for (const id of [config.activeSource, config.productionSource].filter(Boolean)) {
              const r = await call('import', { sourceId: id });
              if (token !== epoch) return;
              imports.push(r);
              if (r.files?.some((f) => f.error))
                return showImportErrors(id, r.files, '部分文件未导入。' + importRepeatNote(imports) + '请核对下方逐文件结果。');
            }
            snapshot = null;
            await analyze();
            const repeats = importRepeatNote(imports);
            if (token === epoch && repeats) notice([message, repeats].filter(Boolean).join(' '));
          }),
        true,
      ),
    );
    const q = view(),
      filters = disclosure('筛选条件', 'lab-analysis-filters'),
      filterBody = el('div', undefined, 'lab-analysis-filter-body'),
      range = el('div', undefined, 'lab-filterbar lab-analysis-date-filters');
    const changeRange = (patch) => {
      updateView(patch);
      result = null;
      notice('日期条件已修改，点击查询更新结果。');
      render();
    };
    const rangeOptions = [
      ['latest', '最新一天'],
      ['calendarDay', '每日（优先昨天，缺数回查）'],
      ['calendarWeek', '本周（截至电脑日期前一天）'],
      ['calendarMonth', '本月（截至电脑日期前一天）'],
      ['yesterday', '上一日'],
      ['previousWeek', '上一周'],
      ['previousMonth', '上一月'],
      ['recent7', '近7天'],
      ['recent14', '近14天'],
      ['recent30', '近30天'],
      ['recent8w', '近8周'],
      ['recent6m', '近6月'],
      ['week', '最新数据所在周'],
      ['month', '最新数据所在月'],
      ['all', '全部'],
      ['custom', '自定义'],
    ];
    const queryButton = btn('查询', () => run(() => analyze({ guideQuery: true })), true);
    range.append(
      select(
        '时间范围',
        rangeOptions,
        q.range,
        (value) => changeRange({ range: value }),
      ),
      ...(q.range === 'custom'
        ? [
            field('开始日期', q.start, (value) => changeRange({ start: value }), 'date'),
            field('结束日期', q.end, (value) => changeRange({ end: value }), 'date'),
          ]
        : []),
      queryButton,
    );
    filterBody.append(range);
    markGuideDisclosure(filters, 'dates', queryButton);
    const quick = el('div', undefined, 'lab-quick-filters');
    quick.setAttribute('aria-label', '常用列筛选');
    const reset = btn('重置本面板', () =>
      run(async () => {
        updateView(M.viewDefaults(period()));
        await analyze();
      }),
    );
    const current = source();
    const ref = drillQuery ? null : panels.reference();
    let sharedRules = [];
    let sharedBindingFailed = false;
    if (ref?.from) {
      try {
        sharedRules = inheritedFilters();
      } catch {
        sharedBindingFailed = true;
      }
    }
    const guideColumns = guideFilterColumns(current);
    if (guideMode === 'history' && result?.breakdown) {
      guideColumns.process = result.breakdown.processField;
      guideColumns.reason = result.breakdown.reasonField;
    }
    const pinned = quickFilterFields(current, q);
    const guidedColumn = ['process', 'reason'].includes(guideStep) ? guideColumns[guideStep] : undefined;
    let guidedControl = null;
    const visible = new Set([...pinned, guidedColumn]);
    const represented = new Set();
    const fields = M.analysisColumns(current);
    const byId = new Map(fields.map((column) => [column.id, column]));
    for (const id of visible) {
      const column = byId.get(id);
      if (!column) continue;
      const matching = q.filters.map((rule, index) => ({ rule, index }))
        .filter(({ rule }) => filterColumn(rule.field, current) === id);
      const active = matching[0];
      const inherited = sharedRules.some((rule) => filterColumn(rule.field, current) === id);
      const label = column.label;
      let suffix = inherited ? '引用' + periods[ref.from] + ' ▾' : '全部 ▾';
      if (active) {
        represented.add(active.index);
        const { rule } = active;
        const summary = operatorLabels[rule.op];
        const selected = rule.values.length;
        const examples = rule.values.slice(0, 2).map((value) => value || '空白').join('、');
        suffix = rule.op === 'in' ? `已选 ${selected} 项 ▾` :
          [summary, examples + (selected > 2 ? ` 等 ${selected} 项` : '')].filter(Boolean).join(' · ');
      }
      const field = active?.rule.field || (id === current.mapping.process ? 'process' : id);
      const control = btn(`${label} · ${suffix}`, () => run(() => openFilter({
        field,
        label,
        pinField: id,
        ...(matching.length > 1 ? { editIndex: active.index } : {}),
        guided: id === guidedColumn ? guideStep : null,
      })));
      control.setAttribute('aria-label', '筛选 ' + label);
      control.setAttribute('data-filter-field', id);
      control.setAttribute('aria-haspopup', 'dialog');
      if (active || inherited) {
        control.className += ' lab-pinned-filter-active';
        control.title = active
          ? [label, operatorLabels[active.rule.op], active.rule.values.slice(0, 5).map((value) => value || '空白').join('、')]
            .filter(Boolean).join(' · ')
          : '当前跟随' + periods[ref.from] + '，可再设置本周期条件。';
      }
      if (id === guidedColumn) guidedControl = control;
      quick.append(control);
    }
    const pickFields = btn('添加表头', () => editQuickFilterFields(pickFields));
    pickFields.setAttribute('data-filter-pin-settings', '');
    pickFields.setAttribute('aria-haspopup', 'dialog');
    pickFields.disabled = !byId.size;
    quick.append(pickFields);
    const addFilter = btn('组合筛选', () => ['process', 'reason'].includes(guideStep) && guideTarget === addFilter
      ? run(() => openFilter({ guided: guideStep }))
      : openCombinedFilters());
    if (['process', 'reason'].includes(guideStep))
      markGuideDisclosure(filters, guideStep, guidedControl || addFilter);
    const filterActions = el('div', undefined, 'lab-config-actions lab-analysis-filter-actions');
    filterActions.append(addFilter, reset);
    filterBody.append(el('p', '同一表头勾选多个值时匹配任一值。不同条件同时满足，应用到图表与日报。', 'lab-muted'));
    if (source().sheet?.trim().toLowerCase() === 'container') {
      filterActions.append(check('忽略未判定且原因空白', q.ignorePendingDecisions !== false,
        (enabled) => run(async () => {
          updateView({ ignorePendingDecisions: enabled });
          await analyze();
        })));
    }
    if (drillQuery) {
      const override = el('div', undefined, 'lab-filter-reference');
      override.append(el('span', '首页明细筛选', 'lab-muted'),
        btn('返回周期筛选', () => run(async () => {
          drillQuery = null;
          page = 1;
          await analyze();
        })));
      filterBody.append(override);
    } else if (ref) {
      const references = el('div', undefined, 'lab-filter-reference');
      const picker = select('引用筛选', [['', '不引用'], ...ref.options.map((id) => [id, periods[id]])],
        ref.from, (id) => run(async () => {
          try {
            panels.setReference(id);
          } catch (e) {
            render();
            throw e;
          }
          page = 1;
          await analyze();
          document.getElementById('labFilterReference')?.focus();
        }));
      picker.lastChild.id = 'labFilterReference';
      picker.lastChild.disabled = !ref.options.length;
      references.append(picker);
      if (ref.usedBy.length) {
        references.append(el('span', ref.usedBy.map((id) => periods[id]).join('、') +
          '正在引用本页筛选', 'lab-muted'));
      } else if (ref.from) {
        const label = periods[ref.from];
        const details = disclosure('已引用' + label + '筛选 · ' + ref.count + ' 条', 'lab-options lab-linked-filters');
        const list = el('ul');
        for (const rule of sharedRules) {
          const name = byId.get(filterColumn(rule.field, current))?.label ||
            window.BIFieldLabels.field(result, rule.field, M.labels[rule.field] || rule.field);
          const values = rule.values.map((value) => value || '空白');
          list.append(el('li', [name, operatorLabels[rule.op], values.slice(0, 5).join('、') +
            (values.length > 5 ? ' 等 ' + values.length + ' 项' : '')].filter(Boolean).join(' · ')));
        }
        if (sharedBindingFailed) {
          list.append(el('li', '请到' + label + '检查已引用条件的表头。'));
        }
        if (!list.children.length) list.append(el('li', '源周期还没有筛选条件。'));
        details.append(list, btn('编辑' + label + '筛选', () => switchTab(ref.from)));
        references.append(details);
      }
      filterBody.append(references);
    }
    filterBody.append(quick);
    const chips = el('div', undefined, 'lab-filter-chips');
    q.filters.forEach((f, index) => {
      if (represented.has(index)) return;
      const label = window.BIFieldLabels.field(
        result,
        f.field,
        M.labels[f.field] || source().columns.find((c) => c.id === f.field)?.label || f.field,
      );
      const chip = el('span', undefined, 'lab-filter-chip');
      const values = f.values.map((value) => value || '空白');
      const edit = btn([label, operatorLabels[f.op], values.slice(0, 4).join('、') +
        (values.length > 4 ? ' 等 ' + values.length + ' 项' : '')].filter(Boolean).join(' · '),
        () => run(() => openFilter({ field: f.field, editIndex: index })));
      const remove = btn('×', () => run(async () => {
        updateView({ filters: view().filters.filter((_, i) => i !== index) });
        await analyze();
      }));
      remove.setAttribute('aria-label', '移除筛选 ' + label + ' ' + operatorLabels[f.op]);
      chip.append(edit, remove);
      chips.append(chip);
    });
    if (chips.children.length) filterBody.append(chips);
    filterBody.append(filterActions);
    const allRules = [...q.filters, ...sharedRules];
    const dateRange = result?.range || (q.range === 'custom' ? q : null);
    const dateText = dateRange?.start && dateRange.end
      ? dateRange.start === dateRange.end ? dateRange.start : dateRange.start + ' 至 ' + dateRange.end
      : rangeOptions.find(([id]) => id === q.range)?.[1];
    const ruleCaptions = allRules.map((rule) => {
      const label = byId.get(filterColumn(rule.field, current))?.label ||
        window.BIFieldLabels.field(result, rule.field, M.labels[rule.field] || rule.field);
      const values = rule.values.slice(0, 2).map((value) => value || '空白').join('、');
      return [label, operatorLabels[rule.op], values + (rule.values.length > 2 ? ' 等 ' + rule.values.length + ' 项' : '')]
        .filter(Boolean).join(' ');
    });
    const refCaption = drillQuery ? '首页明细' : ref?.from
      ? (sharedBindingFailed ? '引用' + periods[ref.from] + '的条件需核对' : '引用' + periods[ref.from])
      : '';
    const summaryParts = [dateText, refCaption, ...ruleCaptions].filter(Boolean);
    const selectedSummary = el('span', summaryParts.join(' · '), 'lab-selected-filters');
    selectedSummary.id = 'labSelectedFilters';
    selectedSummary.title = selectedSummary.textContent;
    const filtersSummary = filters.children[0];
    filtersSummary.setAttribute('aria-label', '筛选条件');
    filtersSummary.setAttribute('aria-describedby', selectedSummary.id);
    filtersSummary.append(selectedSummary);
    filters.append(filterBody);
    body.append(filters);
    const scheme = el('div');
    panels.toolbar(scheme);
    advanced.append(
      configurationGroup('数据与统计口径', '选择产量来源或重新读取文件。', toolbar, sourceTools),
      configurationGroup('分析方案与板块', '切换、分享方案，或添加独立的分析板块。', scheme,
        btn('添加分析内容', panels.quickAdd)),
    );
    if (current.columns.length) {
      const station = M.stationColumn(current);
      const stationTools = el('div', undefined, 'lab-filterbar');
      const stationSelect = select('工位编码列', [
        ['', '自动识别'], ...current.columns.map((column) => [column.id, column.label]),
      ], current.stationColumn || '', (id) => run(async () => {
        const next = M.source({ ...current, stationColumn: id });
        config.sources = config.sources.map((item) => item.id === current.id ? next : item);
        if (draft?.id === current.id) {
          if (next.stationColumn && draft.columns.some((column) => column.id === next.stationColumn))
            draft.stationColumn = next.stationColumn;
          else delete draft.stationColumn;
        }
        save();
        await analyze();
      }));
      stationTools.append(stationSelect);
      const stationNote = station
        ? `当前读取「${station.label}」。例如 HW3-MPO-5F-01 可拆出洪湾、3栋、MPO、5F、01。`
        : '可选择含工位编码的原表列，再到「添加表头」固定工位字段。';
      advanced.append(configurationGroup('工位识别', stationNote, stationTools));
    }
    advanced.children[0].append(el('small', '数据口径、分析方案、图表设置', 'lab-muted'));
    const reportActions = el('div', undefined, 'lab-result-actions');
    const exports = disclosure('报表与导出', 'lab-export-actions');
    const exportGroups = el('div', undefined, 'lab-export-groups');
    const excelActions = el('div', undefined, 'lab-config-actions');
    const chartActions = el('div', undefined, 'lab-config-actions');
    exportGroups.append(
      configurationGroup('Excel 表格', '设置明细列，或沿用原表的格式与表头对应关系。', excelActions),
      configurationGroup('横向 A4 图表', '加入图表后，到横向 A4 报告预览和打印。', chartActions),
    );
    exports.append(exportGroups);
    if (result?.recordCount > 0) {
      const quickExport = btn('快捷导出 Excel', () => exportQuick(quickLayout(source())), true);
      if (!result.canExportOriginalReport && guideMode === 'filter') markGuide(quickExport, 'filterReview');
      reportActions.append(quickExport, markGuide(btn('责任人分析', openEmployeeAnalysis), 'staffAnalysis'),
        markGuide(btn('每日导表配置', dailyReportDialog), 'templateSettings'), exports);
      excelActions.append(btn('编辑导出表头', editQuickLayout), btn('导出一周不良排行', weeklyQualityDialog));
    }
    const settings = el('div', undefined, 'lab-filterbar');
    settings.append(
      select(
        '分析维度',
        [
          ...M.dimensions.map((k) => [k, window.BIFieldLabels.field(result, k, M.labels[k])]),
          ...fields.map((c) => [c.id, c.label]),
        ],
        q.dimension,
        (value) =>
          run(async () => {
            updateView({ dimension: value });
            await analyze();
          }),
      ),
      select(
        '图表',
        types.filter(([id]) => q.metric !== 'rate' || id !== 'pie'),
        q.chartType,
        (value) => {
          updateView({ chartType: value });
          render();
        },
      ),
      select(
        '指标',
        [
          ['quantity', result?.metricLabel || '不良数量'],
          ['rate', '不良率'],
        ],
        q.metric,
        (value) => {
          updateView({
            metric: value,
            chartType: value === 'rate' && view().chartType === 'pie' ? 'bar' : view().chartType,
          });
          render();
        },
      ),
      select(
        '分类显示',
        [
          ['5', 'Top 5＋其他'],
          ['10', 'Top 10＋其他'],
          ['20', 'Top 20＋其他'],
          ['50', 'Top 50＋其他'],
          ['0', '全部分类'],
        ],
        String(q.topN),
        (value) =>
          run(async () => {
            updateView({ topN: Number(value) });
            await analyze();
          }),
      ),
    );
    advanced.append(configurationGroup('图表设置', '用于当前分析页。报告中的每张图表可以单独调整。', settings));
    if (!result) {
      body.append(el('p', busy ? '正在读取分析结果…' : '展开「筛选条件」，选择范围后点击查询。', 'lab-empty'), advanced);
      return;
    }
    if (result.empty) {
      body.append(el('p', result.message, 'lab-empty'));
      panels.mount(body, result);
      body.append(advanced);
      if (current.confirmed) {
        const actions = el('div', undefined, 'lab-result-actions');
        actions.append(btn('每日导表配置', dailyReportDialog), btn('批量导出每日日报', dailyReportsDialog),
          btn('导出综合日报 Excel', () => openDailyA4(result, true)),
          btn('自选工序 A4 日报', () => openDailyA4(result)));
        if (M.dailyReport(config, current.id).fiveProcessPreset)
          actions.append(btn(usualExportLabel(), () => exportOriginal()));
        body.append(actions);
      }
      return;
    }
    const cards = el('div', undefined, 'lab-metrics lab-analysis-metrics');
    const comparison = result.comparison;
    const comparisonDate = comparison.start && comparison.end
      ? comparison.start === comparison.end ? comparison.start : `${comparison.start} 至 ${comparison.end}`
      : '上期';
    const calendarDay = Boolean(result.dateFallback) || ['calendarDay', 'yesterday'].includes(result.query?.range);
    const reference = calendarDay && Number.isFinite(comparison.quantity)
      ? ` · 对比日 ${comparisonDate} ${fmt(comparison.quantity)}`
      : '';
    for (const [name, value, help, metric] of [
      ['记录条数', fmt(result.recordCount),
        result.ignoredPending ? '已忽略未判定 ' + fmt(result.ignoredPending) + ' 条' : '同一条记录可包含多个不良数量'],
      [
        result.metricLabel,
        missingRange ? '—' : fmt(result.quantity),
        missingRange ? '所选日期缺少已导入的数据' + reference : comparison.change === null
          ? (comparison.reason || '当前或对比区间覆盖不足') + reference
          : `较${comparisonDate} ${comparison.change >= 0 ? '+' : ''}${fmt(comparison.change)}`,
        'quantity',
      ],
      ['匹配产量', fmt(result.production), '日期＋工序＋班次'],
      ['不良率', pct(result.rate.value), result.rate.reason || '不良件数合计 ÷ 对应产量合计', 'rate'],
    ]) {
      const c = el('section', undefined, 'lab-metric');
      if (metric) c.setAttribute('data-metric', metric);
      c.append(el('span', name), el('strong', value), el('small', help));
      cards.append(c);
    }
    if (panels.showSummary()) body.append(cards);
    history.render(body, {
      scopeKey: JSON.stringify([result.sourceId, result.revision, result.range, result.query,
        activeTemplateMap()?.columns]),
      report: result,
    });
    panels.mount(body, result);
    body.append(advanced);
    const ratePeaks = peakRatePeriods(result.trend);
    const processPeaks = result.breakdown?.processField
      ? highest(result.breakdown.groups, (group) => group.key ? group.quantity : null) : [];
    const addChartButton = btn('加入当前图表到报告', () => addChart());
    chartActions.append(addChartButton, btn('按不良项拆分加入报告', () => chooseDefects()));
    if (!result.recordCount) {
      if (result.range?.start) reportActions.append(btn('每日导表配置', dailyReportDialog));
      reportActions.append(exports);
    }
    if (result.range?.start && (result.breakdown?.processField || current.confirmed && !result.recordCount)) {
      reportActions.append(btn('导出综合日报 Excel', () => openDailyA4(result, true), true));
      excelActions.append(btn('自选工序 A4 日报', () => openDailyA4(result)));
    }
    if (current.confirmed && result.range?.end)
      reportActions.append(btn('批量导出每日日报', dailyReportsDialog));
    let originalExport;
    const dailySettings = M.dailyReport(config, source().id);
    if ((result.canExportOriginalReport || M.usesBuiltInDaily(dailySettings)) &&
        (result.recordCount > 0 ||
        (result.range?.start && (dailySettings.reportBuilder || dailySettings.fiveProcessPreset)))) {
      originalExport = btn(dailySettings.fiveProcessPreset ? usualExportLabel() : '按原表导出 Excel',
        () => exportOriginal(undefined, guideMode === 'template'));
      (dailySettings.fiveProcessPreset && result.recordCount > 0 ? reportActions : excelActions).append(originalExport);
    }
    const currentMap = activeTemplateMap();
    const templateMapping = btn(currentMap ? `更改导出列映射（${currentMap.name}）` : '配置导出列映射',
      () => templateMapDialog());
    excelActions.append(templateMapping);
    markGuideDisclosure(exports, 'export', addChartButton);
    if (guideMode === 'template' || originalExport)
      markGuideDisclosure(exports, 'filterReview', originalExport || templateMapping);

    body.append(reportActions);
    renderAnalysisHighlights(body, result, ratePeaks, processPeaks);
    renderBreakdown(body, result, processPeaks);
    if (result.warnings.length) {
      const warning = disclosure('统计口径与数据覆盖', 'lab-warning');
      warning.children[0].textContent = `统计口径与数据覆盖（${result.warnings.length} 条）`;
      result.warnings.forEach((x) => warning.append(el('p', x)));
      body.append(warning);
    }
    const summary = el('details', undefined, 'lab-panel'),
      summaryScroll = el('div', undefined, 'lab-table-scroll'),
      summaryTable = el('table'),
      summaryHead = el('thead'),
      summaryHeader = el('tr');
    summary.append(el('summary', `查看${periods[period()]}汇总数据：数量、产量、不良率与覆盖天数`));
    ['周期', result.metricLabel, '匹配产量', '不良率', '已导入天数/区间天数', '说明'].forEach((x) =>
      summaryHeader.append(el('th', x)),
    );
    summaryHead.append(summaryHeader);
    summaryTable.append(summaryHead);
    const summaryRows = el('tbody');
    result.trend.forEach((p) => {
      const tr = el('tr');
      [
        p.label,
        fmt(p.quantity),
        fmt(p.production),
        pct(p.rate),
        p.coverage === undefined ? '—' : `${p.coverage}/${p.days}`,
        p.rateReason || (p.partial ? '部分日期尚未导入' : ''),
      ].forEach((x, index) => {
        const cell = el('td', x);
        if (index === 1 && p.start && p.quantity != null) {
          cell.replaceChildren(btn(x, () => openRows(result, p.label, [], p)));
        }
        if (index === 3 && ratePeaks.includes(p)) {
          cell.className = 'lab-peak-cell rate';
          cell.append(highlightLabel(ratePeaks.length > 1 ? '并列最高' : '范围内最高', 'rate'));
        }
        tr.append(cell);
      });
      summaryRows.append(tr);
    });
    summaryTable.append(summaryRows);
    summaryScroll.append(summaryTable);
    summary.append(summaryScroll);
    body.append(summary);
    const detail = disclosure('当前筛选明细', 'lab-panel lab-detail'),
      tools = el('div', undefined, 'lab-toolbar');
    tools.append(
      select(
        '每页',
        [
          ['25', '25行'],
          ['50', '50行'],
          ['100', '100行'],
        ],
        String(q.pageSize),
        (v) =>
          run(async () => {
            updateView({ pageSize: Number(v) });
            await analyze();
          }),
      ),
    );
    detail.append(tools);
    const scroll = el('div', undefined, 'lab-table-scroll'),
      table = el('table'),
      thead = el('thead'),
      row = el('tr');
    for (const c of result.columns) {
      const th = el('th');
      th.scope = 'col';
      if (q.sort.field === c.id) th.setAttribute('aria-sort', q.sort.direction === 'asc' ? 'ascending' : 'descending');
      th.append(
        btn(
          c.label + (q.sort.field === c.id ? (q.sort.direction === 'asc' ? ' ↑' : ' ↓') : ''),
          () =>
            run(async () => {
              updateView({
                sort: {
                  field: c.id,
                  direction: q.sort.field === c.id && q.sort.direction === 'asc' ? 'desc' : 'asc',
                },
              });
              await analyze();
            }),
        ),
      );
      const filterColumnButton = btn('筛选', () => run(() => openFilter({ field: c.id, pinField: c.id })));
      filterColumnButton.setAttribute('aria-label', `筛选列 ${c.label}`);
      th.append(filterColumnButton);
      row.append(th);
    }
    row.append(el('th', '来源文件/行'), el('th', '详情'));
    thead.append(row);
    table.append(thead);
    const tb = el('tbody');
    result.details.forEach((r) => {
      const tr = el('tr');
      result.columns.forEach((c) => tr.append(el('td', r.values[c.id])));
      tr.append(el('td', `${r.file} / ${r.row}`));
      const action = el('td');
      action.append(btn('查看', () => openRows(result, '来源记录', [], result.range, r)));
      tr.append(action);
      tb.append(tr);
    });
    table.append(tb);
    scroll.append(table);
    detail.append(scroll);
    const pager = el('div', undefined, 'lab-toolbar lab-record-pager');
    const previousPage = btn('上一页', () => run(async () => {
      page = Math.max(1, page - 1);
      await analyze();
    }));
    previousPage.disabled = page <= 1;
    const nextPage = btn('下一页', () => run(async () => {
      page = Math.min(result.pages, page + 1);
      await analyze();
    }));
    nextPage.disabled = page >= result.pages;
    pager.append(
      previousPage,
      el('span', `第${page}/${result.pages}页 · ${fmt(result.recordCount)}条`),
      nextPage,
    );
    detail.append(pager);
    body.append(detail);
  }
  async function openDailySource(kind, id, owner = '') {
    await flush();
    advancedProduction = false;
    const saved = config.sources.find((item) => item.id === id && item.kind === kind);
    draft = saved ? structuredClone(saved) : makeSourceDraft(kind);
    dailyProductionOwner = kind === 'production' && owner ? { sourceId: owner, draftId: draft.id } : null;
    draftCalendar = structuredClone(calendar.sources[draft.id] || C.ruleDefaults());
    inspection = null;
    files = [];
    rememberDraft();
    config.tab = 'sources';
    page = 1;
    save();
    result = snapshot = plan = null;
    notice('核对表头与数值后确认保存；日常导表配置会记住对应来源。');
    render();
  }
  function dailyReportDialog(focusProduction = false) {
    const src = source();
    if (!src) throw Error('请先选择不良数据源。');
    const applied = result;
    const productionDraft = window.createDailyProductionDraft(M.dailyReport(config, src.id).manualProduction || [], applied?.range);
    const reasonGroupState = { open: false, draft: null };
    const sheetReasonState = { open: false, dirty: false };
    const rateKeywordState = { open: false, draft: null };
    const reportBuilderState = { open: false, draft: null, dirty: false, selectedId: '' };
    const usualProcessState = { draft: null };
    const capacityState = { draft: null };
    const templateMap = activeTemplateMap();
    const automaticReason = templateMap ? templateMap.columns['判定原因'] :
      src.columns.find((column) => column.label.trim() === '判定原因')?.id;
    const dialog = el('dialog', undefined, 'lab-dialog lab-daily-dialog');
    const heading = el('div', undefined, 'lab-daily-heading');
    const templateWalkthrough = guideStep === 'templateSettings';
    advanceGuide('templateSettings', 'templateFile');
    const requireSavedProduction = () => {
      if (productionDraft.dirty())
        throw Error('请先保存手填产量，或撤销未保存更改。');
    };
    const requireSavedSettings = (allowUsualDraft = false) => {
      requireSavedProduction();
      if (reasonGroupState.draft) throw Error('请先保存分组或取消编辑。');
      if (sheetReasonState.dirty) throw Error('请先保存分表选择，或取消编辑。');
      if (rateKeywordState.draft) throw Error('请先保存日报标题与关键词，或取消关键词编辑。');
      if (reportBuilderState.dirty) throw Error('请先保存报表方案或取消编辑。');
      if (usualProcessState.draft && !allowUsualDraft) throw Error('请先保存常用工序规则或取消编辑。');
      if (capacityState.draft?.dirty) throw Error('请先保存产量工序匹配或取消编辑。');
    };
    const done = btn('完成配置', () => {
      requireSavedSettings();
      dialog.close();
    });
    heading.append(el('h3', '每日导表配置'), done);
    if (templateWalkthrough) {
      const exit = btn('退出当前引导', () => {
        setGuideStep(null);
        guideHintNode?.closest?.('.lab-live-guide')?.remove();
        exit.remove();
      });
      heading.append(exit);
    }
    const dateSpan = applied?.range ? ` · ${applied.range.start} 至 ${applied.range.end}` : '';
    const statusLine = el('p', src.name + dateSpan, 'lab-muted');
    const dailyMessage = el('p', '', 'lab-muted');
    dailyMessage.id = 'labDailyMessage';
    dailyMessage.setAttribute('role', 'status');
    const content = el('div');
    dialog.append(heading, statusLine, dailyMessage, content);
    const leave = async (action) => {
      requireSavedSettings();
      const token = epoch;
      dialog.close();
      await closed;
      if (token !== epoch || !active || source()?.id !== src.id) return;
      return action();
    };
    function changeSetting(key, value) {
      const next = { ...M.dailyReport(config, src.id), [key]: value };
      const trial = { ...config, dailyReports: { ...config.dailyReports, [src.id]: next } };
      M.validate(trial);
      config.dailyReports = trial.dailyReports;
      save();
    }
    function appliedReportRequest({ judgment = false } = {}) {
      if (!applied?.range?.start || (!judgment && !applied.recordCount))
        throw Error('请先应用日期和筛选，再核对日报。');
      return {
        sourceId: src.id, query: { ...applied.query, range: 'custom', ...applied.range }, revision: applied.revision,
        ...(activeTemplateMap() ? { templateMap: activeTemplateMap().columns } : {}),
      };
    }
    async function dailyRateRequest() {
      if (!applied?.query) throw Error('请先选择已导入的不良数据源。');
      if (period() !== 'day' || (applied.query.range === 'custom' && applied.range?.start !== applied.range?.end))
        return { ...appliedReportRequest({ judgment: true }), period: period() };
      const request = { sourceId: src.id, query: applied.query, revision: applied.revision,
        ...(activeTemplateMap() ? { templateMap: activeTemplateMap().columns } : {}) };
      const anchor = dailyReportAnchor(applied);
      const match = await call('resolveDailyReportDate', { ...request, reportScope: 'daily', anchor });
      if (match.date !== anchor)
        throw Error(anchor + ' 没有符合筛选及日报规则的记录。请到分析页选择要核对的日期。');
      return { ...request, query: { ...request.query, range: 'custom', start: anchor, end: anchor },
        weekToDate: true };
    }
    const renderSettings = () => {
      const settings = M.dailyReport(config, src.id);
      const capacity = reportProduction[src.id];
      if (capacity?.productionId === settings.productionId) {
        settings.totalProductionProcesses = capacity.totalProductionProcesses;
        settings.productionProcessMappings = capacity.productionProcessMappings;
      }
      const reasonField = settings.reasonColumn || automaticReason;
      const reasonOptionsUnavailable = reasonField ? '请先应用日期和筛选。' : '请先绑定「判定原因列」。';
      content.replaceChildren();
      window.renderDailyReportSettings(content, {
        el, btn, field, select, check,
        source: src, settings, productionDraft, capacityState, exportLabel: usualExportLabel(), period: period(),
        workbenchChartPeriod: reportChartPeriods[src.id] || 'day',
        workbenchCharts: panels.reportChartSelection(reportChartPeriods[src.id] || 'day'),
        changeWorkbenchCharts: (period) => {
          const next = Object.fromEntries(Object.entries(reportChartPeriods).filter(([id]) =>
            config.sources.some(item => item.kind === 'defects' && item.id === id)));
          if (period === 'day') delete next[src.id];
          else next[src.id] = period;
          if (!client.change(REPORT_CHARTS, { sources: next })) throw Error('日报图表配置尚未就绪。');
          reportChartPeriods = next;
          renderSettings();
        },
        openDailyA4: applied && src.confirmed ? () => {
          requireSavedSettings();
          return openDailyA4(applied);
        } : null,
        reasonGroupState, reasonOptionsUnavailable, sheetReasonState, automaticReason,
        reportBuilderState, saveReportBuilder, saveFiveProcessPreset, usualProcessState, templateWalkthrough,
        rerender: renderSettings,
        usualProcessDefaults: M.usualProcessDefaults,
        saveUsualProcessRules: (rules, excluded, action) => saveFiveProcessPreset(true, rules, excluded, action),
        previewSheetName: M.reportSheetName,
        reasonRateChoices: (builder) => {
          const labels = [...new Set((settings.rateKeywords.length ? settings.rateKeywords : M.defaultRateKeywords())
            .map((rule) => rule.label))];
          return [{ id: 'overall', label: '整体' }, ...builder.processRules].flatMap(({ id, label }) =>
            labels.map((reason) => ({ id: 'reason:' + id + ':' + reason, label: label + ' · ' + reason })));
        },
        loadColumnOptions: (field, search, offset) => {
          const request = appliedReportRequest({ judgment: true });
          return call('facets', { ...request, field, search, offset, matchOp: 'contains', judgmentDay: true });
        },
        saveSheetReasons: (selected) => persistReasonSetting({ sheetReasons: selected }),
        bindReasonColumn: (column) => persistReasonSetting({ reasonColumn: column,
          sheetReasons: null, reasonGroups: [] }),
        rateKeywordState, defaultRateKeywords: M.defaultRateKeywords?.() || [],
        loadReasonOptions: reasonField && applied?.recordCount ? (search, offset) => {
          const { query } = appliedReportRequest();
          // Supplying a match operator keeps the applied filter for this same column.
          return call('facets', { sourceId: src.id, query, field: reasonField, search, offset, matchOp: 'contains' });
        } : null,
        saveReasonGroups: (groups) => run(async (token) => {
          const previous = M.dailyReport(config, src.id).reasonGroups || [];
          changeSetting('reasonGroups', groups);
          try {
            await flush();
          } catch (e) {
            if (token === epoch) changeSetting('reasonGroups', previous);
            throw e;
          }
          if (token !== epoch || !dialog.isConnected) return;
          reasonGroupState.draft = null;
          renderSettings();
          notice('已保存判定原因分组。');
        }, '正在保存判定原因分组…'),
        saveRateKeywords: (changes) => run(async (token) => {
          const previous = config.dailyReports[src.id];
          const applySettings = (settings) => {
            const trial = { ...config, dailyReports: { ...config.dailyReports } };
            if (settings) trial.dailyReports[src.id] = settings;
            else delete trial.dailyReports[src.id];
            config.dailyReports = M.validate(trial).dailyReports;
            save();
          };
          const next = { ...M.dailyReport(config, src.id), ...changes };
          if (next.reportBuilder && changes.rateKeywords) {
            const labels = new Set((changes.rateKeywords.length ? changes.rateKeywords : M.defaultRateKeywords())
              .map((rule) => rule.label));
            next.reportBuilder.dailyRateIds = next.reportBuilder.dailyRateIds.filter((value) =>
              !value.startsWith('reason:') || labels.has(value.split(':').slice(2).join(':')));
          }
          applySettings(next);
          try {
            await flush();
          } catch (e) {
            if (token === epoch) applySettings(previous);
            throw e;
          }
          if (token !== epoch || !dialog.isConnected) return;
          rateKeywordState.draft = null;
          renderSettings();
          notice('已保存日报标题与项目关键词。');
        }, '正在保存日报标题与关键词…'),
        productions: config.sources.filter((item) => item.kind === 'production'),
        loadProductionProcesses: async (sourceId) => {
          await flush();
          return call('productionProcesses', { sourceId });
        },
        saveProductionMatching: async ({ totalProductionProcesses, productionProcessMappings }) => {
          let saved = false;
          await run(async (token) => {
            const { productionId } = M.dailyReport(config, src.id);
            if (!config.sources.some((source) => source.kind === 'production' && source.confirmed && source.id === productionId))
              throw Error('请先绑定并确认产量来源。');
            await flush();
            if (token !== epoch || !dialog.isConnected) return;
            const next = Object.fromEntries(Object.entries(reportProduction).filter(([id]) =>
              config.sources.some((source) => source.kind === 'defects' && source.id === id)));
            if (totalProductionProcesses.length || productionProcessMappings.length)
              next[src.id] = { productionId, totalProductionProcesses, productionProcessMappings };
            else delete next[src.id];
            if (!client.change(REPORT_PRODUCTION, { sources: next })) throw Error('产量工序匹配配置尚未就绪。');
            try {
              await client.flush();
            } catch (error) {
              if (token === epoch) client.change(REPORT_PRODUCTION, { sources: reportProduction });
              throw error;
            }
            if (token !== epoch || !dialog.isConnected) return;
            reportProduction = next;
            saved = true;
            notice('已记住本来源的产量工序匹配。');
          }, '正在保存产量工序匹配…');
          return saved;
        },
        update: (key, value) => {
          try {
            if (key === 'productionMode') requireSavedProduction();
            if (key === 'productionMode' || key === 'productionId') {
              if (capacityState.draft?.dirty) throw Error('请先保存产量工序匹配或取消编辑。');
              capacityState.draft = null;
            }
            if (key === 'chartLayout' && reasonGroupState.draft) throw Error('请先保存分组或取消编辑。');
            if (key === 'chartLayout' && rateKeywordState.draft)
              throw Error('请先保存日报标题与关键词，或取消关键词编辑。');
            changeSetting(key, value);
          } catch (e) {
            fail(e);
          } finally {
            renderSettings();
          }
        },
        loadCohorts: async () => {
          let response;
          await run(async (token) => {
            await flush();
            const request = await dailyRateRequest();
            if (token !== epoch || !dialog.isConnected) return;
            const data = await call('dailyProductionCohorts', request);
            if (token === epoch && dialog.isConnected) {
              response = data;
              notice('');
            }
          });
          return response;
        },
        saveManual: (rows) => run(async (token) => {
          const previous = M.dailyReport(config, src.id).manualProduction || [];
          changeSetting('manualProduction', rows);
          try {
            await flush();
          } catch (e) {
            if (token === epoch) changeSetting('manualProduction', previous);
            throw e;
          }
          if (token !== epoch || !dialog.isConnected) return;
          productionDraft.saved(rows);
          renderSettings();
          notice('已保存手填实际产量。');
        }, '正在保存手填产量…'),
        draftChanged: () => document.getElementById('labDailyRatePreview')?.replaceChildren(),
        editSource: () => leave(() => run(() => openDailySource('defects', src.id))),
        editTemplate: () => leave(templateMapDialog),
        editProduction: () => leave(() => run(() =>
          openDailySource('production', M.dailyReport(config, src.id).productionId, src.id))),
        markTemplateButton: (button) => {
          if (guideStep === 'templateFile' && templateWalkthrough) pointGuide(button);
          return button;
        },
        chooseTemplate: () => run(async (token) => {
          const picked = await call('chooseOriginalTemplate');
          if (token !== epoch || picked.cancelled || !dialog.isConnected) return;
          await rememberReportTemplate(src.id, picked);
          if (token !== epoch || !dialog.isConnected) return;
          if (templateWalkthrough) advanceGuide('templateFile', 'templateReady');
          renderSettings();
          if (guideStep === 'templateReady' && templateWalkthrough) pointGuide(done);
          notice(picked.layoutOnly === true ? '已保存参考报表，启用按判定原因分表。' : '已记住目标模板。');
        }),
        previewRate: () => run(async (token) => {
          requireSavedSettings();
          const signature = JSON.stringify([M.dailyReport(config, src.id), reportProduction[src.id]]);
          await flush();
          const request = await dailyRateRequest();
          if (token !== epoch || !dialog.isConnected) return;
          const data = await call('previewDailyRate', request);
          if (token !== epoch || !dialog.isConnected) return;
          if (productionDraft.dirty() || rateKeywordState.draft || capacityState.draft?.dirty ||
              signature !== JSON.stringify([M.dailyReport(config, src.id), reportProduction[src.id]])) {
            notice('配置已改变，请重新核对不良率。');
            return;
          }
          const target = document.getElementById('labDailyRatePreview');
          if (!target) return;
          const scope = el('p', data.scope, 'lab-muted');
          const previewContent = data.sections?.length > 1 ? el('div') : target;
          target.replaceChildren(scope);
          if (data.sections?.length > 1) target.append(select('核对哪个工序的不良率',
            data.sections.map(({ id, label }) => [id, label]), data.sections[0].id, (id) => {
              const section = data.sections.find((item) => item.id === id);
              drawPreview(section.trend, section.label + '不良率');
            }));
          if (previewContent !== target) target.append(previewContent);
          drawPreview(data.trend, data.title);
          function drawPreview(trend, title) {
            previewContent.replaceChildren(...(previewContent === target ? [scope] : []));
            if (M.dailyReport(config, src.id).chartLayout === 'reason-columns' &&
                trend.length && trend.every((point) => point.rate === null)) {
              previewContent.append(el('p', '当前尚无可计算的不良率。先核对下方不良数和产量说明，补齐产量后再计算。', 'lab-empty'));
            } else {
              chart(previewContent, { title, type: 'line', metric: 'rate',
                data: trend.map((point) => ({ label: point.label, value: point.rate })) });
            }
            const table = el('table'), head = el('thead'), row = el('tr'), body = el('tbody');
            const showsCapacity = trend.some((point) => Object.hasOwn(point, 'dayCapacity'));
            const shifts = showsCapacity ? ['白班产能', '晚班产能'] : [];
            ['日期／周期', '不良数量', ...shifts, '匹配产量', '不良率', '说明'].forEach((label) => row.append(el('th', label)));
            head.append(row);
            trend.forEach((point) => {
              const row = el('tr');
              const capacity = shifts.length ? [fmt(point.dayCapacity), fmt(point.nightCapacity)] : [];
              [point.label, fmt(point.quantity), ...capacity, fmt(point.production), pct(point.rate),
                point.rateReason || '口径一致'].forEach((value) => row.append(el('td', value)));
              body.append(row);
            });
            table.append(head, body);
            const scroll = el('div', undefined, 'lab-table-scroll');
            scroll.append(table);
            previewContent.append(scroll);
          }
          notice('已核对不良率数据。无法计算的项目可在预览中查看原因。');
        }),
        export: () => leave(() => exportOriginal(undefined, false, true)),
        exportUsingTemplate: () => leave(() => exportOriginal(undefined, true, true)),
      });
    };
    function saveFiveProcessPreset(enabled, rules, excludedProcessKeywords, profileAction) {
      return run(async (token) => {
        requireSavedSettings(rules !== undefined);
        const previous = config.dailyReports;
        const current = M.dailyReport(config, src.id);
        const next = { ...current, fiveProcessPreset: enabled,
          ...(rules !== undefined || profileAction ? M.applyUsualProfile(current, rules, excludedProcessKeywords, profileAction) : {}),
          ...(enabled && !current.fiveProcessPreset ? { includeRate: true } : {}) };
        const known = new Set(src.columns.map(column => column.id));
        if (enabled && next.usualProcessRules?.some(rule => rule.filters?.some(item => !known.has(item.field))))
          throw Error('当前方案用到的表头已变化，请重新选择筛选表头再保存。');
        config.dailyReports = M.validate({ ...config,
          dailyReports: { ...previous, [src.id]: next } }).dailyReports;
        try {
          save();
          await flush();
        } catch (error) {
          if (token === epoch) { config.dailyReports = previous; save(); }
          throw error;
        }
        if (token !== epoch || !dialog.isConnected) return;
        usualProcessState.draft = null;
        usualProcessState.newName = null;
        renderSettings();
        notice(enabled ? '规则已应用到日、周、月工序报表和不良率。' : '已恢复原有日报方式。');
      }, '正在保存常用工序日报设置…');
    }
    async function saveReportBuilder(builder) {
      let saved = false;
      await run(async (token) => {
        if (productionDraft.dirty() || reasonGroupState.draft || rateKeywordState.draft || sheetReasonState.dirty)
          throw Error('请先保存或取消其他正在编辑的内容。');
        const previous = config.dailyReports;
        const next = { ...M.dailyReport(config, src.id), reportBuilder: builder,
          ...(builder ? { chartLayout: 'reason-columns' } : {}) };
        config.dailyReports = M.validate({ ...config,
          dailyReports: { ...previous, [src.id]: next } }).dailyReports;
        try {
          save();
          await flush();
        } catch (error) {
          if (token === epoch) { config.dailyReports = previous; save(); }
          throw error;
        }
        if (token !== epoch || !dialog.isConnected) return;
        reportBuilderState.draft = null;
        reportBuilderState.dirty = false;
        saved = true;
        renderSettings();
        notice(builder ? '已保存此数据源的报表方案。' : '已恢复原有导表方式。');
      }, '正在保存报表方案…');
      return saved;
    }
    function persistReasonSetting(changes) {
      return run(async (token) => {
        if ('reasonColumn' in changes) requireSavedSettings();
        if (reasonGroupState.draft || rateKeywordState.draft || productionDraft.dirty())
          throw Error('请先完成当前分组、关键词或产量编辑。');
        const previous = config.dailyReports;
        const next = { ...M.dailyReport(config, src.id), ...changes };
        config.dailyReports = M.validate({ ...config,
          dailyReports: { ...previous, [src.id]: next } }).dailyReports;
        save();
        try {
          await flush();
        } catch (error) {
          if (token === epoch) { config.dailyReports = previous; save(); }
          throw error;
        }
        if (token !== epoch || !dialog.isConnected) return;
        sheetReasonState.open = sheetReasonState.dirty = false;
        renderSettings();
        notice('已保存当前数据源的判定原因设置。');
      }, '正在保存判定原因设置…');
    }
    renderSettings();
    root().append(dialog);
    dialog.oncancel = (event) => {
      try {
        requireSavedSettings();
      } catch (e) {
        event.preventDefault();
        fail(e);
      }
    };
    const closed = new Promise(resolve => {
      dialog.onclose = () => {
        dialog.remove();
        if (templateWalkthrough) {
          if (guideStep === 'templateFile') setGuideStep('templateSettings');
          else advanceGuide('templateReady', 'filterReview');
        }
        render();
        resolve();
      };
    });
    dialog.showModal();
    if (focusProduction) dialog.querySelector?.('select[aria-label="产量录入方式"]')?.focus();
    status();
  }
  function openDailyA4(applied, combined = false, dailyExport = null) {
    if (!applied?.query) throw Error('请先选择已导入的不良数据源。');
    const current = source();
    const daily = M.dailyReport(config, current.id);
    const production = config.sources.find((item) => item.id === (daily.productionId || config.productionSource) &&
      item.kind === 'production' && item.confirmed);
    const productionLabel = daily.productionMode === 'manual' ? '日报配置中的手填产量' : production?.name || '';
    const templateMap = activeTemplateMap()?.columns;
    const base = {
      sourceId: applied.sourceId,
      revision: applied.revision,
      ...(templateMap ? { templateMap } : {}),
    };
    const requireCurrent = () => {
      if (applied !== result || current.id !== config.activeSource)
        throw Error('分析范围已改变，请重新打开自选工序 A4 日报。');
    };
    const describe = (filters) => filters.map((rule) => filterCaption(rule, current)).join('；') || '当前来源全部记录';
    const scopeText = describe(applied.query.filters);
    const scopes = combined || dailyExport ? null : [
      { id: 'current', label: '当前已应用筛选', summary: scopeText, query: applied.query },
      ...panels.reportFilterChoices(Boolean(drillQuery)).map((choice) => ({
        id: choice.id,
        label: choice.name + ' · ' + periods[choice.period],
        summary: describe(choice.filters),
        query: { ...applied.query, filters: choice.filters, ignorePendingDecisions: choice.ignorePendingDecisions },
      })),
    ];
    if (scopes && (daily.fiveProcessPreset || daily.usualProcessRules?.length)) {
      const rules = daily.usualProcessRules || M.usualProcessDefaults();
      scopes.push({
        id: 'usual', label: '常用工序日报规则',
        summary: [...rules.map((rule) => rule.processKeywords.join('、') + '对应' + rule.label),
          ...(daily.excludedProcessKeywords.length ? ['排除责任工序含有 ' + daily.excludedProcessKeywords.join('、')] : [])].join('；'),
        query: { ...applied.query, filters: [] },
      });
    }
    function chosen(id) {
      const scope = scopes.find((item) => item.id === id);
      if (!scope) throw Error('此筛选方案已失效，请重新选择。');
      return scope;
    }
    async function readA4(scopeId, range, options = {}) {
      requireCurrent();
      const scope = chosen(scopeId);
      await flush();
      requireCurrent();
      return call('dailyA4Options', {
        ...base,
        query: { ...scope.query, ...range },
        ...(scope.id === 'usual' ? { useUsualRules: true } : {}),
        ...options,
      });
    }
    const anchor = dailyReportAnchor(applied);
    const exportLabel = combined ? '正在导出综合日报 Excel…' : '正在导出工序 A4 Excel…';
    return window.openDailyProcessA4({
      el,
      btn,
      mount: root(),
      range: requestedRange(applied) || { start: anchor, end: anchor },
      anchor,
      dailyTitle: dailyExport?.title,
      showWeek: combined || Boolean(dailyExport && (daily.includeRate || daily.fiveProcessPreset || daily.reportBuilder)),
      resolveDate: async ({ date, scopeId }) => {
        requireCurrent();
        await flush();
        requireCurrent();
        const query = scopes ? chosen(scopeId).query : applied.query;
        const reportScope = dailyExport ? 'daily' : combined ? 'combined' : scopeId === 'usual' ? 'usualA4' : 'a4';
        return call('resolveDailyReportDate', { ...base, query, anchor: date, reportScope });
      },
      combined,
      productionLabel,
      pairedRules: combined ? daily.usualProcessRules || M.usualProcessDefaults() : null,
      excludedProcessKeywords: combined ? daily.excludedProcessKeywords : [],
      scopeText,
      scopes: scopes?.map(({ id, label, summary }) => ({ id, label, summary })),
      loadDates: !scopes ? null : ({ scopeId = 'current' }) =>
        readA4(scopeId, { range: 'all', start: '', end: '' }),
      loadOptions: async ({ scopeId = 'current', date, search, offset }) => {
        const day = { range: 'custom', start: date, end: date };
        if (!combined) return readA4(scopeId, day, { search, offset });
        requireCurrent();
        await flush();
        return call('combinedDailyProcesses', {
          ...base,
          query: { ...applied.query, ...day },
          search,
          offset,
        });
      },
      exportReport: dailyExport ? (selection, scopeId, feedback) => {
        requireCurrent();
        return dailyExport.save(selection.date, feedback);
      } : (selection, scopeId = 'current', feedback) => runExport(exportLabel, async (token) => {
        requireCurrent();
        await flush();
        if (token !== epoch) return;
        requireCurrent();
        const scope = combined ? null : chosen(scopeId);
        const query = { ...(combined ? applied.query : scope.query), range: 'custom', start: selection.date, end: selection.date };
        const response = await call('exportOriginalReport', {
          ...base,
          query,
          ...(combined ? {
            combinedDaily: { ...selection, weekToDate: true },
            ...(production ? { productionId: production.id } : {}),
          } : { dailyA4: { ...selection, ...(scope.id === 'usual' ? { useUsualRules: true } : {}) } }),
        });
        if (token !== epoch) return;
        if (response.cancelled) return false;
        const omitted = response.omittedProcesses?.length ? ' 无匹配记录：' + response.omittedProcesses.join('、') + '。' : '';
        const excluded = combined && response.excludedRowCount
          ? ' 工序与原因未配对的 ' + fmt(response.excludedRowCount) + ' 条已排除。' : '';
        notice('已保存 ' + response.fileName + ' · ' + fmt(response.recordCount) + ' 条记录。' + excluded + omitted);
        return true;
      }, feedback),
    });
  }
  function exportOriginal(templateToken, useDailyTemplate = false, dailyEntry = false, date, feedback, confirmedDay) {
    const usual = result?.sourceId && M.dailyReport(config, result.sourceId).fiveProcessPreset && !useDailyTemplate;
    const reportPeriod = period();
    const explicitPeriod = reportPeriod !== 'day' ||
      (result?.query?.range === 'custom' && result.range?.start !== result.range?.end);
    if (!date && (usual || dailyEntry) && !explicitPeriod) {
      return openDailyA4(result, false, {
        title: usual ? '导出常用工序日报' : '导出每日目标 Excel',
        save: (day, feedback) => exportOriginal(templateToken, useDailyTemplate, dailyEntry, day, feedback),
      });
    }
    if (!date && result?.dateFallback && confirmedDay !== result.dateFallback.date)
      return confirmDisplayedDay(result, (day) =>
        exportOriginal(templateToken, useDailyTemplate, dailyEntry, undefined, feedback, day));
    return runExport(usual ? '正在' + usualExportLabel() + '…' : '正在导出日报 Excel…', async (token) => {
      const current = result;
      const settings = current?.sourceId && M.dailyReport(config, current.sourceId);
      const customDaily = settings?.reportBuilder || settings?.fiveProcessPreset;
      if (!date && (!current?.range?.start || (!current.canExportOriginalReport && !M.usesBuiltInDaily(settings)) ||
          (!current.recordCount && !customDaily)))
        throw Error('请先查询当前筛选结果。');
      await flush();
      if (token !== epoch) return;
      const response = await call('exportOriginalReport', {
        sourceId: current.sourceId,
        query: { ...current.query, range: 'custom', ...(date ? { start: date, end: date } : current.range) },
        period: date ? 'day' : reportPeriod,
        ...(date ? { weekToDate: true } : {}),
        revision: current.revision,
        ...(activeTemplateMap() ? { templateMap: activeTemplateMap().columns } : {}),
        ...(templateToken ? { templateToken } : {}),
        ...(useDailyTemplate ? { useDailyTemplate: true } : {}),
      });
      if (token !== epoch) return;
      if (response.cancelled) {
        notice('已取消导出。');
        return false;
      }
      if (guideStep === 'export' || guideStep === 'filterReview') {
        guideOutput = response;
        setGuideStep('complete');
        render();
      }
      const counts = Object.entries(response.groups || {}).map(([name, count]) => name + ' ' + fmt(count) + ' 条').join(' · ');
      const byReason = response.chartLayout === 'reason-columns';
      const hasReasonSummary = response.chartLayout === 'readable' || response.chartLayout === 'hidden';
      let extra = '';
      if (response.uncategorized) {
        const label = byReason ? ' 条无分类记录' : ' 条模板外记录';
        const location = hasReasonSummary ? '，可在「判定原因汇总」查看。' : '，可在总表查看。';
        extra = ' 另有 ' + fmt(response.uncategorized) + label + location;
      }
      const skipped = response.skippedBlankSn ? ' 跳过 ' + fmt(response.skippedBlankSn) + ' 条容器号/SN为空的记录。' : '';
      if (response.notSelectedForSheet) extra += ` ${fmt(response.notSelectedForSheet)} 条仅保留在总表（未选分表）。`;
      const rateNote = response.rateReport ? ` 已附加不良率趋势：${response.rateReport.validPoints}/${response.rateReport.points} 个点可计算，其余点附原因。` : '';
      const layoutNote = {
        'reason-columns': ' 已按判定原因分表，总表使用姓名竖排柱形图。',
        readable: ` 总表图表已分 ${fmt(response.totalChartPages)} 页。`,
        hidden: ' 已隐藏总表图表，分类页可单独查看。',
      }[response.chartLayout] || '';
      notice('已导出总表 ' + fmt(response.recordCount) + ' 条。' +
        (counts ? ' ' + counts + '。' : '') + extra + skipped + rateNote + layoutNote);
      return true;
    }, feedback);
  }
  function highest(items, value) {
    let max = 0;
    let peaks = [];
    for (const item of items) {
      const current = value(item);
      if (!Number.isFinite(current) || current <= 0 || current < max) continue;
      if (current > max) {
        peaks = [];
        max = current;
      }
      peaks.push(item);
    }
    return peaks;
  }

  function peakRatePeriods(points) {
    return highest(points, (point) =>
      point.partial || point.rateReason || !Number.isFinite(point.production) || point.production <= 0
        ? null : point.rate);
  }

  function highlightLabel(label, kind) {
    return el('span', label, 'lab-peak-tag ' + kind);
  }

  function exactBreakdownFilter(field, value) {
    return { field, op: value ? 'in' : 'empty', values: value ? [value] : [], caseSensitive: true };
  }

  function renderAnalysisHighlights(body, report, ratePeaks, processPeaks) {
    if (!ratePeaks.length && !processPeaks.length) return;
    const container = el('section', undefined, 'lab-analysis-highlights');
    container.setAttribute('aria-label', '当前筛选的重点');
    const add = (kind, label, value, first, ties, action) => {
      const cell = el('div', undefined, 'lab-peak-item ' + kind);
      const details = btn(first, action);
      details.className += ' lab-peak-link';
      cell.append(highlightLabel(label, kind), el('strong', value), details);
      if (ties > 1) cell.append(el('small', '共 ' + ties + ' 项并列', 'lab-muted'));
      container.append(cell);
    };
    if (ratePeaks.length) {
      const point = ratePeaks[0];
      add('rate', '可计算时段中不良率最高', pct(point.rate), point.label, ratePeaks.length,
        () => openRows(report, point.label, [], point));
    }
    if (processPeaks.length) {
      const group = processPeaks[0];
      add('quantity', '责任工序中不良数量最多', fmt(group.quantity), group.key, processPeaks.length,
        () => openRows(report, group.key, [exactBreakdownFilter(report.breakdown.processField, group.key)]));
    }
    body.append(container);
  }

  function renderBreakdown(body, report, processPeaks) {
    const data = report.breakdown;
    if (!data) return;
    const panel = el('section', undefined, 'lab-panel lab-breakdown');
    panel.append(el('h3', '责任工序与判定原因对比'));
    if (data.missingFields?.length) {
      panel.append(el('p', '缺少字段：' + data.missingFields.join('、') +
        '。可在「报表与导出 → 配置导出列映射」指定对应列。', 'lab-date-mapping-note'));
    }
    if (!data.groups.length && !data.reasons?.length) {
      if (data.missingFields?.length) body.append(panel);
      return;
    }
    const layout = el('div', undefined, 'lab-responsibility-grid');
    panel.append(layout);
    const addRanking = (title, description, table = false) => {
      const section = el('section', undefined, 'lab-ranking-panel');
      section.setAttribute('aria-label', title);
      const heading = el('header', undefined, 'lab-ranking-header');
      heading.append(el('h4', title), el('p', description, 'lab-muted'));
      const list = el('div', undefined, 'lab-ranking-body' + (table ? ' lab-table-scroll' : ''));
      list.tabIndex = 0;
      list.setAttribute('aria-label', title + '列表');
      list.setAttribute('role', 'region');
      section.append(heading, list);
      layout.append(section);
      return { section, list };
    };
    const processRanking = data.groups.length ? addRanking('责任工序排行', data.comparable
      ? '上期 ' + report.comparison.start + ' 至 ' + report.comparison.end
      : '当前或上期日期覆盖不足，暂不显示同期变化。') : null;
    const addTable = (parent, entries, process) => {
      const table = el('table'),
        head = el('thead'),
        titles = el('tr'),
        rows = el('tbody');
      for (const title of ['判定原因', report.metricLabel, '记录条数', '上期', '变化', '占本组数量'])
        titles.append(el('th', title));
      head.append(titles);
      for (const issue of entries) {
        const row = el('tr'),
          count = el('td');
        const name = issue.key || '（空白）';
        count.append(
          issue.rows
            ? btn(fmt(issue.quantity), () =>
                openRows(report, `${process || '（空白）'} / ${name}`, [
                  exactBreakdownFilter(data.processField, process),
                  exactBreakdownFilter(data.reasonField, issue.key),
                ]),
              )
            : el('span', fmt(issue.quantity)),
        );
        row.append(
          el('td', name),
          count,
          el('td', fmt(issue.rows)),
          el('td', fmt(issue.previous)),
          el('td', issue.change > 0 ? '+' + fmt(issue.change) : fmt(issue.change)),
          el('td', pct(issue.share)),
        );
        rows.append(row);
      }
      table.append(head, rows);
      const scroll = el('div', undefined, 'lab-table-scroll');
      scroll.append(table);
      parent.append(scroll);
    };
    for (const group of data.groups) {
      const name = group.key || '（未填写）',
        row = el('div', undefined, 'lab-breakdown-row');
      const details = el('details');
      const showReasons = data.reasonField && group.issues.length;
      const summary = el(showReasons ? 'summary' : 'strong',
        showReasons ? `${name} · ${group.issueCount} 类不良` : name);
      if (processPeaks.includes(group)) {
        row.className += ' lab-peak-cell quantity';
        summary.append(highlightLabel(processPeaks.length > 1 ? '并列最多' : '数量最多', 'quantity'));
      }
      if (showReasons) {
        details.append(summary);
        addTable(details, group.issues, group.key);
      }
      if (group.issueCount > group.issues.length)
        details.append(
          el('p', `展开表显示前 ${data.limit} 项。可缩小筛选范围查看其他项。`, 'lab-muted'),
        );
      const topReasons = group.issues.filter((item) => item.quantity > 0).slice(0, 2)
        .map((item) => (item.key || '（未填写）') + ' ' + fmt(item.quantity));
      const change = '上期 ' + fmt(group.previous) + '　变化 ' + (group.change > 0 ? '+' : '') + fmt(group.change);
      row.append(
        showReasons ? details : summary,
        group.rows
          ? btn(`${fmt(group.quantity)} · 查明细`, () =>
              openRows(report, name, [exactBreakdownFilter(data.processField, group.key)]),
            )
          : el('span', fmt(group.quantity)),
        el(
          'small',
          topReasons.length
            ? '主要原因 · ' + topReasons.join('、') + (data.comparable ? '　' + change : '')
            : change,
        ),
      );
      processRanking.list.append(row);
    }
    if (data.totalGroups > data.groups.length)
      processRanking?.section.append(
        el('p', '显示 ' + data.groups.length + ' / ' + data.totalGroups + ' 组，可用筛选缩小范围。',
          'lab-muted lab-ranking-footer'),
      );
    if (data.reasonField && data.reasons?.length) {
      const reasons = addRanking('判定原因排行', '汇总当前筛选的所有责任工序。', true);
      const table = el('table'), head = el('thead'), titles = el('tr'), rows = el('tbody');
      for (const heading of ['判定原因', report.metricLabel, '记录条数'])
        titles.append(el('th', heading));
      head.append(titles);
      const peaks = highest(data.reasons, (item) => item.key ? item.quantity : null);
      for (const item of data.reasons) {
        const row = el('tr'), name = item.key || '（未填写）';
        const label = el('td', name), quantity = el('td');
        if (peaks.includes(item)) label.append(highlightLabel('数量最多', 'quantity'));
        quantity.append(btn(fmt(item.quantity), () =>
          openRows(report, name, [exactBreakdownFilter(data.reasonField, item.key)])));
        row.append(label, quantity, el('td', fmt(item.rows)));
        rows.append(row);
      }
      table.append(head, rows);
      reasons.list.append(table);
      if (data.totalReasons > data.reasons.length)
        reasons.section.append(el('p', '当前显示前 ' + data.reasons.length + ' 项。周排行 Excel 可查看完整分类。',
          'lab-muted lab-ranking-footer'));
    }
    body.append(panel);
  }

  async function openRows(report, title, extra, range = report.range, single = null, selection) {
    const mapping = activeTemplateMap();
    const bound = selection ? selection.templateMap :
      mapping?.sourceId === report.sourceId ? mapping.columns : null;
    const quantityId = config.sources.find((item) => item.id === report.sourceId)?.mapping.quantity;
    const remaining = new Map(report.columns.map((column) => [column.id, column]));
    const normalize = (value) => value.trim().toLowerCase().replace(/[\s_\-]+/g, '');
    const rawField = (id, aliases) => {
      const column = remaining.get(id) ||
        [...remaining.values()].find((item) => aliases.includes(normalize(item.label)));
      if (!column) return null;
      remaining.delete(column.id);
      return column;
    };
    remaining.delete(quantityId);
    const fields = [
      { label: '业务日期', value: (record) => record.date },
      rawField(bound?.判定时间, ['判定时间', '判定日期时间', 'judgmenttime', 'judgementtime',
        'judgmentdatetime', 'judgementdatetime', 'decisiontime', 'decisiondatetime', 'decisiontimestamp']),
      rawField(report.breakdown?.processField || bound?.责任工序,
        ['责任工序', 'processincharge', 'processtypeincharge', 'workflowstepincharge']),
      rawField(report.breakdown?.reasonField || bound?.判定原因,
        ['判定原因', 'judgmentreason', 'judgementreason', 'decisionreason', '不良项']),
      rawField(bound?.责任人, ['责任人', '责任员工', 'employeeincharge']),
      { label: report.metricLabel, type: 'number', value: (record) => record.quantity },
      ...remaining.values(),
    ].filter(Boolean);
    const invoker = document.activeElement;
    const dialog = el('dialog', undefined, 'lab-dialog lab-row-drawer'),
      header = el('div', undefined, 'lab-row-grid-header'),
      context = el('div'),
      content = el('div', undefined, 'lab-row-grid-body');
    dialog.setAttribute('aria-label', '来源明细');
    context.append(
      el('h3', title),
      el('p', `${range.start} 至 ${range.end}`, 'lab-muted'),
    );
    header.append(context, btn('关闭明细', () => dialog.close()));
    dialog.append(header, content);
    root().append(dialog);
    dialog.onclose = () => {
      dialog.remove();
      invoker?.focus();
    };
    dialog.showModal();
    function renderRows(records, count, quantity, currentPage = 1, pages = 1) {
      const stats = el('p', `${fmt(count)} 条记录 · ${fmt(quantity)} ${report.metricLabel}`, 'lab-muted');
      stats.setAttribute('role', 'status');
      content.replaceChildren(stats);
      if (!records.length) {
        content.append(el('p', '当前范围没有匹配的记录。', 'lab-empty'));
        return;
      }
      const table = el('table');
      const head = el('thead'), headings = el('tr'), body = el('tbody');
      const numberClass = (field) => field.type === 'number' ? 'lab-row-grid-number' : undefined;
      for (const field of fields) {
        const cell = el('th', field.label, numberClass(field));
        cell.scope = 'col';
        headings.append(cell);
      }
      head.append(headings);
      for (const record of records) {
        const row = el('tr');
        for (const field of fields) {
          const value = field.value ? field.value(record) : record.values[field.id];
          row.append(el('td', value == null || value === '' ? '—' : value, numberClass(field)));
        }
        body.append(row);
      }
      table.setAttribute('aria-label', '不良记录明细');
      table.append(head, body);
      const scroll = el('div', undefined, 'lab-table-scroll lab-row-grid-scroll');
      scroll.tabIndex = 0;
      scroll.setAttribute('role', 'region');
      scroll.setAttribute('aria-label', '滚动查看明细列');
      scroll.append(table);
      content.append(scroll);
      if (pages > 1) {
        const pagination = el('div', undefined, 'lab-row-grid-pagination');
        const previous = btn('明细上一页', () => load(currentPage - 1));
        const next = btn('明细下一页', () => load(currentPage + 1));
        previous.disabled = currentPage === 1;
        next.disabled = currentPage === pages;
        pagination.append(previous, el('p', `第 ${currentPage} / ${pages} 页`, 'lab-muted'), next);
        content.append(pagination);
      }
    }
    async function load(target) {
      content.replaceChildren(el('p', '正在读取明细…'));
      try {
        const query = M.query({
          ...report.query,
          range: 'custom',
          start: range.start,
          end: range.end,
          filters: [...report.query.filters, ...extra],
          pageSize: 25,
        });
        const data = await call('analyze', {
          sourceId: report.sourceId,
          period: report.period,
          query,
          page: target,
          ...(selection?.chartGroup !== undefined ? { chartGroup: selection.chartGroup } : {}),
          ...(bound ? { templateMap: bound } : {}),
        });
        if (!dialog.isConnected) return;
        if (data.revision !== report.revision) throw Error('数据已更新。请关闭明细并重新查询。');
        renderRows(data.details || [], data.recordCount ?? 0, data.quantity ?? 0, data.page, data.pages);
      } catch (error) {
        if (dialog.isConnected) content.replaceChildren(el('p', error.message, 'lab-empty'));
      }
    }
    if (single) renderRows([single], 1, single.quantity);
    else await load(1);
  }
  function filterCaption(rule, current = source(), maxValues = 3) {
    const mappedId = filterColumn(rule.field, current);
    const label = window.BIFieldLabels.field(result, rule.field,
      M.analysisColumns(current).find((column) => column.id === mappedId)?.label || M.labels[rule.field] || rule.field);
    const shown = rule.values.slice(0, maxValues).map((value) => value || '空白').join('、');
    const more = rule.values.length > maxValues ? ' 等 ' + rule.values.length + ' 项' : '';
    const op = rule.values.length > 1 && ['contains', 'notContains'].includes(rule.op) ? rule.op + 'Any' : rule.op;
    return [label, operatorLabels[op], shown + more].filter(Boolean).join(' · ');
  }
  function openCombinedFilters(options = {}) {
    const current = source();
    const base = options.query || view();
    const breakdown = result?.sourceId === current.id ? result.breakdown : null;
    const named = current.columns.filter((column) => column.label.trim() === '责任工序');
    const processField = breakdown?.processField || (named.length === 1 ? named[0].id : '');
    const isKeywordRule = (rule) => processField && rule.field === processField &&
      rule.op === 'notContains' && rule.values.length === 1 && !rule.caseSensitive && !keywordSeparators.test(rule.values[0]) &&
      rule.values[0].trim() === rule.values[0] && Boolean(rule.values[0]);
    let draft = structuredClone(base.filters.filter((rule) => !isKeywordRule(rule)));
    const excluded = el('input');
    excluded.setAttribute('aria-label', '排除责任工序关键词');
    excluded.placeholder = '例如 返修、返工';
    excluded.value = base.filters.filter(isKeywordRule).map((rule) => rule.values[0]).join('、');
    const currentFilters = () => {
      if (!processField) return draft;
      const words = splitKeywords(excluded.value);
      return [...draft, ...Array.from(words, (word) =>
        ({ field: processField, op: 'notContains', values: [word], caseSensitive: false }))];
    };
    const linked = options.linked ?? inheritedFilters();
    const invoker = document.activeElement;
    const dialog = el('dialog', undefined, 'lab-dialog lab-filter-dialog');
    const title = el('h3', options.title || '组合筛选');
    const list = el('div', undefined, 'lab-facet-list');
    const error = el('p', '', 'lab-error');
    const foot = el('div', undefined, 'lab-toolbar lab-filter-footer');
    title.id = 'labCombinedFilterTitle';
    dialog.setAttribute('aria-labelledby', title.id);
    error.setAttribute('role', 'status');
    const edit = (index) => {
      let filters;
      try {
        filters = currentFilters();
        window.AnalysisPanels.mergeFilters(filters, linked);
      } catch (err) {
        error.textContent = err.message;
        return;
      }
      return run(() => openFilter({
        ...(Number.isInteger(index) ? { field: draft[index].field, editIndex: index } : {}),
        query: () => ({ ...base, filters }),
        linked,
        host: options.host,
        onApply(rule) {
          draft = Number.isInteger(index) ? draft.map((item, i) => i === index ? rule : item) : [...draft, rule];
          draw();
        },
        restoreFocus: () => add.focus(),
        staged: true,
      }));
    };
    const add = btn('添加筛选条件', () => edit());
    function draw() {
      error.textContent = '';
      list.replaceChildren();
      draft.forEach((rule, index) => {
        const row = el('div', undefined, 'lab-filter-chip');
        const remove = btn('×', () => {
          draft = draft.filter((_, i) => i !== index);
          draw();
          add.focus();
        });
        const caption = filterCaption(rule, current);
        remove.setAttribute('aria-label', '移除条件 ' + caption);
        row.append(btn(caption, () => edit(index)), remove);
        list.append(row);
      });
      if (!draft.length) list.append(el('p', '可添加其他条件，例如工序、判定原因或责任人。', 'lab-muted'));
      if (linked.length) list.append(el('p', (options.linkedLabel || '引用条件') + ' · ' + linked.map((rule) => filterCaption(rule, current)).join('；'), 'lab-muted'));
      add.disabled = draft.length >= 20;
    }
    let applying = false;
    const applyAll = btn(options.applyLabel || '应用全部条件', async () => {
      if (applying) return;
      applyAll.disabled = applying = true;
      try {
        const filters = window.AnalysisPanels.mergeFilters(currentFilters(), []);
        window.AnalysisPanels.mergeFilters(filters, linked);
        if (options.onApply) await options.onApply(filters);
        else updateView({ filters });
      } catch (err) {
        error.textContent = err.message;
        applyAll.disabled = applying = false;
        return;
      }
      dialog.close();
      if (options.afterApply) await run(options.afterApply);
      else if (!options.onApply) await run(analyze);
    }, true);
    foot.append(btn('取消组合', () => dialog.close()), applyAll);
    dialog.append(title, el('p', options.help || '不同条件同时满足，应用后会更新图表和日报。', 'lab-muted'));
    if (processField) {
      const label = el('label', '排除责任工序关键词', 'lab-field');
      label.append(excluded);
      dialog.append(label, el('small', '工序名称含任一词就跳过。用顿号分隔，清空可取消排除。', 'lab-muted'));
    }
    if (options.recoverableFilters?.length) {
      const recover = btn('取回旧条件', () => {
        try {
          draft = window.AnalysisPanels.mergeFilters(draft, options.recoverableFilters);
          recover.remove();
          draw();
        } catch (err) { error.textContent = err.message; }
      });
      recover.title = options.recoverableFilters.map((rule) => filterCaption(rule, current)).join('；');
      dialog.append(recover);
    }
    dialog.append(list, add, error, foot);
    (options.host || root()).append(dialog);
    dialog.onclose = () => {
      dialog.remove();
      if (invoker?.isConnected) invoker.focus();
    };
    draw();
    dialog.showModal();
    add.focus();
    return dialog;
  }
  async function openFilter(options = {}) {
    if (!options || typeof options !== 'object') options = {};
    const filterQuery = () => (options.query ? options.query() : view());
    if (!source()) throw Error('请先选择数据源。');
    await flush();
    const linked = options.linked ?? (options.query ? [] : inheritedFilters());
    const withLinked = (filters) => window.AnalysisPanels.mergeFilters(filters, linked);
    const invoker = document.activeElement;
    const dialog = el('dialog', undefined, 'lab-dialog lab-filter-dialog'),
      title = el('h3', '按字段筛选'),
      content = el('div');
    title.id = 'labFilterTitle';
    dialog.setAttribute('aria-labelledby', title.id);
    dialog.append(title, content);
    (options.host || root()).append(dialog);
    const fixedField = typeof options.field === 'string' ? options.field : '';
    const guidedStep = options.guided === guideStep ? options.guided : null;
    const guideHint = guidedStep ? el('p', undefined, 'lab-filter-guide-hint') : null;
    const guideExample = guidedStep === 'process' ? '剪线' : '装管反';
    const guideSearch = `输入关键词，例如「${guideExample}」，也可直接勾选列表中的值。`;
    const previousPointer = guidedStep ? guideTarget : null;
    if (guideHint) {
      guideHint.setAttribute('role', 'status');
      content.append(guideHint);
    }
    const editingCondition = Number.isInteger(options.editIndex);
    const existing = editingCondition
      ? [filterQuery().filters[options.editIndex]]
      : filterQuery().filters.filter((f) => f.field === fixedField);
    const saved = (!options.onApply || editingCondition) && existing.length === 1 ? existing[0] : null;
    const removeEdited = (filters) => filters.filter((f, index) => editingCondition
      ? index !== options.editIndex
      : !fixedField || f.field !== fixedField);
    let key = fixedField || 'defect',
      op = saved?.values.length > 1 && ['contains', 'notContains'].includes(saved.op)
        ? saved.op + 'Any' : saved?.op || 'in',
      search = '',
      offset = 0,
      selected = new Set(
        saved && listOperators.includes(saved.op) ? saved.values : [],
      ),
      values = saved && !listOperators.includes(saved.op)
        ? (manyWords[op] ? [saved.values.join('、')] : [...saved.values]) : [],
      token = 0,
      facetTask = Promise.resolve(),
      visibleValues = [];
    const searchBox = el('div', undefined, 'lab-filter-guide-search');
    const optionTools = el('div', undefined, 'lab-facet-tools');
    const ruleHelp = el('p', undefined, 'lab-filter-rule-help');
    const list = el('div', undefined, 'lab-facet-list'),
      description = el('p', undefined, 'lab-muted'),
      searchInput = el('input');
    description.setAttribute('role', 'status');
    searchInput.type = 'search';
    searchInput.placeholder = '搜索选项，留空显示全部';
    searchInput.setAttribute('aria-label', '搜索筛选值');
    searchBox.append(searchInput);
    function guideFilterDialog(target, text) {
      if (!guideHint || guideStep !== guidedStep) return;
      guideHint.textContent = text;
      pointGuide(target);
    }
    function pendingOptions() {
      visibleValues = [];
      list.replaceChildren();
      selectPage.disabled = true;
      description.textContent = textOperators.includes(op) ? '正在核对命中记录…' : '正在读取选项…';
    }
    function load() {
      clearTimeout(searchTimer);
      const own = ++token;
      const isText = textOperators.includes(op);
      const keyword = isText ? (values[0] || '').trim() : search;
      if (!listOperators.includes(op) && (!isText || !keyword)) {
        list.replaceChildren();
        description.textContent = isText ? '输入文字后显示命中预览。' : '';
        guideFilterDialog(manual.hidden ? applyFilter : manual, '核对规则内容后应用筛选。');
        return Promise.resolve();
      }
      pendingOptions();
      const query = filterQuery();
      const sameField = (f) => filterColumn(f.field) === filterColumn(key);
      const localFilters = editingCondition || (!options.onApply && fixedField) ? removeEdited(query.filters) : query.filters;
      const activeFilters = withLinked(localFilters);
      const keepPeers = listOperators.includes(op) && activeFilters.some(sameField);
      const previewWords = manyWords[op] ? splitKeywords(keyword) : null;
      if (previewWords && !previewWords.length) {
        description.textContent = '输入至少一个关键词后显示命中预览。';
        return Promise.resolve();
      }
      const previewRule = previewWords && { field: key, op: manyWords[op], values: previewWords, caseSensitive: saved?.caseSensitive === true };
      const params = {
        sourceId: config.activeSource,
        query: { ...query, ...(query.range === 'calendarDay' && result?.dateFallback ?
          { range: 'custom', ...result.range } : {}), filters: previewRule ? [...activeFilters, previewRule] : activeFilters },
        field: key,
        search: previewRule ? '' : keyword,
        offset,
        ...(activeTemplateMap() ? { templateMap: activeTemplateMap().columns } : {}),
        ...(previewRule || keepPeers ? { matchOp: 'contains' }
          : isText ? { matchOp: op, caseSensitive: saved?.caseSensitive === true } : {}),
      };
      facetTask = facetTask
        .catch(() => {})
        .then(async () => {
          if (own !== token || !dialog.isConnected) return;
          try {
            const r = await call('facets', params);
            if (own !== token || !dialog.isConnected) return;
            visibleValues = r.values.map((v) => v.value);
            selectPage.disabled = !visibleValues.length;
            list.replaceChildren();
            description.textContent = isText
              ? `命中 ${fmt(r.rowCount)} 条记录 · ${fmt(r.total)} 个不同值`
              : `${fmt(r.total)} 个可选值 · 已选 ${selected.size} 个`;
            if (!r.total) {
              list.append(
                el(
                  'p',
                  isText
                    ? '当前日期和已有条件下没有命中。可以缩短文字，或核对所选字段。'
                    : search
                    ? '没有匹配此关键词的选项。可点“清除搜索”查看当前范围内的全部选项。'
                    : '当前日期和其他筛选条件下没有可选值。请核对来源、日期或已有筛选。',
                  'lab-empty',
                ),
              );
            }
            const guideSelection = () => {
              if (!fixedField && key === 'defect' && guidedStep === 'process') {
                guideFilterDialog(fieldControl, '先选择责任工序对应的字段。');
              } else if (isText) {
                if (r.rowCount) guideFilterDialog(applyFilter, '核对命中条数后应用筛选。');
                else guideFilterDialog(manual, guideSearch);
              } else if (selected.size) {
                guideFilterDialog(applyFilter, '可以继续搜索并勾选其他值。选齐后点击「应用筛选」。');
              } else if (!search || !r.total) {
                guideFilterDialog(searchBox, search ? '没有匹配项。可以缩短关键词或核对日期。' : guideSearch);
              } else {
                guideFilterDialog(list, '勾选所需的值。同一选项可能有多个带前缀的名称。');
              }
            };
            r.values.forEach((v) =>
              list.append(
                isText ? el('div', v.label + ' · ' + fmt(v.count) + ' 条', 'lab-facet-match') : check(`${v.label} (${v.count})`, selected.has(v.value), (yes) => {
                  if (yes) selected.add(v.value);
                  else selected.delete(v.value);
                  description.textContent = `${r.total}个可选值 · 已选${selected.size}个`;
                  guideSelection();
                }),
              ),
            );
            guideSelection();
            if (offset)
              list.append(
                btn('上一组', () => {
                  offset = Math.max(0, offset - 200);
                  return load();
                }),
              );
            if (r.more)
              list.append(
                btn('下一组', () => {
                  offset += 200;
                  return load();
                }),
              );
          } catch (e) {
            if (own !== token || !dialog.isConnected) return;
            description.textContent = '选项读取失败：' + e.message;
            list.replaceChildren(btn('重新读取选项', load));
          }
        });
      return facetTask;
    }
    let searchTimer;
    searchInput.oninput = (event) => {
      if (event?.isComposing) return;
      search = searchInput.value.trim();
      offset = 0;
      token++;
      pendingOptions();
      clearTimeout(searchTimer);
      searchTimer = setTimeout(load, 250);
    };
    searchInput.oncompositionend = () => searchInput.oninput();
    searchInput.onkeydown = (event) => {
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      search = searchInput.value.trim();
      offset = 0;
      return load();
    };
    const clearSearch = btn('清除搜索', () => {
      searchInput.value = search = '';
      offset = 0;
      return load();
    });
    const selectPage = btn('全选当前页', () => {
      visibleValues.forEach((v) => selected.add(v));
      return load();
    });
    const clearSelection = btn('清空选择', () => {
      selected.clear();
      return load();
    });
    optionTools.append(clearSearch, selectPage, clearSelection);
    const manual = field('规则内容', values[0] || '', (v) => {
        values[0] = v;
      }),
      second = field('区间上限', values[1] || '', (v) => {
        values[1] = v;
      });
    const keywordInput = manual.lastChild;
    keywordInput.maxLength = 512;
    searchInput.maxLength = 512;
    function previewKeyword(debounce) {
      values[0] = keywordInput.value;
      offset = 0;
      clearTimeout(searchTimer);
      if (!textOperators.includes(op)) return;
      if (!debounce) return load();
      token++;
      pendingOptions();
      searchTimer = setTimeout(load, 250);
    }
    keywordInput.oninput = (event) => {
      if (!event?.isComposing) previewKeyword(true);
    };
    keywordInput.oncompositionend = () => previewKeyword(true);
    keywordInput.onkeydown = (event) => {
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      return previewKeyword(false);
    };
    function showRule() {
      const listMode = listOperators.includes(op);
      const textMode = textOperators.includes(op);
      searchBox.hidden = optionTools.hidden = !listMode;
      list.hidden = !listMode && !textMode;
      manual.hidden = listMode || ['empty', 'notEmpty'].includes(op);
      second.hidden = op !== 'between';
      keywordInput.placeholder = manyWords[op] ? '例如 剪线、装管、并带' : textMode ? '例如 装管反' : '';
      ruleHelp.textContent = listMode
        ? '搜索用于查找选项，勾选后再应用。'
        : manyWords[op] ? '用顿号或逗号分开。' + (op === 'containsAny' ? '含任一词就选入，新增的匹配值也生效。' : '含任一词就排除。')
          : textMode ? '按文字匹配该列，查询时自动包含符合条件的新值。' : '';
      ruleHelp.hidden = !ruleHelp.textContent;
      return load();
    }
    const fieldControl = fixedField
        ? el(
            'p',
            `筛选 ${options.label || window.BIFieldLabels.field(result, key, M.labels[key] || source().columns.find((c) => c.id === key)?.label || key)}`,
          )
        : select(
            '字段',
            [
              ...M.roles.map((k) => [k, window.BIFieldLabels.field(result, k, M.labels[k])]),
              ...M.analysisColumns(source()).map((c) => [c.id, c.label]),
            ],
            key,
            (v) => {
              key = v;
              selected.clear();
              searchInput.value = search = '';
              offset = 0;
              return load();
            },
          );
    const rememberFilterShortcut = () => {
      const current = source();
      const chosen = options.pinField || filterColumn(key, current);
      if (!M.analysisColumns(current).some((column) => column.id === chosen)) return;
      const pins = quickFilterFields(current);
      if (!pins.includes(chosen)) saveQuickFilterFields(current.id, [...pins, chosen]);
      else if (options.pinField && !Object.hasOwn(config.quickFilterFields, current.id))
        saveQuickFilterFields(current.id, pins);
    };
    content.append(
      fieldControl,
      select(
        '规则',
        M.operators.flatMap((k) => [k, ...(['contains', 'notContains'].includes(k) ? [k + 'Any'] : [])])
          .map((k) => [k, operatorLabels[k]]),
        op,
        (v) => {
          op = v;
          offset = 0;
          return showRule();
        },
      ),
      ruleHelp,
      searchBox,
      optionTools,
      manual,
      second,
      description,
      list,
    );
    const foot = el('div', undefined, 'lab-toolbar lab-filter-footer');
    const applyFilter = btn(
        options.staged ? '保存此条件' : '应用筛选',
        async () => {
          const input = ['in', 'notIn'].includes(op)
            ? [...selected]
            : ['empty', 'notEmpty'].includes(op)
              ? []
              : manyWords[op] ? splitKeywords(keywordInput.value)
              : op === 'between'
                ? [values[0], values[1]]
                : [textOperators.includes(op) ? (keywordInput.value || '').trim() : values[0]];
          if (
            !['empty', 'notEmpty'].includes(op) &&
            (!input.length ||
              (input.some((v) => v === undefined || v === '') && !['in', 'notIn'].includes(op)))
          ) {
            description.textContent = '请填写规则内容或选择至少一个值。';
            return;
          }
          const nextFilter = { field: key, op: manyWords[op] || op, values: input, caseSensitive: saved?.caseSensitive === true };
          try {
            M.query({
              ...filterQuery(),
              filters: withLinked([
                ...(options.onApply && !editingCondition ? filterQuery().filters : removeEdited(filterQuery().filters)),
                nextFilter,
              ]),
            });
          } catch (e) {
            description.textContent = e.message;
            return;
          }
          if (options.onApply) await options.onApply(nextFilter);
          else {
            try {
              updateView({ filters: [...removeEdited(filterQuery().filters), nextFilter] });
            } catch (e) {
              description.textContent = e.message;
              return;
            }
            if (!fixedField || guidedStep || options.pinField) rememberFilterShortcut();
          }
          dialog.close();
          if (!options.onApply) {
            await run(analyze);
            if (guidedStep && result?.recordCount > 0) {
              const next = guideMode === 'history' ? (guidedStep === 'process' ? 'reason' : 'historyCompare') :
                guideMode === 'staff' ? (guidedStep === 'process' ? 'reason' : 'staffAnalysis') :
                guideMode === 'import' ? 'export' : guideMode === 'template' ? 'templateSettings' : 'filterReview';
              advanceGuide(guidedStep, next);
              render();
            }
          }
        },
        true,
    );
    if (existing.length && !options.onApply)
      foot.append(
        btn(editingCondition ? '移除此条件' : '清除此列筛选', async () => {
          if (options.pinField) rememberFilterShortcut();
          updateView({ filters: removeEdited(view().filters) });
          dialog.close();
          await run(analyze);
        }),
      );
    if (guideHint) {
      const exit = btn('退出当前引导', () => {
        setGuideStep(null);
        guideHint.remove();
        guideHintNode?.closest?.('.lab-live-guide')?.remove();
        exit.remove();
      });
      foot.append(exit);
    }
    foot.append(btn('取消', () => dialog.close()), applyFilter);
    dialog.append(foot);
    dialog.onclose = () => {
      if (previousPointer?.isConnected && guideStep === guidedStep) pointGuide(previousPointer);
      clearTimeout(searchTimer);
      token++;
      dialog.remove();
      if (invoker?.isConnected) invoker.focus();
      else options.restoreFocus?.();
    };
    dialog.showModal();
    guideFilterDialog(fixedField ? searchBox : fieldControl, fixedField ? guideSearch : '先选择要筛选的字段。');
    const loading = showRule();
    if (listOperators.includes(op)) searchInput.focus();
    else if (!manual.hidden) keywordInput.focus();
    await loading;
  }
  function addChart(defect = null) {
    if (!result || result.empty) throw Error('先查询有效数据。');
    if (config.report.charts.length >= 24)
      throw Error('一份报告最多24张图，请先移除不需要的图表。');
    const q = { ...(result.query || drillQuery || panels.query()),
      range: 'custom', start: result.range.start, end: result.range.end };
    const localFilters = defect === '' ? [{ field: 'defect', op: 'empty', values: [], caseSensitive: false }] : [];
    q.filters = window.AnalysisPanels.mergeFilters(q.filters, localFilters);
    config.report.charts.push({
      id: 'c-' + crypto.randomUUID(),
      sourceId: config.activeSource,
      productionId: config.productionSource,
      period: period(),
      query: q,
      title: defect === '' ? '{日期}不良项空白{维度}' : '{日期}{不良项}{维度}',
      type: q.chartType,
      dimension: q.dimension,
      metric: 'quantity',
      defect: defect || '',
      ...(!drillQuery ? { localFilters } : {}),
    });
    save();
    if (guideStep === 'export' || guideStep === 'filterReview') {
      setGuideStep('report');
      render();
    }
    notice(drillQuery ? '已加入此明细筛选的图表。' : '图表已加入横向A4报告，保留日期并跟随当前来源的组合筛选。');
  }
  function chooseDefects() {
    if (!result || result.empty) throw Error('先查询有效数据。');
    const dialog = el('dialog', undefined, 'lab-dialog'),
      picked = new Set();
    dialog.append(el('h3', '每个所选不良项生成一张图表'));
    const list = el('div', undefined, 'lab-facet-list');
    result.defects.forEach((d) =>
      list.append(
        check(`${d.label || '（空白）'} · ${fmt(d.quantity)}`, false, (yes) => {
          if (yes) picked.add(d.label);
          else picked.delete(d.label);
        }),
      ),
    );
    dialog.append(
      list,
      btn('取消', () => dialog.close()),
      btn(
        '加入报告',
        () => {
          if (!picked.size) throw Error('请选择不良项。');
          if (picked.size + config.report.charts.length > 24)
            throw Error('图表合计超过24张，请减少选择。');
          picked.forEach(addChart);
          dialog.close();
        },
        true,
      ),
    );
    dialog.onclose = () => dialog.remove();
    root().append(dialog);
    dialog.showModal();
  }
  function renderReport(body) {
    const settings = el('div', undefined, 'lab-filterbar');
    const title = field('报告标题', config.report.title, (v) => {
      config.report.title = v;
      save();
    });
    const display = disclosure('页面设置', 'lab-options lab-report-options');
    display.append(el('p', '可在报告标题中使用 {日期} {工序} {不良项} {维度} {周期}。', 'lab-muted'));
    settings.append(

      field(
        '页边距 mm',
        config.report.margin,
        (v) => {
          config.report.margin = v;
          save();
        },
        'number',
      ),
      field(
        '图表间距 mm',
        config.report.gap,
        (v) => {
          config.report.gap = v;
          save();
        },
        'number',
      ),
      field(
        '标题字号 pt',
        config.report.titleSize,
        (v) => {
          config.report.titleSize = v;
          save();
        },
        'number',
      ),
      check('所有图表放一张横向A4（放不下会明确提示）', config.report.singlePage, (v) => {
        config.report.singlePage = v;
        save();
      }),
    );
    display.append(settings);
    const reportHeader = el('div', undefined, 'lab-report-header');
    reportHeader.append(title, display);
    body.append(reportHeader);
    if (!config.report.charts.length) {
      body.append(
        el(
          'p',
          '在分析与筛选中查询数据，再从「报表与导出」加入图表。',
          'lab-empty',
        ),
      );
      body.append(btn('前往分析与筛选', () => switchTab(lastAnalysisPeriod), true));
      return;
    }
    const list = el('div', undefined, 'lab-report-list');
    if (config.report.charts.some((chart) => chart.metric === 'rate'))
      display.append(
        btn('将报告中的不良率图改为数量图', () => {
          for (const chart of config.report.charts)
            if (chart.metric === 'rate') chart.metric = 'quantity';
          save();
          render();
        }),
      );
    config.report.charts.forEach((c, index) => {
      const chartSource = config.sources.find((item) => item.id === c.sourceId);
      const columns = M.analysisColumns(chartSource);
      const classification =
        c.sourceId === result?.sourceId
          ? window.BIFieldLabels.process(result)
          : '分类字段（工序／产品类型）';
      const editor = disclosure('report-chart-' + c.id, 'lab-report-chart');
      const displayTitle = () => c.title.includes('{') ? (c.defect || c.title) : c.title;
      const caption = el('strong', snapshot?.charts?.find((chart) => chart.id === c.id)?.title || displayTitle());
      const chartType = () => types.find(([id]) => id === c.type)?.[1] || c.type;
      const metricName = { quantity: '不良数量', rows: '记录条数', rate: '不良率' }[c.metric];
      const meta = el('span', chartType() + ' · ' + metricName, 'lab-muted');
      editor.children[0].replaceChildren(el('span', String(index + 1).padStart(2, '0'), 'lab-report-index'),
        caption, meta);
      const row = el('div', undefined, 'lab-report-row');
      const up = btn('上移', () => move(index, -1));
      const down = btn('下移', () => move(index, 1));
      up.disabled = index === 0;
      down.disabled = index === config.report.charts.length - 1;
      row.append(
        field('图表标题', c.title, (v) => {
          c.title = v;
          save();
          caption.textContent = displayTitle();
        }),
        select(
          '图表类型',
          types.filter(([id]) => id !== 'pie' || c.metric !== 'rate'),
          c.type,
          (v) => {
            c.type = v;
            save();
            meta.textContent = chartType() + ' · ' + metricName;
          },
        ),
        select(
          '图表指标',
          [
            ['quantity', '不良数量'],
            ['rows', '记录条数'],
            ['rate', '不良率'],
          ],
          c.metric,
          (v) => {
            c.metric = v;
            if (v === 'rate' && c.type === 'pie') c.type = 'bar';
            save();
            render();
          },
        ),
        select(
          '图表维度',
          [
            ...M.dimensions.map((id) => [
              id,
              id === 'process' ? classification : M.labels[id] || id,
            ]),
            ...columns.map((column) => [column.id, column.label]),
          ],
          c.dimension,
          (v) => {
            c.dimension = v;
            save();
          },
        ),
        btn('复制图表', () => {
          if (config.report.charts.length >= 24) throw Error('报告最多24张图。');
          config.report.charts.splice(index + 1, 0, {
            ...structuredClone(c),
            id: 'c-' + crypto.randomUUID(),
          });
          save();
          render();
        }),
        up, down,
        btn('移除', () => {
          config.report.charts.splice(index, 1);
          save();
          render();
        }),
      );
      editor.append(row);
      list.append(editor);
    });
    const tools = el('div', undefined, 'lab-toolbar lab-report-actions');
    tools.append(el('strong', `已加入 ${config.report.charts.length} 张图`));
    const blocked = config.report.charts.flatMap((chart, index) => chart.scopePending ? [index + 1] : []);
    if (blocked.length)
      tools.append(el('p', `图表 ${blocked.join('、')} 的页面与专属条件超过20条。请减少条件或移除对应图表，再预览报告。`, 'lab-error'));
    const scope = config.sharedAnalysis;
    if (scope && config.report.charts.some((item) => item.sourceId === scope.sourceId &&
        !Object.hasOwn(item, 'localFilters'))) {
      const link = btn('旧图套用当前组合筛选', () => run(() => {
        config.report.charts = reportChartsWithPageScope(scope, true);
        save();
        render();
        notice('旧图已替换原筛选，之后跟随同来源的组合筛选。');
      }));
      tools.append(link, el('span', '保留图表日期、指标与按不良项拆分，替换旧图原筛选。', 'lab-muted'));
    }
    const preview = markGuide(btn(
        '预览横向A4',
        () =>
          run(async (token) => {
            await flush();
            const data = await call('reportData');
            if (token !== epoch) return;
            snapshot = data;
            plan = A.compose(data.charts, config.report, {
              title: data.title,
              subtitle: '指标与筛选范围以各图配置为准',
            });
            advanceGuide('preview', 'saveReport');
            render();
            notice(`已排版${data.charts.length}张图表，共${plan.pages.length}页。`);
          }),
        true,
      ), 'preview');
    preview.disabled = blocked.length > 0;
    tools.append(preview);
    const reportExports = disclosure('导出报告', 'lab-export-actions');
    reportExports.id = 'labReportExports';
    const reportFormats = el('div', undefined, 'lab-config-actions');
    reportExports.append(reportFormats);
    let printExcelButton;
    for (const [format, label] of [
      ['pdf', '导出PDF'],
      ['xlsx', '导出Excel'],
      ['png', '导出图片'],
    ]) {
        const exportFormat = btn(label, () =>
          runExport('正在' + label + '…', async (token) => {
            if (!plan || !snapshot) throw Error('请先预览报告；修改条件后需重新预览。');
            await flush();
            if (token !== epoch) return;
            const r = await call('export', {
              format,
              snapshot: { revision: snapshot.revision, signature: snapshot.signature },
              pages: plan.pages,
            });
            if (token === epoch) {
              if (r.cancelled) return notice('已取消导出。');
              if (guideStep === 'saveReport') {
                setGuideStep('complete');
                render();
              }
              notice(format === 'xlsx'
                ? 'Excel 报告已导出，包含打印版、可编辑图表和筛选依据。'
                : format === 'pdf' ? 'PDF 报告已导出。' : '报告图片已导出。');
            }
          }),
        );
        reportFormats.append(exportFormat);
        if (format === 'xlsx') printExcelButton = exportFormat;
    }
    if (plan && snapshot) {
      tools.append(reportExports);
      markGuideDisclosure(reportExports, 'saveReport', printExcelButton);
    }
    body.append(tools);
    if (plan) {
      const preview = el('section', undefined, 'lab-a4-preview');
      preview.id = 'labReportPreview';
      preview.setAttribute('aria-label', '横向 A4 预览');
      plan.pages.forEach((p) => {
        const sheet = el('div', undefined, 'lab-a4-sheet');
        sheet.innerHTML = A.svg(p);
        preview.append(sheet);
      });
      body.append(preview);
    }
    body.append(list);
  }
  function move(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= config.report.charts.length) return;
    [config.report.charts[index], config.report.charts[target]] = [
      config.report.charts[target],
      config.report.charts[index],
    ];
    save();
    render();
  }
  async function prepareSettings(token) {
    if (ready) return true;
    const row = await client.open(ADDRESS);
    if (token !== epoch) return false;
    if (row.corrupt) throw Error(row.warning);
    config = M.validate(row.data);
    lastValid = structuredClone(config);
    lastAnalysisPeriod = config.sharedAnalysis?.period ||
      (M.periods.includes(config.tab) ? config.tab : 'day');
    const scope = await client.open(REPORT_SCOPE);
    if (token !== epoch) return false;
    if (scope.corrupt) throw Error(scope.warning);
    usualSources = scope.data?.sources || [];
    const matching = await client.open(REPORT_PRODUCTION);
    if (token !== epoch) return false;
    if (matching.corrupt) throw Error(matching.warning);
    reportProduction = matching.data?.sources || {};
    const charts = await client.open(REPORT_CHARTS);
    if (token !== epoch) return false;
    if (charts.corrupt) throw Error(charts.warning);
    reportChartPeriods = charts.data?.sources || {};
    const d = await client.open(DRAFT);
    if (token !== epoch) return false;
    draft = d.corrupt ? null : d.data.source;
    const calendarRow = await client.open(CALENDAR);
    if (token !== epoch) return false;
    if (calendarRow.corrupt) throw Error(calendarRow.warning);
    calendar = C.validate(calendarRow.data);
    const calendarDraft = await client.open(CALENDAR_DRAFT);
    if (token !== epoch) return false;
    draftCalendar =
      draft &&
      !calendarDraft.corrupt &&
      calendarDraft.data.sourceId === draft.id &&
      calendarDraft.data.rule
        ? calendarDraft.data.rule
        : structuredClone(calendar.sources[draft?.id] || C.ruleDefaults());
    await panels.load();
    if (token !== epoch) return false;
    ready = true;
    return true;
  }
  function syncFromHome(id, dates) {
    if (!M.periods.includes(id)) throw Error('分析周期无效。');
    const token = epoch;
    const work = homeSync.catch(() => {}).then(async () => {
      await runSettled;
      if (token !== epoch || !unlocked() || !await prepareSettings(token) || source()?.kind !== 'defects')
        return false;
      drillQuery = null;
      config.tab = lastAnalysisPeriod = id;
      updateView({ start: '', end: '', ...dates });
      if (!publishScope(panels.assertValid())) save();
      await flush();
      return token === epoch;
    });
    homeSync = work;
    return work;
  }
  function whenScopeReady() {
    return Promise.all([runSettled, homeSync.catch(() => {})]);
  }
  async function openHomeChartFilters({ sourceId, period: selectedPeriod, range, host }, refreshHome) {
    const token = epoch;
    await whenScopeReady();
    if (!unlocked() || !await prepareSettings(token) || token !== epoch) return;
    if (!M.periods.includes(selectedPeriod) ||
        !config.sources.some((item) => item.id === sourceId && item.kind === 'defects'))
      throw Error('首页的数据源或周期已变化，请刷新后再筛选。');
    const shared = config.sharedAnalysis;
    if (shared && (shared.sourceId !== sourceId || shared.period !== selectedPeriod))
      throw Error('工作台的筛选范围已变化，请刷新首页后重试。');
    const previous = { sourceId: config.activeSource, tab: config.tab, period: lastAnalysisPeriod };
    config.activeSource = sourceId;
    config.tab = lastAnalysisPeriod = selectedPeriod;
    drillQuery = null;
    const local = view();
    const linked = inheritedFilters();
    const applied = shared?.query || local;
    // The published query includes filters inherited from another period.
    // Keep those read-only so a Home edit cannot copy them into the local scheme.
    const matches = (rule, others) => others.some((other) =>
      window.AnalysisPanels.mergeFilters([rule], [other]).length === 1);
    const filters = linked.length && shared
      ? applied.filters.filter((rule) => matches(rule, local.filters) || !matches(rule, linked))
      : applied.filters;
    let committed = false;
    const dialog = openCombinedFilters({
      host,
      title: '筛选首页图表',
      help: '同一条件可勾选多个值。不同条件同时满足，应用后更新首页与当前周期的 BI 工作台。',
      applyLabel: '应用全部条件',
      query: { ...applied, filters, ...(range?.start && range?.end ? { range: 'custom', ...range } : {}) },
      linked,
      async onApply(nextFilters) {
        if (token !== epoch || !unlocked() || source()?.id !== sourceId || period() !== selectedPeriod)
          throw Error('工作区或分析周期已变化，请关闭窗口后重新筛选。');
        updateView({ filters: nextFilters, range: applied.range, start: applied.start, end: applied.end,
          ignorePendingDecisions: applied.ignorePendingDecisions });
        const query = panels.assertValid();
        await panels.flush();
        publishScope(query);
        await client.flush();
        committed = true;
        await refreshHome();
      },
    });
    dialog.addEventListener('close', () => {
      if (!committed && token === epoch && !active) {
        config.activeSource = previous.sourceId;
        config.tab = previous.tab;
        lastAnalysisPeriod = previous.period;
      }
    }, { once: true });
  }
  async function activate({ analyzeOnOpen = true } = {}) {
    active = true;
    await whenScopeReady();
    if (!active || !unlocked()) return;
    await run(async (token) => {
      if (!await prepareSettings(token)) return;
      render();
      if (analyzeOnOpen && M.periods.includes(config.tab)) await analyze();
    });
    schedule();
    clearInterval(panelTimer);
    panelTimer = setInterval(() => {
      if (
        active &&
        ready &&
        !guideStep &&
        !busy &&
        unlocked() &&
        !document.querySelector?.('dialog[open]') &&
        !['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)
      )
        panels.poll().catch(fail);
    }, 2000);
  }
  function schedule() {
    clearTimeout(timer);
    if (!active) return;
    timer = setTimeout(async () => {
      const now = new Date();
      const expectedEnd = M.calendarRangeEnd(result?.dateFallback ? 'calendarDay' : result?.query?.range, now);
      const refreshCalendar = M.periods.includes(config.tab) && expectedEnd && result.range &&
        (requestedRange(result).end !== expectedEnd ||
          (result.coverage?.open && now.getHours() >= 7));
      if (
        active &&
        !document.hidden &&
        !busy &&
        ready &&
        unlocked() &&
        (refreshCalendar || config.sources.some((s) => s.confirmed && s.auto)) &&
        !document.querySelector?.('dialog[open]') &&
        !['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)
      ) {
        await run(async (token) => {
          let changed = false;
          for (const s of config.sources.filter((s) => s.confirmed && s.auto)) {
            await flush();
            const scan = await call('scan', { sourceId: s.id });
            if (token !== epoch) return;
            if (scan.files.some((f) => f.status !== '未变化')) {
              const imported = await call('import', { sourceId: s.id });
              if (token !== epoch) return;
              files = imported.files || [];
              changed = true;
              if (files.some((f) => f.error))
                return showImportErrors(
                  s.id,
                  files,
                  '自动读取遇到结构或数据问题，请核对下方结果。',
                );
            }
          }
          if (changed || refreshCalendar) {
            snapshot = null;
            plan = null;
            if (M.periods.includes(config.tab)) await analyze();
            else render();
          }
        }, null);
      }
      schedule();
    }, 15000);
  }
  function showImportErrors(id, errors, text) {
    config.tab = 'sources';
    draft = structuredClone(config.sources.find((s) => s.id === id));
    draftCalendar = structuredClone(calendar.sources[id] || C.ruleDefaults());
    inspection = null;
    files = errors;
    save();
    rememberDraft();
    render();
    fail(Error(text));
  }
  return Object.freeze({
    activate,
    syncFromHome,
    openHomeChartFilters,
    whenScopeReady,
    async openTab(tab, requested = null) {
      if (!['sources', 'analysis', 'report', ...M.periods].includes(tab))
        throw Error('未找到BI页面。');
      await activate({ analyzeOnOpen: false });
      if (!active || !ready || !unlocked()) return;
      const tabId = tab === 'analysis' ? lastAnalysisPeriod : tab;
      let requestedQuery = null;
      if (requested && M.periods.includes(tabId)) {
        if (!config.sources.some((s) => s.id === requested.sourceId && s.kind === 'defects'))
          throw Error('首页使用的数据源已变化，请刷新首页。');
        requestedQuery = M.query(requested.query);
        config.activeSource = requested.sourceId;
      }
      config.tab = tabId;
      if (tabId === 'sources' && requested?.background) openSections.add('后台日报');
      drillQuery = requested?.drill ? requestedQuery : null;
      const ref = M.periods.includes(tabId) ? panels.reference() : null;
      if (requestedQuery && !drillQuery && !ref?.from && !ref?.usedBy.length)
        updateView(requestedQuery);
      page = 1;
      result = snapshot = plan = null;
      save();
      notice('');
      render();
      if (tabId === 'sources' && requested?.background) {
        const section = root()?.querySelector('#labBackgroundReports');
        section?.querySelector('summary')?.focus({ preventScroll: true });
        section?.scrollIntoView({ block: 'center' });
      }
      if (M.periods.includes(config.tab)) await run(() => analyze({ publish: !requested?.drill }));
    },
    flush,
    async reload() {
      await flush();
      epoch++;
      busy = false;
      exportTask = null;
      readingAnalysis = false;
      pendingPeriod = null;
      ready = false;
      client.detach();
      panels.clear();
      drillQuery = null;
      result = null;
      snapshot = null;
      plan = null;
      importHistoryState = null;
      if (active) await activate();
    },
    deactivate() {
      setGuideStep(null);
      drillQuery = null;
      panels.invalidate();
      clearInterval(panelTimer);
      active = false;
      clearTimeout(timer);
    },
    clear() {
      setGuideStep(null);
      drillQuery = null;
      panels.clear();
      clearInterval(panelTimer);
      epoch++;
      active = false;
      busy = false;
      exportTask = null;
      readingAnalysis = false;
      pendingPeriod = null;
      ready = false;
      clearTimeout(timer);
      client.detach();
      config = M.defaults();
      usualSources = [];
      reportChartPeriods = {};
      advancedProduction = false;
      calendar = C.defaults();
      draftCalendar = C.ruleDefaults();
      draft = null;
      inspection = null;
      productionWorkbook = null;
      files = [];
      importHistoryState = null;
      result = null;
      snapshot = null;
      plan = null;
      message = '';
      openSections.clear();
      lastAnalysisPeriod = 'day';
      root()?.replaceChildren();
    },
  });
};
