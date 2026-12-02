'use strict';
const dailyProductionLimit = 366;
const dailyProductionKey = (row) => JSON.stringify([row.date, row.process.trim(), row.shift.trim()]);
const dailyProductionHasQuantity = (row) => String(row.quantity).trim() !== '';
const dailyProductionControls = [
  ['date', '业务日期', 'date'],
  ['process', '工序', 'text'],
  ['shift', '班次', 'text'],
  ['quantity', '实际产量', 'number'],
];

window.createDailyProductionDraft = (saved, range) => {
  const fromSaved = (rows) => rows.map((row) => ({ ...row, quantity: String(row.quantity) }));
  let baseline = fromSaved(saved);
  const state = {
    rows: fromSaved(saved),
    suggestions: new Map(),
    showAll: false,
    range,
    dirty() {
      return JSON.stringify(state.rows.filter(dailyProductionHasQuantity)) !== JSON.stringify(baseline);
    },
    reset() { state.rows = fromSaved(baseline); },
    saved(rows) {
      baseline = fromSaved(rows);
      state.reset();
    },
  };
  return state;
};

function renderDailyProductionEditor(root, options) {
  const { el, btn, productionDraft: draft, loadCohorts, saveManual, draftChanged } = options;
  const editor = el('div', undefined, 'lab-daily-production');
  editor.append(el('p', '按业务日期、工序和班次填写。建议行里的不良数量仅供核对。请填对应班次的实际产量，没发生不良的班次也可手动加一行。', 'lab-muted'));
  const tools = el('div', undefined, 'lab-config-actions');
  const feedback = el('p', '', 'lab-muted');
  feedback.setAttribute('role', 'status');
  const table = el('table');
  const head = el('thead'), header = el('tr'), body = el('tbody');
  ['业务日期', '工序', '班次', '实际产量', '不良数量参考', '操作'].forEach((label) => {
    const th = el('th', label);
    th.scope = 'col';
    header.append(th);
  });
  head.append(header);
  table.append(head, body);
  const scroll = el('div', undefined, 'lab-table-scroll lab-daily-production-scroll');
  scroll.append(table);
  const empty = el('p', '当前日期没有手填产量。可以带出筛选范围内的组合，或手动添加一行。', 'lab-muted');
  const status = el('p', '', 'lab-muted');
  status.setAttribute('role', 'status');
  const inRange = (row) => !draft.range || !row.date ||
    (row.date >= draft.range.start && row.date <= draft.range.end);
  const say = (message, isError = false) => {
    feedback.textContent = message;
    feedback.classList.toggle('lab-error', isError);
  };
  function editorStatus() {
    const outside = draft.rows.filter((row) => !inRange(row)).length;
    status.textContent = (draft.dirty() ? '手填产量有改动，尚未保存。' : '已记录 ' +
      draft.rows.filter(dailyProductionHasQuantity).length + ' 行手填产量。') +
      (outside && !draft.showAll ? ' 另有 ' + outside + ' 行不在当前范围。' : '');
    restore.disabled = !draft.dirty();
    showAll.hidden = outside === 0;
    showAll.textContent = draft.showAll ? '仅显示当前日期' : '显示其他日期';
  }
  function drawRows() {
    const visible = draft.rows.filter((row) => draft.showAll || inRange(row));
    scroll.hidden = visible.length === 0;
    empty.hidden = visible.length !== 0;
    body.replaceChildren();
    visible.forEach((row, index) => {
      const tr = el('tr');
      const reference = el('td', draft.suggestions.get(dailyProductionKey(row)) ?? '—');
      for (const [key, label, type] of dailyProductionControls) {
        const td = el('td');
        const input = el('input');
        input.type = type === 'number' ? 'text' : type;
        input.value = row[key];
        input.setAttribute('aria-label', `${label}（第 ${index + 1} 行）`);
        if (type === 'number') {
          input.inputMode = 'numeric';
          input.placeholder = '未填写';
        }
        input.oninput = () => {
          row[key] = input.value;
          reference.textContent = String(draft.suggestions.get(dailyProductionKey(row)) ?? '—');
          say('');
          editorStatus();
          draftChanged();
        };
        td.append(input);
        tr.append(td);
      }
      const remove = btn('移除', () => {
        draft.rows = draft.rows.filter((item) => item !== row);
        drawRows();
        draftChanged();
      });
      remove.setAttribute('aria-label', `移除第 ${index + 1} 行手填产量`);
      const actions = el('td');
      actions.append(remove);
      tr.append(reference, actions);
      body.append(tr);
    });
    editorStatus();
  }
  const suggest = btn('按当前筛选带出日期和班次', async () => {
    suggest.disabled = true;
    try {
      const result = await loadCohorts();
      if (!result) return;
      const { cohorts, unassignedRows = 0 } = result;
      draft.range = result.range || draft.range;
      const existing = new Set(draft.rows.map(dailyProductionKey));
      const missing = cohorts.filter((cohort) => !existing.has(dailyProductionKey(cohort)));
      if (draft.rows.length + missing.length > dailyProductionLimit)
        return say('手填产量最多保留 366 行，请缩短日期范围或移除不再需要的行。', true);
      cohorts.forEach((cohort) => draft.suggestions.set(dailyProductionKey(cohort), cohort.quantity));
      missing.forEach(({ date, process, shift }) => draft.rows.push({ date, process, shift, quantity: '' }));
      drawRows();
      const message = !cohorts.length ? '当前筛选没有可以带出的日期、工序和班次组合。可点「添加一行」手动录入。' :
        missing.length ? `已添加 ${missing.length} 行，请按实际情况填写产量。` : '当前组合已带出，可以继续填数。';
      say(message + (unassignedRows ? ` 另有 ${unassignedRows} 条不良缺少工序或班次，请核对后再算不良率。` : ''));
    } finally {
      suggest.disabled = false;
    }
  });
  const add = btn('添加一行', () => {
    if (draft.rows.length >= dailyProductionLimit) return say('手填产量最多保留 366 行。请先移除不再需要的行。', true);
    draft.rows.push({ date: draft.range?.end || '', process: '', shift: '', quantity: '' });
    drawRows();
    say('');
  });
  const showAll = btn('显示其他日期', () => {
    draft.showAll = !draft.showAll;
    drawRows();
  });
  const restore = btn('撤销未保存更改', () => {
    draft.reset();
    drawRows();
    say('已恢复上次保存的手填产量。');
    draftChanged();
  });
  const save = btn('保存手填产量', async () => {
    const rows = [], keys = new Set();
    for (const row of draft.rows.filter(dailyProductionHasQuantity)) {
      const clean = { date: row.date, process: row.process.trim(), shift: row.shift.trim(), quantity: Number(row.quantity) };
      const key = dailyProductionKey(clean);
      if (!clean.date || !clean.process || !clean.shift)
        return say('有产量的行请填写业务日期、工序和班次。', true);
      if (!/^[0-9]+$/.test(String(row.quantity).trim()) || !Number.isSafeInteger(clean.quantity))
        return say('实际产量请输入非负整数。', true);
      if (keys.has(key)) return say(`「${clean.date} / ${clean.process} / ${clean.shift}」重复，请合并为一行。`, true);
      keys.add(key);
      rows.push(clean);
    }
    editor.inert = true;
    try {
      await saveManual(rows);
    } finally {
      editor.inert = false;
    }
  }, true);
  tools.append(suggest, add, showAll);
  const actions = el('div', undefined, 'lab-config-actions');
  actions.append(save, restore);
  editor.append(tools, feedback, scroll, empty, status, actions);
  root.append(editor);
  drawRows();
}


