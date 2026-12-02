'use strict';
window.createHomeStudio = ({
  api,
  getContext,
  onNavigate,
  onAction,
  onFunctionSearch,
  onAnalysisTab,
  onChartFilters,
  onSyncAnalysis,
  onWaitForAnalysis,
}) => {
  const Q = window.WorkspaceQuery;
  const M = window.AnalysisStudio;
  let currentRoute = 'home';
  const model = window.HomeWorkspaces,
    G = window.HomeGraphics,
    ADDRESS = { scope: 'module', module: 'home-workspaces-v2' },
    LAYOUTS = { scope: 'module', module: 'home-chart-layouts' },
    SOURCE = { scope: 'module', module: 'home-data-source' },
    BI_COLUMNS = { scope: 'module', module: 'home-bi-columns' },
    NAV = { scope: 'global', module: 'home-navigation' };
  const periodNames = {
    day: ['每日', '本日', '上日'],
    week: ['每周', '本周', '上周'],
    month: ['每月', '本月', '上月'],
  };
  const priorLabels = { day: '上一日', week: '上一周', month: '上一月' };
  const saveLabels = { saved: '布局已保存', pending: '配置待保存', saving: '正在保存', failed: '未保存 · 请重试' };
  const navigationGroups = new Map();
  const navigationRoutes = new Map();
  const navigationIcons = {
    home: 'home',
    'bi-center': 'chart',
    'label-studio': 'label',
    'legacy-entry': 'scan',
    'legacy-records': 'records',
    'legacy-followup': 'clock',
    'legacy-appearance': 'layout',
    security: 'shield',
  };
  const groupIcons = { records: 'records', analysis: 'chart', data: 'folder', system: 'gear' };
  const groupIndexRoutes = { analysis: 'analysis-hub', data: 'data-center', system: 'settings-hub' };
  let navigationMode = '',
    activeNavigationButton = null,
    renderedNavigationSettings = null,
    renderedPath = '';
  const $ = (id) => document.getElementById(id),
    node = (tag, cls, text) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text !== undefined) e.textContent = text;
      return e;
    };
  const button = (label, fn, cls = '') => {
    const b = node('button', 'hs-button ' + cls, label);
    b.type = 'button';
    b.onclick = fn;
    return b;
  };
  const icon = (name) => {
    const paths = {
      plus: 'M8 2v12M2 8h12',
      search: 'M7 2a5 5 0 1 0 0 10A5 5 0 0 0 7 2Zm4 9 4 4',
      scan: 'M2 6V2h4m4 0h4v4M2 10v4h4m4 0h4v-4M5 5v6m3-6v6m3-6v6',
      records: 'M3 1h10v14H3ZM6 4h4M6 7h4M6 10h4',
      home: 'M2 7.5 8 2l6 5.5V14H2ZM6 14V9h4v5',
      label: 'M2 2h6l6 6-6 6-6-6Zm3 3h.1',
      shield: 'M8 1 3 3v4c0 3 2 5 5 7 3-2 5-4 5-7V3Z',
      cube: 'm8 1 6 3.5v7L8 15l-6-3.5v-7Zm-6 3.5 6 3.5 6-3.5M8 8v7',
      clock: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2Zm0 2v4l3 2',
      check: 'M2 8l4 4 8-8',
      chart: 'M2 14h12M4 11V7m4 4V2m4 9V5',
      gear: 'M2 4h12M2 8h12M2 12h12M5 2v4m6 0v4m-6 0v4',
      folder: 'M2 4h5l2 2h5v8H2ZM2 4V2h5l2 2',
      refresh: 'M13 5A6 6 0 1 0 14 10M13 1v4H9',
      download: 'M8 1v9m-4-4 4 4 4-4M2 11v4h12v-4',
      save: 'M2 2h10l2 2v10H2Zm3 0v4h6V2M5 10h6v4',
      filter: 'M2 4h12l-4.5 5.5v4l-3 1.5v-5.5Z',
      more: 'M3 8h.1m4.9 0h.1m4.9 0h.1',
      layout: 'M2 2h12v12H2ZM2 6h12M9 6v8',
      chevron: 'm5 3 5 5-5 5',
    };
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [k, v] of Object.entries({
      viewBox: '0 0 16 16',
      width: 16,
      height: 16,
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 1.6,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    }))
      s.setAttribute(k, v);
    const p = document.createElementNS(s.namespaceURI, 'path');
    p.setAttribute('d', paths[name] || paths.chart);
    s.append(p);
    return s;
  };
  const ib = (label, name, fn, cls = '') => {
    const b = button(label, fn, cls);
    b.prepend(icon(name));
    return b;
  };
  function iconAction(label, name, fn) {
    const control = button('', fn, 'hs-icon-action');
    control.setAttribute('aria-label', label);
    control.dataset.tooltip = label;
    control.append(icon(name));
    return control;
  }
  let resizeFrame = 0,
    observedWidth = 0,
    observedHeight = 0;
  let arrangingPanels = false;
  let chartLayouts = { views: [] };
  let layoutControls = null;
  let saveStatus = 'saved';
  let settingsVisible = false;
  let homeColumns = { sources: {} };
  let data = model.defaults(),
    sourcePreference = { mode: 'auto', channel: 'auto', dailyScope: '', employee: '' },
    nav = { expanded: ['records', 'analysis', 'data', 'system'] },
    ready = false,
    opening = null,
    generation = 0,
    ticket = 0,
    report = null,
    error = '',
    busy = false,
    pendingRange = null,
    settingsTab = 'analysis',
    queryTimer = null,
    detailTicket = 0;
  const temporary = new Map();
  const transient = () => {
    if (!temporary.has(data.activeId))
      temporary.set(data.activeId, {
        search: '',
        page: 1,
        periodOverview: true,
        periodAnchor: '',
        previousPeriod: false,
        biSelection: null,
        extraOpen: false,
        sort: { ...(active()?.sort || Q.defaultSort()) },
      });
    return temporary.get(data.activeId);
  };
  const active = () => data.views.find((v) => v.id === data.activeId);
  function syncsBi(result = report) {
    const mode = getContext().dataSourceMode;
    if (!M || !onSyncAnalysis || mode === 'records' || sourcePreference.mode === 'records' ||
        !['studio', 'auto'].includes(sourcePreference.channel)) return false;
    if (result?.primary?.source === 'bi' && result.biSource?.channel && result.biSource.channel !== 'studio')
      return false;
    return mode === 'bi' || sourcePreference.mode === 'bi' ||
      (result?.primary?.source === 'bi' && result.biSource?.channel === 'studio');
  }
  const linkedScope = () => syncsBi() ? transient().biSelection : null;
  function canEditChartFilters() {
    const bi = report?.biSource;
    return Boolean(onChartFilters && syncsBi() && report?.primary?.source === 'bi' &&
      bi?.channel === 'studio' && (bi.sourceId || bi.analysisLink?.sourceId));
  }
  async function editChartFilters(event) {
    if (busy || !canEditChartFilters()) return;
    const invoker = event?.currentTarget;
    if (invoker) invoker.disabled = true;
    const bi = report.biSource;
    $('hsDetail')?.close();
    try {
      await onChartFilters({
        sourceId: bi.sourceId || bi.analysisLink.sourceId,
        period: bi.analysisLink?.period || grain(),
        range: bi.range,
        host: $('hsChartFilterDialogs'),
      }, async () => {
        transient().page = 1;
        await refresh();
        requestAnimationFrame(() => $('hsChartFilters')?.focus({ preventScroll: true }));
      });
    } catch (failure) {
      error = failure.message;
      showError();
    } finally {
      if (invoker) invoker.disabled = false;
    }
  }
  const grain = () => linkedScope()?.period || active().grain;
  function pastPeriod() {
    const linked = linkedScope();
    return linked ? linked.query.range === M.calendarRange(linked.period, true) : transient().previousPeriod;
  }
  function applyBiDate(period, dates) {
    const t = transient();
    const before = t.biSelection;
    t.biSelection = { period, query: dates };
    t.page = 1;
    return refresh({ sync: { period, dates, before } });
  }
  const client = window.createModuleStateClient({
    api,
    onStatus: (value) => {
      saveStatus = value;
      const e = $('hsSaveState');
      if (e) {
        e.textContent = saveLabels[value];
        e.dataset.state = value;
      }
    },
    onError: (e) => {
      error = e.message;
      showError();
    },
  });
  const localToday = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const shift = (d, n) => {
    const x = new Date(d + 'T00:00:00Z');
    x.setUTCDate(x.getUTCDate() + n);
    return x.toISOString().slice(0, 10);
  };
  function scope() {
    const v = active(),
      cat = getContext().catalog || {},
      today = localToday();
    const { start, end } = Q.resolve(
      {
        range: v.range,
        start: v.start,
        end: v.end,
        datasetId: v.datasetId,
        grain: grain(),
        sort: v.sort,
      },
      today,
      v.range === 'all' && report?.biSource?.range
        ? {
            start: [cat.dateRange?.start || today, report.biSource.range.start].sort()[0],
            end: [cat.dateRange?.end || today, report.biSource.range.end].sort().at(-1),
          }
        : cat.dateRange,
    );
    const q = transient();
    const anchor = q.previousPeriod && !linkedScope()
      ? M?.calendarRangeEnd(M.calendarRange(grain(), true)) || '' : q.periodAnchor;
    return {
      start,
      end,
      datasetId: v.datasetId || cat.datasets?.[0]?.id || '',
      filters: { ...v.filters },
      grain: grain(),
      periodOverview: q.periodOverview,
      ...(q.periodOverview && anchor ? { periodAnchor: anchor } : {}),
      search: q.search,
      page: q.page,
      pageSize: 10,
      sort: { ...q.sort },
    };
  }
  function dirty() {
    if (!ready) return;
    client.change(ADDRESS, model.validate(data));
  }
  function showError() {
    const e = $('hsError');
    if (e) {
      e.hidden = !error;
      e.textContent = error;
    }
  }
  async function init() {
    if (ready) return true;
    if (opening) return opening;
    const epoch = generation;
    opening = (async () => {
      try {
        const [row, n, source, columns, layout] = await Promise.all([
          client.open(ADDRESS),
          client.open(NAV),
          client.open(SOURCE),
          client.open(BI_COLUMNS),
          client.open(LAYOUTS),
        ]);
        if (epoch !== generation) return false;
        if (row.corrupt || n.corrupt || source.corrupt || columns.corrupt || layout.corrupt)
          throw Error('首页配置损坏，请先从配置备份恢复；业务数据未改变。');
        data = model.validate(row.data);
        if (!row.revision) {
          const previous = await api('readModuleState', {
            scope: 'module',
            module: 'home-workspaces',
          });
          if (previous.corrupt) throw Error('旧分析方案损坏，请先恢复配置，原内容未覆盖。');
          if (previous.revision) {
            data = model.validate(previous.data);
            client.change(ADDRESS, data);
            await client.flush();
          }
        }
        nav = n.data;
        chartLayouts = layout.data || { views: [] };
        homeColumns = columns.data || { sources: {} };
        sourcePreference = {
          ...source.data,
          ...(['bi', 'records'].includes(getContext().dataSourceMode)
            ? { mode: getContext().dataSourceMode }
            : {}),
        };
        ready = true;
        error = '';
        return true;
      } catch (e) {
        if (epoch === generation) {
          error = '首页配置未恢复：' + e.message;
          ready = false;
          render();
        }
        return false;
      } finally {
        if (epoch === generation) opening = null;
      }
    })();
    return opening;
  }
  function ensureDOM() {
    if ($('homeStudio')) return;
    const home = document.querySelector('[data-page="home"]');
    home.prepend(node('div', 'home-studio'));
    home.firstElementChild.id = 'homeStudio';
    new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = $('homeStudio');
      if (!report || busy || !getContext().unlocked ||
          (Math.abs(width - observedWidth) < 4 && Math.abs(height - observedHeight) < 4)) return;
      observedWidth = width;
      observedHeight = height;
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => {
        if (report && !busy && getContext().unlocked) renderData();
      });
    }).observe($('homeStudio'));
    const oldIds = ['dashboard', 'homeWorkspace', 'homeMain', 'homeAside'];
    for (const id of oldIds)
      if ($(id))
        $(id)
          .closest(id === 'dashboard' ? '.dashboard' : '.workflow-intro,.directory-layout')
          ?.setAttribute('hidden', '');
    const aside = node('nav', 'hs-nav');
    aside.id = 'hsNavigation';
    aside.setAttribute('aria-label', '首页功能导航');
    $('primaryNavigation').after(aside);
    const top = node('div', 'hs-global-tools');
    top.id = 'hsGlobalTools';
    const label = node('label', 'hs-global-search');
    label.append(icon('search'));
    const input = node('input');
    input.type = 'search';
    input.id = 'hsSearch';
    input.placeholder = '搜索SN、异常、跟进负责人…';
    input.setAttribute('aria-label', '搜索当前分析方案');
    input.oninput = () => {
      if (!ready) return;
      transient().search = input.value;
      transient().page = 1;
      clearTimeout(queryTimer);
      queryTimer = setTimeout(() => refresh(), 250);
    };
    label.append(input);
    top.append(label);
    $('toolbarImport').before(top);
    const dialog = node('dialog', 'hs-dialog');
    dialog.id = 'hsDetail';
    document.body.append(dialog);
    const filterDialogs = node('div');
    filterDialogs.id = 'hsChartFilterDialogs';
    home.append(filterDialogs);
    dialog.addEventListener('close', () => {
      if (!dialog.open) {
        detailTicket++;
        dialog.replaceChildren();
        $(dialog.dataset.returnFocus)?.focus();
        delete dialog.dataset.returnFocus;
      }
    });
  }
  function renderNav() {
    const navRoot = $('hsNavigation');
    if (!navRoot) return;
    const directory = window.WorkbenchNavigation;
    const mode = getContext().dataSourceMode || 'auto';
    const groups = directory.groupsFor(mode);
    const modeChanged = navigationMode !== mode;
    if (modeChanged) {
      navigationMode = mode;
      buildSidebar(navRoot, groups, directory, mode);
    }
    const activeRoute = currentRoute === 'analysis-studio' || Object.hasOwn(directory.biSections, currentRoute)
      ? 'bi-center'
      : currentRoute;
    const activeButton = navigationRoutes.get(activeRoute);
    if (activeButton !== activeNavigationButton) {
      activeNavigationButton?.removeAttribute('aria-current');
      activeNavigationButton = activeButton;
      activeNavigationButton?.setAttribute('aria-current', 'page');
    }
    if (modeChanged || renderedNavigationSettings !== nav) {
      renderedNavigationSettings = nav;
      for (const [id, { details }] of navigationGroups) details.open = nav.expanded.includes(id);
    }
    for (const { details, routes, shortcut, shortcutRoute } of navigationGroups.values()) {
      const exact = activeRoute === shortcutRoute;
      const current = exact || routes.includes(activeRoute);
      if (current) {
        details.dataset.currentGroup = shortcut.dataset.currentGroup = 'true';
        if (exact) shortcut.setAttribute('aria-current', 'page');
        else shortcut.removeAttribute('aria-current');
      } else {
        delete details.dataset.currentGroup;
        delete shortcut.dataset.currentGroup;
        shortcut.removeAttribute('aria-current');
      }
    }
    renderGlobalTools(mode);
    renderDashboardPath(groups, mode);
  }
  function navigationButton(label, iconName, route, cls) {
    const item = button('', () => onNavigate(route), cls);
    item.title = label;
    item.setAttribute('aria-label', label);
    item.append(icon(iconName), node('span', 'hs-nav-label', label));
    return item;
  }
  function buildSidebar(navRoot, groups, directory, mode) {
    navRoot.replaceChildren();
    navigationGroups.clear();
    navigationRoutes.clear();
    const home = navigationButton('首页分析', navigationIcons.home, 'home', 'hs-nav-home hs-nav-primary');
    const compact = node('div', 'hs-nav-compact');
    navigationRoutes.set('home', home);
    navRoot.append(home);
    for (const [id, title, ids] of groups) {
      if (ids.length === 1) {
        const [route] = ids;
        const item = navigationButton(directory.getRoute(route).title, navigationIcons[route] || groupIcons[id],
          route, 'hs-nav-primary hs-nav-route');
        navigationRoutes.set(route, item);
        navRoot.append(item);
        continue;
      }
      const details = node('details', 'hs-nav-group');
      const sum = node('summary', '', title);
      sum.append(icon('chevron'));
      details.append(sum);
      for (const route of ids) {
        const info = directory.getRoute(route);
        const b = navigationButton(info.title, navigationIcons[route] || groupIcons[id], route, 'hs-nav-route');
        navigationRoutes.set(route, b);
        details.append(b);
      }
      const indexRoute = groupIndexRoutes[id];
      const shortcutRoute = indexRoute && directory.allows(indexRoute, mode) ? indexRoute : ids[0];
      const shortcutLabel = shortcutRoute === indexRoute ? title : directory.getRoute(shortcutRoute).title;
      const shortcut = navigationButton(shortcutLabel, groupIcons[id], shortcutRoute, 'hs-nav-compact-item');
      navigationGroups.set(id, { details, routes: ids, shortcutRoute, shortcut });
      details.ontoggle = () => {
        if (!ready || navigationGroups.get(id)?.details !== details ||
            details.open === nav.expanded.includes(id)) return;
        nav.expanded = details.open
          ? [...nav.expanded, id]
          : nav.expanded.filter((k) => k !== id);
        client.change(NAV, nav);
      };
      navRoot.append(details);
      compact.append(shortcut);
    }
    if (compact.children.length) navRoot.append(compact);
  }
  function renderDashboardPath(groups, mode) {
    const path = $('dashboardPath');
    if (!path) return;
    const directory = window.WorkbenchNavigation;
    const route = directory.getRoute(currentRoute);
    const key = getContext().unlocked && route ? mode + ':' + currentRoute : '';
    if (renderedPath === key && path.hidden === !key) return;
    renderedPath = key;
    path.replaceChildren();
    path.hidden = !key;
    if (path.hidden) return;

    const title =
      currentRoute === 'home' ? '首页分析' :
        currentRoute === 'analysis-studio' ? 'BI工作台' : route.title;
    const current = node('span', 'dashboard-path-current', title);
    current.setAttribute('aria-current', 'page');
    if (currentRoute === 'home') {
      path.append(current);
      return;
    }
    const navGroup = groups.find(([, , routes]) => routes.includes(currentRoute)) ||
      (mode === 'bi' && route.group === 'analysis' ? groups.find(([id]) => id === 'analysis') : null);
    const navId = currentRoute === 'analysis-studio' ? 'bi-center' : currentRoute;
    const siblings = (navGroup?.[2] || []).filter((id) => id !== navId);
    const home = node('button', 'dashboard-path-link', '首页分析');
    home.type = 'button';
    home.onclick = () => onNavigate('home');
    path.append(home);
    const separator = () => {
      const arrow = icon('chevron');
      arrow.classList.add('dashboard-path-separator');
      return arrow;
    };
    if (navGroup) {
      path.append(separator());
      if (siblings.length) {
        const menu = node('details', 'dashboard-path-menu');
        const trigger = node('summary', 'dashboard-path-link', navGroup[1]);
        trigger.append(icon('chevron'));
        const list = node('ul', 'dashboard-path-options');
        for (const id of siblings) {
          const entry = node('li');
          const button = node('button', 'dashboard-path-option', directory.getRoute(id).title);
          button.type = 'button';
          button.onclick = () => {
            menu.open = false;
            onNavigate(id);
          };
          entry.append(button);
          list.append(entry);
        }
        menu.append(trigger, list);
        menu.onkeydown = (event) => {
          if (event.key === 'Escape' && menu.open) {
            event.preventDefault();
            menu.open = false;
            trigger.focus({ preventScroll: true });
          }
        };
        path.append(menu);
      } else path.append(node('span', 'dashboard-path-section', navGroup[1]));
    }
    path.append(separator(), current);
  }

  function renderGlobalTools(mode) {
    const top = $('hsGlobalTools');
    if (!top) return;
    const search = $('hsSearch');
    const field = search.closest('label');
    field.hidden = Boolean(report?.primary?.source === 'bi' && report.biSource?.sharedAnalysis);
    if (top.dataset.homeMode !== mode) {
      top.replaceChildren(field);
      if (mode === 'bi')
        top.append(ib('BI数据与导入', 'folder', () => onAnalysisTab('sources'), 'primary'));
      else if (mode === 'records')
        top.append(ib('新建记录', 'plus', () => onNavigate('legacy-entry'), 'primary'));
      top.dataset.homeMode = mode;
    }
    search.placeholder = mode === 'bi' ? '搜索编号、不良项、责任员工' : '搜索SN、异常、跟进负责人';
  }
  function selectControl(label, values, value, fn) {
    const wrap = node('label', 'hs-control'),
      text = node('span', '', label),
      s = node('select');
    s.setAttribute('aria-label', label);
    for (const [v, t] of values) {
      const o = new Option(t, v);
      s.add(o);
    }
    s.value = value;
    s.onchange = () => fn(s.value);
    wrap.append(text, s);
    return wrap;
  }
  function render() {
    // The tab strip is appended before the content canvas. Any unexpected
    // error in between used to leave a completely blank page with no message
    // and an unhandled rejection. Always fall back to a readable retry state.
    try {
      renderHome();
      const filterContent = $('hsFilterContent');
      if (filterContent && $('hsDetail')?.open && !busy) {
        filterContent.replaceChildren();
        renderFilterPanel(filterContent);
      }
    } catch (failure) {
      // Keep the underlying data error visible: it is often the real cause and
      // must not be replaced by the secondary rendering exception.
      const detail = failure?.message || String(failure);
      const previous = error && !error.startsWith('界面渲染失败') ? error + '；' : '';
      const message = `界面渲染失败：${previous}${detail}`;
      error = message;
      const host = $('homeStudio') || document.querySelector('[data-page="home"]');
      if (host) {
        host.replaceChildren();
        host.append(
          node('div', 'hs-starting', message),
          button('重新读取配置', () => {
            load().catch(() => {});
          }),
        );
      }
    }
  }
  function saveChartLayout(viewId, cards) {
    const views = chartLayouts.views.filter((view) => view.id !== viewId && data.views.some((v) => v.id === view.id));
    if (cards) views.push({ id: viewId, cards });
    chartLayouts = model.chartLayouts({ views });
    client.change(LAYOUTS, chartLayouts);
  }
  function redrawHomeLayout(focusId) {
    const scroll = $('hsContent')?.scrollTop || 0;
    render();
    if ($('hsContent')) $('hsContent').scrollTop = scroll;
    if (focusId) $(focusId)?.focus({ preventScroll: true });
  }
  function startLayout() {
    arrangingPanels = true;
    redrawHomeLayout('hsArrangePanels');
  }
  function renderHome() {
    layoutControls?.destroy();
    layoutControls = null;
    ensureDOM();
    renderNav();
    const root = $('homeStudio');
    root.replaceChildren();
    if (!ready) {
      root.append(
        node('div', 'hs-starting', error || '正在恢复分析方案…'),
        button('重新读取配置', () => load()),
      );
      return;
    }
    root.classList.toggle('settings-closed', !settingsVisible);
    root.classList.add('hs-data-home');
    root.dataset.density = active().density;
    const tabs = node('div', 'hs-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', '分析方案标签');
    for (const v of data.views.filter((v) => v.open)) {
      const tab = node('div', 'hs-tab-wrap');
      const b = ib(v.name, 'folder', () => switchView(v.id), 'hs-tab');
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(v.id === data.activeId));
      b.dataset.homeTab = v.id;
      const close = button('×', () => closeView(v.id), 'hs-tab-close');
      close.setAttribute('aria-label', '关闭标签 ' + v.name);
      tab.classList.toggle('selected', v.id === data.activeId);
      tab.append(b, close);
      tabs.append(tab);
    }
    tabs.append(ib('新建分析方案', 'plus', () => newView(), 'hs-new-tab'));
    root.append(tabs);
    const canvas = node('div', 'hs-canvas'),
      main = node('div', 'hs-content'),
      settings = node('aside', 'hs-settings');
    main.id = 'hsContent';
    settings.setAttribute('aria-label', '当前分析方案设置');
    const heading = node('header', 'hs-heading hs-headline'),
      identity = node('div', 'hs-heading-copy');
    identity.append(node('h1', '', '质量概览'));
    const periodTools = renderPeriodTools(identity);
    if (canEditChartFilters()) {
      const filters = ib('筛选首页图表', 'filter', editChartFilters);
      filters.id = 'hsChartFilters';
      filters.setAttribute('aria-haspopup', 'dialog');
      filters.disabled = busy;
      periodTools.append(filters);
    }
    const tools = node('div', 'hs-heading-actions');
    const filterTool = iconAction('筛选与日期', 'filter', openHomeFilters);
    filterTool.id = 'hsFilterTool';
    filterTool.setAttribute('aria-haspopup', 'dialog');
    const more = iconAction('更多工具', 'more', openHomeTools);
    more.id = 'hsMoreTool';
    more.setAttribute('aria-haspopup', 'dialog');
    const edit = iconAction('调整图表布局', 'layout', startLayout);
    edit.id = 'hsEditLayout';
    tools.append(
      filterTool,
      iconAction('刷新看板', 'refresh', () => refresh()),
      ...(!arrangingPanels ? [edit] : []),
      more,
    );
    if (arrangingPanels) {
      const arrange = button('完成布局', async () => {
        try {
          await client.flush();
          arrangingPanels = false;
          redrawHomeLayout('hsEditLayout');
        } catch (e) {
          error = e.message;
          showError();
        }
      });
      arrange.id = 'hsArrangePanels';
      const reset = button('还原布局', () => {
        saveChartLayout(data.activeId, null);
        redrawHomeLayout('hsArrangePanels');
      });
      reset.id = 'hsResetLayout';
      reset.disabled = !chartLayouts.views.some((view) => view.id === data.activeId);
      tools.append(reset, arrange);
    }
    heading.append(identity, tools);
    main.append(heading);
    const alert = node('div', 'hs-error');
    alert.id = 'hsError';
    alert.setAttribute('role', 'alert');
    alert.hidden = !error;
    alert.textContent = error;
    main.append(alert);
    const summary = node('div', 'hs-summary-grid');
    const cards = node('section', 'hs-kpi-strip');
    cards.id = 'hsMetrics';
    cards.setAttribute('aria-label', '关键指标');
    summary.append(cards);
    main.append(summary);
    const biStatus = node('div', 'hs-bi-scope-status');
    biStatus.id = 'hsBiScopeStatus';
    biStatus.hidden = true;
    main.append(biStatus);
    const grid = node('div', 'hs-chart-grid hs-primary-grid');
    grid.id = 'hsChartGrid';
    const extra = node('details', 'hs-workspace-details');
    extra.open = arrangingPanels || transient().extraOpen;
    extra.ontoggle = () => {
      if (!arrangingPanels && extra.isConnected) transient().extraOpen = extra.open;
      if (extra.open && extra.isConnected && report && !busy) renderData();
    };
    extra.append(node('summary', '', '更多分析'));
    const lower = node('div', 'hs-chart-grid hs-extra-grid');
    const otherMetrics = node('div', 'hs-aux-metrics');
    otherMetrics.id = 'hsOtherMetrics';
    extra.append(otherMetrics, lower);
    const titles = {
      trend: ['异常数量趋势', transient().periodOverview ? '按所选周期汇总，点数值查看明细' : '双轴：异常条数 / 检验不良件数'],
      issues: ['异常占比', '各类型记录条数 ÷ 当前筛选总记录条数'],
      process: ['工序异常分布', '按异常记录条数'],
      records: ['异常明细', '与当前工作区筛选一致'],
      owners: ['跟进负责人 Top10', '关联条数，不作责任判定'],
      comparison: transient().periodOverview
        ? ['本期与上期', '按所选周期比较异常记录数']
        : ['异常条数同期对比', '同长上期按周期顺序对齐'],
      time: ['报检班别分布', '只使用明确的报检班别字段'],
    };
    if (getContext().dataSourceMode === 'bi' || report?.primary?.source === 'bi')
      Object.assign(titles, {
        trend: ['不良数量趋势', '点击数据点查看该期间明细'],
        issues: ['不良占比', '各不良项数量 ÷ 当前筛选总不良数量'],
        process: [
          'BI' + window.BIFieldLabels.process(report?.biSource) + '分布',
          report?.biSource?.grouping?.sourceColumn
            ? '表头 · ' + report.biSource.grouping.sourceColumn + ' ｜ 按不良数量'
            : '按不良数量',
        ],
        records: ['BI来源明细', '与当前BI筛选一致，正式记录仍独立保存'],
        owners: ['BI责任员工 Top10', '仅作记录关联，不推定操作责任'],
        comparison: transient().periodOverview
          ? ['本期与上期', '显示两期不良数量和数据覆盖']
          : ['BI数量同期对比', '仅对前后来源完整的范围比较'],
        time: ['BI报检班别分布', '不推断责任班别'],
      });
    const panelGroup = {
      trend: 'trend',
      comparison: 'trend',
      issues: 'dist',
      process: 'dist',
      owners: 'rank',
      time: 'rank',
      records: 'detail',
    };
    const savedCards = chartLayouts.views.find((view) => view.id === data.activeId)?.cards;
    const orderedCards = model.visibleChartCards(active().panels, savedCards);
    const layoutItems = [];
    if (arrangingPanels) main.append(node('p', 'hs-layout-guide',
      '拖动把手换位置，拖动底角调大小。前两张放在首页，其余收在「更多分析」。'));
    if (arrangingPanels || savedCards) {
      grid.classList.add('hs-custom-grid');
      lower.classList.add('hs-custom-grid');
    }
    for (const [index, card] of orderedCards.entries()) {
      const key = card.id;
      const panel = node('section', 'hs-panel hs-panel-' + key);
      panel.dataset.homePanel = key;
      panel.dataset.columnSpan = String(card.width);
      panel.dataset.panelGroup = panelGroup[key] || 'detail';
      const header = node('header', 'hs-panel-heading');
      const text = node('div');
      text.append(node('h2', '', titles[key][0]), node('small', '', titles[key][1]));
      header.append(text);
      if (!arrangingPanels && key === 'trend' && !transient().periodOverview && !report?.biSource?.sharedAnalysis)
        header.append(
          selectControl(
            '趋势周期',
            [
              ['day', '按日'],
              ['week', '按周'],
              ['month', '按月'],
            ],
            active().grain,
            (v) => {
              active().grain = v;
              dirty();
              refresh();
            },
          ),
        );
      panel.append(header);
      const body = node('div', 'hs-panel-body');
      body.id = 'hsPanel-' + key;
      body.inert = arrangingPanels;
      if (card.height) {
        body.dataset.layoutHeight = String(card.height);
        body.style.blockSize = card.height + 'px';
      }
      panel.append(body);
      const onFront = savedCards ? index < 2 : ['trend', 'issues'].includes(key);
      (arrangingPanels || onFront ? grid : lower).append(panel);
      layoutItems.push({ ...card, node: panel, content: body, title: titles[key][0] });
    }
    main.append(grid);
    if (lower.children.length || getContext().dataSourceMode !== 'bi') main.append(extra);
    const footer = node('div', 'hs-home-foot');
    footer.append(
      node(
        'span',
        '',
        getContext().mode === 'demo' ? '示例数据 · 配置只保留本次会话' : '本机分析 · 不修改源记录',
      ),
    );
    const status = node('span', '', saveLabels[saveStatus]);
    status.id = 'hsSaveState';
    status.dataset.state = saveStatus;
    footer.append(status);
    main.append(footer);
    renderSettings(settings);
    canvas.append(main, settings);
    root.append(canvas);
    if (arrangingPanels)
      layoutControls = window.ChartLayout.attach({ grid, items: layoutItems, editing: true, onChange: (cards) => {
        const hidden = (savedCards || []).filter((c) => !active().panels.includes(c.id));
        saveChartLayout(data.activeId, [...cards, ...hidden]);
        redrawHomeLayout();
      } });
    $('hsSearch').value = transient().search;
    if (!report || busy) {
      for (const title of getContext().dataSourceMode === 'bi'
        ? ['不良数量', '不良率', '上期不良数量']
        : ['异常记录数', '不良率', '检验不良件数', '上期异常记录'])
        cards.append(homeKpi(title, '—', '', busy ? '正在读取…' : '暂无数据'));
    }
    if (report && !busy) renderData();
    else
      for (const e of root.querySelectorAll('.hs-panel-body'))
        e.append(G.empty(busy ? '正在读取当前范围…' : '请选择范围并查询。'));
    root.setAttribute('aria-busy', String(busy));
  }
  function renderSettings(root) {
    const v = active();
    const header = node('header', 'hs-settings-heading');
    header.append(
      icon('gear'),
      node('strong', '', `工作区设置 · ${v.name}`),
      button('关闭设置', () => {
        settingsVisible = false;
        render();
      }),
    );
    root.append(header);
    const tabs = node('div', 'hs-setting-tabs');
    for (const [id, title] of [
      ['basic', '工作区'],
      ['analysis', '分析设置'],
    ]) {
      const b = button(title, () => {
        settingsTab = id;
        render();
      });
      b.classList.toggle('selected', settingsTab === id);
      tabs.append(b);
    }
    root.append(tabs);
    if (settingsTab === 'basic') {
      const label = node('label', 'hs-setting-field', '工作区名称'),
        input = node('input');
      input.value = v.name;
      input.maxLength = 64;
      input.setAttribute('aria-label', '分析方案名称');
      input.onchange = () => {
        if (input.value.trim()) {
          v.name = input.value.trim();
          dirty();
          render();
        }
      };
      label.append(input);
      root.append(
        label,
        node(
          'p',
          'hs-setting-help',
          '标签是当前加密文件中的分析视图，不会复制或删除正式异常记录。',
        ),
      );
      const closed = data.views.filter((x) => !x.open);
      if (closed.length) {
        root.append(node('h3', '', '重新打开标签'));
        for (const x of closed)
          root.append(
            button(x.name, () => {
              x.open = true;
              data.activeId = x.id;
              dirty();
              report = null;
              refresh();
            }),
          );
      }
      if (getContext().dataSourceMode !== 'bi')
        root.append(
          ib('管理原记录模板与字段', 'records', () => onNavigate('legacy-settings')),
          node(
            'p',
            'hs-setting-help',
            '此入口打开原记录模块的模板管理；源模板修改并非当前分析视图的独立副本。',
          ),
        );
      return;
    }
    root.append(node('h3', '', '数据与布局'));
    const datasets = getContext().catalog?.datasets || [];
    if (getContext().dataSourceMode !== 'bi')
      root.append(
        selectControl(
          '检验数据集',
          [['', '自动选择首个数据集'], ...datasets.map((d) => [d.id, d.label])],
          v.datasetId,
          (id) => {
            v.datasetId = id;
            dirty();
            refresh();
          },
        ),
      );
    root.append(
      selectControl(
        '表格密度',
        [
          ['comfortable', '标准'],
          ['compact', '紧凑'],
        ],
        v.density,
        (value) => {
          v.density = value;
          dirty();
          render();
        },
      ),
    );
    root.append(node('h3', '', '显示的图表'));
    const names = {
      trend: '异常数量趋势',
      issues: '异常类型分布',
      process:
        report?.primary?.source === 'bi'
          ? window.BIFieldLabels.process(report?.biSource) + '不良分布'
          : '工序异常分布',
      records: '异常明细',
      owners: '跟进负责人Top10',
      comparison: '异常条数同期对比',
      time: '报检班别分布',
    };
    if (getContext().dataSourceMode === 'bi')
      Object.assign(names, {
        trend: 'BI不良数量趋势',
        issues: 'BI不良项分布',
        records: 'BI来源明细',
        owners: 'BI责任员工Top10',
        comparison: 'BI数量同期对比',
        time: 'BI报检班别分布',
      });
    for (const key of model.panels) {
      const label = node('label', 'hs-panel-check'),
        check = node('input');
      check.type = 'checkbox';
      check.checked = v.panels.includes(key);
      check.setAttribute('aria-label', '显示' + names[key]);
      check.onchange = () => {
        v.panels = check.checked ? [...v.panels, key] : v.panels.filter((k) => k !== key);
        dirty();
        render();
      };
      label.append(check, document.createTextNode(names[key]));
      root.append(label);
    }
    root.append(node('h3', '', '统计口径'));
    const note = node('div', 'hs-stat-note');
    if (getContext().dataSourceMode === 'bi')
      note.append(
        node('p', '', '按当前BI来源的确认数量和业务日期统计；缺失日期不当作零。'),
        node('p', '', '日周月分析中的不良率按日期＋工序＋班次匹配产量，缺少有效产量时不推算。'),
        button('配置BI来源与产量', () => onAnalysisTab('sources')),
      );
    else
      note.append(
        node('p', '', '不良率 = 不良件数 ÷ 检验件数。异常条数不作为不良件数。'),
        node('p', '', '条数按发现日期，件数按检验业务日；负责人仅表示跟进关联。'),
      );
    if (report && !busy && getContext().dataSourceMode !== 'bi')
      note.append(
        button('查看检验分母与来源', () => drill({ kind: 'quantity' })),
        node('small', '', `当前检验件数：${G.fmt(report.quality?.totals?.inspectedUnits)}`),
      );
    root.append(note);
    root.append(
      node('h3', '', '布局操作'),
      button('恢复默认布局', () => {
        saveChartLayout(data.activeId, null);
        v.panels = model.panels.slice();
        v.density = 'comfortable';
        v.grain = 'week';
        dirty();
        refresh();
      }),
      button(
        '保存当前布局',
        () =>
          client.flush().catch((e) => {
            error = e.message;
            showError();
          }),
        'primary',
      ),
    );
  }
  function openHomeFilters() {
    const d = dialog('筛选与日期', 'hs-filter-dialog', 'hsFilterTool');
    const content = node('div', 'hs-filter-dialog-content');
    content.id = 'hsFilterContent';
    d.append(content);
    renderFilterPanel(content);
  }
  function openHomeTools() {
    const d = dialog('更多工具', 'hs-tools-dialog', 'hsMoreTool');
    const tools = node('div', 'hs-home-tool-list');
    const add = (label, name, task, disabled = false) => {
      const control = ib(label, name, () => {
        d.close();
        task();
      });
      control.disabled = disabled;
      tools.append(control);
    };
    add('导出当前明细', 'download', () => exportRows(), busy || !report);
    if (getContext().dataSourceMode === 'bi') {
      add('日周月分析', 'chart', () => onAnalysisTab('analysis'));
      add('横向A4报告', 'download', () => onAnalysisTab('report'));
    } else if (getContext().dataSourceMode === 'records') {
      add('扫码', 'scan', () => onAction('batch-scan'));
      add('待办跟进', 'clock', () => onNavigate('legacy-followup'));
    }
    add(settingsVisible ? '收起工作区设置' : '工作区设置', 'gear', () => {
      settingsVisible = !settingsVisible;
      render();
    });
    if (report?.primary?.source === 'bi' && report.biSource?.homeFields?.columns.length)
      add('分析表头', 'records', () => editHomeColumns(report.biSource.homeFields));
    if (!arrangingPanels) add('调整布局', 'layout', startLayout);
    d.append(tools);
  }
  function renderFilterPanel(root) {
    const panel = node('section', 'hs-filter-panel');
    panel.setAttribute('aria-label', '筛选条件');
    const bi = report?.biSource;
    const dates = node('div', 'hs-filter-body');
    renderDateOptions(dates);
    panel.append(dates);
    if (canEditChartFilters() || (report?.primary?.source === 'bi' && bi?.sharedAnalysis && bi.range)) {
      const header = node('div', 'hs-filter-heading');
      header.append(node('strong', '', '首页与工作台共用条件'),
        canEditChartFilters() ? button('筛选首页图表', editChartFilters) : button('打开统一筛选', () => {
          $('hsDetail')?.close();
          onAnalysisTab(bi.sharedAnalysis.period, bi.analysisLink);
        }));
      panel.append(header);
      const applied = bi.sharedAnalysis?.filters || [];
      if (applied.length || bi.sharedAnalysis?.useUsualRules) {
        const scope = node('details', 'hs-active-bi-filters');
        scope.append(node('summary', '', '查看已应用的筛选条件'));
        const list = node('ul');
        if (bi.sharedAnalysis.useUsualRules) list.append(node('li', '', '常用工序日报规则'));
        for (const rule of applied)
          list.append(node('li', '', [rule.label, homeOperator(rule.op),
            rule.values.map((value) => value || '（空白）').join('、')].filter(Boolean).join(' ')));
        scope.append(list);
        panel.append(scope);
      }
      const advanced = node('details');
      advanced.append(node('summary', '', '数据来源与表头'));
      renderSourceControls(advanced);
      appendHomeColumnSummary(advanced, bi.homeFields);
      panel.append(advanced);
      root.append(panel);
      return;
    }
    const body = node('div', 'hs-filter-body');
    const fields = report?.primary?.source === 'bi' ? bi?.homeFields : null;
    if (fields?.resetProcessFilter)
      panel.append(node('p', 'hs-source-note',
        '旧工序筛选「' + fields.resetProcessFilter + '」已停用，请按当前表头重新选择。'));
    {
      const isBI = report?.primary?.source === 'bi';
      const filterSpecs = [
        ['process', '工序'],
        ['issue', isBI ? '不良项' : '异常类型'],
        ...(!isBI ? [['owner', '跟进负责人']] : []),
        ...(!isBI || report.biSource?.channel === 'studio' ? [['reporter', '报检人']] : []),
        ['shift', '报检班别'],
      ];
      for (const [key, label] of window.BIFieldLabels.filters(filterSpecs, report)) {
        const values =
          report?.primary?.source === 'bi' && ['process', 'issue', 'shift', 'reporter'].includes(key)
            ? report.biSource?.options?.[key] || []
            : report?.filterOptions?.[key] || [];
        body.append(
          selectControl(
            label,
            [['', '全部'], ...values.map((v) => [v, v])],
            key === 'process' && fields?.resetProcessFilter ? '' : active().filters[key] || '',
            (v) => {
              if (v) active().filters[key] = v;
              else delete active().filters[key];
              transient().page = 1;
              dirty();
              refresh();
            },
          ),
        );
      }
      const actions = node('div', 'hs-filter-actions');
      actions.append(
        button('清除本页筛选', () => {
          active().filters = {};
          transient().search = '';
          $('hsSearch').value = '';
          transient().page = 1;
          dirty();
          refresh();
        }),
      );
      body.append(actions);
    }
    const advanced = node('details');
    advanced.append(node('summary', '', '数据来源与表头'));
    renderSourceControls(advanced);
    if (report?.primary?.source === 'bi') appendHomeColumnSummary(advanced, bi?.homeFields);
    panel.append(body, advanced);
    root.append(panel);
  }
  function filterSummary() {
    const s = scope(),
      v = active();
    const parts = [];
    const rangeLabel = {
      '1': '今天',
      '7': '近7天',
      '30': '近30天',
      month: '本月',
      'last-month': '上月',
      '90': '近90天',
      all: '全部时间',
      custom: s.start && s.end ? `${s.start} 至 ${s.end}` : '自定义',
    }[v.range];
    if (!transient().periodOverview && rangeLabel) parts.push(rangeLabel);
    const filters = [
      ['process', '工序'],
      ['issue', '异常'],
      ['owner', '负责人'],
      ['reporter', '报检人'],
      ['shift', '班别'],
    ];
    const staleProcess = report?.primary?.source === 'bi' && report.biSource?.homeFields?.resetProcessFilter;
    for (const [key, label] of window.BIFieldLabels.filters(filters, report))
      if (v.filters[key] && !(key === 'process' && staleProcess)) parts.push(`${label}·${v.filters[key]}`);
    if (staleProcess) parts.push('旧工序筛选已停用');
    if (s.search) parts.push(`搜索 ${s.search}`);
    return parts.length ? parts.join('　') : '';
  }
  function renderDateControls(body) {
    const linked = linkedScope();
    const s = linked ? report?.biSource?.range || scope() : scope();
    const date = node('div', 'hs-date-control');
    date.append(node('span', '', '时间范围'));
    const fields = node('div', 'hs-date-fields');
    for (const key of ['start', 'end']) {
      const input = node('input');
      input.type = 'date';
      input.value = s[key];
      input.setAttribute('aria-label', key === 'start' ? '首页开始日期' : '首页结束日期');
      input.onchange = () => {
        const other = linkedScope() ? report?.biSource?.range || scope() : scope();
        const start = key === 'start' ? input.value : other.start;
        const end = key === 'end' ? input.value : other.end;
        if (start && end && start <= end) {
          if (syncsBi()) return applyBiDate(grain(), { range: 'custom', start, end });
          Object.assign(active(), { range: 'custom', start, end });
          Object.assign(transient(), { periodOverview: false, page: 1 });
          dirty();
          refresh();
        } else {
          error = '请填写有效的起止日期。';
          showError();
        }
      };
      fields.append(input);
      if (key === 'start') fields.append(node('span', '', '至'));
    }
    date.append(fields);
    body.append(date);
    const presets = node('div', 'hs-date-presets');
    for (const [range, title] of [
      ['1', '今天'], ['7', '近7天'], ['30', '近30天'], ['month', '本月'],
      ['last-month', '上月'], ['90', '近90天'], ['all', '全部'],
    ]) {
      const b = button(title, () => {
        if (syncsBi()) {
          const biRange = { '7': 'recent7', '30': 'recent30', month: 'calendarMonth',
            'last-month': 'previousMonth', all: 'all' }[range];
          if (biRange) return applyBiDate(grain(), { range: biRange });
          const now = localToday();
          return applyBiDate(grain(), { range: 'custom', start: range === '90' ? shift(now, -89) : now, end: now });
        }
        active().range = range;
        Object.assign(transient(), { periodOverview: false, page: 1 });
        dirty();
        refresh();
      });
      b.classList.toggle('selected', !transient().periodOverview && active().range === range);
      presets.append(b);
    }
    body.append(presets);
  }
  function renderPeriodTools(root) {
    const t = transient();
    const row = node('div', 'hs-period-tools');
    const selectedPeriod = grain();
    function choose(id) {
      if (syncsBi()) return applyBiDate(id, { range: M.calendarRange(id) });
      active().grain = id;
      Object.assign(t, { periodOverview: true, previousPeriod: false, periodAnchor: '', page: 1 });
      dirty();
      return refresh();
    }
    const periodWrap = node('div', 'period-switch-wrap');
    const choices = window.PeriodSwitch?.create({
      label: '首页分析周期', selected: selectedPeriod, onSelect: choose, motionKey: 'home',
    });
    if (choices) periodWrap.append(choices);
    else {
      const fallback = node('div', 'hs-period-buttons');
      fallback.setAttribute('role', 'group');
      fallback.setAttribute('aria-label', '首页分析周期');
      for (const [id, [label]] of Object.entries(periodNames)) {
        const b = button(label, () => choose(id));
        b.setAttribute('aria-pressed', String(id === selectedPeriod));
        fallback.append(b);
      }
      periodWrap.append(fallback);
    }
    const isPrevious = pastPeriod();
    const prev = button(isPrevious ? '返回' + periodNames[selectedPeriod][1] : priorLabels[selectedPeriod], () => {
      if (syncsBi()) return applyBiDate(selectedPeriod, { range: M.calendarRange(selectedPeriod, !isPrevious) });
      Object.assign(t, { periodOverview: true, previousPeriod: !isPrevious, periodAnchor: '', page: 1 });
      return refresh();
    }, 'period-previous');
    prev.setAttribute('aria-pressed', String(isPrevious));
    periodWrap.append(prev);
    row.append(periodWrap);
    const bi = report?.primary?.source === 'bi' ? report.biSource : null;
    const range = busy ? pendingRange : bi ? bi.range : report?.scope;
    const settings = bi?.sharedAnalysis;
    const selected = settings?.filters || [];
    const detail = selected.slice(0, 2).map((f) => {
      const values = f.values || [];
      const op = homeOperator(f.op);
      return f.label + (op ? ' ' + op : '') + (values.length ? ' ' + values.slice(0, 2).join('、') : '') +
        (values.length > 2 ? ' 等 ' + values.length + ' 项' : '');
    }).join('，') + (selected.length > 2 ? ' 等 ' + selected.length + ' 条' : '');
    const reportScope = settings?.useUsualRules ? '常用工序' : '';
    const summary = busy || !report ? '' :
      settings ? [reportScope, detail || (settings.conditions ? settings.conditions + ' 项筛选' : '')].filter(Boolean).join('，') : filterSummary();
    const context = node('button', 'hs-period-context');
    context.type = 'button';
    context.onclick = openHomeFilters;
    context.title = summary || '筛选与日期';
    context.setAttribute('aria-label', '查看筛选与日期');
    context.append(node('span', 'hs-context-date', range ? periodDate(range) :
      busy ? '正在读取' : error ? '读取失败' : report ? '暂无可用日期' : '等待数据'));
    if (busy && range) context.append(node('span', 'hs-context-state', '正在读取'));
    if (!busy && bi?.dateFallback) {
      const notice = '目标日 ' + bi.dateFallback.requestedDate + ' 缺少数据，已回查';
      context.setAttribute('data-date-fallback', '');
      context.setAttribute('aria-label', '查看筛选与日期。' + notice + '至 ' + bi.dateFallback.date);
      context.append(node('span', 'hs-context-state', notice));
    }
    if (summary) context.append(node('span', 'hs-context-filter', summary));
    row.append(context);
    if (!busy && bi && selectedPeriod !== 'day') {
      const latest = bi.latestMatchingDay;
      if (latest) row.append(button('最近有记录 ' + latest, () =>
        drillBI({ start: latest, end: latest }), 'period-previous'));
      else if (bi.latestCoveredDay)
        row.append(node('span', 'hs-context-state', '来源最近覆盖 ' + bi.latestCoveredDay));
    }
    root.append(row);
    return row;
  }
  function homeOperator(op) {
    return { in: '包含所选', equals: '等于', notIn: '排除所选', notEquals: '不等于',
      empty: '为空', notEmpty: '有值', contains: '包含', notContains: '不包含',
      startsWith: '开头是', endsWith: '结尾是', gte: '≥', lte: '≤', between: '介于' }[op] || '';
  }
  function pendingBiDateRange(dates, now) {
    const { range, start, end } = dates;
    if (range === 'custom') return start && end && start <= end ? { start, end } : null;
    const last = M.calendarRangeEnd(range, now);
    if (!last) return null;
    if ([M.calendarRange('week'), M.calendarRange('week', true)].includes(range))
      return { start: M.businessWeek(last).start, end: last };
    if ([M.calendarRange('month'), M.calendarRange('month', true)].includes(range))
      return { start: last.slice(0, 7) + '-01', end: last };
    return { start: last, end: last };
  }
  function renderDateOptions(root) {
    const t = transient();
    const row = node('div', 'hs-period-tools');
    if (syncsBi()) {
      const current = linkedScope()?.query.range;
      const mode = current && !M.calendarRangeEnd(current) ? 'custom' : 'period';
      row.append(selectControl('日期模式', [['period', '按当前周期'], ['custom', '自定义范围']], mode, (value) => {
        if (value === 'period') return applyBiDate(grain(), { range: M.calendarRange(grain()) });
        const { start, end } = report?.biSource?.range || scope();
        return applyBiDate(grain(), { range: 'custom', start, end });
      }));
      root.append(row);
      if (mode === 'custom') renderDateControls(root);
      return;
    }
    const rangeMode = selectControl('日期模式', [['period', '按当前周期'], ['custom', '自定义范围']],
      t.periodOverview ? 'period' : 'custom', (value) => {
        Object.assign(t, { periodOverview: value === 'period', page: 1 });
        refresh();
      });
    row.append(rangeMode);
    if (t.periodOverview) {
      const anchor = node('input');
      anchor.type = 'date';
      anchor.setAttribute('aria-label', '首页定位日期');
      anchor.value = t.periodAnchor;
      anchor.onchange = () => {
        Object.assign(t, { periodAnchor: anchor.value, page: 1 });
        refresh();
      };
      const date = node('label', 'hs-period-anchor');
      date.append(node('span', '', '定位日期'), anchor);
      row.append(date);
      if (t.periodAnchor) {
        row.append(button('回到当前周期', () => {
          Object.assign(t, { periodAnchor: '', page: 1 });
          refresh();
        }));
      }
    }
    root.append(row);
    if (!t.periodOverview) renderDateControls(root);
  }
  const homeRoles = [
    ['process', '责任工序'], ['issue', '不良项'], ['employee', '责任员工'],
    ['reporter', '报检人'], ['shift', '班次'],
  ];
  function appendHomeColumnSummary(parent, info) {
    if (!info?.columns.length) return;
    const label = (role) => info.columns.find((c) => c.id === info.effective[role])?.label;
    const actual = node('p', 'hs-home-column-summary',
      [['process', window.BIFieldLabels.process(report?.biSource)], ['issue', '不良项']].map(([role, name]) =>
        name + ' · ' + (label(role) || '未识别表头')).join('    /    '));
    if (info.missing.length) actual.append(node('span', '',
      '有已选表头不在当前来源，暂用自动对应。请重新选择。'));
    parent.append(actual);
    if (info.rejectedProcess) parent.append(node('p', 'hs-source-note', info.rejectedProcess));
  }
  function editHomeColumns(info) {
    const d = dialog('首页分析表头');
    const current = { ...(homeColumns.sources[info.sourceId] || {}) };
    const draft = { ...current };
    const grid = node('div', 'hs-home-column-grid');
    const feedback = node('p', 'hs-source-note');
    feedback.setAttribute('role', 'status');
    const labels = new Map(info.columns.map((c) => [c.id, c]));
    const allowed = (role, column) => column && (role !== 'process' || column.allowedForProcess !== false);
    const renderChoices = () => {
      grid.replaceChildren();
      for (const [role, name] of homeRoles) {
        const chosen = labels.get(draft[role]);
        const choice = allowed(role, chosen) ? chosen.id : '';
        const automatic = labels.get(info.automatic[role]);
        const shown = choice ? chosen : automatic;
        const row = node('div', 'hs-home-column-row');
        const sample = node('small', '', shown?.examples.length
          ? '样例值 · ' + shown.examples.join('、')
          : '当前导入数据暂无样例值');
        row.append(selectControl(name, [
          ['', automatic ? '自动 · ' + automatic.label : '自动 · 未识别表头'],
          ...info.columns.filter((c) => allowed(role, c)).map((c) => [c.id, c.label]),
        ], choice, (value) => {
          if (value) draft[role] = value;
          else delete draft[role];
          const selected = value ? labels.get(value) : automatic;
          sample.textContent = selected?.examples.length
            ? '样例值 · ' + selected.examples.join('、') : '当前导入数据暂无样例值';
        }), sample);
        grid.append(row);
      }
    };
    const restore = button('恢复自动对应', () => {
      for (const [role] of homeRoles) delete draft[role];
      renderChoices();
    });
    const save = button('保存并更新首页', async () => {
      const epoch = generation;
      const sources = { ...homeColumns.sources };
      for (const key of Object.keys(draft))
        if (!allowed(key, labels.get(draft[key]))) delete draft[key];
      if (Object.keys(draft).length) sources[info.sourceId] = draft;
      else delete sources[info.sourceId];
      save.disabled = restore.disabled = true;
      try {
        const next = { sources };
        if (!client.change(BI_COLUMNS, next)) throw Error('首页配置尚未载入。');
        try {
          await client.flush();
        } catch (e) {
          if (epoch === generation) client.change(BI_COLUMNS, homeColumns);
          throw e;
        }
        if (epoch !== generation) return;
        homeColumns = next;
        if (!report?.biSource?.sharedAnalysis) {
          for (const role of ['process', 'issue', 'reporter', 'shift'])
            if (current[role] !== draft[role]) delete active().filters[role];
          if (current.employee !== draft.employee) {
            sourcePreference = { ...sourcePreference, employee: '' };
            client.change(SOURCE, sourcePreference);
          }
          dirty();
        }
        transient().page = 1;
        d.close();
        await refresh();
      } catch (e) {
        feedback.textContent = e.message;
      } finally {
        save.disabled = restore.disabled = false;
      }
    }, 'primary');
    const actions = node('div', 'hs-filter-actions');
    actions.append(restore, save);
    const note = report?.biSource?.sharedAnalysis
      ? '首页沿用工作台已查询的记录范围，图表和下钻按这里选择的列分组。'
      : '首页图表、筛选和明细使用这里选择的原始列。';
    d.append(node('p', 'hs-source-note', info.sourceName + ' · ' + note));
    if (info.rejectedProcess) d.append(node('p', 'hs-source-note', info.rejectedProcess));
    d.append(grid, feedback, actions);
    renderChoices();
  }
  function renderSourceControls(root) {
    const bar = node('section', 'hs-source-controls');
    bar.setAttribute('aria-label', '首页数据来源');
    const change = (key, value) => {
      sourcePreference = { ...sourcePreference, [key]: value };
      transient().page = 1;
      client.change(SOURCE, sourcePreference);
      report = null;
      refresh();
    };
    if (['records', 'bi'].includes(getContext().dataSourceMode))
      bar.append(
        node(
          'strong',
          '',
          getContext().dataSourceMode === 'bi'
            ? '工作区来源：BI导入不良'
            : '工作区来源：手动录入不良',
        ),
        node('span', 'hs-source-note', '可在工作区管理 → 基本信息中更改；不会合并数据。'),
      );
    else {
      bar.append(
        selectControl(
          '首页主要来源',
          [
            ['auto', '自动：优先可用BI'],
            ['bi', 'BI主要统计'],
            ['records', '人工异常记录'],
          ],
          sourcePreference.mode,
          (v) => change('mode', v),
        ),
      );
    }
    if (sourcePreference.mode !== 'records') {
      bar.append(
        selectControl(
          'BI来源类型',
          [
            ['auto', '自动：优先本工作区下载目录'],
            ['studio', 'BI自由分析（下载目录）'],
            ['daily', '日报导入'],
            ['history', '历史分析'],
          ],
          sourcePreference.channel,
          (v) => change('channel', v),
        ),
      );
      const scopes = report?.biSource?.scopes || [];
      const scopeValues = [
        ...new Set([
          ...scopes,
          ...(sourcePreference.dailyScope ? [sourcePreference.dailyScope] : []),
        ]),
      ];
      if (
        !['history', 'studio'].includes(sourcePreference.channel) &&
        report?.biSource?.channel !== 'studio'
      )
        bar.append(
          selectControl(
            '日报来源范围',
            [['', '单一范围自动识别'], ...scopeValues.map((v) => [v, v])],
            sourcePreference.dailyScope,
            (v) => change('dailyScope', v),
          ),
        );
      const employees = report?.biSource?.options?.employee || [];
      if (!report?.biSource?.sharedAnalysis) bar.append(
        selectControl(
          'BI责任员工',
          [
            ['', '全部'],
            ...[
              ...new Set([
                ...employees,
                ...(sourcePreference.employee ? [sourcePreference.employee] : []),
              ]),
            ].map((v) => [v, v]),
          ],
          sourcePreference.employee,
          (v) => change('employee', v),
        ),
      );
    }
    const note = node('p', 'hs-source-note');
    note.setAttribute('role', 'status');
    note.textContent = busy
      ? '正在读取当前工作区的数据来源…'
      : report?.primary
        ? `当前：${report.primary.label}。${report.primary.notice} ${report.biSource?.note || ''}`
        : '来源按当前工作区记忆；BI数量与人工记录条数始终分开统计。';
    if (report?.biSource?.availableRange) {
      const v = report.biSource;
      note.textContent +=
        ' 数据实际日期：' +
        v.availableRange.start +
        ' 至 ' +
        v.availableRange.end +
        '，共' +
        G.fmt(v.availableRowCount) +
        '条。';
      if (v.state === 'out-of-range')
        bar.append(
          button('查看全部BI日期', () => {
            if (syncsBi()) return applyBiDate(grain(), { range: 'all' });
            active().range = 'all';
            Object.assign(transient(), { periodOverview: false, page: 1 });
            dirty();
            return refresh();
          }),
        );
    }
    bar.append(note);
    root.append(bar);
  }
  function chartHeight(panel) {
    const height = Number($('hsPanel-' + panel)?.dataset.layoutHeight);
    if (height) return Math.max(130, height - 90);
    const pageHeight = $('homeStudio')?.clientHeight || 700;
    const width = $('hsPanel-' + panel)?.clientWidth || 480;
    return Math.round(Math.min(360, Math.max(200, Math.min(width * 0.65, pageHeight * (panel === 'trend' ? 0.32 : 0.38)))));
  }
  function periodDate(period) {
    return period.start === period.end ? period.start : period.start + ' 至 ' + period.end;
  }
  function showDailyReading(rows, field, unit, openBusinessDay = false) {
    const body = $('hsPanel-trend');
    if (!body || !rows?.length || rows.some((row) => row.start !== row.end)) return;
    if (openBusinessDay) {
      body.append(node('p', 'hs-chart-reading', '所选范围含尚未结束的判定业务日。次日 07:00 结算后可比较每日变化。'));
      return;
    }
    const days = rows.filter((row) => Number.isFinite(row[field]) && row.covered !== 0);
    if (days.length < 2) return;
    const high = Math.max(...days.map((day) => day[field]));
    const peaks = days.filter((day) => day[field] === high);
    const last = days.at(-1), previous = days.at(-2);
    const delta = last[field] - previous[field];
    const peak = peaks.length === days.length ? '各日均为 ' + G.fmt(high) + ' ' + unit :
      '最高 ' + G.fmt(high) + ' ' + unit + '（' + peaks[0].start +
      (peaks.length > 1 ? ' 等 ' + peaks.length + ' 天并列' : '') + '）';
    const change = delta === 0 ? '持平' : (delta > 0 ? '增加 ' : '减少 ') + G.fmt(Math.abs(delta)) + ' ' + unit;
    body.append(node('p', 'hs-chart-reading', peak + '。' + last.start + ' 较 ' + previous.start + ' ' + change + '。' +
      (days.length < rows.length ? '图中有 ' + (rows.length - days.length) + ' 天缺少数据。' : '')));
  }
  function showRankReading(panel, items, total, unit, dimension) {
    const body = $('hsPanel-' + panel);
    if (!body || !(total > 0) || !Array.isArray(items)) return;
    // Both home sources return one mutually exclusive group per record, including unmapped values.
    const isNamed = ({value}) => value != null &&
      !/^(?:未填写|未分配|未指定|未映射|—|[（(](?:空白|未填写)[）)])?$/.test(String(value).trim());
    const groups = items.filter((item) => isNamed(item) && item.count > 0);
    const missing = items.filter((item) => !isNamed(item)).reduce((count, item) => count + item.count, 0);
    if (!groups.length) {
      if (missing > 0) body.append(node('p', 'hs-chart-reading',
        '当前筛选的 ' + G.fmt(missing) + ' ' + unit + ' 均未填写' + dimension + '。'));
      return;
    }
    const leaderCount = groups[0].count;
    const leaders = groups.filter((item) => item.count === leaderCount);
    const leaderName = leaders[0].value;
    const concentration = (leaderCount / total * 100).toFixed(2) + '%';
    const named = leaders.length === 1 ? leaderName : leaderName + ' 等 ' + leaders.length + ' 项并列';
    body.append(node('p', 'hs-chart-reading', '已填写的' + dimension + '中，' + named +
      (leaders.length === 1 ? '最高，' : '最高，各 ') + G.fmt(leaderCount) + ' ' + unit +
      '，占筛选总量 ' + concentration + '。' + (missing ? '未填写' + dimension + '的有 ' + G.fmt(missing) + ' ' + unit + '。' : '')));
  }
  function formatPercent(value, minimumFractionDigits = 1) {
    return Number.isFinite(value) ? (value * 100).toLocaleString('zh-CN', {
      minimumFractionDigits,
      maximumFractionDigits: value > 0 && value < 0.001 ? 4 : Math.max(1, minimumFractionDigits),
    }) + '%' : '—';
  }
  function homeKpi(label, value, unit, note, action, { accent = false, change, id = '' } = {}) {
    const cls = 'hs-kpi' + (accent ? ' hs-kpi-accent' : '');
    const item = action ? button('', action, cls) : node('div', cls);
    if (id) item.dataset.homeMetric = id;
    const result = node('span', 'hs-kpi-result');
    result.append(node('strong', '', value));
    if (unit && value !== '—') result.append(node('small', '', unit));
    item.append(node('span', 'hs-kpi-label', label), result);
    if (change)
      item.append(node('span', 'hs-kpi-note hs-kpi-change ' + change.dir, change.text));
    if (note) item.append(node('span', 'hs-kpi-note', note));
    return item;
  }
  function quantityChange(delta, rate, label, unit) {
    if (!Number.isFinite(delta)) return null;
    const dir = delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat';
    const signed = (n, text) => (n > 0 ? '+' : '') + text;
    const amount = signed(delta, G.fmt(delta)) + ' ' + unit;
    const percent = Number.isFinite(rate) ? ' / ' + signed(rate, formatPercent(rate)) : '';
    return { dir, text: '较' + label + ' ' + amount + percent };
  }
  function issueShares(items, total, unit, onSelect, quantity = false) {
    let normalized;
    try {
      normalized = window.ChartData.donut(items || [], total, { quantity });
    } catch {
      return G.empty('分类合计与总量不一致，刷新看板后再查看占比。');
    }
    if (!normalized.total) return G.empty('当前筛选合计为 0，暂无占比。');
    const ranked = normalized.items.filter((item) => item.count > 0).sort((a, b) => b.count - a.count);
    if (!ranked.length) return G.empty('当前筛选没有可显示的分类。');
    const list = node('div', 'hs-issue-summary');
    const visible = ranked.slice(0, 5);
    const remaining = ranked.slice(visible.length);
    const restCount = remaining.reduce((sum, item) => sum + item.count, 0);
    const firstCount = visible.reduce((sum, item) => sum + item.count, 0);
    const shareText = (share) => share > 0 && share < 0.001 ? '<0.1%' :
      share > 0.999 && share < 1 ? '>99.9%' : formatPercent(share);
    const overview = node('div', 'hs-share-overview');
    const ring = node('div', 'hs-share-ring');
    const counts = visible.map(({ count }) => count);
    if (restCount) counts.push(restCount);
    window.ChartSurface?.animateUpdate?.(ring, 'home/issues', [counts, visible.map((item) => item.value)]);
    let angle = 0;
    const bands = counts.map((count, index) => {
      const start = angle;
      angle = index === counts.length - 1 ? 100 : angle + count / normalized.total * 100;
      return `var(--hs-share-${index}) ${start}% ${angle}%`;
    });
    bands.push(`var(--hs-share-${counts.length - 1}) 100%`);
    ring.style.setProperty('--hs-share-ring', `conic-gradient(${bands.join(', ')})`);
    ring.append(node('span', '', '筛选内合计'), node('strong', '', G.fmt(normalized.total)),
      node('span', '', unit));
    const overviewText = node('div', 'hs-share-overview-text');
    overviewText.append(node('strong', '', G.fmt(ranked.length) + ' 个类别'));
    if (remaining.length) overviewText.append(node('span', '', '前 ' + visible.length +
      ' 项合计 ' + shareText(firstCount / normalized.total)));
    overview.append(ring, overviewText);
    list.append(overview);
    const headers = node('div', 'hs-share-columns hs-share-head');
    headers.append(node('span', '', quantity ? '不良项' : '异常类型'), node('span', '', '数量'), node('span', '', '占比'));
    list.append(headers);
    const entry = (container, label, count, share, index) => {
      container.dataset.shareIndex = String(index);
      const name = node('span', 'hs-issue-share-name');
      const swatch = node('span', 'hs-share-swatch');
      swatch.setAttribute('aria-hidden', 'true');
      name.append(swatch, node('span', '', label));
      container.append(name, node('span', 'hs-share-count', G.fmt(count)),
        node('strong', 'hs-share-value', shareText(share)));
    };
    const buildRow = (item, index) => {
      const label = item.value || '未填写';
      const row = button('', () => onSelect(item.value), 'hs-issue-share-row hs-share-columns');
      row.title = `${label} · ${G.fmt(item.count)} ${unit} · ${shareText(item.share)}`;
      entry(row, label, item.count, item.share, index);
      return row;
    };
    visible.forEach((item, index) => list.append(buildRow(item, index)));
    if (remaining.length) {
      const more = node('details', 'hs-issue-more');
      const summary = node('summary', 'hs-share-columns hs-share-other');
      entry(summary, '其他 ' + remaining.length + ' 项', restCount, restCount / normalized.total, visible.length);
      more.append(summary);
      const restRows = node('div', 'hs-share-rest');
      remaining.forEach((item) => restRows.append(buildRow(item, visible.length)));
      more.append(restRows);
      list.append(more);
    }
    return list;
  }
  function issueChangeTable(comparison, unit) {
    const section = node('section', 'hs-issue-changes');
    section.append(node('h3', '', '不良项变化'));
    if (comparison.state !== 'available') {
      section.append(node('p', 'hs-issue-change-context', comparison.reason || '两期数据覆盖不足，暂无法比较。'));
      return section;
    }
    const changes = comparison.rows.filter((row) => row.delta !== 0);
    if (!changes.length) {
      section.append(node('p', 'hs-issue-change-context', '两期各不良项数量相同。'));
      return section;
    }
    const { previous, current } = comparison;
    const dates = node('p', 'hs-issue-change-context',
      periodDate(previous) + ' 对比 ' + periodDate(current));
    const table = node('table', 'hs-issue-change-table');
    const thead = node('thead'), header = node('tr'), tbody = node('tbody');
    header.append(...['不良项', '上期', '本期', '变化'].map((label) => {
      const cell = node('th', '', label);
      cell.scope = 'col';
      return cell;
    }));
    thead.append(header);
    function renderChange(row) {
      const name = row.value || '未填写';
      const tr = node('tr');
      const label = node('th', 'hs-issue-change-name', name);
      label.scope = 'row';
      label.title = name;
      tr.append(label);
      for (const [scope, label, earlier] of [[previous, '上期', true], [current, '本期', false]]) {
        const count = earlier ? row.previous : row.current;
        const cell = node('td');
        const value = G.fmt(count);
        if (count > 0) {
          const link = button(value, () => drillBI({
            field: 'issue', value: row.value, start: scope.start, end: scope.end, previous: earlier,
          }), 'hs-issue-change-link');
          link.setAttribute('aria-label', label + name + ' ' + value + ' ' + unit + '，查看明细');
          cell.append(link);
        } else cell.textContent = value;
        tr.append(cell);
      }
      const delta = node('td', row.delta > 0 ? 'hs-change-rise' : 'hs-change-fall',
        (row.delta > 0 ? '+' : '') + G.fmt(row.delta));
      tr.append(delta);
      return tr;
    }
    tbody.append(...changes.slice(0, 3).map(renderChange));
    table.append(thead, tbody);
    section.append(dates, table);
    if (changes.length > 3) section.append(node('p', 'hs-issue-change-context',
      '显示变化最大的 3 项，共 ' + changes.length + ' 项变化。单位：' + unit));
    else section.append(node('p', 'hs-issue-change-context', '单位：' + unit));
    return section;
  }
  const biColumns = [
    ['date', 'BI业务日期'],
    ['businessId', '业务编号'],
    ['sn', 'SN'],
    ['process', '工序'],
    ['issue', '不良项'],
    ['quantity', '不良数量'],
    ['employee', 'BI责任员工'],
    ['reporter', '报检人'],
    ['shift', '报检班别'],
    ['status', 'BI处置状态'],
  ];
  function calendarChart(rows, { grain, unit, name, field, panel, open, motionKey = 'home/' + panel,
    comparison = false, bridgeMissing = false }) {
    if (!rows.some((row) => Number.isFinite(row[field])))
      return G.empty('当前范围没有可绘制的来源数据。');
    const [, current, previous] = periodNames[grain] || periodNames[active().grain];
    const last = rows.at(-1);
    const monthEnd = new Date(last.start + 'T00:00:00Z');
    monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
    const expectedDays = grain === 'month' ? monthEnd.getUTCDate() : grain === 'week' ? 7 : 1;
    const partial = !comparison && last.days < expectedDays;
    const label = (row, index) => {
      if (comparison) return [previous, current][index];
      const short = grain === 'month' ? row.start.slice(0, 7) : row.start.slice(5);
      return partial && row === last ? short + '*' : short;
    };
    const graph = window.ChartSurface.create({
      title: comparison ? current + '与' + previous + name : name + '趋势',
      unit,
      compact: true,
      bridgeMissing,
      motionKey,
      minimumWidth: Math.max(280, ($('hsPanel-' + panel)?.clientWidth || 304) - 32),
      height: chartHeight(panel),
      labels: rows.map(label),
      fullLabels: rows.map((row) => row.start + ' 至 ' + row.end +
        (Number.isFinite(row.covered) ? '，数据覆盖 ' + row.covered + '/' + row.days + ' 天' : '')),
      series: [{ name, values: rows.map((row) => row[field] ?? null),
        ...(partial ? { breakBefore: rows.length - 1 } : {}) }],
      onPoint: (_, index) => open(rows[index]),
    });
    if (partial) graph.append(node('p', 'cs-caption',
      '* 本期截至 ' + last.end + '。上方变化按上期相同天数计算。'));
    if (panel === 'trend') requestAnimationFrame(() => {
      const chart = graph.querySelector('.cs-scroll');
      if (chart && graph.isConnected) chart.scrollLeft = chart.scrollWidth;
    });
    return graph;
  }
  function renderBiScopeStatus(bi, available) {
    const host = $('hsBiScopeStatus');
    if (!host) return false;
    host.hidden = true;
    host.replaceChildren();
    let title, description, action;
    if (!available && (bi.state === 'out-of-range' || bi.state === 'empty')) {
      title = bi.range ? '所选日期还没有可用的 BI 数据' : '当前来源还没有可用的 BI 数据';
      description = bi.availableRange
        ? '已有数据最早为 ' + bi.availableRange.start + '，最晚为 ' + bi.availableRange.end + '。导入所选日期的文件后可再次查看。'
        : bi.channel === 'studio' ? bi.message : '请核对当前工作区选择的 BI 来源。';
      if (bi.channel === 'studio' && onAnalysisTab)
        action = button('前往数据源与导入', () => onAnalysisTab('sources'));
    } else if (available && bi.rowCount === 0) {
      title = '当前筛选没有匹配记录';
      const days = bi.trend?.reduce((total, span) => total + span.days, 0);
      const missing = days - bi.coverageDays;
      if (missing > 0)
        description = '已覆盖 ' + bi.coverageDays + ' 天，有 ' + missing + ' 天仍需补齐来源。';
      action = button('调整筛选', openHomeFilters);
    } else return false;
    const message = node('div', 'hs-bi-scope-copy');
    message.setAttribute('role', 'status');
    message.append(node('strong', '', title));
    if (description) message.append(node('span', '', description));
    host.append(message);
    if (action) host.append(action);
    host.hidden = false;
    return true;
  }
  function renderBIData() {
    const r = report,
      bi = r.biSource || {},
      available = r.primary.available;
    const scopeNotice = renderBiScopeStatus(bi, available);
    const unit = bi.unitLabel || 'pcs';
    const calendar = bi.periodComparison;
    const prior = calendar?.previous;
    const [, currentLabel, priorLabel] = periodNames[calendar?.grain] || ['', '当前', '上期'];
    const previous = prior ? prior.quantity : bi.previousQuantity;
    const change = calendar ? quantityChange(calendar.delta, calendar.changeRate, priorLabel, unit)
      : available && Number.isFinite(previous)
        ? quantityChange(bi.quantity - previous, previous ? (bi.quantity - previous) / previous : null, '上期', unit)
        : null;
    const rate = bi.rate || {};
    $('hsMetrics').replaceChildren(
      homeKpi(currentLabel + '不良数量', G.fmt(available ? bi.quantity : null), unit,
        available ? G.fmt(bi.rowCount) + ' 条明细' : '',
        available && bi.rowCount > 0 ? () => drillBI() : null, { change, id: 'quantity' }),
      homeKpi('不良率', formatPercent(rate.value, 2), '',
        Number.isFinite(rate.value) ? '匹配产量 ' + G.fmt(rate.denominator) + ' 件' : '暂不可计算 · 查看原因',
        () => showBIRate(bi), { accent: true, id: 'rate' }),
      homeKpi(priorLabel + '不良数量', G.fmt(previous), unit,
        prior ? periodDate(prior) + (prior.covered < prior.days ? ' · 已覆盖 ' + prior.covered + '/' + prior.days + ' 天' : '') :
          Number.isFinite(previous) ? '' : '上期数据不足',
        prior && Number.isFinite(previous) ? () => drillBI({ start: prior.start, end: prior.end }) : null,
        { id: 'prior' }),
    );
    if (getContext().dataSourceMode !== 'bi') {
      $('hsOtherMetrics')?.replaceChildren(
        homeKpi('人工异常记录', G.fmt(r.recordCount), '条', '', () => drill({ kind: 'records' })),
        homeKpi('人工未关闭', G.fmt(r.pending), '条', '', () => drill({ kind: 'records', status: 'notClosed' })),
        homeKpi('人工超期', G.fmt(r.overdue), '条', '', () => drill({ kind: 'records', status: 'overdue' })),
      );
    }
    const put = (key, content) => $('hsPanel-' + key)?.replaceChildren(content);
    const calendarPlots = calendar && Array.isArray(bi.periodTrend);
    const dailyPlot = bi.dailyTrend?.length > 0;
    if (dailyPlot) put('trend', calendarChart(bi.dailyTrend, {
      grain: 'day', name: '本期每日不良数量', unit, field: 'quantity', panel: 'trend',
      open: ({ start, end }) => drillBI({ start, end }),
    }));
    if (calendarPlots) {
      const chart = (rows, panel, motionKey) => calendarChart(rows, {
        grain: calendar.grain,
        name: 'BI不良数量',
        unit: bi.unitLabel || '件',
        field: 'quantity',
        panel,
        motionKey,
        comparison: panel === 'comparison',
        bridgeMissing: panel === 'trend' && bi.channel === 'studio',
        open: ({ start, end }) => drillBI({ start, end }),
      });
      if (!dailyPlot) put('trend', chart(bi.periodTrend, 'trend'));
      else {
        const history = node('details', 'hs-period-trend-history');
        history.append(node('summary', '', calendar.grain === 'week' ? '查看近几周趋势' : '查看近几月趋势'));
        history.ontoggle = () => {
          if (history.open && history.childElementCount === 1)
            history.append(chart(bi.periodTrend, 'trend', 'home/historical-trend'));
        };
        $('hsPanel-trend')?.append(history);
      }
      put('comparison', chart([calendar.previous, calendar.current], 'comparison'));
    }
    if (!available) {
      for (const key of model.panels)
        if (!(key === 'trend' && (dailyPlot || calendarPlots)) && !(key === 'comparison' && calendarPlots))
          put(key, G.empty(scopeNotice ? '暂无可绘制数据' : bi.message || '当前没有可用的 BI 数据。'));
      return;
    }
    const trend = bi.trend || [];
    const chart = (comparison) =>
      window.ChartSurface.create({
        title: comparison ? 'BI数量与同长上期' : 'BI不良数量趋势',
        unit: bi.unitLabel || 'pcs',
        compact: true,
        bridgeMissing: !comparison && bi.channel === 'studio',
        motionKey: 'home/' + (comparison ? 'comparison' : 'trend'),
        minimumWidth: Math.max(280, ($('hsPanel-' + (comparison ? 'comparison' : 'trend'))?.clientWidth || 304) - 24),
        height: chartHeight(comparison ? 'comparison' : 'trend'),
        labels: trend.map((x) => (x.start === x.end ? x.start.slice(5) : x.key.slice(5))),
        fullLabels: trend.map((x) => `${x.start} 至 ${x.end}，来源${x.covered}/${x.days}天`),
        series: [
          { name: 'BI不良数量', values: trend.map((x) => x.quantity) },
          ...(comparison
            ? [{ name: '同长上期（来源完整才比较）', values: trend.map((x) => x.previous) }]
            : []),
        ],
        onPoint: (series, index) => {
          const p = trend[index],
            offset =
              series === 1
                ? -Math.round((Date.parse(bi.range.end) - Date.parse(bi.range.start)) / 86400000) -
                  1
                : 0;
          drillBI({ start: shift(p.start, offset), end: shift(p.end, offset), previous: series === 1 });
        },
      });
    if (!calendarPlots) {
      if (!dailyPlot) put('trend', chart(false));
      put('comparison', chart(true));
    }
    showDailyReading(dailyPlot ? bi.dailyTrend : calendarPlots ? bi.periodTrend : trend,
      'quantity', unit, bi.openBusinessDay || calendar?.open);
    const issues = $('hsPanel-issues');
    if (issues) {
      issues.replaceChildren(issueShares(bi.issues, bi.quantity, unit,
        (value) => drillBI({ field: 'issue', value }), true));
      if (bi.issueChanges) issues.append(issueChangeTable(bi.issueChanges, unit));
    }
    const processReason = bi.grouping?.reason;
    put('process', processReason && !bi.processes.length ? G.empty(processReason) : G.ranking(bi.processes, {
      unit,
      motionKey: 'home/process',
      limit: 7,
      unmapped: '未填写' + window.BIFieldLabels.process(bi),
      onSelect: (value) => drillBI({ field: 'process', value }),
    }));
    for (const [panel, field, values] of [
      ['owners', 'employee', bi.employees],
      ['time', 'shift', bi.shifts],
    ])
      put(
        panel,
        G.ranking(values, {
          unit: bi.unitLabel || 'pcs',
          motionKey: 'home/' + panel,
          limit: panel === 'owners' ? 10 : 7,
          onSelect: (value) => drillBI({ field, value }),
        }),
      );
    const body = $('hsPanel-records');
    showRankReading('process', bi.processes, bi.quantity, unit, window.BIFieldLabels.process(bi));
    showRankReading('owners', bi.employees, bi.quantity, unit, '责任员工');
    if (body) {
      renderRows(body, bi.rows, bi.page, bi.total, {
        detail: true,
        columns: window.BIFieldLabels.columns(biColumns, bi),
      });
      const pager = node('div', 'hs-pagination');
      pager.append(
        node('span', '', `BI共 ${bi.total} 行 · 第 ${bi.page} 页`),
        button('上一页', () => {
          transient().page = Math.max(1, bi.page - 1);
          refresh();
        }),
        button('下一页', () => {
          transient().page = Math.min(Math.max(1, Math.ceil(bi.total / bi.pageSize)), bi.page + 1);
          refresh();
        }),
      );
      body.append(pager);
    }
  }
  function showBIRate(bi) {
    const rate = bi.rate || {};
    const d = dialog('不良率口径');
    const text = Number.isFinite(rate.value)
      ? G.fmt(bi.quantity) + ' 件不良 ÷ ' + G.fmt(rate.denominator) + ' 件匹配产量 = ' + formatPercent(rate.value, 2)
      : rate.reason || '当前尚未匹配有效产量。';
    d.append(node('p', 'hs-dialog-note', text));
    if (bi.range) d.append(node('p', 'hs-dialog-note', periodDate(bi.range)));
    d.append(button('打开产量来源', () => {
      d.close();
      onAnalysisTab('sources');
    }));
  }
  function drillBI({ field, value, start, end, previous = false } = {}) {
    const d = dialog('BI来源明细'),
      content = node('div'),
      t = ++detailTicket;
    const linked = report.biSource?.sharedAnalysis;
    const base = structuredClone({ ...report.scope, ...report.biSource.range, periodOverview: false }),
      pref = { ...sourcePreference, mode: 'bi' };
    const biFilter = field ? { field, value } : null;
    d.append(content);
    let page = 1;
    async function loadPage() {
      content.replaceChildren(G.empty('正在读取BI明细…'));
      try {
        const result = await api('homeOverview', {
          query: { ...base, start: start || base.start, end: end || base.end, page, pageSize: 10 },
          preference: pref,
          biFilter,
          ...(linked && start && end ? { biRange: { start, end } } : {}),
          ...(linked && previous ? { biPeriod: 'previous' } : {}),
        });
        if (t !== detailTicket || !d.open) return;
        const bi = result.biSource;
        if (bi.state !== 'available') {
          content.replaceChildren(G.empty(bi.message || '无可用BI来源。'));
          return;
        }
        renderRows(content, bi.rows, bi.page, bi.total, {
          detail: true,
          columns: window.BIFieldLabels.columns(biColumns, bi),
        });
        const pager = node('div', 'hs-pagination');
        pager.append(
          node(
            'span',
            '',
            `共 ${bi.total} 行，数量合计 ${G.fmt(bi.quantity)} ${bi.unitLabel || 'pcs'}`,
          ),
          button('上一页', () => {
            page = Math.max(1, bi.page - 1);
            loadPage();
          }),
          button('下一页', () => {
            page = Math.min(Math.max(1, Math.ceil(bi.total / 10)), bi.page + 1);
            loadPage();
          }),
          ...(linked && !bi.analysisLink ? [] : [
            button('打开BI来源', () => {
              d.close();
              if (bi.channel === 'studio' && bi.analysisLink) {
                onAnalysisTab(bi.analysisLink.period, { ...bi.analysisLink, drill: true });
                return;
              }
              onNavigate(
                bi.channel === 'studio'
                  ? 'analysis-studio'
                  : bi.channel === 'daily'
                    ? 'bi-daily'
                    : 'bi-trends',
              );
            }),
          ]),
        );
        content.append(pager);
      } catch (e) {
        if (t === detailTicket && d.open) content.replaceChildren(G.empty(e.message));
      }
    }
    loadPage();
  }
  function confirmBIRowsExport(snapshot) {
    const { requestedDate, date } = snapshot.biSource.dateFallback;
    const d = dialog('确认导出业务日');
    const feedback = node('p', 'hs-dialog-note', '目标日 ' + requestedDate +
      ' 缺少数据。当前显示 ' + date + '，共 ' + G.fmt(snapshot.biSource.rowCount) + ' 条明细。');
    feedback.setAttribute('role', 'status');
    const save = button('导出 ' + date + ' 明细', async () => {
      if (save.disabled) return;
      save.disabled = true;
      try {
        await exportBIRows(snapshot);
        d.close();
      } catch (e) {
        feedback.textContent = e.message;
        save.disabled = false;
      }
    }, 'primary');
    d.append(feedback, save);
  }
  async function exportBIRows(snapshot) {
    const before = snapshot.biSource;
    if (!before?.range || !before.rowCount) throw Error('所选业务日没有匹配记录，无法导出明细。');
    const { start, end } = before.range;
    const ensureCurrent = () => {
      if (report !== snapshot || busy) throw Error('首页日期或筛选已变化，请重新导出。');
    };
    ensureCurrent();
    await client.flush();
    ensureCurrent();
    const result = await api('homeOverview', {
      query: { ...snapshot.scope, start, end, periodOverview: false, followSharedAnalysis: false },
      preference: { ...sourcePreference, mode: 'bi' },
      exportRows: true,
    });
    ensureCurrent();
    const bi = result.biSource;
    if (bi.state !== 'available') throw Error(bi.message || 'BI导出未完成，未生成空报表。');
    if (bi.revision !== before.revision || bi.range?.start !== start || bi.range?.end !== end)
      throw Error('BI来源或筛选已变化，请刷新首页后再导出。');
    const cols = [
      ['channel', '数据来源'],
      ['scopeName', '来源范围'],
      ...window.BIFieldLabels.columns(biColumns, bi),
    ];
    const cell = (value) => {
      let text = String(value ?? '');
      if (/^[=+@\-\t\r]/.test(text)) text = "'" + text;
      return '"' + text.replaceAll('"', '""') + '"';
    };
    const csv =
      '\ufeff' +
      [
        cols.map((x) => cell(x[1])).join(','),
        ...bi.rows.map((row) =>
          cols
            .map(([key]) =>
              cell(
                key === 'channel'
                  ? bi.channel === 'daily'
                    ? 'BI日报'
                    : bi.channel === 'studio'
                      ? 'BI自由分析'
                      : 'BI历史'
                  : key === 'scopeName'
                    ? bi.dailyScope
                    : row[key],
              ),
            )
            .join(','),
        ),
      ].join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })),
      a = node('a');
    a.href = url;
    a.download = 'BI首页明细_' + (start === end ? start : start + '至' + end) + '.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  function renderData() {
    if (!report || !$('hsMetrics')) return;
    if (report.primary?.source === 'bi') return renderBIData();
    const r = report;
    const totals = r.quality?.totals || {};
    const prior = r.periodComparison?.previous;
    const [, currentLabel, priorLabel] = periodNames[r.periodComparison?.grain] || ['', '当前', '上期'];
    const rate = r.quality?.rate?.status === 'available' ? r.quality.rate.value : null;
    const inspect = () => drill({ kind: 'quantity' });
    const change = quantityChange(r.recordDelta, r.recordChange, priorLabel, '条');
    $('hsMetrics').replaceChildren(
      homeKpi(currentLabel + '异常记录', G.fmt(r.recordCount), '条', '',
        () => drill({ kind: 'records' }), { change, id: 'records' }),
      homeKpi('不良率', formatPercent(rate, 2), '',
        rate == null ? '待匹配检验数量' : '检验数量 ' + G.fmt(totals.inspectedUnits) + ' 件',
        inspect, { accent: true, id: 'rate' }),
      homeKpi('检验不良件数', G.fmt(totals.defectiveUnits), '件', '', inspect, { id: 'defective' }),
      homeKpi(priorLabel + '异常记录', G.fmt(prior?.rowCount ?? r.previousCount), '条',
        prior ? periodDate(prior) : '',
        prior ? () => drill({ kind: 'records', start: prior.start, end: prior.end }) : null),
    );
    $('hsOtherMetrics')?.replaceChildren(
      homeKpi('未关闭异常', G.fmt(r.pending), '条', '',
        () => drill({ kind: 'records', status: 'notClosed' }), { id: 'pending' }),
      homeKpi('超期异常', G.fmt(r.overdue), '条', '',
        () => drill({ kind: 'records', status: 'overdue' }), { id: 'overdue' }),
    );
    const body = (key) => $('hsPanel-' + key),
      replace = (key, x) => {
        if (body(key)) body(key).replaceChildren(x);
      };
    replace(
      'trend',
      G.combo(r.periodTrend?.map((row) => ({
        ...row, recordCount: row.rowCount, defectiveUnits: row.quantity,
      })) || r.trend, {
        motionKey: 'home/trend',
        width: Math.max(280, (body('trend')?.clientWidth || 380) - 24),
        height: chartHeight('trend'),
        onRange: (p) => drill({ kind: 'records', start: p.start, end: p.end }),
        onQuantity: (p) => drill({ kind: 'quantity', start: p.start, end: p.end }),
      }),
    );
    replace(
      'issues',
      issueShares(r.issues, r.recordCount, '条', (value) => filterDrill('issue', value)),
    );
    replace(
      'process',
      G.ranking(r.processes, {
        motionKey: 'home/process',
        onSelect: (value) => filterDrill('process', value),
        unmapped: '未映射工序',
      }),
    );
    replace(
      'owners',
      r.owners.some((x) => x.value)
        ? G.ranking(r.owners, {
            motionKey: 'home/owners',
            limit: 10,
            onSelect: (value) => filterDrill('owner', value),
            unmapped: '未分配',
          })
        : G.empty('当前记录未填写跟进负责人；可在原待办跟进页补充。'),
    );
    replace(
      'comparison',
      r.periodComparison ? calendarChart([r.periodComparison.previous, r.periodComparison.current], {
        grain: r.periodComparison.grain, name: '异常记录数', unit: '条', field: 'rowCount',
        panel: 'comparison', comparison: true,
        open: ({ start, end }) => drill({ kind: 'records', start, end }),
      }) : G.combo(r.trend, {
        comparison: true,
        motionKey: 'home/comparison',
        width: Math.max(280, (body('comparison')?.clientWidth || 380) - 24),
        height: chartHeight('comparison'),
        onRange: (p, prior) =>
          drill({
            kind: 'records',
            start: prior
              ? shift(
                  p.start,
                  -Math.round((Date.parse(r.scope.end) - Date.parse(r.scope.start)) / 86400000) - 1,
                )
              : p.start,
            end: prior
              ? shift(
                  p.end,
                  -Math.round((Date.parse(r.scope.end) - Date.parse(r.scope.start)) / 86400000) - 1,
                )
              : p.end,
          }),
      }),
    );
    replace(
      'time',
      r.shifts.some((x) => x.value)
        ? G.ranking(r.shifts, {
            motionKey: 'home/time',
            onSelect: (value) => filterDrill('shift', value),
            unmapped: '未填写',
          })
        : G.empty('未提供报检班别字段，不按自然时间推断生产班次。'),
    );
    if (body('records')) renderRows(body('records'), r.rows, r.page, r.total);
    showDailyReading(r.periodTrend || r.trend, r.periodTrend ? 'rowCount' : 'recordCount', '条');
    showRankReading('process', r.processes, r.recordCount, '条', '工序');
    showRankReading('owners', r.owners, r.recordCount, '条', '跟进负责人');
  }
  function filterDrill(key, value) {
    drill({ kind: 'records', extra: { [key]: value } });
  }
  function renderRows(root, rows, page, total, { detail = false, columns = null } = {}) {
    root.replaceChildren();
    if (!rows.length) {
      root.append(G.empty('当前筛选没有记录。'));
      return;
    }
    const wrap = node('div', 'hs-table-scroll'),
      table = node('table', 'hs-table' + (detail ? ' hs-table-readonly' : '')),
      head = node('thead'),
      tr = node('tr');
    const cols = columns || [
      ['sequence', '序号'],
      ['date', '发现日期'],
      ['sn', 'SN'],
      ['process', '工序'],
      ['issue', '异常现象'],
      ['owner', '跟进负责人'],
      ['reporter', '报检人'],
      ['shift', '报检班别'],
      ['status', '状态'],
    ];
    for (const [key, label] of cols) {
      const th = node('th');
      if (!detail) {
        const b = button(label, () => {
          const q = transient();
          q.sort = {
            field: key,
            direction: q.sort.field === key && q.sort.direction === 'asc' ? 'desc' : 'asc',
          };
          active().sort = { ...q.sort };
          dirty();
          q.page = 1;
          refresh();
        });
        b.title = '按' + label + '排序';
        th.append(b);
      } else th.textContent = label;
      tr.append(th);
    }
    if (!detail) tr.append(node('th', '', '操作'));
    head.append(tr);
    table.append(head);
    const tbody = node('tbody');
    rows.forEach((row, i) => {
      const tr = node('tr');
      for (const [key] of cols) {
        const td = node('td');
        if (key === 'sequence') td.textContent = (page - 1) * 10 + i + 1;
        else if (key === 'status') {
          const tag = node(
            'span',
            'hs-status ' +
              ({ 待处理: 'pending', 处理中: 'working', 待验证: 'verify', 已关闭: 'closed' }[
                row.status
              ] || ''),
            row.status,
          );
          td.append(tag);
        } else
          td.textContent =
            row[key] === null || row[key] === undefined || row[key] === '' ? '—' : String(row[key]);
        td.title = td.textContent;
        tr.append(td);
      }
      if (!detail) {
        const td = node('td');
        td.append(button('查看', () => showRow(row), 'hs-table-link'));
        tr.append(td);
      }
      tbody.append(tr);
    });
    table.append(tbody);
    wrap.append(table);
    root.append(wrap);
    if (!detail) {
      const pager = node('div', 'hs-pagination');
      pager.append(
        node('span', '', `共 ${total} 条 · 第 ${page} 页`),
        button('上一页', () => {
          transient().page = Math.max(1, page - 1);
          refresh();
        }),
        button('下一页', () => {
          transient().page = Math.min(Math.ceil(total / 10), page + 1);
          refresh();
        }),
      );
      root.append(pager);
    }
  }
  function dialog(title, cls = '', returnFocus = '') {
    const d = $('hsDetail');
    if (d.open) d.close();
    d.replaceChildren();
    d.className = 'hs-dialog ' + cls;
    d.setAttribute('aria-label', title);
    d.dataset.returnFocus = returnFocus;
    const h = node('header', 'hs-dialog-head');
    h.append(
      node('h2', '', title),
      button('关闭', () => d.close(), 'hs-dialog-close'),
    );
    d.append(h);
    d.showModal();
    d.onclick = (event) => {
      if (event.target === d) d.close();
    };
    return d;
  }
  function showRow(row) {
    const d = dialog('异常分析行 · ' + row.sn),
      list = node('dl', 'hs-record-details');
    for (const [key, label] of [
      ['id', '永久记录编号'],
      ['date', '发现日期'],
      ['sn', 'SN'],
      ['issue', '异常现象'],
      ['process', '工序'],
      ['owner', '跟进负责人'],
      ['reporter', '报检人'],
      ['shift', '报检班别'],
      ['status', '处理状态'],
      ['dueDate', '处理期限'],
      ['relatedCode', '关联编号'],
    ])
      list.append(node('dt', '', label), node('dd', '', row[key] || '未填写'));
    d.append(
      list,
      button('打开原记录查询', () => {
        d.close();
        onNavigate('legacy-records');
      }),
    );
  }
  async function drill({ kind, extra = {}, start, end, status } = {}) {
    if (!report) return;
    const base = structuredClone(report.scope),
      d = dialog(kind === 'quantity' ? '检验数量来源与统计口径' : '当前条件对应异常记录');
    d.append(
      node(
        'p',
        'hs-dialog-note',
        kind === 'quantity'
          ? '件数来自检验事实；不从异常条数推算。不良率 = 不良件数合计 ÷ 检验件数合计。'
          : '按当前分析方案的日期、字段和搜索条件读取。',
      ),
    );
    const content = node('div');
    d.append(content);
    const t = ++detailTicket;
    let page = 1;
    async function fetchPage() {
      content.replaceChildren(G.empty('正在读取…'));
      try {
        const q = {
          ...base,
          start: start || base.start,
          end: end || base.end,
          filters: { ...base.filters, ...extra },
          page,
          pageSize: 10,
        };
        if (kind === 'quantity') {
          const result = await api('listData', {
            ...q,
            source: 'quality',
            search: '',
            sort: { field: 'businessDate', direction: 'desc' },
          });
          if (t !== detailTicket || !d.open) return;
          renderRows(content, result.rows, result.page, result.total, {
            detail: true,
            columns: result.columns.map((c) => [c.key, c.label]),
          });
          pager(result.page, result.total);
        } else {
          const result = await api('homeReport', {
            ...q,
            sort: { field: 'date', direction: 'desc' },
            followup: status || '',
          });
          if (t !== detailTicket || !d.open) return;
          let rows = result.rows;
          renderRows(content, result.rows, result.page, result.total, { detail: true });
          pager(result.page, result.total);
        }
      } catch (e) {
        if (t === detailTicket && d.open) content.replaceChildren(G.empty(e.message));
      }
    }
    function pager(current, total) {
      const p = node('div', 'hs-pagination');
      p.append(
        node('span', '', `共 ${total} 行 · 第 ${current} 页`),
        button('上一页', () => {
          page = Math.max(1, current - 1);
          fetchPage();
        }),
        button('下一页', () => {
          page = Math.min(Math.max(1, Math.ceil(total / 10)), current + 1);
          fetchPage();
        }),
      );
      content.append(p);
    }
    fetchPage();
  }
  async function fetchAll(q, status) {
    const rows = [];
    let revision = null,
      total = null;
    for (let page = 1; page <= 500; page++) {
      const r = await api('homeReport', { ...q, page, pageSize: 50 });
      if (revision !== null && (r.observationRevision !== revision || r.total !== total))
        throw Error('导出期间记录发生变化，请刷新后重试。');
      revision = r.observationRevision;
      total = r.total;
      rows.push(...r.rows);
      if (r.page * r.pageSize >= r.total) {
        const today = localToday();
        return status
          ? rows.filter((x) =>
              status === 'notClosed'
                ? x.status !== '已关闭'
                : x.status !== '已关闭' && x.dueDate && x.dueDate < today,
            )
          : rows;
      }
    }
    throw Error('导出或待办明细超过25000条，请缩小范围。');
  }
  async function exportRows() {
    if (!report || busy) return;
    try {
      if (report.primary?.source === 'bi') {
        if (report.biSource?.dateFallback) return confirmBIRowsExport(report);
        return await exportBIRows(report);
      }
      const rows = await fetchAll({ ...report.scope, sort: transient().sort });
      const cols = [
        ['id', '永久记录编号'],
        ['date', '发现日期'],
        ['sn', 'SN'],
        ['process', '工序'],
        ['issue', '异常现象'],
        ['owner', '跟进负责人'],
        ['reporter', '报检人'],
        ['shift', '报检班别'],
        ['status', '状态'],
      ];
      const cell = (x) => '"' + String(x ?? '').replaceAll('"', '""') + '"';
      const text =
        '\ufeff' +
        [
          cols.map((c) => cell(c[1])).join(','),
          ...rows.map((r) =>
            cols
              .map(([k]) => cell(/^[=+@\-]/.test(String(r[k] || '')) ? "'" + r[k] : r[k]))
              .join(','),
          ),
        ].join('\r\n');
      const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
      const a = node('a');
      a.href = url;
      a.download = '异常分析_' + localToday() + '.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) {
      error = e.message;
      showError();
    }
  }
  async function switchView(id) {
    if (id === data.activeId) return;
    try {
      await client.flush();
      data.activeId = id;
      arrangingPanels = false;
      report = null;
      error = '';
      dirty();
      await refresh();
    } catch (e) {
      error = e.message;
      showError();
    }
  }
  async function closeView(id) {
    if (data.views.filter((v) => v.open).length === 1) {
      error = '至少保留一个分析标签；关闭标签不会删除工作区。';
      showError();
      return;
    }
    try {
      await client.flush();
      data.views.find((v) => v.id === id).open = false;
      if (data.activeId === id) {
        data.activeId = data.views.find((v) => v.open).id;
        arrangingPanels = false;
      }
      dirty();
      report = null;
      await refresh();
    } catch (e) {
      error = e.message;
      showError();
    }
  }
  function newView() {
    const d = dialog('新建分析方案'),
      label = node('label', 'hs-setting-field', '工作区名称'),
      input = node('input');
    input.maxLength = 64;
    input.placeholder = '例如：装管日常异常';
    input.setAttribute('aria-label', '新分析方案名称');
    label.append(input);
    const copy = node('label', 'hs-panel-check'),
      checkbox = node('input');
    checkbox.type = 'checkbox';
    checkbox.checked = true;
    copy.append(checkbox, document.createTextNode('复制当前筛选和布局（不复制业务数据）'));
    const errorLabel = node('p', 'hs-error');
    d.append(
      label,
      copy,
      errorLabel,
      button(
        '创建工作区',
        async () => {
          if (!input.value.trim()) {
            errorLabel.textContent = '请填写工作区名称。';
            return;
          }
          if (data.views.filter((v) => v.id !== 'managed-overview').length >= 32) {
            errorLabel.textContent = '最多32个分析方案，请先复用已有视图。';
            return;
          }
          try {
            await client.flush();
            const v = checkbox.checked ? structuredClone(active()) : model.base();
            v.id = crypto.randomUUID();
            v.name = input.value.trim();
            v.open = true;
            data.views.push(v);
            const previousCards = chartLayouts.views.find((view) => view.id === data.activeId)?.cards;
            if (checkbox.checked && previousCards) saveChartLayout(v.id, structuredClone(previousCards));
            data.activeId = v.id;
            arrangingPanels = false;
            dirty();
            d.close();
            report = null;
            await refresh();
          } catch (e) {
            errorLabel.textContent = e.message;
          }
        },
        'primary',
      ),
    );
  }
  async function refresh({ sync } = {}) {
    if (!getContext().unlocked) return;
    ensureDOM();
    if (!(await init())) return;
    const t = ++ticket,
      epoch = generation;
    busy = true;
    pendingRange = sync ? pendingBiDateRange(sync.dates) : null;
    error = '';
    render();
    try {
      await client.flush();
      if (syncsBi()) await onWaitForAnalysis?.();
      if (t !== ticket || epoch !== generation || !getContext().unlocked) return;
      const accepted = !sync || await onSyncAnalysis(sync.period, sync.dates);
      if (t !== ticket || epoch !== generation || !getContext().unlocked) return;
      if (!accepted) {
        transient().biSelection = sync.before;
        pendingRange = null;
        render();
      }
      let follow = syncsBi();
      const request = () => api('homeOverview', {
        query: { ...scope(), ...(follow ? { followSharedAnalysis: true } : {}) },
        preference: sourcePreference,
        allDates: !follow && !transient().periodOverview && active().range === 'all',
      });
      let result = await request();
      if (t !== ticket || epoch !== generation || !getContext().unlocked) return;
      if (!follow && syncsBi(result)) {
        follow = true;
        await onWaitForAnalysis?.();
        if (t !== ticket || epoch !== generation || !getContext().unlocked) return;
        result = await request();
        if (t !== ticket || epoch !== generation || !getContext().unlocked) return;
      }
      if (!sync && syncsBi(result) && result?.primary?.source === 'bi' &&
          result.biSource?.channel === 'studio' && !result.biSource?.sharedAnalysis &&
          await onSyncAnalysis(grain(), { range: M.calendarRange(grain()) })) {
        if (t !== ticket || epoch !== generation || !getContext().unlocked) return;
        result = await request();
        if (t !== ticket || epoch !== generation || !getContext().unlocked) return;
      }
      // An empty reply means "no data for this scope", not a broken renderer.
      // Keep report null so the normal placeholder state (and a readable
      // notice) is shown instead of turning it into a render failure.
      report = result && typeof result === 'object' ? result : null;
      const biLink = result?.biSource?.analysisLink;
      transient().biSelection = syncsBi(result) && biLink ? biLink : null;
      if (!report) error = '首页数据暂不可用，请检查数据来源后点击“重新读取配置”。';
      sourcePreference = result?.sourcePreferences || sourcePreference;
      transient().page = result?.page || 1;
      busy = false;
      pendingRange = null;
      render();
    } catch (e) {
      if (t === ticket && epoch === generation) {
        if (sync) transient().biSelection = sync.before;
        busy = false;
        pendingRange = null;
        report = null;
        error = e.message;
        render();
      }
    }
  }
  async function load() {
    return refresh();
  }
  return {
    load,
    sourceMode: () => sourcePreference.mode,
    async setSourceMode(mode) {
      if (!['records', 'bi'].includes(mode)) throw Error('请选择工作区类型。');
      sourcePreference = { ...sourcePreference, mode };
      client.change(SOURCE, sourcePreference);
      await client.flush();
    },
    async prepare() {
      ensureDOM();
      await init();
      renderNav();
    },
    setRoute(route) {
      currentRoute = route;
      if (route !== 'home') arrangingPanels = false;
      ensureDOM();
      renderNav();
    },
    async inheritWorkspace(preferences, name) {
      if (!(await init())) throw Error('分析配置未恢复，未覆盖原配置。');
      data = model.inheritWorkspace(data, preferences, name);
      temporary.delete('managed-overview');
      dirty();
      await client.flush();
    },
    invalidate() {
      ticket++;
      report = null;
      busy = true;
      pendingRange = null;
    },
    fail(text) {
      ticket++;
      report = null;
      busy = false;
      pendingRange = null;
      error = text;
      render();
    },
    flush: () => client.flush(),
    async reload() {
      ready = false;
      opening = null;
      return refresh();
    },
    clear() {
      cancelAnimationFrame(resizeFrame);
      observedWidth = 0;
      observedHeight = 0;
      arrangingPanels = false;
      chartLayouts = { views: [] };
      layoutControls?.destroy();
      layoutControls = null;
      settingsVisible = false;
      generation++;
      ticket++;
      detailTicket++;
      ready = false;
      opening = null;
      report = null;
      busy = false;
      pendingRange = null;
      error = '';
      clearTimeout(queryTimer);
      temporary.clear();
      client.detach();
      data = model.defaults();
      sourcePreference = { mode: 'auto', channel: 'auto', dailyScope: '', employee: '' };
      homeColumns = { sources: {} };
      if ($('hsDetail')?.open) $('hsDetail').close();
      $('hsChartFilterDialogs')?.querySelectorAll('dialog[open]').forEach((dialog) => dialog.close());
      if ($('hsSearch')) $('hsSearch').value = '';
      $('hsDetail')?.replaceChildren();
      $('homeStudio')?.replaceChildren();
      $('hsNavigation')?.replaceChildren();
      navigationMode = '';
      activeNavigationButton = null;
      renderedNavigationSettings = null;
      navigationGroups.clear();
      navigationRoutes.clear();
      const path = $('dashboardPath');
      renderedPath = '';
      if (path) {
        path.hidden = true;
        path.replaceChildren();
      }
    },
  };
};
