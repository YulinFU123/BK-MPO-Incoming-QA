'use strict';
(() => {
  const periods = {
    day: ['较前一天', '前一天'],
    week: ['较上周同期', '上周同期'],
    month: ['较上月同期', '上月同期'],
  };
  const dimensions = { employee: '责任人', process: '责任工序', reason: '不良项' };
  const axes = { day: 'Day', week: 'Week', month: 'Month', employee: 'Employee', process: 'Process', reason: 'Reason' };
  const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
  const percentage = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });
  const quantity = (value) => value == null ? '—' : number.format(value);
  const signed = (value, format) =>
    (value > 0 ? '+' : value < 0 ? '−' : '') + format.format(Math.abs(value));

  function groupName(key, dimension) {
    return String(key || ('未填写' + dimensions[dimension]));
  }

  function formatChange(row) {
    if (row.state === 'unavailable' || row.change == null) return '—';
    if (row.state === 'new') return '新增 ' + signed(row.change, number);
    if (row.change === 0) return '持平';
    const label = row.change > 0 ? '增加' : '减少';
    const delta = signed(row.change, number);
    return row.growth == null ? label + ' ' + delta
      : label + ' ' + delta + ' · ' + signed(row.growth, percentage);
  }

  function create({ el, btn, load, exportExcel, onGuide = () => {} }) {
    let scopeKey, mounted, requestId = 0;
    const state = {};
    function invalidate() {
      requestId++;
      Object.assign(state, { loading: false, data: null, error: '' });
    }
    function reset() {
      mounted = null;
      scopeKey = undefined;
      Object.assign(state, { open: false, period: 'day', dimension: 'employee' });
      clearSelection();
      invalidate();
    }
    function clearSelection() {
      Object.assign(state, { search: '', page: 1, key: undefined, reasonPage: 1 });
    }
    reset();

    async function refresh(nextGuide) {
      const thisRequest = ++requestId;
      Object.assign(state, { loading: true, error: '', data: null });
      paint();
      try {
        const { period, dimension, search, page, key, reasonPage } = state;
        const data = await load({ period, dimension, search, page, reasonPage,
          ...(key === undefined ? {} : { key }) });
        if (requestId !== thisRequest) return;
        state.data = data;
      } catch (error) {
        if (requestId !== thisRequest) return;
        state.error = error.message || '暂时无法读取历史数据。';
      } finally {
        if (requestId === thisRequest) {
          state.loading = false;
          paint(nextGuide);
        }
      }
    }

    function axesButtons(labels, key, activate) {
      const buttons = {};
      for (const [id, label] of Object.entries(labels)) {
        const button = btn(label, () => activate(id));
        button.id = 'labHistory' + axes[id];
        button.setAttribute('aria-pressed', String(state[key] === id));
        buttons[id] = button;
      }
      return buttons;
    }

    function choosePeriod(period) {
      Object.assign(state, { period, page: 1, key: undefined, reasonPage: 1 });
      if (mounted) onGuide('period', mounted.dimensionButtons.employee);
      return refresh();
    }

    function chooseDimension(dimension) {
      state.dimension = dimension;
      clearSelection();
      if (mounted) mounted.input.value = '';
      return refresh('dimension');
    }

    function selectGroup(key) {
      if (state.key === key) {
        Object.assign(state, { key: undefined, reasonPage: 1 });
        paint({ focusGroup: key });
        return;
      }
      Object.assign(state, { key, reasonPage: 1 });
      return refresh('group');
    }

    function comparisonTable(rows, axis, interactive) {
      const wrap = el('div', undefined, 'lab-history-table-wrap');
      wrap.tabIndex = 0;
      wrap.setAttribute('role', 'region');
      wrap.setAttribute('aria-label', dimensions[axis] + '比较表');
      const table = el('table', undefined, 'lab-history-table');
      const head = el('thead'), tr = el('tr'), body = el('tbody');
      for (const label of [dimensions[axis], '本期', '上期', '变化']) {
        const th = el('th', label);
        th.setAttribute('scope', 'col');
        tr.append(th);
      }
      head.append(tr);
      const actions = new Map();
      for (const row of rows) {
        const line = el('tr');
        const heading = el('th');
        heading.setAttribute('scope', 'row');
        const name = groupName(row.key, axis);
        if (interactive) {
          const button = btn(name, () => selectGroup(row.key));
          button.className = 'lab-history-group-button';
          button.setAttribute('aria-label', '查看' + name + '的不良项变化');
          button.setAttribute('aria-expanded', String(state.key === row.key));
          button.setAttribute('aria-controls', 'labHistoryDetails');
          heading.append(button);
          if (!actions.size) button.id = 'labHistoryFirstDetails';
          actions.set(row.key, button);
        } else {
          heading.append(el('span', name));
        }
        const current = el('td', undefined, 'lab-history-current');
        current.append(el('strong', quantity(row.quantity)));
        if (row.highest) current.append(el('span', '本期最高', 'lab-history-high'));
        const delta = el('td', formatChange(row), 'lab-history-delta');
        delta.setAttribute('data-change', row.state || 'unavailable');
        line.append(heading, current, el('td', quantity(row.previous)), delta);
        body.append(line);
      }
      table.append(head, body);
      wrap.append(table);
      return { wrap, actions };
    }

    function pager(info, target) {
      if (info.pages <= 1) return null;
      const group = el('nav', undefined, 'lab-history-pager');
      const isReason = target === 'reasonPage';
      group.setAttribute('aria-label', isReason ? '不良项变化分页' : '对比分组分页');
      const move = (offset) => {
        state[target] = info.page + offset;
        if (!isReason) {
          state.key = undefined;
          state.reasonPage = 1;
        }
        return refresh();
      };
      const prev = btn('上一页', () => move(-1)), next = btn('下一页', () => move(1));
      prev.disabled = info.page <= 1;
      next.disabled = info.page >= info.pages;
      group.append(prev, el('span', '第 ' + info.page + ' / ' + info.pages + ' 页', 'lab-muted'), next);
      return group;
    }

    function periodCard(label, value) {
      const card = el('div', undefined, 'lab-history-date');
      const dates = value.start === value.end ? value.start : value.start + ' 至 ' + value.end;
      card.append(el('span', label, 'lab-muted'), el('strong', dates),
        el('small', '已导入 ' + value.covered + ' / ' + value.days + ' 天', 'lab-muted'));
      return card;
    }

    function renderResult(result, nextGuide) {
      const { output } = mounted;
      const coverage = el('div', undefined, 'lab-history-coverage');
      coverage.append(periodCard('本期', result.current),
        periodCard(result.previousLabel || periods[result.period][1], result.previous));
      const overview = el('p', '按' + (result.metricLabel || '不良数量') + '统计，沿用页面筛选条件。', 'lab-muted');
      output.append(coverage, overview);
      if (result.rangeNote) output.append(el('p', result.rangeNote, 'lab-history-note'));
      if (!result.comparable && result.comparisonReason)
        output.append(el('p', result.comparisonReason, 'lab-history-note'));
      if (!result.rows.length) {
        const empty = el('p', state.search ? '没有找到匹配项，可以清空搜索再试。' :
          '已导入的日期内没有符合条件的不良记录。', 'lab-empty');
        output.append(empty);
        if (nextGuide === 'dimension') onGuide('emptyDimension', empty);
        return;
      }
      const layout = el('div', undefined, 'lab-history-results');
      const list = el('div', undefined, 'lab-history-list');
      const interactive = state.dimension !== 'reason';
      const rows = comparisonTable(result.rows, state.dimension, interactive);
      list.append(rows.wrap);
      const groupPages = pager(result, 'page');
      if (groupPages) list.append(groupPages);
      const details = el('section', undefined, 'lab-history-details');
      details.id = 'labHistoryDetails';
      details.hidden = state.key === undefined || result.selected?.key !== state.key;
      layout.append(list, details);
      output.append(layout);
      const first = rows.actions.values().next().value;
      if (first) {
        onGuide('groupTarget', first);
        if (nextGuide === 'dimension') onGuide('dimension', first);
      } else if (!interactive && nextGuide === 'dimension') {
        onGuide('reasonDimension', rows.wrap);
      }
      if (nextGuide?.focusGroup !== undefined) rows.actions.get(nextGuide.focusGroup)?.focus();
      if (details.hidden) return;
      const reasons = result.selected.reasons;
      const heading = el('h4', groupName(result.selected.key, state.dimension) + '的不良项变化');
      heading.id = 'labHistoryReasonsHeading';
      heading.tabIndex = -1;
      details.setAttribute('aria-labelledby', heading.id);
      details.append(heading);
      if (reasons?.rows.length) {
        details.append(comparisonTable(reasons.rows, 'reason', false).wrap);
        const reasonPages = pager(reasons, 'reasonPage');
        if (reasonPages) details.append(reasonPages);
      } else {
        details.append(el('p', '没有符合条件的不良项。', 'lab-empty'));
      }
      onGuide('detailTarget', heading);
      if (nextGuide === 'group') {
        heading.focus();
        onGuide('group', heading);
      }
    }

    function paint(nextGuide) {
      if (!mounted || !state.open) return;
      const { output, periodButtons, dimensionButtons, input, exportButton } = mounted;
      if (exportButton) exportButton.disabled = state.loading;
      for (const [key, button] of Object.entries(periodButtons))
        button.setAttribute('aria-pressed', String(state.period === key));
      for (const [key, button] of Object.entries(dimensionButtons))
        button.setAttribute('aria-pressed', String(state.dimension === key));
      const label = '搜索' + dimensions[state.dimension];
      input.placeholder = label;
      input.setAttribute('aria-label', label);
      output.replaceChildren();
      output.setAttribute('aria-busy', String(state.loading));
      if (state.loading) {
        const message = el('p', '正在计算两个时段的不良变化…', 'lab-muted');
        message.setAttribute('role', 'status');
        output.append(message);
      } else if (state.error) {
        const message = el('p', state.error, 'lab-error');
        message.setAttribute('role', 'alert');
        output.append(message, btn('重试读取', () => refresh()));
      } else if (state.data) {
        renderResult(state.data, nextGuide);
      }
      if (exportButton) onGuide('exportTarget', exportButton);
    }

    function render(container, { scopeKey: key, report }) {
      if (scopeKey !== key) {
        scopeKey = key;
        clearSelection();
        invalidate();
      }
      const section = el('details', undefined, 'lab-panel lab-history');
      section.id = 'labHistoryComparison';
      section.open = state.open;
      const summary = el('summary');
      summary.id = 'labHistorySummary';
      summary.append(el('strong', '分项历史对比'), el('small', '责任人、责任工序、不良项', 'lab-muted'));
      const content = el('div', undefined, 'lab-history-content');
      const intro = el('div', undefined, 'lab-history-intro');
      intro.append(el('p', '以筛选结束日 ' + report.range.end + ' 为准，选择要比较的时段。', 'lab-muted'));
      let exportButton;
      if (exportExcel) {
        const exportStatus = el('p', undefined, 'lab-muted lab-history-export-status');
        exportStatus.setAttribute('role', 'status');
        exportButton = btn('导出对比 Excel', async () => {
          exportStatus.textContent = '';
          const saved = await exportExcel(report);
          if (saved) exportStatus.textContent = '已保存 ' + saved.fileName;
        });
        exportButton.id = 'labHistoryExport';
        exportButton.title = '沿用页面已应用的筛选，导出三类分组和日、周、月对比。';
        intro.append(exportButton);
        content.append(intro, exportStatus);
      } else {
        content.append(intro);
      }
      const periodButtons = axesButtons(Object.fromEntries(Object.entries(periods).map(([id, labels]) => [id, labels[0]])),
        'period', choosePeriod);
      const dimensionButtons = axesButtons(dimensions, 'dimension', chooseDimension);
      const row = el('div', undefined, 'lab-history-controls');
      const periodsGroup = el('div', undefined, 'lab-history-actions control-segments');
      periodsGroup.setAttribute('role', 'group');
      periodsGroup.setAttribute('aria-label', '历史对比时段');
      periodsGroup.append(...Object.values(periodButtons));
      const dimsGroup = el('div', undefined, 'lab-history-actions control-segments');
      dimsGroup.setAttribute('role', 'group');
      dimsGroup.setAttribute('aria-label', '查看哪一类');
      dimsGroup.append(...Object.values(dimensionButtons));
      const search = el('form', undefined, 'lab-history-search');
      const input = el('input');
      input.type = 'search';
      input.value = state.search;
      const submit = btn('查找', () => searchGroup());
      submit.type = 'submit';
      submit.onclick = undefined;
      function searchGroup() {
        Object.assign(state, { search: input.value.trim(), page: 1, key: undefined, reasonPage: 1 });
        return refresh();
      }
      search.onsubmit = (event) => {
        event.preventDefault();
        return searchGroup();
      };
      search.append(input, submit);
      row.append(periodsGroup, dimsGroup, search);
      const output = el('div');
      content.append(row, output);
      section.append(summary, content);
      container.append(section);
      mounted = { section, output, periodButtons, dimensionButtons, input, exportButton };
      onGuide('entry', summary);
      section.ontoggle = () => {
        if (mounted?.section !== section) return;
        const changed = state.open !== section.open;
        state.open = section.open;
        if (!state.open) return;
        if (changed) onGuide('open', periodButtons.day);
        onGuide('periodTarget', periodButtons.day);
        onGuide('dimensionTarget', dimensionButtons.employee);
        if (state.data || state.loading || state.error) paint();
        else return refresh();
      };
      if (section.open) section.ontoggle();
      return section;
    }
    return { render, reset };
  }

  if (typeof module === 'object' && module.exports) module.exports = { create };
  else window.BIHistoryComparison = Object.freeze({ create });
})();