function renderDailyReasonGroups(root, options) {
  const maxGroups = 32;
  const maxReasons = 16;
  const { el, btn, check, settings, reasonGroupState: state, loadReasonOptions, saveReasonGroups } = options;
  const groups = settings.reasonGroups || [];
  const detail = el('details', undefined, 'lab-daily-reason-groups');
  detail.open = state.open;
  detail.ontoggle = () => { state.open = detail.open; };
  const heading = groups.length ? '合并判定原因 · 已保存 ' + groups.length + ' 组' : '合并判定原因';
  detail.append(el('summary', heading));
  const content = el('div', undefined, 'lab-daily-reason-content');
  detail.append(content);
  root.append(detail);

  const groupLabel = (group, index) => group.name || '自动命名组 ' + (index + 1);
  function edit(index) {
    const group = groups[index];
    state.draft = { index, name: group?.name || '', reasons: new Set(group?.reasons || []) };
    return draw();
  }

  function draw() {
    content.replaceChildren();
    content.append(el('p', '勾选多个判定原因可合到一张工作表。名称留空时自动命名，其余原因仍各用一张表。', 'lab-muted'));
    const draft = state.draft;
    if (!draft) {
      groups.forEach((group, index) => {
        const row = el('div', undefined, 'lab-daily-reason-group');
        const description = el('div');
        description.append(el('strong', groupLabel(group, index)),
          el('p', group.reasons.join('、'), 'lab-muted'));
        const actions = el('div', undefined, 'lab-config-actions');
        const editButton = btn('编辑', () => edit(index));
        editButton.setAttribute('aria-label', '编辑' + groupLabel(group, index));
        const removeButton = btn('移除', () => saveReasonGroups(groups.filter((_, candidate) => candidate !== index)));
        removeButton.setAttribute('aria-label', '移除' + groupLabel(group, index));
        actions.append(editButton, removeButton);
        row.append(description, actions);
        content.append(row);
      });
      const add = btn('添加分组', () => edit(groups.length));
      add.disabled = !loadReasonOptions || groups.length >= maxGroups;
      content.append(add);
      if (!loadReasonOptions) content.append(el('p', options.reasonOptionsUnavailable, 'lab-muted'));
      else if (groups.length >= maxGroups) content.append(el('p', '已达到 32 组上限。', 'lab-muted'));
      return;
    }

    const editor = el('fieldset', undefined, 'lab-daily-reason-editor');
    editor.append(el('legend', draft.index === groups.length ? '新分组' : '编辑分组'));
    const name = el('input');
    name.type = 'text';
    name.value = draft.name;
    name.maxLength = 31;
    name.placeholder = '例如 纤缩缺陷，留空自动命名';
    name.oninput = () => { draft.name = name.value; };
    const label = el('label', '工作表名称', 'lab-field');
    label.append(name);
    editor.append(label);
    const search = el('input');
    search.type = 'search';
    search.maxLength = 512;
    search.placeholder = '搜索当前筛选内的判定原因';
    search.setAttribute('aria-label', '搜索可分组的判定原因');
    if (loadReasonOptions) editor.append(search);
    const summary = el('p', undefined, 'lab-muted');
    summary.setAttribute('role', 'status');
    const choices = el('div', undefined, 'lab-facet-list lab-daily-reason-choices');
    editor.append(summary, choices);
    const actions = el('div', undefined, 'lab-config-actions');
    const save = btn('保存分组', async () => {
      editor.disabled = true;
      try {
        const next = [...groups];
        next[draft.index] = { name: draft.name.trim(), reasons: [...draft.reasons] };
        await saveReasonGroups(next);
      } finally {
        editor.disabled = false;
      }
    }, true);
    const cancel = btn('取消编辑', () => { state.draft = null; draw(); });
    actions.append(save, cancel);
    editor.append(actions);
    content.append(editor);

    const used = new Map();
    groups.forEach((group, index) => {
      if (index !== draft.index) group.reasons.forEach((reason) => used.set(reason, groupLabel(group, index)));
    });
    let offset = 0, requested = 0, timer, page = null, pageMessage = '', selectionMessage = '';
    const updateSummary = () => {
      save.disabled = draft.reasons.size === 0;
      summary.textContent = [pageMessage, '本组已选 ' + draft.reasons.size + ' 项', selectionMessage].filter(Boolean).join(' · ');
    };
    function option(reason, labelText) {
      const owner = used.get(reason);
      const unavailable = owner ? '已在' + owner : reason.length > 512 ? '原值超过 512 字符' : '';
      const node = check(unavailable ? labelText + '（' + unavailable + '）' : labelText, draft.reasons.has(reason), (yes) => {
        selectionMessage = '';
        if (yes && draft.reasons.size >= maxReasons) {
          node.children[0].checked = false;
          selectionMessage = '每组最多选 16 项。';
        } else if (yes) draft.reasons.add(reason);
        else draft.reasons.delete(reason);
        updateSummary();
      });
      node.children[0].disabled = Boolean(unavailable);
      return node;
    }
    function drawChoices() {
      choices.replaceChildren();
      const available = new Set(page?.values.map(({ value }) => value) || []);
      const saved = [...draft.reasons].filter((reason) => !available.has(reason));
      if (saved.length) {
        choices.append(el('p', '已选中、未列在当前候选页', 'lab-muted'));
        saved.forEach((reason) => choices.append(option(reason, reason)));
      }
      page?.values.forEach((value) => choices.append(option(value.value, value.label)));
      if (offset || page?.more) {
        const pager = el('div', undefined, 'lab-facet-tools');
        if (offset) pager.append(btn('上一页', () => { offset = Math.max(0, offset - 200); return load(); }));
        if (page?.more) pager.append(btn('下一页', () => { offset += 200; return load(); }));
        choices.append(pager);
      }
      updateSummary();
    }
    async function load() {
      if (!loadReasonOptions || !editor.isConnected) return;
      clearTimeout(timer);
      const token = ++requested;
      page = null;
      pageMessage = '正在读取判定原因…';
      drawChoices();
      try {
        const response = await loadReasonOptions(search.value.trim(), offset);
        if (token !== requested || !editor.isConnected) return;
        page = { ...response, values: response.values.filter(({ value }) => value !== '') };
        pageMessage = page.values.length || page.more ? '' : '当前筛选范围没有可选判定原因。';
        drawChoices();
      } catch (e) {
        if (token !== requested || !editor.isConnected) return;
        pageMessage = '无法读取判定原因：' + e.message;
        drawChoices();
        choices.append(btn('重试', load));
      }
    }
    search.oninput = (event) => {
      if (event?.isComposing) return;
      offset = 0;
      requested++;
      clearTimeout(timer);
      timer = setTimeout(load, 180);
    };
    if (!loadReasonOptions) {
      pageMessage = options.reasonOptionsUnavailable;
      drawChoices();
      return;
    }
    drawChoices();
    return load();
  }
  draw();
}

