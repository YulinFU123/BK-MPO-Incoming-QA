'use strict';
window.createAnalysisPanelsUI = ({
  call,
  getConfig,
  getSource,
  getTemplateMap = () => undefined,
  getGrouping = () => null,
  getBreakdown = () => null,
  peakRatePeriods = () => [],
  getPeriod,
  refresh,
  invalidate,
  report,
  filterCaption,
  openCombinedFilters,
  openChartRows,
  drawChart,
  el,
  btn,
  field,
  select,
  check,
  notice,
  fail,
}) => {
  const P = window.AnalysisPanels,
    M = window.AnalysisStudio;
  let state = null,
    signature = '',
    file = null,
    writable = true,
    persisted = false;
  let generation = 0,
    saved = 0,
    lifecycle = 0,
    mounting = 0,
    writing = null,
    timer = null,
    warning = '',
    bindingError = '';
  let layoutHandle;
  const fmt = (v) =>
    v == null ? '—' : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  const pct = (v) => (v == null ? '—' : (v * 100).toFixed(2) + '%');
  const uuid = () => crypto.randomUUID();
  const source = () => getSource();
  function status() {
    const n = document.getElementById('labPanelsSaved');
    if (n)
      n.textContent =
        bindingError ||
        warning ||
        (generation !== saved
          ? '板块与筛选尚未同步'
          : persisted
            ? '板块与筛选已自动保存'
            : '示例设置：仅本次会话记忆');
  }
  function ensure() {
    if (!state || !source()) return;
    if (!Object.hasOwn(state.sources, source().id)) {
      P.ensure(state, source(), getConfig());
      changed();
    }
    return P.active(state, source().id);
  }
  function current() {
    return ensure()?.periods[getPeriod()];
  }
  function changed() {
    P.validate(state);
    generation++;
    warning = '';
    invalidate();
    status();
    clearTimeout(timer);
    timer = setTimeout(() => flush().catch(fail), 400);
  }
  function mutate(fn) {
    const before = structuredClone(state);
    try {
      fn();
      changed();
    } catch (e) {
      state = before;
      throw e;
    }
  }
  function apply(r) {
    state = P.validate(r.state);
    signature = r.signature;
    file = r.file;
    writable = r.writable;
    persisted = r.persisted;
    warning = r.warning || '';
    generation = saved = 0;
    status();
  }
  async function load() {
    const token = lifecycle;
    const r = await call('panelsLoad');
    if (token === lifecycle) apply(r);
  }
  async function flush() {
    clearTimeout(timer);
    if (writing) return writing;
    const token = lifecycle;
    writing = (async () => {
      while (state && generation !== saved && token === lifecycle) {
        if (!writable) throw Error(warning || '配置文件无法写入。');
        const own = generation;
        const r = await call('panelsSave', { panelState: structuredClone(state), signature });
        if (token !== lifecycle) return;
        signature = r.signature;
        file = r.file;
        state.revision = r.state.revision;
        persisted = r.persisted;
        saved = own;
        warning = '';
        status();
      }
    })()
      .catch((e) => {
        if (token === lifecycle) {
          warning = e.message;
          status();
        }
        throw e;
      })
      .finally(() => {
        if (token === lifecycle) writing = null;
      });
    return writing;
  }
  function localQuery() {
    try {
      const view = current();
      return view ? P.bindQuery(view.query, source()) : M.currentView(getConfig(), getPeriod());
    } catch {
      return M.viewDefaults(getPeriod());
    }
  }
  function query() {
    try {
      const scheme = ensure();
      const result = scheme ? P.periodQuery(scheme, getPeriod(), source()) : localQuery();
      bindingError = '';
      return result;
    } catch (e) {
      bindingError = e.message + ' 请修复方案字段或重置本面板；当前默认条件仅用于修复，尚未分析。';
      status();
      return M.viewDefaults(getPeriod());
    }
  }
  function reference() {
    const scheme = ensure();
    if (!scheme) return null;
    const period = getPeriod();
    const from = scheme.periods[period].filterSource || '';
    const usedBy = P.periods.filter((key) => scheme.periods[key].filterSource === period);
    const options = usedBy.length ? [] : P.periods.filter((key) =>
      key !== period && !scheme.periods[key].filterSource);
    return { from, usedBy, options, count: from ? scheme.periods[from].query.filters.length : 0 };
  }
  function inheritedFilters() {
    const scheme = ensure();
    return scheme ? P.inheritedFilters(scheme, getPeriod(), source()) : [];
  }
  function reportFilterChoices(includeActive = false) {
    const active = ensure();
    if (!active) return [];
    const currentSource = source();
    const slot = state.sources[currentSource.id];
    const choices = [];
    for (const scheme of slot.schemes) {
      for (const period of P.periods) {
        if (!includeActive && scheme.id === active.id && period === getPeriod()) continue;
        try {
          const { filters, ignorePendingDecisions } = P.periodQuery(scheme, period, currentSource);
          if (filters.length) choices.push({
            id: scheme.id + '/' + period, name: scheme.name, period, filters, ignorePendingDecisions,
          });
        } catch {
          // A scheme referring to a removed column cannot be reused safely.
        }
      }
    }
    return choices;
  }
  function reportChartSelection(period) {
    const scheme = ensure();
    if (!scheme || !P.periods.includes(period)) return { name: '', titles: [] };
    const titles = scheme.periods[period].panels
      .filter(panel => panel.enabled && ['trend', 'chart'].includes(panel.kind))
      .map(panel => panel.title || '分析板块');
    return { name: scheme.name, titles };
  }
  function setReference(from) {
    const scheme = ensure();
    const period = getPeriod();
    if (!scheme || (from && !reference().options.includes(from)))
      throw Error('请选择一个独立配置筛选的周期。');
    mutate(() => {
      if (from) {
        scheme.periods[period].filterSource = from;
        P.periodQuery(scheme, period, source());
      } else delete scheme.periods[period].filterSource;
    });
  }
  function setQuery(q) {
    if (!current()) return false;
    mutate(() => {
      current().query = P.portableQuery(q, source());
    });
    bindingError = '';
    return true;
  }
  function dialog(title) {
    const d = el('dialog', undefined, 'lab-dialog lab-panel-dialog');
    d.append(el('h3', title));
    document.getElementById('analysisStudioRoot').append(d);
    d.onclose = () => d.remove();
    d.showModal();
    return d;
  }
  function focusPanel(id) {
    const target = document.getElementById('labAnalysisPanel-' + id);
    target?.scrollIntoView({ block: 'nearest' });
    target?.focus({ preventScroll: true });
  }
  function quickAdd() {
    const view = current();
    if (!view) throw Error('请先选择数据源。');
    const s = source(),
      period = getPeriod(),
      schemeId = ensure().id,
      hasProduction = Boolean(getConfig().productionSource),
      breakdown = getBreakdown(),
      groupName = breakdown?.processField ? '责任工序' : window.BIFieldLabels.process({ grouping: getGrouping() }),
      processDimension = breakdown?.processField || (s.mapping.process ? 'process' : ''),
      reasonDimension = breakdown?.reasonField || (s.mapping.defect ? 'defect' : '');
    const choices = [
      {
        action: '看不良变化',
        title: '不良数量趋势',
        detail: '用折线看哪个日期或周期不良数量多。',
        kind: 'trend',
      },
      {
        action: '看不良率变化',
        title: '不良率趋势',
        detail: '配对同期产量，用折线比较各周期的不良率。',
        kind: 'trend',
        metric: 'rate',
        available: hasProduction,
      },
      {
        action: '找不良最多的' + groupName,
        title: groupName + '不良排行',
        detail: '按不良数量从多到少排列。',
        kind: 'chart',
        dimension: processDimension,
        available: Boolean(processDimension),
      },
      {
        action: '看各类不良有多少',
        title: '不良原因分布',
        detail: '按已绑定的不良字段汇总数量。',
        kind: 'chart',
        dimension: reasonDimension,
        available: Boolean(reasonDimension),
      },
      {
        action: '看匹配产量',
        title: '匹配产量',
        detail: '显示与当前分析范围对应的实际产量。',
        kind: 'metric',
        statMetric: 'production',
        available: hasProduction,
      },
    ];
    const d = dialog('想看什么？');
    const menu = el('div', undefined, 'lab-panel-form');
    const error = el('p', undefined, 'lab-error');
    error.setAttribute('role', 'status');
    for (const choice of choices) {
      const option = el('div');
      const action = btn(choice.action, async () => {
        if (!d.open || choice.available === false) return;
        if (source()?.id !== s.id || getPeriod() !== period || ensure()?.id !== schemeId) {
          error.textContent = '分析范围已变化，请关掉窗口后重新添加。';
          return;
        }
        try {
          const query = { ...M.viewDefaults(period), metric: choice.metric || 'quantity' };
          if (choice.dimension) query.dimension = choice.dimension;
          const panel = {
            ...P.seedPanel(choice.kind, uuid(), query, s),
            title: choice.title,
            scope: choice.statMetric ? 'page' : 'filters',
            statMetric: choice.statMetric || 'quantity',
          };
          const target = current();
          const existing = target.panels.find((item) =>
            item.enabled && item.title === panel.title && item.kind === panel.kind &&
            item.scope === panel.scope && item.statMetric === panel.statMetric &&
            JSON.stringify(item.query) === JSON.stringify(panel.query));
          if (existing) {
            d.close();
            focusPanel(existing.id);
            notice('这个分析内容已经添加。');
            return;
          }
          if (target.panels.length >= 64) {
            error.textContent = '当前方案已满。请先删除不再使用的板块。';
            return;
          }
          if (!writable) throw Error(warning || '当前分析方案无法保存。');
          mutate(() => target.panels.push(panel));
          d.close();
          await refresh(false);
          focusPanel(panel.id);
          notice('已添加「' + choice.title + '」。');
        } catch (e) {
          if (d.open) error.textContent = e.message;
          else fail(e);
        }
      });
      action.disabled = choice.available === false;
      const detail = action.disabled
        ? choice.statMetric === 'production' || choice.metric === 'rate'
          ? '请先选择产量数据源。'
          : '请先在数据源中绑定对应表头。'
        : choice.detail;
      option.append(action, el('p', detail, 'lab-muted'));
      menu.append(option);
    }
    const footer = el('div', undefined, 'lab-toolbar');
    footer.append(
      btn('取消', () => d.close()),
      btn('自定义板块', () => { d.close(); edit(); }),
    );
    d.append(el('p', '添加的内容会跟随当前日期和筛选。', 'lab-muted'), menu, error, footer);
    menu.firstChild?.firstChild?.focus();
  }
  function filterPanel(panelId, base, s) {
    const view = current(), p = view.panels.find((item) => item.id === panelId);
    if (!p) throw Error('未找到这个板块，请刷新分析。');
    const local = p.scope === 'page' ? [] : P.bindQuery(p.query, s).filters;
    const pageCopy = M.query(base);
    const effective = P.effective(p, pageCopy, s);
    openCombinedFilters({
      title: '筛选此图 · ' + (p.title || '分析板块'),
      applyLabel: '应用到此图',
      help: '同一条件可选多个值。不同条件同时满足，例如责任工序含「装管」、工序排除「返修」、判定原因含「内断」。',
      query: { ...effective, filters: local },
      linked: pageCopy.filters,
      linkedLabel: '跟随页面的条件',
      recoverableFilters: P.inactivePanelFilters(p, pageCopy, s),
      onApply(filters) {
        if (source()?.id !== s.id || current() !== view || !view.panels.includes(p))
          throw Error('图表或周期已变化，请关闭后重新筛选。');
        if (p.scope === 'page' && !filters.length) return;
        mutate(() => {
          const own = p.scope === 'page' ? pageCopy : P.bindQuery(p.query, s);
          p.query = P.portableQuery({ ...own, filters }, s);
          if (p.scope === 'page') p.scope = 'filters';
          P.effective(p, pageCopy, s);
        });
      },
      afterApply: () => refresh(false),
    });
  }
  function edit(panelId, pageQuery = query()) {
    const c = current();
    if (!c) throw Error('请先选择数据源。');
    const s = source(),
      period = getPeriod(),
      schemeId = ensure().id;
    const old = c.panels.find((p) => p.id === panelId);
    const draft = structuredClone(
      old || { ...P.seedPanel('chart', uuid(), query(), s), title: '新分析板块', scope: 'filters' },
    );
    const q = old?.scope === 'page' ? { ...pageQuery, filters: [] } : P.bindQuery(draft.query, s);
    if (!old) q.filters = [];
    const d = dialog(old ? '编辑板块' : '新增分析板块'),
      error = el('p', undefined, 'lab-error');
    const form = el('div', undefined, 'lab-panel-form'),
      chips = el('div', undefined, 'lab-filter-chips');
    const ranges = [
      ['recent7', '近7天'],
      ['recent14', '近14天'],
      ['recent30', '近30天'],
      ['recent8w', '近8周'],
      ['recent6m', '近6月'],
      ['latest', '最新一天'],
      ['all', '全部'],
      ['custom', '自定义日期'],
    ];
    const scopeInfo = el('p', undefined, 'lab-muted');
    const explain = () => {
      scopeInfo.textContent = {
        page: '全部跟随页面设置。',
        filters: '跟随页面日期与筛选，并叠加本板块条件；图种、维度独立。',
        independent: '使用本板块的日期，同时满足页面筛选和本板块条件。',
      }[draft.scope];
    };
    const scope = select(
      '数据范围',
      [
        ['filters', '跟随页面筛选，独立分析维度'],
        ['page', '全部跟随页面'],
        ['independent', '独立日期，叠加筛选'],
      ],
      draft.scope,
      (v) => {
        draft.scope = v;
        if (v === 'page') { q.filters = []; showFilters(); }
        explain();
      },
    );
    form.append(
      field('板块标题', draft.title, (v) => (draft.title = v)),
      select(
        '内容',
        [
          ['trend', '时间趋势'],
          ['chart', '分类图表'],
          ['table', '分类数据表'],
          ['metric', '指标数字'],
        ],
        draft.kind,
        (v) => (draft.kind = v),
      ),
      scope,
      select(
        '分析维度',
        [
          ...M.dimensions.map((k) => [
            k,
            window.BIFieldLabels.field({ grouping: getGrouping() }, k, M.labels[k]),
          ]),
          ...M.analysisColumns(s).map((c) => [c.id, c.label]),
        ],
        q.dimension,
        (v) => (q.dimension = v),
      ),
      select(
        '图表',
        [
          ['bar', '条形图'],
          ['column', '柱形图'],
          ['line', '折线图'],
          ['pie', '饼图'],
        ],
        q.chartType,
        (v) => (q.chartType = v),
      ),
      select(
        '图表指标',
        [
          ['quantity', '不良/不良数量'],
          ['rate', '有有效分母时的不良率'],
        ],
        q.metric,
        (v) => (q.metric = v),
      ),
      select(
        '数字板块指标',
        [
          ['records', '记录条数'],
          ['quantity', '不良/不良数量'],
          ['production', '匹配产量'],
          ['rate', '不良率'],
        ],
        draft.statMetric,
        (v) => (draft.statMetric = v),
      ),
      select(
        '分类显示',
        [
          ['5', 'Top 5＋其他'],
          ['10', 'Top 10＋其他'],
          ['20', 'Top 20＋其他'],
          ['50', 'Top 50＋其他'],
          ['0', '全部'],
        ],
        String(q.topN),
        (v) => (q.topN = Number(v)),
      ),
      select(
        '宽度',
        [
          ['1', '半宽'],
          ['2', '整行'],
        ],
        String(draft.width),
        (v) => (draft.width = Number(v)),
      ),
      field('内容区最大高度（px，200–900）', draft.height, (v) => (draft.height = v), 'number'),
      select('独立范围的时间', ranges, q.range, (v) => (q.range = v)),
      field(
        '独立开始日期',
        q.start,
        (v) => {
          q.start = v;
          q.range = 'custom';
        },
        'date',
      ),
      field(
        '独立结束日期',
        q.end,
        (v) => {
          q.end = v;
          q.range = 'custom';
        },
        'date',
      ),
      check('显示本板块', draft.enabled, (v) => (draft.enabled = v)),
    );
    function showFilters() {
      chips.replaceChildren();
      q.filters.forEach((f, i) =>
        chips.append(
          btn(
            filterCaption(f, s) + ' ×',
            () => {
              q.filters.splice(i, 1);
              showFilters();
            },
          ),
        ),
      );
    }
    const tools = el('div', undefined, 'lab-toolbar');
    tools.append(
      btn('设置此图筛选', () =>
        openCombinedFilters({
          title: '筛选此图 · ' + (draft.title || '分析板块'),
          applyLabel: '使用这些条件',
          query: draft.scope === 'independent' ? q :
            { ...q, range: pageQuery.range, start: pageQuery.start, end: pageQuery.end },
          linked: pageQuery.filters,
          linkedLabel: '跟随页面的条件',
          host: d,
          help: '可同时筛选多个表头。完成板块编辑后保存这些条件。',
          onApply: (filters) => {
            q.filters = filters;
            if (draft.scope === 'page' && filters.length) {
              draft.scope = scope.lastChild.value = 'filters';
              explain();
            }
            showFilters();
          },
        }),
      ),
      btn('取消', () => d.close()),
      btn(
        '完成并自动保存',
        async () => {
          try {
            if (source()?.id !== s.id || getPeriod() !== period || ensure().id !== schemeId)
              throw Error('分析范围已经变化，请重新打开编辑。');
            draft.query = P.portableQuery(q, s);
            P.panel(draft);
            P.effective(draft, pageQuery, s);
            mutate(() => {
              const target = current(),
                index = target.panels.findIndex((p) => p.id === panelId);
              if (index < 0) target.panels.push(draft);
              else target.panels[index] = draft;
            });
            d.close();
            await refresh(false);
          } catch (e) {
            error.textContent = e.message;
          }
        },
        true,
      ),
    );
    explain();
    showFilters();
    d.append(scopeInfo, form, chips, error, tools);
  }
  function move(id, delta) {
    const list = current().panels,
      index = list.findIndex((p) => p.id === id),
      target = index + delta;
    if (target < 0 || target >= list.length) return;
    mutate(() => {
      [list[index], list[target]] = [list[target], list[index]];
    });
    return refresh(false);
  }
  function remove(id) {
    const d = dialog('删除这个板块？');
    d.append(
      el('p', '只移除当前方案的板块，原始明细不会删除。'),
      btn('取消', () => d.close()),
      btn('删除板块', async () => {
        mutate(() => {
          current().panels = current().panels.filter((p) => p.id !== id);
        });
        d.close();
        await refresh(false);
      }),
    );
  }
  function duplicate(id) {
    mutate(() => {
      const list = current().panels,
        i = list.findIndex((p) => p.id === id),
        p = structuredClone(list[i]);
      p.id = uuid();
      p.title = p.title.slice(0, 112) + ' 副本';
      list.splice(i + 1, 0, p);
    });
    return refresh(false);
  }
  async function share() {
    const selected = ensure();
    const r = await call('panelsExport', {
      sourceId: source().id,
      schemeId: selected.id,
      panelState: state,
    });
    if (!r.cancelled)
      notice('方案已导出：' + r.file + '。包含配置和筛选，不含业务明细、下载路径或密钥。');
  }
  async function importScheme() {
    await flush();
    const token = lifecycle;
    const r = await call('panelsImport', { sourceId: source().id, signature });
    if (r.cancelled || token !== lifecycle) return;
    apply(r);
    await refresh(true);
    notice('已读取方案“' + r.imported + '”，原方案仍保留。');
  }
  function manage() {
    const active = ensure();
    if (!active) throw Error('请先选择数据源。');
    const d = dialog('管理分析方案'),
      error = el('p', undefined, 'lab-error');
    let name = active.name;
    const tools = el('div', undefined, 'lab-toolbar');
    tools.append(
      btn('更改名称', async () => {
        try {
          mutate(() => (ensure().name = name));
          d.close();
          await refresh(false);
        } catch (e) {
          error.textContent = e.message;
        }
      }),
      btn('复制当前方案', async () => {
        try {
          mutate(() => {
            const slot = state.sources[source().id],
              s = structuredClone(ensure());
            s.id = uuid();
            s.name = name.trim().slice(0, 70) + ' 副本';
            slot.schemes.push(s);
            slot.active = s.id;
          });
          d.close();
          await refresh(false);
        } catch (e) {
          error.textContent = e.message;
        }
      }),
      btn('新建空白方案', async () => {
        try {
          mutate(() => {
            const slot = state.sources[source().id],
              s = structuredClone(ensure());
            s.id = uuid();
            s.name = name.trim() || '新方案';
            Object.values(s.periods).forEach((v) => (v.panels = []));
            slot.schemes.push(s);
            slot.active = s.id;
          });
          d.close();
          await refresh(false);
        } catch (e) {
          error.textContent = e.message;
        }
      }),
      btn('分享当前方案', share),
      btn('读取方案文件', async () => {
        await importScheme();
        d.close();
      }),
    );
    tools.append(
      btn('删除当前方案', () => {
        if (state.sources[source().id].schemes.length === 1) {
          error.textContent = '至少保留一个方案；可新建空白方案后删除。';
          return;
        }
        const confirm = dialog('删除当前分析方案？');
        confirm.append(
          el('p', '会移除这个方案的配置，业务明细不变。'),
          btn('取消', () => confirm.close()),
          btn('确认删除', async () => {
            mutate(() => {
              const slot = state.sources[source().id];
              slot.schemes = slot.schemes.filter((s) => s.id !== slot.active);
              slot.active = slot.schemes[0].id;
            });
            confirm.close();
            d.close();
            await refresh(true);
          }),
        );
      }),
    );
    d.append(
      field('方案名称', name, (v) => (name = v)),
      check('显示页面四项汇总指标', active.showSummary, (v) => {
        mutate(() => (ensure().showSummary = v));
      }),
      tools,
      el('p', '配置位置：' + (file || '示例模式仅会话记忆'), 'lab-config-path'),
      el(
        'p',
        '可以替换该设置JSON，页面会自动重新读取；上次有效版本保存在同名 .last-good 文件。分享文件包含筛选值，请按内部资料管理。',
        'lab-muted',
      ),
      btn('重新读取配置', async () => {
        await load();
        d.close();
        await refresh(true);
      }),
      error,
      btn('完成', async () => {
        d.close();
        await refresh(false);
      }),
    );
  }
  function toolbar(body) {
    const s = ensure();
    if (!s) return;
    const bar = el('div', undefined, 'lab-panel-toolbar');
    bar.append(
      select(
        '分析方案',
        state.sources[source().id].schemes.map((s) => [s.id, s.name]),
        s.id,
        async (id) => {
          mutate(() => (state.sources[source().id].active = id));
          await refresh(true);
        },
      ),
      btn('新增板块', () => edit(), true),
      btn('管理与分享', manage),
    );
    const hint = el('span', undefined, 'lab-muted');
    hint.id = 'labPanelsSaved';
    bar.append(hint);
    body.append(bar);
    status();
  }
  function openDailyTrend(reportData, panelQuery, templateMap) {
    const config = getConfig();
    const fields = reportData.breakdown || {};
    const dimensions = [
      ['all', '全部'],
      ['employee', '责任人', fields.employeeField],
      ['process', '责任工序', fields.processField],
      ['reason', '判定原因', fields.reasonField],
    ];
    const dateRange = reportData.range;
    const request = {
      sourceId: reportData.sourceId,
      query: { ...panelQuery, range: 'custom', ...dateRange },
      ...(templateMap ? { templateMap } : {}),
    };
    const opener = document.activeElement;
    const d = dialog('按日不良趋势');
    d.className += ' lab-trend-explorer';
    d.setAttribute('aria-label', '按日不良趋势');
    const header = el('div', undefined, 'lab-trend-explorer-head');
    const title = d.firstChild;
    title.remove();
    header.append(title, btn('关闭趋势', () => d.close()));
    d.append(header, el('p', `${dateRange.start} 至 ${dateRange.end} · 沿用当前筛选`, 'lab-muted'));
    const controls = el('div', undefined, 'lab-trend-explorer-controls');
    const choices = el('div');
    choices.setAttribute('role', 'status');
    choices.className = 'lab-muted';
    const chartStatus = el('p', '', 'lab-muted');
    chartStatus.setAttribute('role', 'status');
    const surface = el('div', undefined, 'lab-panel-content');
    let dimension = dimensions[0], chosen = '', choiceVersion = 0, trendVersion = 0, timer;
    const roleField = select('趋势对象', dimensions.map(([id, label]) => [id, label]), dimension[0], changeDimension);
    const searchField = field('搜索对象', '', () => {});
    const lookup = searchField.lastChild;
    lookup.maxLength = 100;
    lookup.placeholder = '输入姓名、工号或关键词';
    const valueField = select('选定对象', [], '', (value) => {
      chosen = value;
      return readTrend();
    });
    const values = valueField.lastChild;
    controls.append(roleField, searchField, valueField);
    d.append(controls, choices, chartStatus, surface);
    d.onclose = () => {
      clearTimeout(timer);
      d.remove();
      opener?.focus();
    };
    lookup.oninput = () => {
      clearTimeout(timer);
      choiceVersion++;
      values.disabled = true;
      timer = setTimeout(readOptions, 220);
    };

    async function changeDimension(id) {
      dimension = dimensions.find(([key]) => key === id) || dimensions[0];
      chosen = lookup.value = '';
      choiceVersion++;
      clearTimeout(timer);
      values.replaceChildren();
      values.disabled = true;
      searchField.hidden = valueField.hidden = !dimension[2];
      choices.textContent = dimension[0] !== 'all' && !dimension[2]
        ? '当前来源未绑定「' + dimension[1] + '」表头。' : '';
      await readTrend();
      if (dimension[2]) await readOptions();
    }

    async function readOptions() {
      const current = ++choiceVersion;
      const search = lookup.value.trim();
      const key = dimension[2];
      if (!key || !d.isConnected) return;
      values.disabled = true;
      choices.textContent = '正在查找…';
      try {
        const result = await call('facets', { ...request, field: key, search, matchOp: 'contains' });
        if (current !== choiceVersion || !d.isConnected) return;
        values.replaceChildren();
        values.add(new Option('请选择' + dimension[1], ''));
        const rows = result.values.filter(({ value }) => value && value.length <= 512);
        for (const row of rows)
          values.add(new Option(`${row.label} · ${fmt(row.count)}条`, row.value));
        values.value = rows.some(({ value }) => value === chosen) ? chosen : '';
        values.disabled = !rows.length;
        choices.textContent = rows.length ? (result.more ? '还有更多结果，可输入关键词缩小范围。' : '')
          : '当前筛选没有匹配的' + dimension[1] + '。';
      } catch (e) {
        if (current === choiceVersion && d.isConnected) choices.textContent = e.message;
      }
    }

    async function readTrend() {
      const current = ++trendVersion;
      const [scope, label, key] = dimension;
      const value = chosen;
      surface.replaceChildren();
      if (scope !== 'all' && !value) {
        chartStatus.textContent = key ? '选定' + label + '后查看每天的不良数量。' : '';
        return;
      }
      chartStatus.textContent = '正在计算按日趋势…';
      try {
        const filters = request.query.filters;
        const query = M.query({
          ...request.query, metric: 'quantity',
          filters: key ? [...filters, { field: key, op: 'equals', values: [value], caseSensitive: true }] : filters,
        });
        const result = await call('analyze', {
          ...request, query, period: 'day', page: 1, productionId: config.productionSource,
        });
        if (current !== trendVersion || !d.isConnected) return;
        if (result.revision !== reportData.revision) throw Error('数据已更新，请关闭趋势并重新查询。');
        const points = result.trend || [];
        if (!points.length) {
          chartStatus.textContent = '当前条件没有可以绘制的业务日。';
          return;
        }
        const title = scope === 'all' ? '全部' : label + ' · ' + value;
        chartStatus.textContent = title + ' · ' + (result.metricLabel || '不良数量') + ' ' + fmt(result.quantity);
        drawChart(surface, {
          title, type: 'line', metric: 'quantity',
          data: points.map(({ label, quantity }) => ({ label, value: quantity })),
        }, {
          showTitle: false,
          bridgeMissing: true,
          motionKey: 'bi/daily-trend-explorer',
          inspect: result.metricLabel || '不良数量',
          pointAction(index) {
            const point = points[index];
            if (!openChartRows || !point?.rows || !point.start || !point.end) return;
            return () => openChartRows({ ...result, query }, title + ' · ' + point.label, [],
              { start: point.start, end: point.end }, null, { templateMap });
          },
        });
      } catch (e) {
        if (current === trendVersion && d.isConnected) chartStatus.textContent = e.message;
      }
    }
    return changeDimension('all');
  }
  function draw(node, tools, p, data, q, templateMap, trendActions) {
    if (trendActions && data.range)
      trendActions.append(btn('按日看趋势', () => openDailyTrend(data, q, templateMap)));
    if (data.empty) {
      node.append(el('p', data.message || '当前条件没有数据。', 'lab-empty'));
      return;
    }
    const trendGrain = p.kind === 'trend' && data.panelTrendPeriod === 'day' ? ' · 按日' : '';
    node.append(
      el(
        'p',
        `${data.range.start} 至 ${data.range.end} · ${data.recordCount}条 · ${p.scope === 'independent' ? '独立日期 · 叠加页面筛选' : p.scope === 'filters' ? '页面条件＋本板块条件' : '跟随页面'}${trendGrain}`,
        'lab-muted',
      ),
    );
    const content = el('div', undefined, 'lab-panel-content');
    content.inert = node.hasAttribute('data-layout-editing');
    if (p.kind === 'metric') {
      const value = {
        records: data.recordCount,
        quantity: data.quantity,
        production: data.production,
        rate: data.rate.value,
      }[p.statMetric];
      content.append(
        el('strong', p.statMetric === 'rate' ? pct(value) : fmt(value), 'lab-panel-number'),
      );
      content.append(
        el(
          'p',
          p.statMetric === 'rate'
            ? data.rate.reason || '对应范围不良件数 ÷ 匹配产量'
            : p.statMetric === 'quantity'
              ? data.metricLabel
              : p.statMetric === 'production'
                ? '匹配产量'
                : '记录条数',
          'lab-muted',
        ),
      );
    } else if (p.kind === 'table') {
      const table = el('table'),
        head = el('tr');
      ['分类', data.metricLabel, '不良率', '记录条数'].forEach((v) => head.append(el('th', v)));
      table.append(head);
      data.points.forEach((point) => {
        const row = el('tr');
        [point.label, fmt(point.quantity), pct(point.rate), fmt(point.rows)].forEach((v) =>
          row.append(el('td', v)),
        );
        table.append(row);
      });
      content.append(table);
    } else {
      const trend = p.kind === 'trend';
      const points = trend ? data.panelTrend || data.trend : data.points;
      const dimension = window.BIFieldLabels.field(data, q.dimension,
        M.labels[q.dimension] || source()?.columns.find((c) => c.id === q.dimension)?.label);
      const peaks = trend && q.metric === 'rate' ? peakRatePeriods(points) : [];
      if (peaks.length) content.append(el('p', '可计算时段中最高', 'lab-peak-tag rate'));
      const chart = {
        title: p.title || '分析',
        type: trend ? 'line' : q.chartType,
        metric: q.metric,
        data: points.map((point) => ({
          label: !trend && P.blankCategory(point) ? '未填写' + (dimension || '分类') : point.label,
          value: point[q.metric],
          ...(point.other ? { other: true } : {}),
          ...(peaks.includes(point) ? { highlight: 'rate' } : {}),
        })),
      };
      drawChart(content, chart, {
        showTitle: false,
        bridgeMissing: trend,
        motionKey: 'bi/' + p.id,
        inspect: q.metric === 'rate' ? '不良率' : data.metricLabel || '不良数量',
        pointAction(index) {
          const point = points[index];
          if (!openChartRows || !point || !point.rows || point.other) return;
          if (trend) {
            if (!point.start || !point.end) return;
            return () => openChartRows(data, point.label, [],
              { start: point.start, end: point.end }, null, { templateMap });
          }
          if (typeof point.key !== 'string') return;
          return () => openChartRows(data, point.label, [], data.range, null,
            { chartGroup: point.key, templateMap });
        },
      });
      const insight = P.chartInsight(p.kind, data, q, dimension);
      if (insight) {
        const note = el('p', undefined, 'lab-panel-insight');
        note.setAttribute('data-panel-insight', p.id);
        if (insight.summary) note.append(el('strong', insight.summary));
        if (insight.detail) note.append(el('span', insight.detail));
        node.append(note);
      }
    }
    node.append(content);
    if (['trend', 'chart'].includes(p.kind) && report)
      tools.append(btn(q.metric === 'rate' ? '将本板块的数量加入报告' : '将本板块加入报告',
        () => report(p, q, data)));
  }
  function mount(body, base) {
    layoutHandle?.destroy();
    const view = current();
    if (!view) return;
    const own = ++mounting,
      sourceId = source().id,
      s = source(),
      period = getPeriod(),
      productionId = getConfig().productionSource,
      templateMap = getTemplateMap(),
      baseQuery = base.query || query();
    const grid = el('div', undefined, 'lab-custom-panels');
    const toolbar = el('div', undefined, 'lab-layout-toolbar');
    toolbar.setAttribute('data-bi-layout-toolbar', '');
    if (view.panels.length && window.ChartLayout) body.append(toolbar);
    body.append(grid);
    if (!view.panels.length)
      grid.append(el('p', '点「添加分析内容」，选择想看的图表或数字。', 'lab-empty'));
    const work = [], cards = new Map();
    for (const p of view.panels) {
      const node = el('section', undefined, 'lab-panel lab-custom-panel');
      node.id = 'labAnalysisPanel-' + p.id;
      node.tabIndex = -1;
      node.setAttribute('data-panel-id', p.id);
      node.setAttribute('data-panel-kind', p.kind);
      const head = el('div', undefined, 'lab-custom-panel-head');
      head.append(el('h3', p.title || '分析板块'));
      const menu = el('details', undefined, 'lab-options lab-panel-menu');
      const tools = el('div', undefined, 'lab-panel-actions');
      for (const [label, fn] of [
        ['编辑', () => edit(p.id, baseQuery)],
        ['复制', () => duplicate(p.id)],
        ['前移', () => move(p.id, -1)],
        ['后移', () => move(p.id, 1)],
        ['删除', () => remove(p.id)],
      ])
        tools.append(btn(label, fn));
      menu.append(el('summary', '板块操作'), tools);
      const actions = el('div', undefined, 'lab-trend-panel-actions');
      if (p.enabled) {
        const count = p.scope === 'page' ? 0 : p.query.filters.length;
        const filter = btn(count ? '筛选此图 · ' + count : '筛选此图', () => filterPanel(p.id, baseQuery, s));
        filter.setAttribute('data-panel-filter', p.id);
        actions.append(filter);
      }
      actions.append(menu);
      const trendActions = p.id === 'trend' && p.kind === 'trend' && p.enabled ? actions : null;
      head.append(actions);
      node.append(head);
      grid.append(node);
      cards.set(p.id, { node, actions });
      if (!p.enabled) {
        node.append(el('p', '此板块已隐藏，编辑后可重新显示。', 'lab-muted'));
        continue;
      }
      try {
        const q = P.effective(p, baseQuery, s);
        if (q.filters.length) {
          const local = p.scope === 'page' ? [] : P.bindQuery(p.query, s).filters;
          const rules = local.length ? local : baseQuery.filters;
          const detail = el('details', undefined, 'lab-panel-filter-summary');
          const preview = rules.slice(0, 2).map(rule => filterCaption(rule, s, 2)).join('；');
          const extra = rules.length > 2 ? '（另 ' + (rules.length - 2) + ' 条）' : '';
          detail.append(el('summary', (local.length ? '此图条件　' : '页面条件　') + preview + extra));
          for (const [label, items] of [['页面', baseQuery.filters], ['此图', local]]) {
            if (items.length) detail.append(el('p', label + '　' +
              items.map(rule => filterCaption(rule, s, Infinity)).join('；')));
          }
          node.append(detail);
        }
        if (JSON.stringify(q) === JSON.stringify(baseQuery)) draw(node, tools, p, base, q, templateMap, trendActions);
        else {
          const loading = el('p', '正在计算本板块…', 'lab-muted');
          node.append(loading);
          work.push({ p, node, tools, q, loading, trendActions });
        }
      } catch (e) {
        node.append(el('p', e.message, 'lab-error'));
      }
    }
    let editing = false, original = null;
    const geometry = () => view.panels.map(({ id, width, height }) => ({ id, width, height }));
    function showLayout(reorder = false) {
      const items = view.panels.map((p) => {
        const { node, actions } = cards.get(p.id);
        node.setAttribute('data-width', String(p.width));
        node.style.setProperty('--lab-panel-height', p.height + 'px');
        if (editing) node.setAttribute('data-layout-editing', '');
        else node.removeAttribute('data-layout-editing');
        actions.hidden = editing;
        const content = node.querySelector('.lab-panel-content');
        if (content) content.inert = editing;
        if (reorder) grid.append(node);
        return { id: p.id, title: p.title || '分析板块', node, width: p.width, height: p.height };
      });
      layoutHandle = window.ChartLayout?.attach({ grid, items, editing, onChange: commit });
    }
    function commit(layout) {
      if (!editing || !grid.isConnected || current() !== view) return;
      mutate(() => P.applyLayout(view, layout));
      showLayout(true);
    }
    function finish() {
      editing = false;
      original = null;
      showLayout();
      showTools();
      toolbar.firstChild.focus();
    }
    function showTools() {
      toolbar.replaceChildren();
      const toggle = btn(editing ? '完成布局' : '调整布局', async () => {
        if (editing) {
          await flush();
          if (grid.isConnected) finish();
          return;
        }
        original = geometry();
        editing = true;
        showLayout();
        showTools();
        toolbar.firstChild.focus();
      }, editing);
      toggle.setAttribute('aria-pressed', String(editing));
      toolbar.append(toggle);
      if (editing) toolbar.append(btn('撤销本次调整', async () => {
        if (JSON.stringify(original) !== JSON.stringify(geometry())) commit(original);
        await flush();
        if (grid.isConnected) finish();
      }), el('span', '拖动标题把手换位置，拖动底角调大小。', 'lab-muted'));
    }
    showLayout();
    if (view.panels.length && window.ChartLayout) showTools();
    (async () => {
      for (const task of work) {
        if (own !== mounting || !task.node.isConnected) return;
        try {
          const data = await call('analyze', {
            sourceId,
            productionId,
            period,
            query: task.q,
            page: 1,
            ...(templateMap ? { templateMap } : {}),
          });
          if (own !== mounting || !task.node.isConnected) return;
          task.loading.remove();
          draw(task.node, task.tools, task.p, data, task.q, templateMap, task.trendActions);
        } catch (e) {
          if (own === mounting && task.node.isConnected) task.loading.textContent = e.message;
        }
      }
    })();
  }
  async function poll() {
    if (!state || generation !== saved || writing) return;
    const token = lifecycle,
      r = await call('panelsLoad');
    if (token !== lifecycle || generation !== saved || writing) return;
    if (r.warning) {
      warning = r.warning;
      writable = false;
      status();
      return;
    }
    if (r.signature !== signature) {
      apply(r);
      await refresh(true);
      notice('已应用外部替换的分析配置。');
    } else {
      writable = r.writable;
      warning = '';
      status();
    }
  }
  return Object.freeze({
    load,
    flush,
    localQuery,
    query,
    setQuery,
    reference,
    inheritedFilters,
    reportFilterChoices,
    reportChartSelection,
    setReference,
    toolbar,
    quickAdd,
    mount,
    poll,
    assertValid() {
      const currentQuery = query();
      if (bindingError) throw Error(bindingError);
      return currentQuery;
    },
    showSummary: () => ensure()?.showSummary !== false,
    invalidate: () => {
      mounting++;
      layoutHandle?.destroy();
      layoutHandle = null;
    },
    clear() {
      lifecycle++;
      mounting++;
      layoutHandle?.destroy();
      layoutHandle = null;
      clearTimeout(timer);
      state = null;
      signature = '';
      generation = saved = 0;
      writing = null;
      warning = '';
      bindingError = '';
    },
  });
};
