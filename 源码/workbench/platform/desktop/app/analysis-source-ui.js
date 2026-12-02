'use strict';
window.renderAnalysisSources = (
  root,
  {
    config,
    draft,
    inspection,
    simpleProduction,
    loadProductionDay,
    showAdvancedProduction,
    showSimpleProduction,
    productionSheets,
    files,
    importHistory = null,
    loadImportHistory,
    changeImportBatch,
    markGuide,
    onMappingConfirmed,
    calendarRule = window.AnalysisCalendar.ruleDefaults(),
    updateCalendar,
    recommend,
    applyProductionMapping,
    useJudgmentDate,
    updateColumns,
    update: notifyUpdate,
    select,
    newSource,
    changeProductionMode,
    pick,
    scan,
    inspect,
    save,
    importFiles,
    backup,
    restore,
  },
) => {
  let dateHint = null,
    processHint = null,
    defectHint = null,
    calendarHint = null,
    refreshColumnLocks = () => {};
  const ruleText = () =>
    `${calendarRule.dayLabel} ${calendarRule.dayStart}–${calendarRule.dayEnd}；${calendarRule.nightLabel} ${calendarRule.nightStart}–次日${calendarRule.nightEnd}。包含结束分钟；其他时间或缺少时分的行标为“未归班”。`;
  const changeCalendar = (key, value) => {
    calendarRule = { ...calendarRule, [key]: value };
    updateCalendar(key, value);
    updateDateHint();
    refreshColumnLocks();
    if (calendarHint) calendarHint.textContent = ruleText();
  };
  const example = (id) =>
    inspection?.columns
      .find((c) => c.id === id)
      ?.examples?.slice(0, 3)
      .join('、') || '';
  function updateDateHint() {
    if (!dateHint) return;
    const column = draft.columns.find((c) => c.id === draft.mapping.date),
      sample = inspection?.columns
        .find((c) => c.id === draft.mapping.date)
        ?.examples?.slice(0, 2)
        .join('、');
    dateHint.textContent = column
      ? `统计日期使用：${column.label}${sample ? '；样例：' + sample : ''}。导入按这一列归属日期，不使用电脑当天。`
      : draft.dateFromFilename
        ? '统计日期使用文件名中的完整年月日，请核对文件名。'
        : '尚未指定统计日期列，请选择原表中的日期字段。';
    if (calendarRule.mode === 'check-time' && calendarRule.dateBasis !== 'mapped') {
      const clockColumn = draft.columns.find((c) => c.id === calendarRule.timeColumn);
      dateHint.textContent = `统计日期按${clockColumn?.label || '所选时间列'}${calendarRule.dateBasis === 'start' ? '的归班日期（零点后晚班归前一天）' : '的自然日期'}。有日期但无时分的行标为未归班。`;
    }
    if (processHint) {
      const c = draft.columns.find((c) => c.id === draft.mapping.process),
        samples = example(c?.id);
      const family = /^(?:report process type|process type in charge)$/i.test(c?.label || '');
      processHint.textContent = c
        ? `分类字段：${c.label}${samples ? '；样例：' + samples : ''}。${family ? '这类BI列可能是MPO/MMC等产品类型；若要按真实工序统计，请选择Workflow Step。' : /workflow step in charge/i.test(c.label) ? '当前为责任工序。' : /workflow step name/i.test(c.label) ? '当前为报检工序，与责任工序不同。' : ''}`
        : '尚未指定分类字段，可选择真实工序或产品类型。';
    }
    if (defectHint) {
      const chosen = inspection?.columns.find((c) => c.id === draft.mapping.defect);
      const reportCode = inspection?.columns.find((c) => c.label === '报告异常代码');
      defectHint.hidden = !chosen?.blankRows;
      defectHint.textContent = chosen?.blankRows
        ? `「${chosen.label}」有 ${chosen.blankRows} 行为空。` +
          (chosen.id === inspection.mlightReasonColumn
            ? '空白判定原因（未判、待判、已判放行等）会直接导入。'
            : reportCode && reportCode.id !== chosen.id && reportCode.blankRows === 0
            ? '如需用报告代码作主分类，可选「报告异常代码」，「判定原因」仍可单独筛选。'
            : '确认列选对后，空白会直接导入，可在分析中筛选「空白」。')
        : '';
    }
  }
  const update = (key, value) => {
    draft = { ...draft, [key]: value };
    const updated = notifyUpdate(key, value);
    updateDateHint();
    refreshColumnLocks();
    return updated;
  };
  const model = window.AnalysisStudio;
  const columnLetter = (index) => {
    let name = '';
    for (let position = index + 1; position > 0; position = Math.floor((position - 1) / 26)) {
      name = String.fromCharCode(65 + (position - 1) % 26) + name;
    }
    return name;
  };
  const columnName = (column) => {
    const original = inspection?.columns.find((c) => c.id === column.id);
    if (Number.isInteger(original?.index)) return column.label + ' · ' + columnLetter(original.index) + '列';
    const matching = draft.columns.filter((c) => c.label === column.label);
    return column.label + (matching.length > 1 ? `（同名第${matching.findIndex((c) => c.id === column.id) + 1}列）` : '');
  };
  const monthlyProductionReview = () => {
    const hint = inspection?.productionHints?.monthlyTracking;
    if (draft?.kind !== 'production' || hint?.recognized !== true ||
        hint.sheet !== inspection.sheet || !Number.isInteger(inspection.headerRow) || inspection.headerRow < 1)
      return null;
    const specs = [
      ['date', hint.dateColumn, /^日期$/],
      ['process', hint.processColumn, /^在制工序$/],
      ['shift', hint.shiftColumn, /^班次$/],
      ['quantity', hint.quantityColumn, /^当日产能(?:[（(]有公式[）)])?$/],
    ];
    const rows = [];
    for (const [role, id, pattern] of specs) {
      const column = inspection.columns.find((item) => item.id === id);
      if (!column || !Number.isInteger(column.index) || inspection.columns[column.index]?.id !== id || !pattern.test(column.label.replace(/\s+/g, '')) ||
          !draft.columns.some((item) => item.id === id)) return null;
      rows.push({ role, id, column, letter: columnLetter(column.index) });
    }
    return { rows, hint, request: { sheet: inspection.sheet, headerRow: inspection.headerRow,
      mapping: { ...draft.mapping, ...Object.fromEntries(rows.map(({ role, id }) => [role, id])) } } };
  };
  const el = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text !== undefined) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  const btn = (text, fn, primary = false) => {
    const n = el('button', text, 'button ' + (primary ? 'primary' : 'secondary'));
    n.type = 'button';
    n.onclick = fn;
    return n;
  };
  const input = (label, value, fn, type = 'text') => {
    const wrap = el('label', label, 'lab-field'),
      n = el('input');
    n.type = type;
    n.setAttribute('aria-label', label);
    n.value = value;
    n.onchange = () => fn(type === 'number' ? Number(n.value) : n.value);
    wrap.append(n);
    return wrap;
  };
  const excelPathField = (value, fn) => {
    const field = input('Excel 文件完整路径', value, fn), editor = field.lastChild;
    editor.oninput = editor.onchange;
    editor.maxLength = 4096;
    editor.spellcheck = false;
    editor.placeholder = '例如 \\\\服务器\\共享\\产量.xlsx';
    return field;
  };
  const choice = (label, values, value, fn) => {
    const wrap = el('label', label, 'lab-field'),
      n = el('select');
    for (const [id, text] of values) n.add(new Option(text, id));
    n.setAttribute('aria-label', label);
    n.value = value;
    n.onchange = () => fn(n.value);
    wrap.append(n);
    return wrap;
  };
  const checkbox = (label, value, fn) => {
    const wrap = el('label', undefined, 'lab-check'),
      n = el('input');
    n.type = 'checkbox';
    n.checked = value;
    n.onchange = () => fn(n.checked);
    wrap.append(n, el('span', label));
    return wrap;
  };
  function appendProductionDay(panel) {
    if (!draft?.confirmed || draft.kind !== 'production' || !loadProductionDay) return;
    const sourceId = draft.id;
    const review = el('details', undefined, 'lab-options');
    review.append(el('summary', '按日核对工序产量'));
    const controls = el('div'), result = el('div', undefined, 'lab-table-scroll');
    const status = el('p', '', 'lab-muted');
    status.setAttribute('role', 'status');
    review.append(controls, status, result);
    panel.append(review);
    let request = 0;
    async function read(day) {
      const ticket = ++request;
      result.replaceChildren();
      status.textContent = '正在读取已导入的产量…';
      try {
        const data = await loadProductionDay(sourceId, day);
        if (ticket !== request || !review.isConnected) return;
        if (!day) {
          const dates = data.dates.slice().reverse();
          controls.replaceChildren(choice('产量日期', [['', '请选择日期'], ...dates.map(d => [d, d])], '',
            (value) => read(value)));
          status.textContent = dates.length ? '' : '请先导入这张产量表。';
          return;
        }
        const table = el('table', undefined, 'lab-production-start-review');
        const head = el('thead'), headings = el('tr'), rows = el('tbody');
        for (const label of ['在制工序', '白班', '晚班', '合计']) headings.append(el('th', label));
        head.append(headings);
        const amount = value => value == null ? '待补' : value.toLocaleString('zh-CN');
        for (const item of data.rows) {
          const tr = el('tr');
          tr.append(el('th', item.process), el('td', amount(item.day)), el('td', amount(item.night)),
            el('td', item.note || amount(item.total)));
          rows.append(tr);
        }
        table.append(head, rows);
        result.append(table);
        status.textContent = day + ' · ' + data.rows.length + ' 道工序';
      } catch (error) {
        if (ticket === request && review.isConnected) status.textContent = error.message;
      }
    }
    review.ontoggle = () => {
      if (review.open) { controls.replaceChildren(); read(); }
      else request++;
    };
  }
  function appendProductionPaste(panel, flow) {
    const box = el('details', undefined, 'lab-options');
    box.append(el('summary', '粘贴产量表'));
    box.open = flow.pasted;
    const input = el('textarea');
    input.setAttribute('aria-label', '产量表文字');
    input.rows = 5;
    input.maxLength = 500000;
    input.placeholder = '连同表头复制日期、在制工序、班次和当日产能，再粘贴到这里。';
    const status = el('p', '', 'lab-muted'), list = el('div', undefined, 'lab-table-scroll');
    list.style.maxHeight = '20rem';
    list.style.overflow = 'auto';
    status.setAttribute('role', 'status');
    let ticket = 0, preview;
    const confirm = btn('确认导入粘贴产量', () => {
      if (preview) return flow.importPaste(input.value, preview);
    }, true);
    confirm.disabled = true;
    const check = btn('识别并预览', async () => {
      const current = ++ticket;
      confirm.disabled = true;
      check.disabled = true;
      status.textContent = '正在识别…';
      try {
        const data = await flow.previewPaste(input.value);
        if (current !== ticket || !box.isConnected) return;
        preview = data;
        const table = el('table', undefined, 'lab-production-start-review'), head = el('tr');
        for (const label of ['日期', '在制工序', '班次', '当日产能']) head.append(el('th', label));
        table.append(head);
        for (const row of data.rows.slice(0, 100)) {
          const tr = el('tr');
          for (const cell of row) tr.append(el('td', cell == null ? '待补' : String(cell)));
          table.append(tr);
        }
        list.replaceChildren(table);
        const days = new Set(data.rows.map(r => r[0])).size;
        const absent = data.rows.filter(r => r[3] == null).length;
        status.textContent = days + ' 个日期，' + data.rows.length + ' 条班次产量' +
          (absent ? '，' + absent + ' 条待补' : '') +
          (data.changed ? '。已有 ' + data.changed + ' 条同日期、同工序、同班次的产量将更新' : '') +
          (data.rows.length > 100 ? '。下方预览前 100 条。' : '。');
        confirm.disabled = false;
      } catch (error) {
        if (current === ticket && box.isConnected) status.textContent = error.message;
      } finally {
        if (current === ticket && box.isConnected) check.disabled = false;
      }
    });
    check.disabled = true;
    input.oninput = () => {
      ticket++;
      preview = null;
      confirm.disabled = true;
      check.disabled = !input.value.trim();
      list.replaceChildren();
      status.textContent = '';
    };
    box.append(input, check, status, list, confirm);
    panel.append(box);
  }
  const renderSimpleProduction = (panel, flow) => {
    if (flow.pasted) {
      panel.append(el('h3', '粘贴产量'));
      appendProductionPaste(panel, flow);
      return;
    }
    const { step, chooseFile, chooseSheet, changeSheet, next, fileName, sheet, gaps, importStatus, resume } = flow;
    const content = {
      chooseFile: [1, '选择产量文件', '产量是实际做了多少件。软件用它和不良数一起计算不良率。'],
      chooseSheet: [2, '选择工作表', '工作表是 Excel 底部的标签。请选择包含每天实际产量的那张表。'],
      review: [3, '检查要导入的数据', '看一眼这四项和 Excel 是否对得上。正确就导入。'],
      refresh: [null, '更新产量', '同一份 Excel 更新后，点刷新即可读入最新数据。'],
    }[step];
    const [number, title, explanation] = content;
    const header = el('header', undefined, 'lab-production-start-heading');
    if (number) header.append(el('p', '第 ' + number + ' 步，共 3 步', 'lab-muted'));
    header.append(el('h3', title), el('p', explanation));
    panel.className += ' lab-production-start';
    panel.append(header);
    if (fileName || sheet) {
      const context = el('dl', undefined, 'lab-production-start-file');
      if (fileName) context.append(el('dt', '文件'), el('dd', fileName));
      if (sheet) context.append(el('dt', '工作表'), el('dd', sheet));
      panel.append(context);
    }
    const alternatives = [];
    let main;
    switch (step) {
      case 'chooseFile': {
        main = resume ? btn('继续读取产量文件', resume, true) : btn('选择产量 Excel', chooseFile, true);
        if (resume) alternatives.push(btn('更换文件', chooseFile));
        panel.append(el('p', '可以选本机、公司共享盘或 OneDrive 同步目录里的 Excel。', 'lab-muted'));
        const paste = el('details', undefined, 'lab-options');
        paste.open = Boolean(flow.location && !resume);
        const path = excelPathField(flow.location, (value) => { read.disabled = !value.trim(); });
        const editor = path.lastChild;
        const read = btn('读取文件', () => flow.readPath(editor.value));
        read.disabled = !editor.value.trim();
        editor.onkeydown = (event) => {
          if (event.key !== 'Enter' || event.isComposing || read.disabled) return;
          event.preventDefault();
          flow.readPath(editor.value);
        };
        paste.append(el('summary', '粘贴共享文件路径'), path, read,
          el('p', '从资源管理器中复制 Excel 的文件路径。网页共享链接请向文件所有者确认是否开放同步或共享盘访问。', 'lab-muted'));
        if (flow.openDailyProduction) paste.append(
          el('p', '如果只有在线查看权限，可为每日导表填入已获准记录的实际产量。', 'lab-muted'),
          btn('打开每日导表配置', flow.openDailyProduction));
        panel.append(paste);
        if (flow.previewPaste) appendProductionPaste(panel, flow);
        break;
      }
      case 'chooseSheet': {
        let selected = sheet || '';
        const options = [...new Set(flow.sheets || [])];
        main = btn('使用这张工作表', () => chooseSheet(selected), true);
        main.disabled = !options.includes(selected);
        const field = choice('工作表', [['', '请选择工作表'], ...options.map((name) => [name, name])],
          selected, (value) => {
            selected = value;
            main.disabled = !selected;
          });
        field.lastChild.id = 'labProductionSheet';
        panel.append(field);
        alternatives.push(btn('更换文件', chooseFile));
        break;
      }
      case 'review': {
        const mapping = flow.mapping || [];
        const table = el('table', undefined, 'lab-production-start-review'),
          head = el('thead'), headings = el('tr'), rows = el('tbody');
        for (const text of ['要读的数据', 'Excel 中的位置']) {
          const column = el('th', text);
          column.scope = 'col';
          headings.append(column);
        }
        head.append(headings);
        for (const { label, column, example } of mapping) {
          const row = el('tr'), key = el('th', label), value = el('td', column || '没找到');
          key.scope = 'row';
          if (example) value.append(el('div', '例如 ' + example, 'lab-muted'));
          row.append(key, value);
          rows.append(row);
        }
        table.append(head, rows);
        panel.append(table);
        const incomplete = mapping.length !== 4 || mapping.some(({ column }) => !column);
        const allowPending = Number.isSafeInteger(gaps) && gaps > 0;
        if (incomplete) panel.append(el('p', '有些列需要你来选。打开「手动设置」指定后，再导入。',
          'lab-date-mapping-note'));
        else if (allowPending) panel.append(el('p', '有 ' + gaps + ' 行产量未填写，会标为待补。',
          'lab-date-mapping-note'));
        main = btn(allowPending ? '导入已填写的产量' : '确认并导入', () => next(allowPending), true);
        main.disabled = incomplete;
        if (changeSheet) alternatives.push(btn('返回选工作表', changeSheet));
        break;
      }
      case 'refresh':
        main = btn('刷新产量', () => next(false), true);
        if (importStatus) {
          const status = el('p', importStatus, 'lab-date-mapping-note');
          status.setAttribute('role', 'status');
          panel.append(status);
        }
        break;
    }
    const footer = el('div', undefined, 'lab-production-start-actions');
    footer.append(main, ...alternatives);
    if (showAdvancedProduction) footer.append(btn('手动设置', showAdvancedProduction));
    panel.append(footer);
  };
  root.replaceChildren();
  const layout = el('div', undefined, 'lab-source-layout'),
    library = el('aside', undefined, 'lab-source-list'),
    body = el('section', undefined, 'lab-source-editor');
  library.append(
    el('h3', '数据源'),
    markGuide(btn('添加BI文件夹', () => newSource('defects'), !simpleProduction), 'source'),
    btn('添加产量来源', () => newSource('production')),
  );
  for (const source of config.sources) {
    const b = btn(source.name + ' · ' + (source.kind === 'production' ? '产量' : '不良'), () =>
      select(source.id),
    );
    b.setAttribute('aria-current', String(source.id === draft?.id));
    library.append(source.kind === 'defects' ? markGuide(b, 'source') : b);
  }
  library.append(
    el('p', 'BI 从下载目录读取。产量可以绑定一份 Excel 或从文件夹读取。', 'lab-muted'),
  );
  const maintenance = el('details', undefined, 'lab-options');
  maintenance.append(
    el('summary', '备份与恢复'),
    btn('备份分析资料', backup),
    btn('恢复到空分析库', restore),
  );
  library.append(maintenance);
  layout.append(library, body);
  root.append(layout);
  if (!draft) {
    body.append(
      el('h3', '先添加数据源'),
      el(
        'p',
        '要看哪里出了问题，添加 BI 文件。要算不良率，再添加产量。',
        'lab-muted',
      ),
    );
    return;
  }
  if (simpleProduction) {
    renderSimpleProduction(body, simpleProduction);
    if (simpleProduction.step === 'refresh') appendProductionDay(body);
    return;
  }
  body.append(el('h3', draft.kind === 'production' ? '产量数据源' : 'BI不良数据源'));
  const singleFile = Object.hasOwn(draft, 'filePath');
  if (singleFile && showSimpleProduction) body.append(btn('返回简单导入', showSimpleProduction));
  const fileResults = [];
  const worksheetChoices = productionSheets || inspection?.sheets || [];
  const needsWorksheet = draft.kind === 'production' && !draft.sheet &&
    (singleFile || worksheetChoices.length > 1 || inspection?.productionHints?.monthlyTracking?.recognized);
  const monthlyReview = monthlyProductionReview();
  let sheetControl = null, sheetHint = null;
  if (draft.kind === 'production') body.append(choice(
    '产量来源类型',
    [['file', '单个 Excel 文件'], ['folder', '文件夹（Excel / CSV）']],
    singleFile ? 'file' : 'folder',
    changeProductionMode,
  ));
  const basics = el('div', undefined, 'lab-fields lab-source-basics');
  const pathField = singleFile
    ? excelPathField(draft.filePath, (v) => {
      const filePath = v.trim().replace(/^"(.*)"$/, '$1').trim();
      if (filePath === draft.filePath) return;
      update('filePath', filePath);
      // Keep the path and action buttons in place while invalidating the previous preview.
      for (const node of fileResults.splice(0)) node.remove();
      sheetControl.disabled = true;
      if (sheetHint) sheetHint.textContent = '文件路径已改变。请点「识别文件表头」读取这份文件的工作表。';
    })
    : input('文件夹路径（可直接粘贴）', draft.folder, (v) => update('folder', v));
  const pathActions = el('div', undefined, 'lab-config-actions lab-source-path-actions');
  pathActions.append(...(singleFile
    ? [btn('选择 Excel', pick)]
    : [markGuide(btn('选择文件夹', pick), 'folder'), markGuide(btn('扫描文件', scan), 'scan')]));
  basics.append(
    input('名称', draft.name, (v) => update('name', v)),
    pathField,
    pathActions,
  );
  body.append(basics);
  if (singleFile) body.append(el('p',
    '支持本机、公司共享盘和已同步的 OneDrive 文件。请从资源管理器中复制所在 Excel 的完整路径。',
    'lab-muted'));
  const structure = el('div', undefined, 'lab-fields');
  const worksheet = choice(
    '工作表',
    [
      ['', draft.kind === 'production' && worksheetChoices.length ? '请选择产量工作表' : '自动选择最匹配表'],
      ...[...new Set([...worksheetChoices, draft.sheet].filter(Boolean))].map((name) => [name, name]),
    ],
    draft.sheet,
    (v) => update('sheet', v),
  );
  sheetControl = worksheet.lastChild;
  if (draft.kind === 'production') {
    sheetControl.id = 'labProductionSheet';
    sheetControl.setAttribute('aria-describedby', 'labProductionSheetHint');
  }
  structure.append(
    worksheet,
    input('表头行，0自动', draft.headerRow, (v) => update('headerRow', v), 'number'),
    choice(
      '日期解释',
      [
        ['auto', '自动（有歧义时需确认）'],
        ['ymd', '年/月/日'],
        ['mdy', '月/日/年'],
        ['dmy', '日/月/年'],
        ['excel', 'Excel日期序号'],
      ],
      draft.dateFormat,
      (v) => update('dateFormat', v),
    ),
    ...(calendarRule.mode === 'column'
      ? [input('业务日切时点（小时）', draft.cutoff, (v) => update('cutoff', v), 'number')]
      : []),
  );
  const identifyLabel = singleFile ? '识别文件表头' : '识别最新文件表头';
  body.append(
    structure,
    markGuide(btn(identifyLabel, () => inspect(''), true), 'inspect'),
  );
  if (draft.kind === 'production') {
    let hint = `点「${identifyLabel}」读取工作表列表。${singleFile ? '' : 'CSV 无需选择工作表。'}`;
    if (draft.sheet && draft.columns.length) {
      hint = `已固定工作表「${draft.sheet}」；缺少该表时会提示，不会自动读取其他表。`;
    } else if (draft.sheet) {
      hint = `已选「${draft.sheet}」。识别表头后可核对并保存；如识别失败，可重试或另选工作表。`;
    } else if (worksheetChoices.length) {
      hint = '请在上方「工作表」下拉框中选择要读取的产量表。选中后会自动识别表头。';
    }
    sheetHint = el('p', hint, 'lab-date-mapping-note');
    sheetHint.id = 'labProductionSheetHint';
    body.append(sheetHint);
  }
  const resultStart = body.children.length;
  if (needsWorksheet && !monthlyReview) return;
  if (inspection) {
    body.append(
      el(
        'p',
        `${inspection.name} · ${inspection.sheet} · 第${inspection.headerRow}行表头 · ${inspection.rowCount}行待核对`,
        'lab-muted',
      ),
    );
    const sample = el('div', undefined, 'lab-table-scroll'),
      table = el('table'),
      head = el('thead'),
      tr = el('tr');
    inspection.columns.forEach((c) => tr.append(el('th', c.label)));
    head.append(tr);
    table.append(head);
    const tb = el('tbody');
    inspection.preview.forEach((row) => {
      const tr = el('tr');
      row.forEach((value) => tr.append(el('td', value)));
      tb.append(tr);
    });
    table.append(tb);
    sample.append(table);
    body.append(sample);
    const selected = new Set(draft.columns.map((column) => column.id));
    const requiredRoles = draft.kind === 'defects'
      ? ['date', 'defect', 'quantity']
      : ['date', 'quantity', 'process', 'shift'];
    const requiredColumns = () => new Set([
      ...requiredRoles.map((role) => draft.mapping[role]).filter(Boolean),
      ...draft.uniqueColumns,
      ...(calendarRule.mode === 'check-time' && calendarRule.timeColumn ? [calendarRule.timeColumn] : []),
    ]);
    const columnPicker = markGuide(el('fieldset', undefined, 'lab-column-picker'), 'columns');
    columnPicker.append(el('legend', `导入列 · 已选 ${selected.size} / ${inspection.columns.length}`));
    const toolbar = el('div', undefined, 'lab-toolbar');
    const all = btn('全选列', () => updateColumns(inspection.columns.map((column) => column.id), all.id));
    all.id = 'labSelectAllColumns';
    const requiredOnly = btn('仅保留必需列', () => updateColumns([...requiredColumns()], requiredOnly.id));
    requiredOnly.id = 'labSelectRequiredColumns';
    toolbar.append(all, requiredOnly);
    columnPicker.append(toolbar, el('p',
      '勾选的列可用于分析、筛选和导出。更换映射、数量口径、班次时间列或唯一字段设置后，可取消旧列。',
      'lab-muted',
    ));
    if (inspection.sheet === 'container')
      columnPicker.append(el('p', '按 mLight 原表导出需要勾选原表的 25 列。', 'lab-muted'));
    const columnList = el('div', undefined, 'lab-column-list');
    const controls = [];
    for (const column of inspection.columns) {
      const focusId = `lab-import-${column.id}`;
      const box = checkbox(column.label, selected.has(column.id), (checked) => {
        const ids = [...selected].filter((id) => id !== column.id);
        if (checked) ids.push(column.id);
        updateColumns(ids, focusId);
      });
      const [control, label] = box.children;
      control.id = focusId;
      controls.push({ column, control, label });
      columnList.append(box);
    }
    refreshColumnLocks = () => {
      const required = requiredColumns();
      requiredOnly.disabled = !required.size;
      for (const { column, control, label } of controls) {
        control.disabled = required.has(column.id);
        label.textContent = column.label + (control.disabled ? '（必需）' : '');
      }
    };
    refreshColumnLocks();
    columnPicker.append(columnList);
    body.append(columnPicker);
  }
  if (draft.columns.length) {
    body.append(el('h4', draft.kind === 'production' ? '产量绑定 · 选择实际数值所在列' : '字段对应（责任员工与报检人独立）'));
    dateHint = el('p', undefined, 'lab-date-mapping-note');
    dateHint.setAttribute('role', 'status');
    processHint = el('p', undefined, 'lab-date-mapping-note');
    processHint.setAttribute('role', 'status');
    if (draft.kind === 'defects') {
      defectHint = el('p', undefined, 'lab-date-mapping-note');
      defectHint.setAttribute('role', 'status');
    }
    body.append(dateHint, processHint);
    if (defectHint) body.append(defectHint);
    const judgment = draft.kind === 'defects' &&
      (inspection?.columns.find((c) => c.id === inspection.decisionDateColumn) ||
        draft.columns.find((c) => c.label.trim() === '判定时间'));
    if (judgment) {
      body.append(el('p', '按判定时间统计时，空白行会在导入结果中列出数量。变更日期后请保存并重新导入原文件。', 'lab-date-mapping-note'));
      if (useJudgmentDate) body.append(btn('改用判定时间', () => useJudgmentDate(judgment)));
    }
    if (inspection?.dateFallback) {
      body.append(el('p',
        `Check Date 有 ${inspection.dateFallback.missingCheckDates} 行为空。建议用 Work Date 统计日期，按 Check Date 划分班次，缺少时间的行标为未归班。`,
        'lab-date-mapping-note',
      ));
    }
    if (draft.kind === 'production' && inspection?.productionHints?.monthlyTracking?.recognized && !monthlyReview)
      body.append(el('p', '请在导入列中勾选日期、在制工序、班次、当日产能，再核对实际字段。', 'lab-date-mapping-note'));
    if (monthlyReview) {
      const review = el('section', undefined, 'lab-production-review');
      review.append(el('h4', '核对「' + inspection.sheet + '」的产量绑定'),
        el('p', '按日期、在制工序和班次读取当日产能。日期和工序的纵向合并单元格覆盖同组各行。', 'lab-muted'));
      const table = el('table'), head = el('thead'), header = el('tr'), rows = el('tbody');
      ['用途', '实际位置与表头', '原表样例'].forEach((text) => header.append(el('th', text)));
      head.append(header);
      for (const { role, id, column, letter } of monthlyReview.rows) {
        const row = el('tr');
        row.append(el('td', role === 'quantity' ? '实际产量' : model.labels[role]),
          el('td', letter + '列 · ' + column.label), el('td', example(id) || '暂无样例，请核对原表'));
        rows.append(row);
      }
      table.append(head, rows);
      const scroll = el('div', undefined, 'lab-table-scroll');
      scroll.append(table);
      const apply = btn('应用 ' + monthlyReview.rows.map((row) => row.letter).join('/') + ' 绑定并固定工作表', () => {
        if (applyProductionMapping) return applyProductionMapping(monthlyReview.request);
        return update('mapping', monthlyReview.request.mapping);
      }, true);
      apply.disabled = !applyProductionMapping &&
        (draft.sheet !== monthlyReview.request.sheet || draft.headerRow !== monthlyReview.request.headerRow);
      review.append(scroll, apply,
        el('p', '应用只填写当前配置，不会自动确认或导入。请继续核对实际产量未填写时的处理，再勾选核对项并保存来源。', 'lab-muted'));
      if (inspection.productionHints.formulaNote)
        review.append(el('p', inspection.productionHints.formulaNote, 'lab-date-mapping-note'));
      const { formulaBlankRows, emptyQuantityRows, formulaCacheMissingRows } = monthlyReview.hint;
      if (Number.isInteger(formulaBlankRows) && formulaBlankRows > 0)
        review.append(el('p', `有 ${formulaBlankRows} 行公式结果为0，但原始良品/不良头数未填写，不能视为已确认的实际零产量。`, 'lab-date-mapping-note'));
      if (Number.isInteger(emptyQuantityRows) && emptyQuantityRows > 0)
        review.append(el('p', `另有 ${emptyQuantityRows} 行实际产量为空。可在下方明确选择保留待补充；未补齐的范围不计算不良率。`, 'lab-date-mapping-note'));
      if (Number.isInteger(formulaCacheMissingRows) && formulaCacheMissingRows > 0)
        review.append(el('p', `有 ${formulaCacheMissingRows} 行公式缺少可读取的计算结果。请在 Excel 中重新计算并保存，再识别导入。`, 'lab-date-mapping-note'));
      body.append(review);
    }
    if (inspection && recommend && !judgment && !monthlyReview) body.append(btn(
      draft.kind === 'production' ? '应用推荐产量字段（仍需核对）' :
        inspection.dateFallback ? '应用 Work Date 与班次设置' : '应用推荐字段与Check Date班次口径',
      recommend,
    ));
    updateDateHint();
    const fields = el('div', undefined, 'lab-fields');
    for (const role of (draft.kind === 'production' ? ['date', 'process', 'shift', 'quantity', 'product', 'floor'] : model.roles)) {
      const required =
        role === 'date' ||
        (draft.kind === 'defects' && role === 'defect') ||
        (draft.kind === 'production' && ['quantity', 'process', 'shift'].includes(role));
      const currentExample = el('small', example(draft.mapping[role]) ? '样例：' + example(draft.mapping[role]) : '可从任意已选表头绑定', 'lab-mapping-example');
      const control = choice(
          (role === 'process' && draft.kind === 'defects'
            ? '分类字段（工序／产品类型）'
            : role === 'quantity' && draft.kind === 'production' ? '实际产量数值' : model.labels[role]) + (required ? ' *' : ''),
          [
            ['', '不指定'],
            ...draft.columns.map((c) => [
              c.id,
              columnName(c) +
                (inspection?.confidence?.[role] === 'review' && draft.mapping[role] === c.id
                  ? '（需复核）'
                  : ''),
            ]),
          ],
          draft.mapping[role] || '',
          (v) => {
            update('mapping', { ...draft.mapping, [role]: v });
            currentExample.textContent = example(v) ? '样例：' + example(v) : '未指定或暂无样例';
          },
        );
      control.append(currentExample);
      fields.append(control);
    }
    body.append(fields);
    if (draft.kind === 'production') {
      body.append(el('p', inspection?.productionHints?.quantityNote || '实际产量用于不良率分母。请不要选择目标产量、差异、良率或金额。', 'lab-date-mapping-note'));
      const binding = el('details', undefined, 'lab-production-aliases');
      binding.append(el('summary', '名称对应与分组空白（仅两表写法不同时设置）'),
        el('p', '同名日期、工序优先选每行有值的列。原表名称保留不变，对应规则仅用于产量匹配。', 'lab-muted'));
      const currentBinding = () => draft.productionBinding || { layout: 'rows', fillDown: [], processAliases: {}, shiftAliases: {} };
      body.append(choice('实际产量未填写时', [['reject', '提示补充后再导入'], ['pending', '保留为待补充，涉及范围暂不计算不良率']],
        currentBinding().missingQuantity || 'reject', (value) => update('productionBinding', { ...currentBinding(), missingQuantity: value })));
      for (const [role, title] of [['date', '日期空白时沿用上方分组'], ['process', '工序空白时沿用上方分组']])
        binding.append(checkbox(title, currentBinding().fillDown.includes(role), (enabled) => {
          const value = currentBinding();
          update('productionBinding', { ...value, fillDown: enabled ? [...new Set([...value.fillDown, role])] : value.fillDown.filter((item) => item !== role) });
        }));
      for (const [key, title, sample] of [['processAliases', '工序名称对应', '产量表工序=不良表工序'], ['shiftAliases', '班次名称对应', '例如：晚班=夜班（仅当两表确实使用这些名称）']]) {
        const wrapper = el('label', title, 'lab-field'), input = el('textarea');
        input.value = Object.entries(currentBinding()[key]).map(([a, b]) => a + '=' + b).join('\n');
        input.placeholder = sample;
        wrapper.append(input, el('small', '每行一项：原名称=分析中使用的名称', 'lab-muted'));
        const state = el('p', '', 'lab-muted');
        const apply = btn('应用' + title, () => {
          try {
            const values = {};
            for (const line of input.value.split(/\r?\n/).filter((text) => text.trim())) {
              const at = line.indexOf('=');
              const from = line.slice(0, at).trim(), to = line.slice(at + 1).trim();
              if (at < 1 || !to || ['__proto__', 'constructor', 'prototype'].includes(from) || Object.hasOwn(values, from))
                throw Error('请按每行“原名称=对应名称”填写，原名称不能重复。');
              values[from] = to;
            }
            const next = { ...currentBinding(), [key]: values };
            model.source({ ...draft, productionBinding: next, confirmed: false });
            update('productionBinding', next);
            state.textContent = '已应用到当前草稿；核对后保存来源并重新导入。';
          } catch (error) { state.textContent = error.message; }
        });
        binding.append(wrapper, apply, state);
      }
      body.append(binding);
    }
    const mappedIds = new Set(Object.values(draft.mapping).filter(Boolean));
    const extraColumns = draft.columns.filter((c) => !mappedIds.has(c.id));
    if (extraColumns.length) {
      const extra = el('details', undefined, 'lab-extra-columns');
      const extraSummary = el('summary', `其他已识别列（${extraColumns.length} 列，可用于筛选与分析）`);
      extra.append(extraSummary);
      const help = el(
        'p',
        '下面这些列已随表头自动识别，无需在此处映射；在「分析维度」「筛选」「明细导出」里都能直接选用。',
        'lab-muted',
      );
      extra.append(help);
      const chips = el('div', undefined, 'lab-extra-chips');
      for (const c of extraColumns)
        chips.append(el('span', c.label, 'lab-extra-chip'));
      extra.append(chips);
      body.append(extra);
    }
    if (updateCalendar) {
      const section = el('section', undefined, 'lab-calendar');
      section.append(el('h4', '时间与班次'));
      const controls = el('div', undefined, 'lab-fields');
      controls.append(
        choice(
          '班次来源',
          [
            ['column', '读取原班次列'],
            ['check-time', '按Check Date等时间列计算'],
          ],
          calendarRule.mode,
          (v) => changeCalendar('mode', v),
        ),
      );
      if (calendarRule.mode === 'check-time') {
        controls.append(
          choice(
            '班次时间列',
            [['', '请选择'], ...draft.columns.map((c) => [c.id, c.label])],
            calendarRule.timeColumn,
            (v) => changeCalendar('timeColumn', v),
          ),
          choice(
            '统计日期归属',
            [
              ['start', '晚班跨零点归开班日'],
              ['calendar', '按时间列自然日期'],
              ['mapped', '沿用上方日期列／文件名'],
            ],
            calendarRule.dateBasis,
            (v) => changeCalendar('dateBasis', v),
          ),
        );
      }
      section.append(controls);
      if (calendarRule.mode === 'check-time') {
        const note = el(
          'p',
          `${calendarRule.dayLabel} ${calendarRule.dayStart}–${calendarRule.dayEnd}；${calendarRule.nightLabel} ${calendarRule.nightStart}–次日${calendarRule.nightEnd}。包含结束分钟；其他时间或缺少时分的行标为“未归班”。`,
          'lab-muted',
        );
        calendarHint = note;
        section.append(note);
        const details = el('details');
        details.append(el('summary', '调整班次时间与名称'));
        const times = el('div', undefined, 'lab-fields');
        for (const [key, label] of [
          ['dayStart', '白班开始'],
          ['dayEnd', '白班结束'],
          ['nightStart', '晚班开始'],
          ['nightEnd', '晚班结束'],
        ])
          times.append(input(label, calendarRule[key], (v) => changeCalendar(key, v), 'time'));
        for (const [key, label] of [
          ['dayLabel', '白班名称'],
          ['nightLabel', '晚班名称'],
        ])
          times.append(input(label, calendarRule[key], (v) => changeCalendar(key, v)));
        details.append(
          times,
          el(
            'p',
            '班次名称必须与产量表一致；时间规则单独记忆，修改后需确认并重新导入。',
            'lab-muted',
          ),
        );
        section.append(details);
      }
      body.append(section);
    }
    if (draft.kind === 'defects') {
      body.append(
        choice(
          '数量含义',
          [
            ['events', '不良数量/次数（不计算真实不良率）'],
            ['units', '已按件去重的不良件数（允许匹配产量）'],
          ],
          draft.unit,
          (v) => update('unit', v),
        ),
        choice(
          '每日数据覆盖',
          [
            ['rows', '仅确认实际记录，不推定缺失工序为零'],
            ['daily_complete', '确认每日文件完整，无记录工序/班次可视为零'],
          ],
          draft.coverage,
          (v) => update('coverage', v),
        ),
      );
    }
    const advanced = el('details');
    advanced.append(el('summary', '去重、文件修订与自动读取'));
    advanced.append(
      choice(
        '同名文件更新方式',
        [
          ['replace_dates', '同名同日期视为修订，其他日期保留'],
          ['append', '只追加，按唯一字段或精确行去重'],
        ],
        draft.updateMode,
        (v) => update('updateMode', v),
      ),
      checkbox('缺少日期列时，确认使用文件名的完整年月日', draft.dateFromFilename, (v) =>
        update('dateFromFilename', v),
      ),
      checkbox(singleFile ? '本页打开时每15秒检查此 Excel 的更新' : '本页打开时每15秒自动读取已确认结构的新文件',
        draft.auto, (v) => update('auto', v)),
      el(
        'p',
        draft.kind === 'production'
          ? '同一份文件重复读取时会跳过。启用文件名日期时，文件名中的日期也会区分批次。'
          : '同一份文件即使改名也会跳过。只有启用从文件名取日期且无映射日期列时，文件名中的日期才会区分批次。',
        'lab-muted',
      ),
      el(
        'p',
        draft.kind === 'production'
          ? '产量默认按业务日＋工序＋班次匹配，允许补选产品等业务键。同键的最新批次参与分析。'
          : '跨文件比较业务日和整行原始值，包括原始日期时间。相同行不跨批次累加，单份文件里的出现次数会保留。同一 SN 的不同时间、原因也会保留。',
        'lab-muted',
      ),
    );
    if (draft.kind === 'defects') {
      advanced.append(el('p', '只有确定这些列合起来能唯一识别一条记录，才勾选业务唯一字段。启用后同一业务日同键以最新批次为准。', 'lab-muted'));
    }
    const unique = el('div', undefined, 'lab-check-list');
    draft.columns.forEach((c) =>
      unique.append(
        checkbox(c.label, draft.uniqueColumns.includes(c.id), (value) =>
          update(
            'uniqueColumns',
            value
              ? [...draft.uniqueColumns, c.id]
              : draft.uniqueColumns.filter((id) => id !== c.id),
          ),
        ),
      ),
    );
    advanced.append(el('strong', '业务唯一字段（可选，最多8列）'), unique);
    body.append(advanced);
    if (!needsWorksheet) {
      let confirmed = false;
      const saveMapping = btn('确认映射并保存来源', () => save(confirmed), true);
      const confirm = checkbox('已核对字段、日期、班次与数量口径，允许导入', false, (v) => {
        confirmed = v;
        saveMapping.disabled = !confirmed;
        onMappingConfirmed?.(saveMapping, confirmed, confirm);
      });
      saveMapping.disabled = true;
      body.append(markGuide(confirm, 'mapping'), saveMapping);
    }
  }
  if (files.length || (singleFile && draft.confirmed)) {
    const importButton = btn(singleFile ? '导入或刷新此 Excel' : '导入目录内符合映射的文件', () => importFiles(), true);
    importButton.disabled = !draft.confirmed;
    body.append(
      el('h4', singleFile ? 'Excel 导入结果' : '目录文件与导入结果'),
      ...(!draft.confirmed ? [el('p', '确认并保存表头映射后可导入。', 'lab-muted')] : []),
      files.some((file) => file.error) ? importButton : markGuide(importButton, 'import'),
    );
  }
  if (files.length) {
    const table = el('table'),
      head = el('thead'),
      tr = el('tr');
    ['文件', '状态', '信息', '操作'].forEach((v) => tr.append(el('th', v)));
    head.append(tr);
    table.append(head);
    const rows = el('tbody');
    files.forEach((file) => {
      const tr = el('tr');
      tr.append(
        el('td', file.name),
        el('td', file.status),
        el(
          'td',
          file.error ||
            (file.rows !== undefined
              ? `${file.rows ? `${file.rows} 行。` : ''}${file.warning || ''}`
              : file.size !== undefined
                ? `${Math.round(file.size / 1024)} KB`
                : ''),
        ),
      );
      const td = el('td');
      td.append(btn('查看表头', () => inspect(file.name)));
      if (file.error && draft.confirmed) {
        td.append(markGuide(btn('重试此文件', () => importFiles(file.name)), 'import'));
      }
      tr.append(td);
      rows.append(tr);
    });
    table.append(rows);
    const scroll = el('div', undefined, 'lab-table-scroll');
    scroll.append(table);
    body.append(scroll);
  }
  appendProductionDay(body);
  if (draft.confirmed && config.sources.some((source) => source.id === draft.id) && loadImportHistory) {
    const history = el('section', undefined, 'lab-import-history');
    history.append(el('h4', '已导入批次'),
      btn(importHistory ? '刷新导入历史' : '查看导入历史', () => loadImportHistory(importHistory?.offset || 0)));
    if (importHistory) {
      if (!importHistory.batches.length) history.append(el('p', '当前来源没有导入批次。', 'lab-muted'));
      else {
        const table = el('table');
        const header = el('tr');
        ['原文件', '导入时间', '记录数', '状态', '操作'].forEach((label) => header.append(el('th', label)));
        const head = el('thead');
        head.append(header);
        const rows = el('tbody');
        for (const batch of importHistory.batches) {
          const row = el('tr');
          row.append(el('td', batch.name), el('td', new Date(batch.created).toLocaleString('zh-CN')),
            el('td', `${batch.rowCount} 行，当前参与 ${batch.visibleRows} 行`), el('td', batch.status));
          const operation = el('td');
          const toggle = btn(batch.withdrawn ? '恢复此批次' : '撤销此批次', () => changeImportBatch(batch));
          toggle.disabled = !batch.canChange;
          operation.append(toggle);
          if (batch.note) operation.append(el('small', batch.note, 'lab-muted'));
          row.append(operation);
          rows.append(row);
        }
        table.append(head, rows);
        const scroll = el('div', undefined, 'lab-table-scroll');
        scroll.append(table);
        history.append(scroll);
      }
      const pagination = el('div', undefined, 'lab-chart-actions');
      const previous = btn('前50批次', () => loadImportHistory(Math.max(0, importHistory.offset - 50)));
      previous.disabled = !importHistory.offset;
      const next = btn('后50批次', () => loadImportHistory(importHistory.offset + 50));
      next.disabled = !importHistory.more;
      pagination.append(previous, el('span', `共 ${importHistory.total} 批次`), next);
      history.append(pagination);
    }
    body.append(history);
  }
  if (singleFile) fileResults.push(...Array.from(body.children).slice(resultStart));
};