const dailyKeywordLimit = 100;
const writeDailyKeywords = (keywords) => keywords.map((word) =>
  /[\s"]/.test(word) ? '"' + word.replace(/["\\]/g, '\\$&') + '"' : word).join(' ');

function readDailyKeywords(raw) {
  const words = [];
  const token = /"((?:[^"\\]|\\["\\])*)"|([^\s"]+)|(")/gu;
  for (const match of raw.matchAll(token)) {
    if (match[3]) throw Error('请为带空格的关键词配对使用双引号。');
    const word = (match[1] === undefined ? match[2] : match[1].replace(/\\(["\\])/g, '$1')).trim();
    if (!word) throw Error('关键词不能为空。');
    if (word.length > 80) throw Error('每个关键词最多 80 个字符。');
    words.push(word);
  }
  if (!words.length || words.length > 8) throw Error('每行需要 1 至 8 个关键词。');
  return words;
}

function renderDailyRateKeywords(root, options) {
  const { el, btn, settings, rateKeywordState: state, defaultRateKeywords, saveRateKeywords } = options;
  const stored = settings.rateKeywords || [];
  const defaultTitle = '装管失效人员';
  const details = el('details', undefined, 'lab-daily-keywords');
  details.open = state.open;
  details.ontoggle = () => { state.open = details.open; };
  details.append(el('summary', '不良率 · 项目关键词'));
  const content = el('div', undefined, 'lab-daily-keywords-content');
  details.append(content);
  root.append(details);
  const newRows = (rules) => rules.map(({ label, keywords }) => ({ label, terms: writeDailyKeywords(keywords) }));

  function draw() {
    content.replaceChildren(
      el('p', '人员日报按判定时间 07:00 划分业务日，取当前范围最新有记录的一天；指定某天时先筛选该日。不良率表保留所选范围内的每日数据，产量可在 Excel 中填写。', 'lab-muted'),
    );
    if (!state.draft) {
      const description = el('p', undefined, 'lab-daily-keywords-status');
      description.append(el('strong', '日报标题：'), el('span', '日期＋' + (settings.dailyTitle || defaultTitle)),
        el('span', stored.length ? `自定义 ${stored.length} 条规则` : '使用示例报表的默认项目'));
      content.append(description, btn('编辑日报标题与关键词', () => {
        state.draft = { title: settings.dailyTitle || '', rows: newRows(stored) };
        draw();
        content.querySelector?.('input')?.focus();
      }));
      return;
    }
    const draft = state.draft;
    const title = el('input');
    title.type = 'text';
    title.value = draft.title;
    title.maxLength = 80;
    title.placeholder = defaultTitle;
    title.oninput = () => { draft.title = title.value; };
    const titleField = el('label', '日报标题后缀', 'lab-field');
    titleField.append(title);
    const editor = el('div', undefined, 'lab-daily-keywords-editor');
    editor.append(titleField,
      el('p', '举例：名称填「MPO并纤反」，关键词填「MPO 并纤反」。同一行须包含全部关键词，不区分大小写；同名多行满足任意一行即可。带空格的词用英文双引号括起。', 'lab-muted'));
    const header = el('div', undefined, 'lab-daily-keyword-row lab-daily-keyword-header');
    header.append(el('span', '项目名称'), el('span', '关键词（空格分开）'));
    const rows = el('div', undefined, 'lab-daily-keyword-rows');
    const tools = el('div', undefined, 'lab-config-actions');
    const feedback = el('p', '', 'lab-muted');
    feedback.setAttribute('role', 'status');
    const say = (message, error = false) => {
      feedback.textContent = message;
      feedback.classList.toggle('lab-error', error);
    };
    const add = btn('添加项目规则', () => {
      if (draft.rows.length >= dailyKeywordLimit) return;
      draft.rows.push({ label: '', terms: '' });
      drawRows();
      rows.children[rows.children.length - 1]?.children[0]?.focus();
    });
    const defaults = btn('载入示例项目', () => {
      draft.rows = newRows(defaultRateKeywords);
      drawRows();
      say('已载入示例，可修改后保存。');
    });
    const restore = btn('改用默认项目', () => {
      draft.rows = [];
      drawRows();
    });
    const save = btn('保存日报标题与关键词', async () => {
      const dailyTitle = draft.title.trim(), rateKeywords = [];
      for (const [index, row] of draft.rows.entries()) {
        const label = row.label.trim();
        try {
          if (!label || label.length > 36) throw Error('请填写不超过 36 个字符的项目名称。');
          rateKeywords.push({ label, keywords: readDailyKeywords(row.terms) });
        } catch (e) {
          rows.children[index]?.children[label ? 1 : 0]?.focus();
          say(`第 ${index + 1} 行：${e.message}`, true);
          return;
        }
      }
      editor.inert = true;
      try {
        await saveRateKeywords({ dailyTitle, rateKeywords });
      } finally {
        editor.inert = false;
      }
    }, true);
    const cancel = btn('取消关键词编辑', () => { state.draft = null; draw(); });
    const actions = el('div', undefined, 'lab-config-actions');
    actions.append(save, cancel);
    tools.append(add, defaults, restore);
    editor.append(tools, header, rows, feedback, actions);
    content.append(editor);
    function drawRows() {
      rows.replaceChildren();
      header.hidden = draft.rows.length === 0;
      add.disabled = draft.rows.length >= dailyKeywordLimit;
      defaults.hidden = !defaultRateKeywords.length;
      defaults.disabled = draft.rows.length > 0;
      restore.disabled = !draft.rows.length;
      if (!draft.rows.length) rows.append(el('p', '没有自定义规则时，继续使用默认项目。', 'lab-muted'));
      draft.rows.forEach((row, index) => {
        const line = el('div', undefined, 'lab-daily-keyword-row');
        for (const [key, label, placeholder] of [['label', '项目名称', '例如 MPO并纤反'], ['terms', '关键词', '例如 MPO 并纤反']]) {
          const control = el('input');
          control.type = 'text';
          control.value = row[key];
          control.maxLength = key === 'label' ? 36 : 1312;
          control.placeholder = placeholder;
          control.setAttribute('aria-label', `${label}（规则 ${index + 1}）`);
          control.oninput = () => { row[key] = control.value; say(''); };
          line.append(control);
        }
        const remove = btn('移除', () => {
          draft.rows.splice(index, 1);
          drawRows();
          if (draft.rows.length) rows.children[Math.min(index, draft.rows.length - 1)]?.children[2]?.focus();
          else add.focus();
        });
        remove.setAttribute('aria-label', `移除第 ${index + 1} 条项目规则`);
        line.append(remove);
        rows.append(line);
      });
      say('');
    }
    drawRows();
  }
  draw();
}

// A task-specific view. Persistence and file operations remain with the host.
function renderSheetReasons(root, options) {
  const { el, btn, check, select, settings, source, sheetReasonState: state } = options;
  if (!state) return;
  const section = el('section', undefined, 'lab-daily-section');
  section.append(el('h4', '判定原因与分表'));
  const autoLabel = source.columns.find((column) => column.id === options.automaticReason)?.label;
  const target = settings.reasonColumn || '';
  const column = select('判定原因列', [['', autoLabel ? '自动：' + autoLabel : '自动：未识别'],
    ...source.columns.map(({ id, label }) => [id, label])], target, (value) => {
    pending = value;
    saveColumn.disabled = value === target;
  });
  let pending = target;
  const saveColumn = btn('保存判定原因列', () => options.bindReasonColumn(pending));
  saveColumn.disabled = true;
  const binding = el('div', undefined, 'lab-fields');
  binding.append(column, saveColumn);
  section.append(binding, el('p', '确认更换绑定时，将清除旧列的分表选择和合并分组。绑定按数据源记忆。', 'lab-muted'));
  const entry = el('div', undefined, 'lab-config-actions');
  const chosen = settings.sheetReasons;
  entry.append(el('span', chosen ? `已指定 ${chosen.length} 项分表` : '默认：所有非空原因各自分表'),
    btn('选择要分表的原因', () => { state.open = true; entry.hidden = true; drawEditor(); }));
  section.append(entry);
  root.append(section);
  const drawEditor = () => {
    if (!options.loadReasonOptions) {
      entry.hidden = false;
      const prior = section.querySelector('[data-reason-empty]');
      if (!prior) {
        const hint = el('p', options.reasonOptionsUnavailable, 'lab-muted');
        hint.setAttribute('data-reason-empty', '');
        section.append(hint);
      }
      state.open = false;
      return;
    }
    const selected = new Set(chosen || []);
    const editor = el('div');
    const search = el('input');
    search.type = 'search';
    search.placeholder = '输入关键词查找判定原因';
    const status = el('p', '', 'lab-muted');
    status.setAttribute('aria-live', 'polite');
    const list = el('div', undefined, 'lab-facet-values');
    const pager = el('div', undefined, 'lab-facet-tools');
    const row = el('div', undefined, 'lab-config-actions');
    const cancel = () => { state.open = state.dirty = false; editor.remove(); entry.hidden = false; };
    const commit = btn('保存分表选择', () => options.saveSheetReasons([...selected]), true);
    row.append(commit, btn('恢复全部原因分表', () => options.saveSheetReasons(null)), btn('取消', cancel));
    const searchLabel = el('label', '查找原因');
    searchLabel.append(search);
    editor.append(searchLabel, status, list, pager, row);
    section.append(editor);
    let offset = 0, revision = 0, timer;
    const progress = (message) => {
      status.textContent = `${message} · 已选 ${selected.size} 项`;
      commit.disabled = selected.size === 0;
    };
    const load = async () => {
      const id = ++revision;
      progress('正在读取');
      list.replaceChildren();
      pager.replaceChildren();
      try {
        const response = await options.loadReasonOptions(search.value.trim(), offset);
        if (id !== revision || !editor.isConnected) return;
        const candidates = response.values.filter(({ value }) => value && value.length <= 512);
        const visible = new Set(candidates.map(({ value }) => value));
        const rows = [...[...selected].filter((value) => !visible.has(value)).map((value) => ({ value })), ...candidates];
        const message = candidates.length ? '勾选要单独建表的原因；已合并的分组继续生效' : '当前没有匹配的非空原因';
        for (const { value, count } of rows) {
          const item = check(count === undefined ? value : `${value}（${count} 条）`, selected.has(value), (yes) => {
            if (yes && selected.size >= 200) { item.children[0].checked = false; progress('最多选 200 项'); return; }
            if (yes) selected.add(value); else selected.delete(value);
            state.dirty = true;
            progress(message);
          });
          list.append(item);
        }
        if (offset) pager.append(btn('上一页', () => { offset -= 200; return load(); }));
        if (response.more) pager.append(btn('下一页', () => { offset += 200; return load(); }));
        progress(message);
      } catch (error) {
        if (id === revision && editor.isConnected) {
          progress('无法读取：' + error.message);
          pager.append(btn('重试', load));
        }
      }
    };
    search.oninput = (event) => {
      if (event?.isComposing) return;
      offset = 0; revision++; clearTimeout(timer); timer = setTimeout(load, 180);
    };
    queueMicrotask(() => { if (editor.isConnected) { search.focus(); void load(); } });
  };
  if (state.open) { entry.hidden = true; drawEditor(); }
}

function renderUsualProcessRules(parent, options) {
  const { el, btn, field, select, source, settings, usualProcessState: state,
    saveFiveProcessPreset, saveUsualProcessRules, usualProcessDefaults } = options;
  if (!saveFiveProcessPreset) return;
  const defaults = () => structuredClone(settings.usualProcessRules || usualProcessDefaults());
  const columns = (source?.columns || []).map((column) => [column.id, column.label]);
  const labels = new Map(columns);
  const operators = [['contains','包含任一关键词'],['notContains','不含这些关键词'],['in','等于所列值'],
    ['notIn','排除所列值'],['startsWith','开头是'],['endsWith','结尾是'],
    ['gte','大于等于'],['lte','小于等于'],['between','介于两值之间'],['empty','为空'],['notEmpty','有值']];
  const emptyRule = () => ({ id: crypto.randomUUID(), label: '', processKeywords: [], reasonKeywords: [] });
  const editRules = () => {
    if (!state.draft) {
      state.draft = defaults();
      state.excluded = [...(settings.excludedProcessKeywords || [])];
      options.rerender();
    }
    document.getElementById('labUsualRuleFirstName')?.focus();
  };
  const preset = el('details', undefined, 'drb');
  preset.open = Boolean(settings.fiveProcessPreset || state.draft);
  preset.append(el('summary', '常用工序日报' + (settings.fiveProcessPreset ? ' · 已启用' : '')),
    el('p', '日、周、月报共用当前方案。同一条规则的条件须同时满足，多个关键词用顿号分隔。每行数据计入第一条命中的规则。', 'lab-muted'));
  if (!state.draft) {
    if (settings.usualRuleProfiles?.length) preset.append(select('当前规则方案',
      settings.usualRuleProfiles.map((p) => [p.id, p.name]), settings.activeUsualProfile,
      (id) => saveUsualProcessRules(undefined, undefined, { id })));
    const rules = el('ul');
    defaults().forEach((rule) => rules.append(el('li',
      [rule.label, rule.processKeywords.join('、'), rule.reasonKeywords.join('、'),
        ...(rule.filters || []).map((item) => (labels.get(item.field) || '已移除的表头') + ' ' +
          (new Map(operators).get(item.op) || item.op) + ' ' + item.values.join('、'))].filter(Boolean).join(' · '))));
    preset.append(rules);
    if (settings.excludedProcessKeywords?.length)
      preset.append(el('p', '排除责任工序含有 ' + settings.excludedProcessKeywords.join('、'), 'lab-muted'));
    const actions = el('div', undefined, 'lab-config-actions');
    actions.append(btn('编辑规则', editRules));
    actions.append(btn('新建方案', () => {
      state.draft = [emptyRule()]; state.excluded = []; state.newName = ''; options.rerender();
    }));
    actions.append(btn(settings.fiveProcessPreset ? '停用常用日报' : '启用常用日报',
      () => saveFiveProcessPreset(!settings.fiveProcessPreset), !settings.fiveProcessPreset));
    preset.append(actions);
  } else {
    const split = (value) => value.split(/[,，、\n]+/u).map((word) => word.trim()).filter(Boolean);
    const editField = (label, value, update) => {
      const control = field(label, value, update);
      const input = control.children[0];
      input.oninput = () => update(input.value);
      return control;
    };
    const excluded = editField('排除责任工序关键词', state.excluded.join('，'),
      (value) => { state.excluded = split(value); });
    excluded.children[0].placeholder = '例如：返修、返工';
    preset.append(excluded, el('p', '所有规则共用。责任工序原文含任一排除词，就跳过该条记录。', 'lab-muted'));
    if (state.newName != null) preset.append(editField('新方案名称', state.newName,
      (value) => { state.newName = value; }));
    state.draft.forEach((rule, index) => {
      const row = el('div', undefined, 'lab-fields');
      const name = editField('项目名称 ' + (index + 1), rule.label, (value) => { rule.label = value; });
      if (index === 0) name.children[0].id = 'labUsualRuleFirstName';
      row.append(name,
        editField('责任工序 ' + (index + 1), rule.processKeywords.join('，'),
          (value) => { rule.processKeywords = split(value); }),
        editField('判定原因关键词 ' + (index + 1), rule.reasonKeywords.join('，'),
          (value) => { rule.reasonKeywords = split(value); }),
        btn('删除第 ' + (index + 1) + ' 条', () => {
          state.draft.splice(index, 1);
          options.rerender();
        }));
      preset.append(row);
      for (const [conditionIndex, item] of (rule.filters || []).entries()) {
        const condition = el('div', undefined, 'lab-fields');
        condition.append(select('筛选表头', columns, item.field, (value) => { item.field = value; }),
          select('匹配方式', operators, item.op, (value) => {
            item.op = value;
            if (['empty','notEmpty'].includes(value)) item.values = [];
            options.rerender();
          }));
        if (!['empty','notEmpty'].includes(item.op))
          condition.append(editField('筛选值', item.values.join('、'), (value) => { item.values = split(value); }));
        condition.append(btn('移除条件', () => { rule.filters.splice(conditionIndex, 1); options.rerender(); }));
        preset.append(condition);
      }
      if (columns.length) preset.append(btn('添加表头条件', () => {
        (rule.filters ||= []).push({ field: columns[0][0], op: 'contains', values: [], caseSensitive: false });
        options.rerender();
      }));
    });
    const actions = el('div', undefined, 'lab-config-actions');
    const add = btn('添加规则', () => {
      state.draft.push(emptyRule());
      options.rerender();
    });
    add.disabled = state.draft.length >= 24;
    actions.append(add);
    if (state.newName == null) actions.append(btn('另存为新方案', () => { state.newName = ''; options.rerender(); }));
    actions.append(btn(state.newName == null ? '保存并启用' : '保存为新方案', () => {
      const name = state.newName?.trim();
      if (state.newName != null && !name) {
        const input = [...preset.querySelectorAll('label')].find((label) => label.textContent.includes('新方案名称'))?.querySelector('input');
        if (input) { input.focus(); input.placeholder = '请输入新方案名称'; }
        return;
      }
      return saveUsualProcessRules(state.draft, state.excluded, name ? { id: crypto.randomUUID(), name } : undefined);
    }, true),
      btn('取消编辑', () => {
        state.draft = null;
        state.newName = null;
        options.rerender();
      }));
    preset.append(actions);
  }
  parent.append(preset);
  return editRules;
}

function renderProductionMatching(parent, options) {
  const { el, btn, check, settings, capacityState: state, usualProcessDefaults, saveProductionMatching,
    loadProductionProcesses, rerender } = options;
  if (!state || !saveProductionMatching) return;
  const savedTotal = settings.totalProductionProcesses || [];
  const savedMappings = settings.productionProcessMappings || [];
  const section = el('div', undefined, 'lab-production-matching');
  parent.append(section);
  if (!state.draft) {
    const entry = btn('编辑产量工序匹配', () => {
      state.draft = {
        selected: new Set(savedTotal),
        keywords: new Map(savedMappings.map(({ process, keywords }) => [process, keywords.join('、')])),
        dirty: false,
      };
      rerender();
      document.getElementById('labProductionProcessSearch')?.focus();
    });
    entry.id = 'labEditProductionMatching';
    section.append(el('p', savedTotal.length ? `总产量取 ${savedTotal.join('、')}的产量合计` :
      '总产量取单独记录的总产量，也可手填。'), entry);
    return;
  }

  const draft = state.draft;
  const editor = el('fieldset', undefined, 'lab-production-matching-editor');
  editor.append(el('legend', '总产量包含的工序'), el('p',
    '勾选后，按业务日相加各工序的产量。缺少任一应计工序或班次时，当天总不良率留空。', 'lab-muted'));
  section.append(editor);
  const search = el('input');
  search.type = 'search';
  search.id = 'labProductionProcessSearch';
  search.placeholder = '例如 剪线';
  const searchLabel = el('label', '搜索产量表工序', 'lab-field');
  searchLabel.append(search);
  const selectedText = el('p', '', 'lab-muted');
  selectedText.setAttribute('role', 'status');
  const result = el('p', '', 'lab-muted');
  result.setAttribute('role', 'status');
  const list = el('div', undefined, 'lab-production-process-options');
  const reload = btn('重试读取工序', () => load());
  reload.hidden = true;
  editor.append(searchLabel, selectedText, result, list, reload);

  let candidates = [];
  let loading = false;
  let available = false;
  const splitKeywords = (value) => [...new Set(value.split(/[,，、\r\n]+/u).map((word) => word.trim()).filter(Boolean))];
  const previews = new Map();
  const showMatches = (process, output) => {
    const keywords = splitKeywords(draft.keywords.get(process) || '').map((word) => word.toLowerCase());
    output.hidden = !available || !keywords.length;
    if (output.hidden) return;
    const matches = candidates.filter((name) => keywords.some((word) => name.toLowerCase().includes(word)));
    output.textContent = matches.length
      ? '匹配 ' + matches.length + ' 项 · ' + matches.slice(0, 3).join('、') +
        (matches.length > 3 ? ' 等' : '') + (matches.length > 1 ? '。同日命中多项时请核对。' : '')
      : '产量表中没有匹配工序。';
  };
  const markChanged = () => {
    draft.dirty = true;
    options.draftChanged?.();
  };
  const updateSelected = () => {
    selectedText.textContent = draft.selected.size
      ? '已勾选 ' + [...draft.selected].join('、') : '未勾选，按独立总产量或手填值计算。';
    save.disabled = !draft.dirty;
  };
  const draw = () => {
    const keyword = search.value.trim().toLocaleLowerCase();
    const names = new Set(candidates);
    const displayed = [...new Set([...draft.selected, ...candidates])]
      .filter((name) => name.toLocaleLowerCase().includes(keyword));
    list.replaceChildren();
    for (const name of displayed) {
      const suffix = !loading && candidates.length && !names.has(name) ? '（当前来源未找到）' : '';
      const option = check(name + suffix, draft.selected.has(name), (chosen) => {
        if (chosen && draft.selected.size >= 24) {
          option.children[0].checked = false;
          result.textContent = '最多勾选 24 道工序。';
          return;
        }
        if (chosen) draft.selected.add(name); else draft.selected.delete(name);
        markChanged();
        updateSelected();
      });
      list.append(option);
    }
    if (!loading && candidates.length)
      result.textContent = displayed.length ? '' : '没有找到含这个关键词的工序。';
  };
  const load = async () => {
    if (!settings.productionId || !loadProductionProcesses) {
      result.textContent = '绑定并导入产量表后，这里会显示在制工序。';
      return;
    }
    loading = true;
    reload.hidden = true;
    result.textContent = '正在读取产量表的工序…';
    try {
      const { values } = await loadProductionProcesses(settings.productionId);
      if (!editor.isConnected) return;
      candidates = values;
      available = true;
      for (const [process, output] of previews) showMatches(process, output);
      result.textContent = candidates.length ? '' : '产量来源没有已导入的工序，请先核对并导入产量表。';
    } catch (error) {
      if (!editor.isConnected) return;
      result.textContent = '读取工序失败。' + error.message;
      reload.hidden = false;
    } finally {
      loading = false;
      if (editor.isConnected) draw();
    }
  };
  search.oninput = (event) => { if (!event?.isComposing) draw(); };
  search.addEventListener('compositionend', draw);

  const mappings = el('details', undefined, 'lab-production-keyword-mappings');
  mappings.open = savedMappings.length > 0;
  mappings.append(el('summary', '单个工序的产量关键词'), el('p',
    '留空时按责任工序名称匹配。填写后，产量表工序包含任一个关键词就匹配。用逗号、顿号或换行分开。', 'lab-muted'));
  const fields = el('div', undefined, 'lab-fields');
  const families = new Set((settings.usualProcessRules || usualProcessDefaults())
    .flatMap((rule) => rule.processKeywords).map((name) =>
      (name.match(/[\u3400-\u9fff]+(?:[0-9]+[A-Za-z]+)?/gu)?.join('') || name).toUpperCase()));
  for (const process of new Set([...families, ...draft.keywords.keys()])) {
    const title = process + '的产量关键词';
    const label = el('label', title, 'lab-field');
    const input = el('textarea');
    input.setAttribute('aria-label', title);
    input.rows = 2;
    input.maxLength = 972;
    input.placeholder = process;
    input.value = draft.keywords.get(process) || '';
    const preview = el('small', '', 'lab-muted');
    preview.id = 'labProductionMatchPreview-' + previews.size;
    input.setAttribute('aria-describedby', preview.id);
    previews.set(process, preview);
    showMatches(process, preview);
    input.oninput = () => {
      draft.keywords.set(process, input.value);
      showMatches(process, preview);
      markChanged();
      updateSelected();
    };
    label.append(input, preview);
    fields.append(label);
  }
  mappings.append(fields);
  editor.append(mappings);

  const finish = () => {
    state.draft = null;
    rerender();
    document.getElementById('labEditProductionMatching')?.focus();
  };
  const save = btn('保存产量工序匹配', async () => {
    const productionProcessMappings = [...draft.keywords].flatMap(([process, value]) => {
      const keywords = splitKeywords(value);
      return keywords.length ? [{ process, keywords }] : [];
    });
    editor.disabled = true;
    try {
      if (await saveProductionMatching({ totalProductionProcesses: [...draft.selected], productionProcessMappings }))
        finish();
    } finally {
      editor.disabled = false;
    }
  }, true);
  const actions = el('div', undefined, 'lab-config-actions');
  actions.append(save, btn('取消产量匹配编辑', finish));
  editor.append(actions);
  updateSelected();
  draw();
  void load();
}

window.renderDailyReportSettings = (root, options) => {
  const { el, btn, field, select, check, settings, source, productions, update } = options;
  const dailyByReason = settings.fiveProcessPreset || settings.chartLayout === 'reason-columns';
  const section = (title, note) => {
    const node = el('section', undefined, 'lab-daily-section');
    node.append(el('h4', title), el('p', note, 'lab-muted'));
    root.append(node);
    return node;
  };
  const columns = section('1 · 日报规则与表头',
    '保存规则和对应表头后即可导出。需要沿用自己的 Excel 排版时，可以选用模板。');
  const editUsualRules = renderUsualProcessRules(columns, options);
  const headers = el('details');
  headers.append(el('summary', '修改表头与对应列'));
  const sourceNames = ['date', 'process', 'defect', 'quantity', 'employee', 'shift'];
  const labels = { date: '日期', process: '工序', defect: '不良项', quantity: '不良数量', employee: '责任员工', shift: '班次' };
  const mapping = el('dl', undefined, 'lab-daily-mapping');
  sourceNames.forEach((role) => mapping.append(el('dt', labels[role]),
    el('dd', source.columns.find((c) => c.id === source.mapping[role])?.label || '未绑定')));
  headers.append(mapping);
  const actions = el('div', undefined, 'lab-config-actions');
  actions.append(btn('修改分析表头', options.editSource), btn('配置原表对应列', options.editTemplate));
  headers.append(actions);
  columns.append(headers);
  const template = el('div', undefined, 'lab-daily-template');
  const pickTemplate = btn(settings.templatePath ? '更换模板文件' : '选择目标模板', options.chooseTemplate);
  template.append(el('span', settings.templatePath ? '已记住模板：' + settings.templatePath.split(/[\\/]/).at(-1) :
    dailyByReason ? '默认使用内置 Excel 排版' : '首次按原表导出时选择模板'),
    options.markTemplateButton?.(pickTemplate) || pickTemplate);
  if (dailyByReason && !options.templateWalkthrough) {
    const optional = el('details');
    optional.append(el('summary', '使用自己的 Excel 排版（可选）'), template);
    columns.append(optional);
  } else columns.append(template);
  const layout = el('div', undefined, 'lab-fields');
  const layoutControl = select('总表图表排版', [
    ['readable', '清晰分页'],
    ['reason-columns', '按判定原因分表 · 竖排柱形'],
    ['original', '沿用模板排版'],
    ['hidden', '隐藏总表图表'],
  ], settings.fiveProcessPreset ? 'reason-columns' : settings.chartLayout || 'readable', (value) => update('chartLayout', value));
  layoutControl.children[0].setAttribute('aria-label', '总表图表排版');
  if (settings.reportBuilder || settings.fiveProcessPreset) layoutControl.children[0].disabled = true;
  layout.append(layoutControl);
  columns.append(layout);
  const layoutTip = {
    readable: '人员过多时拆成多张图，每页一张。新增判定原因进入汇总及总表图。',
    'reason-columns': '可把指定原因合到一张分类表。每张分类表在总表对应一张完整簇状柱形图，包含全部姓名和独立系列。人员日报每组一图。总表含不良率折线，图表按横向 A4 排版。',
    original: '沿用原来的总表图表网格，图表多时打印可能缩小。',
    hidden: '总表保留明细，判定原因汇总和各分类工作表仍可查看。',
  };
  if (settings.reportBuilder || settings.fiveProcessPreset) {
    columns.append(el('p', '总表和每日工序失效人员各排成一个横向 A4 图板，表内图距 2 mm，各打印一页。总表先排汇总不良率，分原因明细放在后面。', 'lab-muted'));
  } else {
    columns.append(el('p', layoutTip[settings.chartLayout || 'readable'], 'lab-muted'));
  }
  if (!settings.fiveProcessPreset) window.renderDailyReportBuilder?.(columns, options);
  if (!settings.fiveProcessPreset && settings.reportBuilder) columns.append(el('p',
    '当前使用自定义导表方案。分表内容和图形以方案为准；点击「使用原有导表设置」后，可恢复原排版、判定原因选值与合并设置。', 'lab-muted'));
  if (dailyByReason && !settings.reportBuilder && !settings.fiveProcessPreset) {
    renderSheetReasons(columns, options);
    renderDailyReasonGroups(columns, options);
  }

  const rates = section('2 · 实际产量与不良率',
    dailyByReason
      ? '日报按判定时间 07:00 划分业务日。未绑定产量也可先核对不良数，导出后填写产量；缺项或零产量不计算不良率。'
      : '按业务日期＋工序＋班次匹配。缺项时保留说明，零产量也不计算不良率。');
  const mode = settings.productionMode || 'bound';
  const modes = el('div', undefined, 'lab-fields');
  modes.append(select('产量录入方式', [
    ['bound', '从已绑定产量表读取'],
    ['manual', '手填实际产量'],
  ], mode, (value) => update('productionMode', value)));
  rates.append(check(dailyByReason ? '用已确认的产量自动填入不良率表' : '在目标 Excel 中附加不良率数据表和折线图', settings.includeRate,
    (value) => update('includeRate', value)), modes);
  if (mode === 'manual') renderDailyProductionEditor(rates, options);
  const rateFields = el('div', undefined, 'lab-fields');
  if (mode === 'bound') {
    rateFields.append(select('已配置的产量来源', [['', '请选择产量来源'], ...productions.map((s) => [s.id, s.name])],
      settings.productionId, (value) => update('productionId', value)));
    rates.append(rateFields);
    const selected = productions.find((s) => s.id === settings.productionId);
    if (selected) {
      const text = ['date', 'process', 'shift', 'quantity'].map((role) =>
        (role === 'quantity' ? '实际产量' : labels[role]) + '：' +
        (selected.columns.find((c) => c.id === selected.mapping[role])?.label || '未绑定')).join('　');
      const worksheet = selected.sheet ? '工作表：' + selected.sheet + '　' : '工作表未绑定　';
      rates.append(el('p', worksheet + text, 'lab-daily-binding'));
    }
    rates.append(btn(selected ? '核对产量表头与数值' : '添加并绑定产量表', options.editProduction));
  }
  if (settings.includeRate) {
    const controls = el('div', undefined, 'lab-fields');
    if (!dailyByReason) controls.append(
      select('折线图汇总周期', [['day', '按日'], ['week', '按周'], ['month', '按月']],
        settings.period, (value) => update('period', value)));
    if (!settings.fiveProcessPreset) controls.append(select(dailyByReason ? '自动产量匹配口径' : '不良率口径', [
      ['same-scope', '相同统计范围（分子与分母条件一致）'],
      ['selected-defects', '所选不良件数 ÷ 对应工序班次总产量'],
    ], settings.rateBasis || 'same-scope', (value) => update('rateBasis', value)));
    if (!dailyByReason) controls.append(field('折线图标题', settings.rateTitle, (value) => update('rateTitle', value)));
    rates.append(controls);
    if (!dailyByReason && source.unit !== 'units') rates.append(el('p',
      '计算不良率前，请在分析表头中核对数量为已按件去重的不良数量。', 'lab-warning'));
  }
  if (settings.fiveProcessPreset) {
    rates.append(el('p', mode === 'manual'
      ? '手填时，工序名填「总产量」，班次填「全天」或分别填写白班和晚班。'
      : '常用工序日报规则决定不良数。同一工序的多类不良共用一次工序产量。', 'lab-muted'));
    if (mode === 'bound') renderProductionMatching(rates, options);
    if (editUsualRules) rates.append(btn('编辑日报筛选规则', editUsualRules));
  } else if (dailyByReason) renderDailyRateKeywords(rates, options);

  const output = section('3 · 核对后导出',
    settings.fiveProcessPreset
      ? (options.period === 'week' || options.period === 'month'
          ? '人员、工序和不良率都按页面所选区间导出。总表显示总不良率和各工序整段趋势。'
          : '周一默认选择上周六，其余日期默认选择昨天。明细和人员取所选业务日，不良率从该周周一统计到该日。自定义多日查询可沿用所选区间。')
      : dailyByReason
        ? '导出沿用当前日期和筛选。不良率表与总表折线共用同一组值。判定业务日从 07:00 开始，缺产量时可在 Excel 填写。'
        : '导出会使用当前已应用的日期和筛选。勾选附加不良率时，折线图放在单独工作表。');
  const tools = el('div', undefined, 'lab-config-actions');
  if (options.workbenchCharts) {
    const period = options.workbenchChartPeriod;
    const { name, titles } = options.workbenchCharts;
    const area = el('div', undefined, 'lab-daily-charts');
    area.append(select('日报引用的工作台图表', [
      ['day', '每日图表'], ['week', '每周图表'], ['month', '每月图表'], ['off', '不附加工作台图表'],
    ], period, options.changeWorkbenchCharts));
    if (period !== 'off') {
      if (titles.length) {
        const included = el('details');
        included.append(el('summary', name + ' · ' + titles.length + ' 张图'));
        const list = el('ul');
        titles.forEach(title => list.append(el('li', title)));
        included.append(list);
        area.append(included, el('p', '在工作台点「筛选此图」设置条件。导出的「工作台图表」页沿用各图筛选，日期按所导日报。', 'lab-muted'));
      } else {
        area.append(el('p', '此周期没有启用的趋势图或分类图。可在工作台添加图表，或改选其他周期。', 'lab-muted'));
      }
    }
    output.append(area);
  }
  if (settings.includeRate || dailyByReason) tools.append(btn('核对不良率数据与折线图', options.previewRate));
  tools.append(btn(settings.fiveProcessPreset ? options.exportLabel : '导出每日目标 Excel', options.export, true));
  if (options.openDailyA4) tools.append(btn('自选工序 A4 日报', options.openDailyA4));
  if (dailyByReason && options.exportUsingTemplate)
    tools.append(btn('按自选模板导出', options.exportUsingTemplate));
  output.append(tools);
  if (settings.fiveProcessPreset) {
    const help = el('details');
    help.append(el('summary', '每个按钮和工作表怎么用'));
    const show = (title, items) => {
      const list = el('ul');
      items.forEach(([label, detail]) => {
        const item = el('li');
        item.append(el('strong', label), el('span', '　' + detail));
        list.append(item);
      });
      help.append(el('p', title), list);
    };
    show('导出前怎么点', [
      ['查询', '选要出报告的业务日。'],
      ['编辑规则', '指定哪些责任工序和判定原因要算进日报。'],
      ['修改表头与对应列', '告诉程序源表哪列是判定时间、责任工序、原因和责任人。'],
      ['实际产量与不良率', '绑定产量表或手填每天产量。可勾选汇总工序，并核对不良率及缺数日期。'],
      [options.exportLabel, '按当前日期范围和已启用的方案生成 Excel。'],
      ['完成配置', '回到分析页，之后可以直接点导出。'],
      ['导出综合日报 Excel', '自行指定哪一天、哪些工序要做成打印页。'],
      ['自选工序 A4 日报', '只打印自己勾选的工序。'],
      ['按自选模板导出', '沿用自己选的 Excel 版式。'],
    ]);
    show('打开 Excel 看哪张表', [
      ['总表', '逐条查选中日期和筛选范围内的不良记录。'],
      ['工序失效人员', '按当前日、周或月汇总每道工序的人员柱形图。'],
      ['工序-剪线等', '看本工序人员、不良原因、与上期的变化及整段不良率。'],
      ['全员统计', '按工序排名和查看今昨小计。「判定原因增减」说明具体哪种不良增加或减少。'],
      ['判定原因分表', '按物料穿错、并纤反等问题查人员及不良合计。'],
      ['不良率', '看每天的数量、产量和折线。查询单天时显示当周周一到当天。'],
    ]);
    output.append(help);
  }
  const preview = el('section', undefined, 'lab-daily-rate-preview');
  preview.id = 'labDailyRatePreview';
  preview.setAttribute('aria-live', 'polite');
  output.append(preview);
};

function dailyTotalProductionInputs(el, btn, range) {
  const panel = el('details', undefined, 'lab-daily-total-production');
  const fields = el('fieldset');
  const grid = el('div', undefined, 'lab-daily-total-grid');
  const rows = [];
  const limit = () => Math.min((Date.parse(range.end) - Date.parse(range.start)) / 86400000 + 1, dailyProductionLimit);
  const drafts = new Map();
  function nextUnfilledDay() {
    const used = new Set(rows.map((item) => item.date.value));
    const cursor = new Date(range.start + 'T00:00:00Z');
    while (cursor.toISOString().slice(0, 10) <= range.end) {
      const day = cursor.toISOString().slice(0, 10);
      if (!used.has(day)) return day;
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    return '';
  }
  function addDate() {
    const date = el('input'), quantity = el('input');
    date.type = 'date';
    date.min = range.start;
    date.max = range.end;
    date.value = nextUnfilledDay();
    date.setAttribute('aria-label', '总产量日期');
    quantity.type = 'number';
    quantity.min = '0';
    quantity.max = '1000000000000';
    quantity.step = '1';
    quantity.placeholder = '留空则读取来源';
    quantity.setAttribute('aria-label', '手填总产量');
    const line = el('div', undefined, 'lab-daily-total-row');
    const item = { date, quantity };
    const remove = btn('移除', () => {
      rows.splice(rows.indexOf(item), 1);
      line.remove();
      add.disabled = false;
    });
    remove.setAttribute('aria-label', '移除总产量日期');
    line.append(date, quantity, remove);
    grid.append(line);
    rows.push(item);
    add.disabled = rows.length >= limit();
  }
  const add = btn('添加日期', () => addDate());
  fields.append(grid, add);
  panel.append(el('summary', '每日总产量（自动读取或手填）'),
    el('p', '按每日导表配置计算总产量。这里手填的日期优先用于本次导出。', 'lab-muted'), fields);
  addDate();
  return {
    panel,
    fields,
    setRange(nextRange) {
      if (nextRange.start === range.start && nextRange.end === range.end) return;
      for (const day of drafts.keys()) {
        if (day >= range.start && day <= range.end) drafts.delete(day);
      }
      for (const { date, quantity } of rows) {
        if (date.value) drafts.set(date.value, quantity.value);
      }
      range = nextRange;
      rows.length = 0;
      grid.replaceChildren();
      addDate();
      const kept = [...drafts].filter(([day, value]) => day >= range.start && day <= range.end && value !== '');
      kept.sort(([a], [b]) => a.localeCompare(b)).forEach(([day, value], index) => {
        if (index) addDate();
        rows[index].date.value = day;
        rows[index].quantity.value = value;
      });
    },
    values() {
      if (rows.some(({ quantity }) => quantity.validity.badInput))
        throw Error('请检查手填总产量的数量。');
      const entries = rows.filter(({ quantity }) => quantity.value.trim() !== '').map(({ date, quantity }) => {
        if (!date.value || !date.validity.valid || !quantity.validity.valid)
          throw Error('请检查手填总产量的日期和数量。');
        return { date: date.value, quantity: Number(quantity.value) };
      });
      if (new Set(entries.map(({ date }) => date)).size !== entries.length)
        throw Error('同一天只需填写一个总产量。');
      return entries;
    },
  };
}

window.openDailyProcessA4 = ({
  mount, el, btn, range, scopeText, scopes, loadDates, loadOptions, exportReport, combined = false, productionLabel, pairedRules,
  excludedProcessKeywords, anchor, resolveDate, dailyTitle, showWeek = combined,
}) => {
  const reusable = !dailyTitle && !combined && scopes?.length && loadDates;
  const dialog = el('dialog', undefined, 'lab-dialog lab-daily-a4-dialog');
  const totalProduction = combined ? dailyTotalProductionInputs(el, btn, range) : null;
  const heading = el('h3', dailyTitle || (combined ? '导出综合日报 Excel' : '自选工序 A4 日报'));
  heading.id = 'labDailyA4Heading';
  dialog.setAttribute('aria-labelledby', heading.id);
  const fields = el('div', undefined, 'lab-daily-a4-fields' + (reusable ? ' lab-daily-a4-reuse' : ''));
  const date = el('input');
  date.type = 'date';
  if (!resolveDate && !reusable) {
    date.min = range.start;
    date.max = range.end;
  }
  date.value = anchor || range.end;
  const search = el('input');
  search.type = 'search';
  search.placeholder = '例如装管';
  const dateLabel = el('label', resolveDate ? '目标业务日' : combined ? 'A4 打印业务日' : '判定业务日', 'lab-field');
  const searchLabel = el('label', '查找责任工序', 'lab-field');
  dateLabel.append(date);
  searchLabel.append(search);
  const scope = el('select');
  const businessDates = el('select');
  const summary = el('p', scopeText, 'lab-daily-a4-scope');
  const scopeLabel = el('label', '引用筛选', 'lab-field lab-daily-a4-reference');
  const datesLabel = el('label', '有数据的业务日', 'lab-field');
  scope.setAttribute('aria-label', '引用筛选');
  businessDates.setAttribute('aria-label', '有数据的业务日');
  scopeLabel.append(scope);
  datesLabel.append(businessDates);
  fields.append(dateLabel);
  if (reusable) {
    scopes.forEach(({ id, label }) => scope.add(new Option(label, id)));
    scope.value = scopes[0].id;
    fields.append(datesLabel);
  }
  if (!dailyTitle) fields.append(searchLabel);
  const resolution = el('p', '', 'lab-daily-a4-scope');
  resolution.setAttribute('role', 'status');
  let resolved = null;
  let confirmedAlternative = '';

  const choices = el('fieldset', undefined, 'lab-daily-a4-choices');
  const list = el('div', undefined, 'lab-daily-a4-list');
  const status = el('p', '', 'lab-muted');
  const feedback = el('p', '', 'lab-error');
  status.setAttribute('role', 'status');
  feedback.setAttribute('role', 'alert');
  const selected = new Set();
  const matching = new Map();
  let offset = 0;
  let more = false;
  let loading = false;
  let sending = false;
  let requestId = 0;
  let searchTimer;
  let pendingRead = Promise.resolve();
  let candidateSummary = '';
  let datesForScope = '';
  let availableDates = [];
  let moreDates = false;

  const previous = btn('上一页', () => refresh(Math.max(0, offset - 200)));
  const next = btn('下一页', () => refresh(offset + 200));
  const retry = btn('重试读取', () => refresh(offset));
  const selectMatching = btn('勾选该日匹配工序', () => {
    if (selectMatching.disabled || selectMatching.hidden) return;
    for (const [value, input] of matching) {
      selected.add(value);
      input.checked = true;
    }
    showStatus(candidateSummary);
    updateControls();
  });
  retry.hidden = true;
  const paging = el('div', undefined, 'lab-config-actions lab-daily-a4-paging');
  paging.append(status, previous, next, retry);
  if (reusable) paging.append(selectMatching);
  choices.append(el('legend', combined ? 'A4 上要打印的工序' : '选择责任工序'), list, paging);
  const cancel = btn('取消', () => dialog.close());
  const saveLabel = combined || dailyTitle ? '保存 Excel' : '导出 A4 Excel';
  const save = btn(saveLabel, doExport, true);
  const pickEarlier = btn('', () => {
    if (pickEarlier.hidden || pickEarlier.disabled) return;
    date.value = confirmedAlternative = resolved.suggestedDate;
    date.focus();
    return date.onchange();
  });
  const actions = el('div', undefined, 'lab-config-actions lab-daily-a4-actions');
  const progress = el('p', undefined, 'lab-export-progress');
  progress.setAttribute('role', 'status');
  progress.hidden = true;
  actions.append(progress, cancel, save);

  function confirmedTarget() {
    return resolved?.date === date.value && resolved.scopeId === (scope.value || 'current');
  }

  function updateControls() {
    choices.disabled = sending;
    if (totalProduction) totalProduction.fields.disabled = sending;
    date.disabled = search.disabled = cancel.disabled = sending;
    scope.disabled = sending;
    businessDates.disabled = sending || datesForScope !== scope.value || !availableDates.length;
    previous.hidden = next.hidden = offset === 0 && !more;
    previous.disabled = loading || sending || offset === 0;
    next.disabled = loading || sending || !more;
    retry.disabled = loading || sending;
    selectMatching.hidden = !reusable || !matching.size || matching.size > 24 ||
      offset !== 0 || more || Boolean(search.value.trim());
    selectMatching.disabled = loading || sending || [...matching.keys()].every((value) => selected.has(value));
    const suggestion = resolved?.requestedDate === date.value &&
      resolved.scopeId === (scope.value || 'current') && resolved.suggestedDate;
    pickEarlier.hidden = !suggestion;
    pickEarlier.disabled = loading || sending || !suggestion;
    pickEarlier.textContent = suggestion ? '改选 ' + suggestion : '';
    save.textContent = confirmedAlternative && confirmedAlternative === date.value && confirmedTarget()
      ? '导出 ' + date.value + ' Excel' : saveLabel;
    save.disabled = loading || sending || (!dailyTitle && !selected.size) ||
      (resolveDate && !confirmedTarget()) || !date.value || !date.validity.valid;
  }

  function showDates() {
    const prompt = datesForScope !== scope.value ? '正在读取匹配日期…'
      : !availableDates.length ? '此筛选下没有可用日期'
        : moreDates ? '选择日期（显示最近 200 个）' : '选择有数据的日期';
    businessDates.replaceChildren(new Option(prompt, ''));
    for (const { date: actual, count } of availableDates)
      businessDates.add(new Option(actual + '（' + count.toLocaleString('zh-CN') + ' 条）', actual));
    businessDates.value = availableDates.some((item) => item.date === date.value) ? date.value : '';
  }

  function showStatus(note) {
    status.textContent = (note ? note + ' · ' : '') + '已选 ' + selected.size + ' 个工序';
  }

  function setBusy() {
    loading = true;
    retry.hidden = true;
    matching.clear();
    list.replaceChildren();
    feedback.textContent = '';
    showStatus('正在读取工序…');
    updateControls();
  }

  async function refresh(pageOffset = 0) {
    clearTimeout(searchTimer);
    offset = pageOffset;
    const current = ++requestId;
    setBusy();
    const validDate = Boolean(date.value && date.validity.valid);
    try {
      const scopeId = scope.value || 'current';
      const criteria = { date: date.value, search: search.value.trim(), offset, ...(reusable ? { scopeId } : {}) };
      const read = pendingRead.then(async () => {
        if (current !== requestId || !dialog.isConnected) return;
        if (reusable && datesForScope !== scopeId) {
          const data = await loadDates({ scopeId });
          if (current !== requestId || !dialog.isConnected) return;
          datesForScope = scopeId;
          availableDates = data.dates;
          moreDates = Boolean(data.moreDates);
          showDates();
        }
        if (!validDate) {
          resolved = null;
          resolution.textContent = '';
          return null;
        }
        if (resolveDate) {
          if (!resolved || resolved.requestedDate !== date.value || resolved.scopeId !== scopeId) {
            resolved = null;
            resolution.textContent = '正在核对所选业务日…';
            const match = await resolveDate({ date: criteria.date, scopeId });
            if (current !== requestId || !dialog.isConnected) return;
            const exact = match.date === criteria.date;
            const earlier = match.suggestedDate || (!exact && match.date);
            resolved = { ...match, requestedDate: criteria.date, date: exact ? criteria.date : null,
              suggestedDate: earlier && earlier < criteria.date ? earlier : null, scopeId };
            resolution.textContent = exact
              ? '实际业务日 ' + criteria.date +
                (showWeek ? ' · 不良率 ' + match.weekStart + ' 至 ' + match.weekEnd : '')
              : criteria.date + ' 没有符合当前筛选及日报规则的不良记录。' +
                (resolved.suggestedDate ? '可改选最近有匹配记录的一天。' : '请选择其他日期、调整筛选或导入数据。');
            if (exact && totalProduction) totalProduction.setRange({ start: match.weekStart, end: match.weekEnd });
          }
          if (!confirmedTarget() || dailyTitle) return null;
        }
        return loadOptions(criteria);
      });
      pendingRead = read.catch(() => undefined);
      const data = await read;
      if (current !== requestId || !dialog.isConnected) return;
      if (!validDate) {
        more = false;
        showStatus(reusable ? '请选择有效的判定业务日' : '请选择当前分析范围内的日期');
        return;
      }
      if (!data) {
        more = false;
        showStatus('');
        return;
      }
      more = Boolean(data.more);
      const available = data.values.filter((item) => item.value.trim());
      const empty = search.value.trim() ? '没有工序匹配此关键词'
        : combined ? '该日当前筛选下没有符合配对规则的工序'
          : availableDates.length ? '该业务日没有匹配工序，请选择有数据的业务日'
            : scopes?.length > 1 ? '此筛选下没有匹配工序，可引用其他筛选'
              : '此筛选下没有匹配工序，请检查导入数据或当前筛选';
      const pageLabel = more || offset ? '第 ' + (offset / 200 + 1) + ' 页' : '';
      const pairedCount = combined && !search.value.trim() && Number.isInteger(data.rowCount)
        ? '该日 ' + data.rowCount + ' 条符合配对' : '';
      const matchLimit = reusable && !criteria.search && data.total > 24 ? '请选择最多 24 个工序' : '';
      candidateSummary = available.length ? [pairedCount, pageLabel, matchLimit].filter(Boolean).join(' · ') : empty;
      showStatus(candidateSummary);
      available.forEach(({ value, label, count }) => {
        const input = el('input');
        input.type = 'checkbox';
        input.checked = selected.has(value);
        matching.set(value, input);
        const option = el('label', undefined, 'lab-daily-a4-option');
        const name = el('span', label || value);
        const quantity = el('span', count + ' 条', 'lab-muted');
        input.onchange = () => {
          if (input.checked && selected.size >= 24) {
            input.checked = false;
            feedback.textContent = '一份日报最多选择 24 个责任工序。';
            return;
          }
          feedback.textContent = '';
          if (input.checked) selected.add(value);
          else selected.delete(value);
          showStatus(candidateSummary);
          updateControls();
        };
        option.append(input, name, quantity);
        list.append(option);
      });
    } catch (error) {
      if (current !== requestId || !dialog.isConnected) return;
      more = false;
      retry.hidden = false;
      feedback.textContent = error.message || '无法读取工序，请重试。';
      showStatus('');
    } finally {
      if (current === requestId && dialog.isConnected) {
        loading = false;
        updateControls();
      }
    }
  }

  async function doExport() {
    if (sending || save.disabled || (resolveDate && !confirmedTarget())) return;
    sending = true;
    feedback.textContent = '';
    updateControls();
    let cancelled = false;
    try {
      const totals = totalProduction?.values() || [];
      const selection = { date: date.value, ...(!dailyTitle ? { processValues: [...selected] } : {}) };
      if (totals.length) selection.totalProduction = totals;
      const saved = await exportReport(selection, reusable ? scope.value : 'current', {
        statusNode: progress,
        onError: (error) => { feedback.textContent = error.message || '日报导出失败，请重试。'; },
      });
      if (saved) dialog.close();
      cancelled = saved === false;
    } catch (error) {
      feedback.textContent = error.message || '日报导出失败，请重试。';
    } finally {
      sending = false;
      if (dialog.isConnected) {
        showStatus(cancelled ? '已取消保存 Excel，仍可重新导出' : candidateSummary);
        updateControls();
      }
    }
  }

  search.oninput = () => {
    requestId += 1;
    clearTimeout(searchTimer);
    setBusy();
    searchTimer = setTimeout(() => refresh(), 180);
  };
  date.onchange = () => {
    if (date.value !== confirmedAlternative) confirmedAlternative = '';
    selected.clear();
    resolved = null;
    if (reusable) showDates();
    return refresh();
  };
  scope.onchange = () => {
    const chosen = scopes.find((item) => item.id === scope.value);
    if (!chosen) return;
    summary.textContent = chosen.summary;
    resolved = null;
    confirmedAlternative = '';
    selected.clear();
    search.value = '';
    datesForScope = '';
    availableDates = [];
    showDates();
    return refresh();
  };
  businessDates.onchange = () => {
    if (!businessDates.value) return;
    date.value = businessDates.value;
    search.value = '';
    return date.onchange();
  };
  dialog.addEventListener('cancel', (event) => { if (sending) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    requestId += 1;
    clearTimeout(searchTimer);
    dialog.remove();
  });
  dialog.append(heading, el('p', dailyTitle ? '周一默认选择上周六，其余日期默认选择昨天。请核对要导出的业务日。' : combined
    ? '导出时每道工序一张工作表，里面有人员分项、不良率图表和对比前一日的打印区域。另有全员统计。'
    : reusable ? '选已有筛选和判定业务日，再选择要打印的工序。' : '按已应用的筛选出图，纸张为横向 A4。标题使用所选判定业务日。', 'lab-muted'));
  if (combined) dialog.append(el('p', productionLabel ? '工序产量来源 ' + productionLabel :
    '可绑定工序产量，或在日报配置中手填。', 'lab-muted'), totalProduction.panel);
  if (reusable) {
    showDates();
    dialog.append(scopeLabel, summary);
  } else if (scopeText) dialog.append(summary);
  if (pairedRules?.length) {
    const pairing = el('details', undefined, 'lab-daily-a4-rules');
    const list = el('ul');
    for (const rule of pairedRules)
      list.append(el('li', rule.processKeywords.join('、') + ' → ' + rule.reasonKeywords.join('、')));
    pairing.append(el('summary', '查看工序与原因配对'), list);
    if (excludedProcessKeywords?.length)
      pairing.append(el('p', '排除责任工序含有 ' + excludedProcessKeywords.join('、')));
    dialog.append(pairing);
  }
  dialog.append(fields);
  if (resolveDate) dialog.append(resolution, pickEarlier);
  if (!dailyTitle) dialog.append(choices);
  else dialog.append(retry);
  dialog.append(feedback, actions);
  mount.append(dialog);
  dialog.showModal();
  date.focus();
  void refresh();
};
