'use strict';
(() => {
  const format = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
  const quantity = (value) => value == null ? '—' : format.format(value);
  const percent = (value) => value == null ? '—' : (100 * value).toFixed(2) + '%';
  const reasonName = (reason) => reason || '判定原因未填';
  const rosterSize = 8;

  function svgElement(tag, attributes = {}, text) {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) n.setAttribute(key, String(value));
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function renderTrend(target, trend, metric, openPoint) {
    const points = trend.points;
    if (!points.some((point) => point.share != null)) return null;
    const width = Math.max(480, points.length * 96 + 52);
    const height = 236, left = 56, right = width - 30, top = 28, bottom = 180;
    const maximum = Math.max(...points.map((point) => point.share ?? 0));
    const ceiling = [.01, .02, .04, .10, .20, .40, .60, .80, 1].find((n) => n >= maximum) ?? 1;
    const x = (index) => left + (right - left) * (index + .5) / points.length;
    const y = (share) => bottom - share / ceiling * (bottom - top);
    const svg = svgElement('svg', {
      viewBox: '0 0 ' + width + ' ' + height, width, height,
      role: 'group', 'aria-label': trend.selectedEmployee + '不良占比趋势',
    });
    const hints = window.ChartSurface?.feedback({ prompt: '移到节点查看每期数量和占比，点击查看这位责任人的明细。' });
    svg.style.minWidth = width + 'px';
    for (let i = 0; i <= 4; i++) {
      const value = i * ceiling / 4;
      const line = y(value);
      svg.append(
        svgElement('line', { x1: left - 4, y1: line, x2: right + 12, y2: line, class: 'lab-employee-gridline' }),
        svgElement('text', { x: left - 10, y: line + 4, 'text-anchor': 'end' }, percent(value)),
      );
    }
    let path = '', continuous = false;
    points.forEach((point, index) => {
      const axis = svgElement('text', { x: x(index), y: bottom + 28, 'text-anchor': 'middle', class: 'lab-employee-period' }, point.label);
      axis.append(svgElement('title', {}, point.start + ' 至 ' + point.end));
      svg.append(axis);
      if (point.share == null) {
        svg.append(svgElement('text', { x: x(index), y: bottom - 9, 'text-anchor': 'middle' }, '—'));
        continuous = false;
        return;
      }
      path += (continuous ? ' L ' : ' M ') + x(index) + ' ' + y(point.share);
      continuous = true;
    });
    svg.append(svgElement('path', { d: path, class: 'lab-employee-line' }));
    let first = null;
    points.forEach((point, index) => {
      if (point.share == null) return;
      const title = point.label + '，' + metric + ' ' + quantity(point.quantity) +
        '，筛中总量 ' + quantity(point.totalQuantity) + '，占比 ' + percent(point.share);
      const cx = x(index), cy = y(point.share);
      const node = svgElement('g', {
        role: 'button', tabindex: 0, 'aria-label': '查看' + title,
        'aria-controls': 'labEmployeeDetails', 'aria-expanded': false, class: 'lab-employee-point',
      });
      node.append(
        svgElement('title', {}, title),
        svgElement('circle', { cx, cy, r: 13, class: 'lab-employee-point-hit' }),
        svgElement('circle', { cx, cy, r: 4.5, class: 'lab-employee-dot' }),
        svgElement('text', { x: cx, y: cy - 11, 'text-anchor': 'middle' }, percent(point.share)),
        svgElement('path', {
          d: 'M 0 0 L 1 18 L 6 13 L 10 20 L 14 18 L 10 11 L 17 11 Z',
          transform: 'translate(' + (cx + 4) + ' ' + (cy + 3) + ')',
          class: 'lab-employee-cursor', 'aria-hidden': 'true',
        }),
      );
      if (hints) {
        hints.bind(node, title, () => openPoint(point, node), { expanded: true });
      } else {
        node.onclick = () => openPoint(point, node);
        node.onkeydown = (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            openPoint(point, node);
          }
        };
      }
      if (!first && (point.recordCount > 0 || point.quantity > 0)) first = node;
      svg.append(node);
    });
    if (hints) target.before(hints.readout);
    target.append(svg);
    window.ChartSurface?.animateUpdate?.(svg, 'employee/trend', [trend.selectedEmployee, metric, points]);
    return first;
  }

  window.openEmployeeAnalysis = async ({ host, request, report, filterText, el, btn, guide }) => {
    const dialog = el('dialog', undefined, 'lab-dialog lab-employee-dialog');
    dialog.setAttribute('aria-labelledby', 'labEmployeeHeading');
    const title = el('h3', '责任人分析');
    title.id = 'labEmployeeHeading';
    const heading = el('div', undefined, 'lab-employee-heading');
    const summary = el('div');
    const range = report.range;
    const cycle = { day: '按日', week: '按周', month: '按月' }[report.period] || '按日';
    summary.append(title, el('p', range.start + ' 至 ' + range.end + ' · ' + cycle + ' · 判定时间 07:00 划分业务日', 'lab-muted'));
    if (filterText) summary.append(el('p', filterText, 'lab-employee-filters'));
    const actions = el('div', undefined, 'lab-employee-actions');
    const hint = el('p', undefined, 'lab-employee-guide-hint');
    hint.setAttribute('role', 'status');
    hint.hidden = true;
    const guideHint = (text) => {
      if (exitGuide.hidden) return;
      hint.textContent = text;
      hint.hidden = false;
    };
    const exitGuide = btn('退出引导', () => {
      guide.exit();
      exitGuide.hidden = true;
      hint.hidden = true;
    });
    exitGuide.hidden = !guide;
    actions.append(exitGuide, btn('关闭', () => dialog.close()));
    heading.append(summary, actions);
    const area = el('div', undefined, 'lab-employee-area');
    const roster = el('section', undefined, 'lab-employee-roster'),
      trendArea = el('section', undefined, 'lab-employee-trend'),
      detail = el('section', undefined, 'lab-employee-detail');
    const rosterHeading = el('h4', '责任人');
    const rateNote = el('p', '按不良数量排序。个人不良率需要个人产量。', 'lab-employee-rate-note lab-muted');
    const search = el('input');
    search.type = 'search';
    search.placeholder = '搜索责任人';
    search.setAttribute('aria-label', '搜索责任人');
    const rosterRows = el('div'), rosterFooter = el('div', undefined, 'lab-employee-pager');
    roster.append(rosterHeading, rateNote, search, rosterRows, rosterFooter);
    detail.id = 'labEmployeeDetails';
    detail.hidden = true;
    area.append(roster, trendArea);
    dialog.append(heading, hint, area, detail);
    dialog.onclose = () => {
      dialog.remove();
      guide?.restore();
    };
    host.append(dialog);
    dialog.showModal();

    let trend = null, peoplePage = 0, loadToken = 0, detailToken = 0, expandedPoint = null;
    const reasonArea = el('section', undefined, 'lab-employee-reasons');
    const isCurrent = (token, active) => dialog.isConnected && token === active;
    const showFeedback = (target, text, error = false) => {
      const n = el('p', text, error ? 'lab-error' : 'lab-muted');
      n.setAttribute('role', error ? 'alert' : 'status');
      target.replaceChildren(n);
    };
    function renderRoster() {
      const people = trend.people.filter((person) => person.employee.toLowerCase().includes(search.value.trim().toLowerCase()));
      const pages = Math.max(1, Math.ceil(people.length / rosterSize));
      peoplePage = Math.min(peoplePage, pages - 1);
      const maximum = trend.people[0]?.quantity || 0;
      const unit = trend.metricLabel || report.metricLabel || '不良数量';
      const rows = people.slice(peoplePage * rosterSize, (peoplePage + 1) * rosterSize);
      rosterRows.replaceChildren();
      rosterFooter.replaceChildren();
      let first;
      for (const person of rows) {
        const select = btn('', () => loadTrend(person.employee, true), false);
        select.className = 'lab-employee-person';
        select.setAttribute('aria-pressed', String(person.employee === trend.selectedEmployee));
        const leading = maximum > 0 && person.quantity === maximum;
        select.setAttribute('aria-label', person.employee + '，' + unit + ' ' + quantity(person.quantity) +
          (leading ? '，数量最多' : ''));
        const displayName = el('span', person.employee);
        displayName.title = person.employee;
        const number = el('strong', quantity(person.quantity));
        const bar = el('span', undefined, 'lab-employee-person-bar');
        bar.setAttribute('aria-hidden', 'true');
        bar.append(el('i'));
        bar.firstChild.style.width = (maximum ? Math.max(0, Math.min(100, 100 * person.quantity / maximum)) : 0) + '%';
        select.append(displayName, number);
        if (leading) select.append(el('span', '数量最多', 'lab-employee-peak'));
        select.append(bar);
        rosterRows.append(select);
        first ??= select;
      }
      if (!rows.length) rosterRows.append(el('p', search.value ? '没有匹配的责任人。' : '筛选范围内没有已填写的责任人。', 'lab-muted'));
      if (pages > 1) {
        const move = (delta) => { peoplePage += delta; renderRoster(); };
        const previous = btn('上页', () => move(-1)), next = btn('下页', () => move(1));
        previous.disabled = peoplePage === 0;
        next.disabled = peoplePage === pages - 1;
        rosterFooter.append(previous, el('span', '第 ' + (peoplePage + 1) + '/' + pages + ' 页'), next);
      }
      guide?.point(first, 'staffOwner');
    }
    search.oninput = () => {
      peoplePage = 0;
      if (trend) renderRoster();
    };

    function closeDetails(restoreFocus = false) {
      detail.hidden = true;
      detailToken++;
      if (expandedPoint) {
        expandedPoint.setAttribute('aria-expanded', 'false');
        if (restoreFocus) expandedPoint.focus();
        expandedPoint = null;
      }
    }

    function openDetailSelection(range, node, reason) {
      closeDetails();
      expandedPoint = node;
      node.setAttribute('aria-expanded', 'true');
      return openDetails(range, 1, reason);
    }

    function renderReasons(summary, point = null) {
      reasonArea.hidden = summary === undefined;
      const heading = el('div', undefined, 'lab-employee-reason-heading');
      const title = el('h4', point ? point.label + ' · 不良分类' : '不良分类');
      heading.append(title);
      if (point) heading.append(btn('查看整个区间', () => {
        closeDetails();
        renderReasons(trend.reasonSummary);
        reasonArea.querySelector?.('button')?.focus();
      }));
      reasonArea.replaceChildren(heading);
      if (summary === undefined) return;
      if (!summary) {
        reasonArea.append(el('p', '绑定「判定原因」列后，这里会显示各类不良数量。', 'lab-muted'));
        return;
      }
      if (!summary.items.length) {
        reasonArea.append(el('p', '此范围内没有该责任人的不良记录。', 'lab-muted'));
        return;
      }
      const unit = trend.metricLabel || report.metricLabel || '不良数量';
      reasonArea.append(el('p', '按判定原因汇总。点击分类查看原始记录。', 'lab-muted'));
      const list = el('ul', undefined, 'lab-employee-reason-list');
      for (const item of summary.items) {
        const row = el('li');
        const button = btn('', () => openDetailSelection(point || trend.range, button, item.reason));
        button.className = 'lab-employee-reason';
        const name = reasonName(item.reason);
        const leading = summary.highestQuantity > 0 && item.quantity === summary.highestQuantity;
        button.setAttribute('aria-controls', detail.id);
        button.setAttribute('aria-expanded', 'false');
        button.setAttribute('aria-label', '查看' + name + '明细，' + unit + ' ' + quantity(item.quantity) +
          (leading ? '，数量最多' : ''));
        button.append(el('span', name), el('strong', quantity(item.quantity)));
        if (leading) button.append(el('span', '数量最多', 'lab-employee-peak'));
        row.append(button);
        list.append(row);
      }
      reasonArea.append(list);
      if (summary.pages > 1) {
        const pager = el('div', undefined, 'lab-employee-pager');
        const move = (page) => point
          ? openDetails(point, 1, undefined, page) : loadTrend(trend.selectedEmployee, false, page);
        const previous = btn('分类上一页', () => move(summary.page - 1));
        const next = btn('分类下一页', () => move(summary.page + 1));
        previous.disabled = summary.page <= 1;
        next.disabled = summary.page >= summary.pages;
        pager.append(previous, el('span', '第 ' + summary.page + '/' + summary.pages + ' 页'), next);
        reasonArea.append(pager);
      }
    }

    function renderDetails(response, point, reason, reasonPage) {
      const owner = trend.selectedEmployee;
      const label = el('h4', owner + ' · ' + (reason === undefined ? '不良明细' : reasonName(reason) + '明细'));
      label.tabIndex = -1;
      const metrics = el('p', point.start + ' 至 ' + point.end + ' · ' + quantity(response.recordCount) +
        ' 条记录 · ' + (trend.metricLabel || report.metricLabel || '不良数量') + ' ' + quantity(response.quantity), 'lab-muted');
      const tools = el('div', undefined, 'lab-employee-detail-heading');
      const close = btn('收起明细', () => closeDetails(true));
      tools.append(label, close);
      detail.replaceChildren(tools, metrics);
      if (response.details.length) {
        const scroll = el('div', undefined, 'lab-table-scroll');
        const table = el('table'), head = el('thead'), headers = el('tr'), body = el('tbody');
        const fields = (response.columns || []).filter((column) => !['businessDate', 'quantity'].includes(column.role));
        for (const name of ['判定业务日', trend.metricLabel || report.metricLabel || '不良数量', ...fields.map((column) => column.label)]) {
          const cell = el('th', name);
          cell.scope = 'col';
          headers.append(cell);
        }
        head.append(headers);
        for (const row of response.details) {
          const tr = el('tr');
          tr.append(el('td', row.date), el('td', quantity(row.quantity)));
          fields.forEach((column) => {
            const value = row.values?.[column.id];
            tr.append(el('td', value == null || value === '' ? '—' : value));
          });
          body.append(tr);
        }
        table.append(head, body);
        scroll.append(table);
        detail.append(scroll);
      } else detail.append(el('p', '该责任人在此区间没有命中的不良记录。', 'lab-muted'));
      if (response.pages > 1) {
        const pager = el('div', undefined, 'lab-employee-pager');
        const back = btn('上一页', () => openDetails(point, response.page - 1, reason, reasonPage));
        const next = btn('下一页', () => openDetails(point, response.page + 1, reason, reasonPage));
        back.disabled = response.page <= 1;
        next.disabled = response.page >= response.pages;
        pager.append(back, el('span', '第 ' + response.page + '/' + response.pages + ' 页'), next);
        detail.append(pager);
      }
      label.focus({ preventScroll: true });
      detail.scrollIntoView({ block: 'nearest' });
    }

    async function openDetails(point, page = 1, reason, reasonPage) {
      const token = ++detailToken;
      const owner = trend.selectedEmployee;
      detail.hidden = false;
      showFeedback(detail, '正在读取不良明细…');
      try {
        const data = await request('employeeDetails', {
          employee: owner, range: { start: point.start, end: point.end }, page,
          ...(reason === undefined ? {} : { employeeReason: reason }),
          ...(reasonPage === undefined ? {} : { reasonPage }),
        });
        if (!isCurrent(token, detailToken)) return;
        if (data.revision !== report.revision) throw Error('数据已更新。请关闭责任人分析并重新查询。');
        if (reason === undefined && point.label && data.reasonSummary !== undefined)
          renderReasons(data.reasonSummary, point);
        renderDetails(data, point, reason, reasonPage);
        if (data.recordCount > 0) {
          guide?.detailOpened();
          guideHint('已打开当前责任人的业务明细。可点其他节点继续查看。');
        }
      } catch (error) {
        if (isCurrent(token, detailToken)) showFeedback(detail, error.message, true);
      }
    }

    function renderSelected() {
      const selected = trend.people.find((person) => person.employee === trend.selectedEmployee);
      if (!selected) {
        showFeedback(trendArea, '核对责任人字段的映射，或调整筛选范围。');
        return;
      }
      const names = el('h4', selected.employee + ' · 不良情况');
      const unit = trend.metricLabel || report.metricLabel || '不良数量';
      const totals = el('p', undefined, 'lab-employee-totals');
      totals.append(el('strong', unit + ' ' + quantity(selected.quantity)),
        el('span', '区间占比 ' + percent(selected.share)));
      const description = el('p', '占比 = 该责任人的不良数量 ÷ 同一周期筛中总不良数量。点击节点查看具体不良记录。', 'lab-muted');
      trendArea.replaceChildren(names, totals, reasonArea, el('h4', '不良占比走势'), description);
      renderReasons(trend.reasonSummary);
      if (trend.unassignedQuantity > 0)
        trendArea.append(el('p', '分母包含未填写责任人的记录，其' + unit + '为 ' + quantity(trend.unassignedQuantity) + '。', 'lab-muted'));
      const scroll = el('div', undefined, 'lab-employee-chart');
      trendArea.append(scroll);
      const first = renderTrend(scroll, trend, unit, (point, node) => openDetailSelection(point, node));
      if (!trend.points.some((point) => point.share != null))
        scroll.append(el('p', '筛选范围内没有有效不良总量，暂不计算占比。', 'lab-empty'));
      else if (trend.points.some((point) => point.share == null))
        trendArea.append(el('p', '“—”表示该周期没有有效筛中总量。', 'lab-muted'));
      guide?.point(first, 'staffPoint');
    }

    async function loadTrend(employee, explicit = false, reasonPage) {
      const token = ++loadToken;
      closeDetails();
      if (!trend || trend.selectedEmployee !== employee || reasonPage !== undefined) {
        showFeedback(trendArea, '正在计算责任人不良占比…');
        try {
          const data = await request('employeeTrend', {
            ...(employee === undefined ? {} : { employee }),
            ...(reasonPage === undefined ? {} : { reasonPage }),
          });
          if (!isCurrent(token, loadToken)) return;
          if (data.revision !== report.revision) throw Error('数据已更新。请关闭责任人分析并重新查询。');
          trend = data;
        } catch (error) {
          if (isCurrent(token, loadToken)) showFeedback(trendArea, error.message, true);
          return;
        }
      }
      if (explicit) {
        if (trend.points.some((point) => point.share != null && (point.recordCount > 0 || point.quantity > 0))) {
          guide?.ownerSelected();
          guideHint('点击光标指向的节点，查看该周期的不良明细。');
        } else guideHint('当前责任人没有可用的不良占比节点。可选择其他责任人。');
      } else if (trend.people.length) {
        guide?.opened();
        guideHint('点击光标指向的责任人，也可以选择其他人。');
      }
      renderRoster();
      renderSelected();
    }
    await loadTrend();
  };
})();
