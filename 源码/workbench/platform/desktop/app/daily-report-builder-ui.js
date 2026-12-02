'use strict';
// Renderer only. Durable settings and values are supplied by the daily report host.
window.renderDailyReportBuilder = (root, options) => {
  const state = options.reportBuilderState;
  if (!state || !options.saveReportBuilder) return;
  const { source, settings } = options;
  const blank = () => ({ sheets: [], processField: '', processRules: [], dailySheetIds: null, dailyRateIds: ['overall'] });
  const saved = settings.reportBuilder || null;
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };
  const details = el('details', undefined, 'drb');
  details.open = Boolean(state.open);
  details.ontoggle = () => { state.open = details.open; };
  details.append(el('summary', '自定义分表与工序日报' +
    (saved ? '（' + saved.sheets.length + ' 张表）' : '')));
  const content = el('div', undefined, 'drb-content');
  details.append(content);
  root.append(details);
  const feedback = el('p', '', 'drb-feedback');
  feedback.setAttribute('role', 'status');
  const say = (message, error = false) => {
    feedback.textContent = message;
    feedback.classList.toggle('lab-error', error);
  };
  const button = (label, action, variant = 'secondary') => {
    const node = el('button', label, 'button ' + variant);
    node.type = 'button';
    node.onclick = async () => {
      try { await action(); } catch (error) { say(error.message, true); }
    };
    return node;
  };
  const field = (label, control) => {
    const node = el('label', label, 'drb-field');
    control.setAttribute('aria-label', label);
    node.append(control);
    return node;
  };
  const select = (label, choices, value, change) => {
    const node = el('select');
    choices.forEach(([key, title]) => node.add(new Option(title, key)));
    node.value = value;
    node.onchange = () => change(node.value);
    return field(label, node);
  };
  const check = (label, value, change) => {
    const input = el('input');
    input.type = 'checkbox';
    input.checked = value;
    input.onchange = () => change(input.checked);
    const node = el('label', undefined, 'drb-check');
    node.append(input, el('span', label));
    return node;
  };
  const touch = () => { state.dirty = true; say('有更改，保存后应用。'); };
  const nameOf = (sheet, index) =>
    options.previewSheetName?.(sheet, index) || sheet.name.trim() || '自动：由所选内容命名';
  const sheetNameNodes = new Map(), rateNameNodes = new Map(), rateScopeNameNodes = new Map();
  let refreshReasonChoices = () => {};
  const rememberSheetName = (sheet, node) => {
    if (!sheetNameNodes.has(sheet.id)) sheetNameNodes.set(sheet.id, []);
    sheetNameNodes.get(sheet.id).push(node);
  };
  const columnLabel = (id) => source.columns.find((column) => column.id === id)?.label || '未选择字段';
  const freshId = (kind) => kind + '-' + crypto.randomUUID();
  const keywordText = (words) => words.join('\n');
  const keywordList = (text) => [...new Set(text.split(/\r?\n/).map((word) => word.trim()).filter(Boolean))];
  let revision = 0;

  async function commit(builder) {
    if (content.inert) return;
    content.inert = true;
    content.setAttribute('aria-busy', 'true');
    say('正在保存导表设置…');
    try {
      if (await options.saveReportBuilder(builder) !== true) {
        say('未保存，请核对提示后重试。', true);
        return;
      }
      state.draft = null;
      state.dirty = false;
      // The host rerenders with persisted settings; it owns the saved baseline.
      if (content.isConnected) say('已保存自定义导表设置。');
    } finally {
      content.inert = false;
      content.setAttribute('aria-busy', 'false');
    }
  }
  function draw() {
    revision++;
    sheetNameNodes.clear();
    rateNameNodes.clear();
    rateScopeNameNodes.clear();
    refreshReasonChoices = () => {};
    content.replaceChildren();
    content.append(el('p', '分析页的多字段筛选限定公共数据范围。下面每张工作表再选择自己的字段和值，互不替代公共筛选。', 'lab-muted'));
    if (!state.draft) {
      const summary = el('p', saved
        ? saved.sheets.length + ' 张自定义工作表，' + saved.processRules.length + ' 条工序匹配规则。'
        : '按需要组合工作表；原有分表、产量和模板设置会继续保留。', 'drb-status');
      const actions = el('div', undefined, 'drb-actions');
      actions.append(button(saved ? '编辑自定义导表' : '配置自定义导表', () => {
        state.draft = structuredClone(saved || blank());
        state.dirty = false;
        state.selectedId = state.draft.sheets.some((sheet) => sheet.id === state.selectedId)
          ? state.selectedId : state.draft.sheets[0]?.id || '';
        draw();
      }, 'primary'));
      if (saved) actions.append(button('使用原有导表设置', () => commit(null)));
      content.append(summary, actions, feedback);
      return;
    }
    const draft = state.draft;
    const split = el('div', undefined, 'drb-split');
    const library = el('section', undefined, 'drb-library');
    library.setAttribute('aria-label', '自定义工作表列表');
    library.append(el('h4', '要导出的工作表'));
    const entries = el('div', undefined, 'drb-sheet-list');
    const add = button('新增工作表', () => {
      if (draft.sheets.length >= 24) return;
      const sheet = { id: freshId('sheet'), field: settings.reasonColumn || options.automaticReason ||
        source.mapping?.defect || source.columns[0]?.id || '', values: [], name: '', separator: '、',
        chart: 'column', sort: 'quantity-desc' };
      draft.sheets.push(sheet);
      if (Array.isArray(draft.dailySheetIds)) draft.dailySheetIds.push(sheet.id);
      state.selectedId = sheet.id;
      touch();
      draw();
    });
    add.disabled = draft.sheets.length >= 24;
    library.append(entries, add);
    draft.sheets.forEach((sheet, index) => {
      const entry = button('', () => { state.selectedId = sheet.id; draw(); });
      entry.className = 'drb-sheet' + (sheet.id === state.selectedId ? ' is-selected' : '');
      entry.setAttribute('aria-pressed', String(sheet.id === state.selectedId));
      const title = el('strong', nameOf(sheet, index));
      rememberSheetName(sheet, title);
      entry.append(title,
        el('small', columnLabel(sheet.field) + '，' + sheet.values.length + ' 项'));
      entries.append(entry);
    });
    if (!draft.sheets.length) entries.append(el('p', '点击「新增工作表」，选择字段和内容。', 'lab-muted'));
    const editor = el('section', undefined, 'drb-sheet-editor');
    editor.setAttribute('aria-label', '工作表设置');
    split.append(library, editor);
    content.append(split);
    const sheet = draft.sheets.find((item) => item.id === state.selectedId) || draft.sheets[0];
    if (sheet) renderSheet(editor, draft, sheet);
    else editor.append(el('p', '每张表可以选择不同的字段，例如判定原因、责任工序或产品类型。', 'lab-muted'));
    renderProcessRules(draft);
    renderDaily(draft);
    const footer = el('footer', undefined, 'drb-save');
    const actions = el('div', undefined, 'drb-actions');
    actions.append(button('保存并应用导表方案', () => {
      const next = structuredClone(draft);
      next.sheets.forEach((sheet) => {
        if (!sheet.field || !sheet.values.length) throw Error('请为每张工作表选择字段，并至少勾选一项内容。');
        if (sheet.values.length > 24) throw Error('每张工作表最多选择 24 项。');
        sheet.name = sheet.name.trim();
      });
      next.processRules.forEach((rule) => {
        rule.label = rule.label.trim();
        if (!rule.label || !rule.defectKeywords.length || !rule.productionKeywords.length)
          throw Error('每条工序规则需要名称、不良工序关键词和产量工序关键词。');
        if (rule.defectKeywords.length > 12 || rule.productionKeywords.length > 12)
          throw Error('每条工序规则的每侧最多填写 12 个关键词。');
        if ([...rule.defectKeywords, ...rule.productionKeywords].some((word) => word.length > 80))
          throw Error('每个工序关键词最多 80 个字符。');
      });
      return commit(next);
    }, 'primary'), button('取消自定义编辑', () => {
      state.draft = null;
      state.dirty = false;
      draw();
    }));
    footer.append(feedback, actions);
    content.append(footer);
  }
  function renderSheet(target, draft, sheet) {
    const index = draft.sheets.indexOf(sheet);
    const heading = el('div', undefined, 'drb-heading');
    heading.append(el('h4', '工作表设置'), button('移除此工作表', () => {
      draft.sheets = draft.sheets.filter((item) => item.id !== sheet.id);
      if (Array.isArray(draft.dailySheetIds))
        draft.dailySheetIds = draft.dailySheetIds.filter((id) => id !== sheet.id);
      state.selectedId = draft.sheets[Math.min(index, draft.sheets.length - 1)]?.id || '';
      touch();
      draw();
    }, 'danger'));
    const fields = el('div', undefined, 'drb-fields');
    const name = el('input');
    name.type = 'text';
    name.maxLength = 31;
    name.value = sheet.name;
    name.placeholder = '留空，按所选内容自动命名';
    const preview = el('p', undefined, 'drb-name-preview');
    const showName = () => {
      const value = nameOf(sheet, index);
      preview.textContent = '工作表名称：' + value;
      sheetNameNodes.get(sheet.id)?.forEach((node) => { node.textContent = value; });
    };
    name.oninput = () => { sheet.name = name.value; touch(); showName(); };
    fields.append(field('中文短名（可选）', name),
      select('自动名称分隔符', [['、', '顿号 、'], ['/', '斜杠 /（导出时替换为横线）'],
        ['＋', '加号 ＋'], ['·', '间隔点 ·'], ['-', '横线 -'], [' ', '空格']],
      sheet.separator || '、', (value) => { sheet.separator = value; touch(); showName(); }),
      select('选值字段', source.columns.map((column) => [column.id, column.label]), sheet.field, (value) => {
        sheet.field = value;
        sheet.values = [];
        touch();
        draw();
      }));
    showName();
    target.append(heading, fields, preview,
      el('p', '切换字段会清除这张表的旧选值。名称、选值和图形只影响这张表。', 'lab-muted'));
    const charts = el('div', undefined, 'drb-fields');
    charts.append(select('图表类型', [['column', '簇状柱形图'], ['line', '折线图'], ['stacked', '堆积柱形图']],
      sheet.chart, (value) => { sheet.chart = value; touch(); }),
      select('图内排序', [['quantity-desc', '数量从大到小'], ['quantity-asc', '数量从小到大'],
        ['name-asc', '名称正序'], ['name-desc', '名称倒序']], sheet.sort,
      (value) => { sheet.sort = value; touch(); }));
    target.append(charts, el('p', '名称与各数据系列按相同顺序排列，排序不会改变原始记录。', 'lab-muted'));
    renderValues(target, sheet, showName);
  }
  function renderValues(target, sheet, showName) {
    const wrap = el('div', undefined, 'drb-values');
    const search = el('input');
    search.type = 'search';
    search.placeholder = '查找当前筛选范围内的内容';
    const list = el('div', undefined, 'drb-value-list');
    list.setAttribute('aria-label', '此工作表的选值');
    const status = el('p', '', 'lab-muted');
    status.setAttribute('role', 'status');
    const paging = el('div', undefined, 'drb-actions');
    const tools = el('div', undefined, 'drb-actions');
    const clearSelection = button('清空本表选值', () => {
      sheet.values = [];
      touch(); drawValues(); showName();
    }, 'danger');
    tools.append(clearSelection);
    wrap.append(field('查找内容', search), status, list, tools, paging);
    target.append(wrap);
    const epoch = revision;
    let offset = 0, request = 0, timer, page = null, note = '';
    const drawValues = () => {
      clearSelection.disabled = !sheet.values.length;
      list.replaceChildren();
      paging.replaceChildren();
      const visible = new Set((page?.values || []).map((row) => row.value));
      const rows = [...sheet.values.filter((value) => !visible.has(value)).map((value) => ({ value, label: value })),
        ...(page?.values || []).filter((row) => row.value !== '')];
      rows.forEach(({ value, label = value, count }) => {
        const item = check(label + (count === undefined ? '（已选）' : '（' + count + ' 条）'),
          sheet.values.includes(value), (selected) => {
            if (selected && sheet.values.length >= 24) {
              item.children[0].checked = false;
              status.textContent = '每张工作表最多选择 24 项，请先取消不需要的内容。';
              return;
            }
            sheet.values = selected ? [...sheet.values, value] : sheet.values.filter((old) => old !== value);
            clearSelection.disabled = !sheet.values.length;
            touch();
            status.textContent = '已选 ' + sheet.values.length + ' 项';
            showName();
          });
        list.append(item);
      });
      status.textContent = note + (note ? '，' : '') + '已选 ' + sheet.values.length + ' 项';
      if (offset) paging.append(button('上一页选值', () => { offset = Math.max(0, offset - 200); return load(); }));
      if (page?.more) paging.append(button('下一页选值', () => { offset += 200; return load(); }));
      if (page && !rows.length) list.append(el('p', '没有匹配内容，请修改关键词或分析页筛选。', 'lab-muted'));
    };
    async function load() {
      if (!options.loadColumnOptions || !sheet.field) {
        note = '请先应用分析页的日期和筛选，再读取选值';
        drawValues();
        return;
      }
      clearTimeout(timer);
      const ticket = ++request;
      note = '正在读取';
      page = null;
      drawValues();
      try {
        const response = await options.loadColumnOptions(sheet.field, search.value.trim(), offset);
        if (ticket !== request || epoch !== revision || !wrap.isConnected) return;
        page = response;
        note = '勾选要放到同一张表的内容';
        drawValues();
      } catch (error) {
        if (ticket !== request || epoch !== revision || !wrap.isConnected) return;
        note = '读取失败：' + error.message;
        drawValues();
        paging.append(button('重试读取选值', load));
      }
    }
    search.oninput = (event) => {
      if (event?.isComposing) return;
      request++;
      offset = 0;
      clearTimeout(timer);
      timer = setTimeout(load, 180);
    };
    queueMicrotask(() => { if (wrap.isConnected) void load(); });
  }
  function renderProcessRules(draft) {
    const fold = el('details', undefined, 'drb-fold');
    fold.open = Boolean(state.processOpen);
    fold.ontoggle = () => { state.processOpen = fold.open; };
    fold.append(el('summary', '工序不良率匹配（' + draft.processRules.length + ' 条规则）'),
      el('p', '每条规则分别填写不良表工序与产量表工序关键词。同侧关键词须全部命中；报表会核对日期和产量，缺少分母时保留说明。', 'lab-muted'),
      select('不良表工序字段', [['', '自动：使用已绑定的责任工序'],
        ...source.columns.map((column) => [column.id, column.label])], draft.processField,
      (value) => { draft.processField = value; touch(); }));
    draft.processRules.forEach((rule, index) => {
      const row = el('fieldset', undefined, 'drb-rule');
      row.append(el('legend', '工序规则 ' + (index + 1)));
      const label = el('input');
      label.type = 'text';
      label.value = rule.label;
      label.maxLength = 31;
      label.placeholder = '例如 剪线及装管';
      label.oninput = () => {
        rule.label = label.value;
        const title = rateNameNodes.get(rule.id);
        if (title) title.textContent = rule.label.trim() || '工序规则 ' + (index + 1);
        const scope = rateScopeNameNodes.get(rule.id);
        if (scope) scope.textContent = rule.label.trim() || '工序规则 ' + (index + 1);
        refreshReasonChoices();
        touch();
      };
      const fields = el('div', undefined, 'drb-fields');
      fields.append(field('工序名称', label));
      for (const [key, title] of [['defectKeywords', '不良工序关键词（每行一个）'],
        ['productionKeywords', '产量工序关键词（每行一个）']]) {
        const control = el('textarea');
        control.rows = 3;
        control.maxLength = 2048;
        control.value = keywordText(rule[key]);
        control.oninput = () => { rule[key] = keywordList(control.value); touch(); };
        fields.append(field(title, control));
      }
      row.append(fields, button('移除工序规则 ' + (index + 1), () => {
        draft.processRules = draft.processRules.filter((item) => item.id !== rule.id);
        draft.dailyRateIds = draft.dailyRateIds.filter((id) => id !== rule.id && !id.startsWith('reason:' + rule.id + ':'));
        touch(); draw();
      }, 'danger'));
      fold.append(row);
    });
    const add = button('新增工序匹配', () => {
      if (draft.processRules.length >= 12) return;
      draft.processRules.push({ id: freshId('process'), label: '', defectKeywords: [], productionKeywords: [] });
      state.processOpen = true;
      touch(); draw();
    });
    add.disabled = draft.processRules.length >= 12;
    fold.append(add);
    content.append(fold);
  }
  function renderDaily(draft) {
    const fold = el('details', undefined, 'drb-fold');
    fold.open = Boolean(state.dailyOpen);
    fold.ontoggle = () => { state.dailyOpen = fold.open; };
    fold.append(el('summary', '日报选图与不良率'),
      check('全部自定义工作表的图都放入日报', draft.dailySheetIds === null, (yes) => {
        draft.dailySheetIds = yes ? null : draft.sheets.map((sheet) => sheet.id);
        state.dailyOpen = true; touch(); draw();
      }));
    const choices = el('div', undefined, 'drb-daily-choices');
    if (draft.dailySheetIds !== null) draft.sheets.forEach((sheet, index) => {
      const item = check(nameOf(sheet, index), draft.dailySheetIds.includes(sheet.id), (yes) => {
        draft.dailySheetIds = yes ? [...draft.dailySheetIds, sheet.id] : draft.dailySheetIds.filter((id) => id !== sheet.id);
        touch();
      });
      rememberSheetName(sheet, item.children[1]);
      choices.append(item);
    });
    fold.append(choices, el('h4', '显示的不良率'));
    const rates = [{ id: 'overall', label: '总不良率' },
      ...draft.processRules.map((rule, index) => ({ id: rule.id, label: rule.label.trim() || '工序规则 ' + (index + 1) }))];
    const toggleRate = (id, yes, item) => {
      if (yes && draft.dailyRateIds.length >= 24) {
        item.children[0].checked = false;
        say('日报最多选择 24 条不良率，请先取消不需要的项目。', true);
        return false;
      }
      draft.dailyRateIds = yes ? [...draft.dailyRateIds, id] : draft.dailyRateIds.filter((old) => old !== id);
      touch();
      return true;
    };
    rates.forEach(({ id, label }) => {
      const item = check(label, draft.dailyRateIds.includes(id), (yes) => {
        toggleRate(id, yes, item);
      });
      rateNameNodes.set(id, item.children[1]);
      fold.append(item);
    });
    const reasonRates = options.reasonRateChoices?.(draft) || [];
    if (reasonRates.length) {
      const reasons = el('details', undefined, 'drb-reason-rates');
      const heading = el('summary');
      const updateHeading = () => { heading.textContent = '分项不良率（已选 ' +
        draft.dailyRateIds.filter((id) => id.startsWith('reason:')).length + ' 项）'; };
      updateHeading();
      const controls = el('div', undefined, 'drb-rate-items');
      const scopes = [{ id: 'overall', label: '总口径' }, ...rates.slice(1)];
      let scope = scopes.some(({ id }) => id === state.rateScope) ? state.rateScope : 'overall';
      const show = () => {
        controls.replaceChildren();
        const choices = (options.reasonRateChoices?.(draft) || []).filter(({ id }) => id.startsWith('reason:' + scope + ':'));
        choices.forEach(({ id, label }) => {
          const item = check(label, draft.dailyRateIds.includes(id), (yes) => {
            if (toggleRate(id, yes, item)) updateHeading();
          });
          controls.append(item);
        });
      };
      const scopeField = select('分项不良率的工序范围', scopes.map(({ id, label }) => [id, label]), scope, (value) => {
          state.rateScope = scope = value; show();
        });
      [...scopeField.children[0].children].forEach((option) => { rateScopeNameNodes.set(option.value, option); });
      reasons.append(heading, scopeField, controls);
      refreshReasonChoices = show;
      show();
      fold.append(reasons);
    }
    if (!draft.processRules.length) fold.append(el('p', '添加工序匹配规则后，可以选择对应的工序不良率。', 'lab-muted'));
    content.append(fold);
  }
  draw();
};
