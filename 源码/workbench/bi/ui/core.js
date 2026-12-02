'use strict';
/* ============ 基础工具 ============ */
const $ = (s, el = document) => el.querySelector(s);
function h(tag, attrs, ...kids) {
  // Some older pages compose one-shot actions directly inside a chip list.
  if (tag === 'span' && attrs?.onclick && String(attrs.class || '').split(/\s+/).includes('chip')) {
    tag = 'button';
    attrs = { type: 'button', ...attrs };
  }
  const el = document.createElement(tag);
  for (const k in (attrs || {})) {
    const v = attrs[k];
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  (function add(list) { for (const c of list) { if (c == null || c === false) continue; if (Array.isArray(c)) add(c); else el.append(c.nodeType ? c : document.createTextNode(String(c))); } })(kids);
  return el;
}
const fmt = n => (n == null || n === '') ? '' : Number(n).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
const pct = (a, b) => b ? (a / b * 100).toFixed(1) + '%' : '—';
const clone = o => JSON.parse(JSON.stringify(o));
const uniq = a => [...new Set(a)];
const splitv = s => Array.isArray(s) ? s : String(s || '').split(/[、,，;；\n]/).map(x => x.trim()).filter(Boolean);

async function api(path, body) {
  try {
    const r = await fetch(path, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json();
    if (j && j.ok === false && j.error) toast(j.error, 'bad');
    return j;
  } catch (e) { toast('与程序连接中断：' + e.message, 'bad'); return { ok: false }; }
}
function toast(msg, type) {
  const t = h('div', { class: 'tst ' + (type || '') }, msg);
  $('#toast').append(t); setTimeout(() => t.remove(), type === 'bad' ? 6000 : 2600);
}
function busy(msg) { const o = $('#ov'); if (msg) { $('#ovt').textContent = msg; o.style.display = 'flex'; } else o.style.display = 'none'; }

/* ============ 图标 ============ */
const IC = {
  home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10', db: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6',
  target: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 8a4 4 0 100 8 4 4 0 000-8zM12 11.5a.5.5 0 100 1', users: 'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2 20c0-3.3 3-6 7-6s7 2.7 7 6M17 4.5a3 3 0 010 6M19 14c2 .7 3 2.4 3 4.5',
  tag: 'M3 12V4h8l10 10-8 8L3 12zM7.5 8.5h.01', chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2', compass: 'M12 3a9 9 0 100 18 9 9 0 000-18zM15.5 8.5l-2 5-5 2 2-5 5-2z',
  bell: 'M6 16V11a6 6 0 1112 0v5l2 2H4l2-2zM10 21a2 2 0 004 0', calc: 'M5 3h14v18H5zM8 7h8M8 12h2M12 12h2M8 16h2M12 16h2M16 12v4', wrench: 'M14.5 6.5a4 4 0 005 5L21 13l-8 8-4-4 8-8 1.5-1.5zM4 20l4-4', gear: 'M12 9a3 3 0 100 6 3 3 0 000-6zM19 12l2-1.5-2-3.5-2.4.8-1.6-1-.4-2.5h-4l-.4 2.5-1.6 1-2.4-.8-2 3.5L5 12l-2 1.5 2 3.5 2.4-.8 1.6 1 .4 2.5h4l.4-2.5 1.6-1 2.4.8 2-3.5z'
};
const icon = (n, s = 18) => h('span', { html: `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${IC[n]}"/></svg>`, style: { display: 'inline-flex' } });

/* ============ 组件 ============ */
function toggle(on, cb, sm, label) {
  const el = h('button', { type: 'button', class: 'sw' + (on ? ' on' : '') + (sm ? ' sm' : ''),
    role: 'switch', 'aria-checked': String(!!on), 'aria-label': label });
  el.onclick = e => {
    e.stopPropagation();
    on = !on;
    el.classList.toggle('on', on);
    el.setAttribute('aria-checked', String(on));
    cb(on);
  };
  return el;
}
function chips(opts, sel, cb, o = {}) {
  const box = h('div', { class: 'chips' });
  const norm = opts.map(x => typeof x === 'string' ? { v: x } : x);
  const buttons = norm.map(x => h('button', { type: 'button', class: 'chip', title: x.t || '',
    onclick: () => {
      const on = sel.includes(x.v);
      if (o.single) { sel.length = 0; if (!on) sel.push(x.v); }
      else if (on) sel.splice(sel.indexOf(x.v), 1);
      else sel.push(x.v);
      box.redraw();
      cb?.(sel);
    } }, x.v, x.n != null ? h('small', {}, fmt(x.n)) : null));
  box.append(...buttons);
  if (!norm.length) box.append(h('span', { class: 'hint' }, o.empty || '（暂无可选项：先在【开始】页扫描数据）'));
  box.redraw = () => buttons.forEach((button, i) => {
    const on = sel.includes(norm[i].v);
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
  });
  box.redraw();
  return box;
}
function tags(vals, cb, ph, opts) {
  const box = h('div', { class: 'tagbox' });
  const inp = h('input', { type: 'text', placeholder: ph || '输入后回车', list: opts ? 'dl_' + opts.id : null });
  function appendTag(value) {
    const remove = h('button', { type: 'button', class: 'tag-remove', 'aria-label': '移除关键词：' + value }, '×');
    const tag = h('span', { class: 'tag' }, value, remove);
    remove.onclick = () => {
      const index = [...box.querySelectorAll('.tag')].indexOf(tag);
      if (index < 0) return;
      const next = tag.nextElementSibling?.querySelector('.tag-remove') || inp;
      vals.splice(index, 1);
      tag.remove();
      next.focus();
      cb(vals);
    };
    box.insertBefore(tag, inp);
  }
  function add() {
    for (const value of splitv(inp.value)) {
      if (vals.includes(value)) continue;
      vals.push(value);
      appendTag(value);
    }
    inp.value = '';
    cb(vals);
  }
  let composing = false;
  inp.oncompositionstart = () => { composing = true; };
  inp.oncompositionend = () => { composing = false; };
  inp.onkeydown = e => {
    if (composing || e.isComposing || e.keyCode === 229) return;
    if (['Enter', ',', '，'].includes(e.key)) { e.preventDefault(); add(); }
    else if (e.key === 'Backspace' && !inp.value && vals.length) {
      e.preventDefault();
      vals.pop();
      inp.previousElementSibling?.remove();
      cb(vals);
    }
  };
  inp.onblur = () => { if (!composing && inp.value.trim()) add(); };
  box.append(inp);
  vals.forEach(appendTag);
  if (opts) { const dl = h('datalist', { id: 'dl_' + opts.id }, opts.list.map(v => h('option', { value: v }))); box.append(dl); }
  return box;
}
function seg(opts, val, cb) {
  const el = h('div', { class: 'seg', role: 'group' });
  const choices = opts.map(o => typeof o === 'string' ? { v:o, t:o } : o);
  function mark() {
    choices.forEach(({v}, i) => {
      el.children[i].classList.toggle('on', v === val);
      el.children[i].setAttribute('aria-pressed', String(v === val));
    });
  }
  choices.forEach(({v,t}) => {
    const button = h('button', { type:'button' }, t);
    button.onclick = () => {
      val = v;
      mark();
      cb(v);
    };
    el.append(button);
  });
  mark();
  return el;
}
function sel(opts, val, cb, o = {}) {
  const s = h('select', { onchange: e => cb(e.target.value) });
  (o.blank != null ? [{ v: '', t: o.blank }] : []).concat(opts.map(x => typeof x === 'string' ? { v: x, t: x } : x)).forEach(x => s.append(h('option', { value: x.v, selected: x.v === val }, x.t)));
  if (val && ![...s.options].some(op => op.value === val)) s.append(h('option', { value: val, selected: true }, val + '（未找到）'));
  s.value = val ?? ''; return s;
}
function inp(val, cb, a = {}) {
  const el = h('input', Object.assign({ type: 'text', value: val ?? '' }, a));
  el.oninput = () => cb(el.value); return el;
}
function field(label, ctrl, hint) { return h('div', {}, h('label', { class: 'f' }, label), ctrl, hint ? h('div', { class: 'hint' }, hint) : null); }
function card(title, sub, right, ...kids) {
  return h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h3', {}, title), sub ? h('span', { class: 's' }, sub) : null, h('span', { class: 'sp' }), right || null), ...kids);
}
function banner(type, ...kids) { return h('div', { class: 'banner ' + type }, ...kids); }
function kpi(l, v, s, type) { return h('div', { class: 'kpi ' + (type || '') }, h('div', { class: 'l' }, l), h('div', { class: 'v' }, v), h('div', { class: 's' }, s || '')); }
function empty(msg) { return h('div', { class: 'empty' }, msg); }

/* ============ 全局状态 ============ */
const S = { cfg: null, meta: null, scan: null, last: null, base: '', linkedSource: '', inheritedFieldmap: null, page: 'daily', sel: { scheme: 0, chart: 0, improve: 0 }, saved: '', first: false, scanning: false, run: { running: false, n: 0, log: [], error: null, result: null } };
const PAGES = {};
const NAV = [
  ['grp', '分析工作台'], ['daily', 'chart', '邮件日报 · V10.2'], ['trends', 'chart', '日 / 周 / 月趋势'], ['groups', 'users', '员工与工序分组'], ['home', 'home', '完整报表导出'], ['grp', '数据'], ['data', 'db', '数据与字段'],
  ['grp', '分析规则'], ['schemes', 'target', '筛选方案'], ['people', 'users', '人员名单'], ['defects', 'tag', '不良类型'], ['charts', 'chart', '图表中心'],
  ['grp', '驾驶舱'], ['dash', 'compass', '驾驶舱设置'], ['alerts', 'bell', '预警规则'],
  ['grp', '补充'], ['chk', 'calc', '每日检查量'], ['improve', 'wrench', '改善项目'], ['tools', 'gear', '工具与备份']
];
const TITLES = { daily: ["多工序日报工作台", "责任人员 · 数量与占比 · 可选产量 · 本地导出"], trends: ['趋势工作台', '日、自然周、自然月 · 自由筛选与对比'], groups: ['员工与工序分组', '维护可复用的分组，筛选时自动合并去重'], home: ['开始 · 生成报表', '确认原表来源 → 扫描 → 一键生成'], data: ['数据与字段', '数据源、字段映射、全局筛选'], schemes: ['筛选方案', '一个方案 = 一张分析表：工序 / 人员组 / 不良组 / 产品 / 班别'],
  people: ['人员名单', '导入姓名并分组，供筛选方案“只看 / 排除”'], defects: ['不良类型', '归类不良代码、设置标准不良项目、决定是否统计'], charts: ['图表中心', '自由选择图表类型、数据方案、分类与系列'],
  dash: ['驾驶舱设置', '看板方案、分析窗口、专项不良、目标线、趋势参数'], alerts: ['预警规则', '条形图/表格标红标橙的规则与颜色'], chk: ['每日检查量', '填写后可计算真实不良率与趋势'],
  improve: ['改善项目', '登记项目，自动对比改善前后'], tools: ['工具与备份', '导入旧 Excel 控制台、备份与恢复'] };

/* ============ 错误 → 需要配置的页面 ============ */
const PAGE_LABELS = { home: '生成报表', data: '数据与字段', schemes: '筛选方案', people: '人员名单',
  defects: '不良类型', charts: '图表中心', dash: '驾驶舱设置', chk: '每日检查量', alerts: '预警规则',
  groups: '员工与工序分组', daily: '邮件日报', trends: '趋势工作台', improve: '改善项目', tools: '工具与备份' };
const ERROR_TARGETS = [
  [/【字段映射】|缺少必要用途|数量字段.*为空|非数字|修正原表/, 'data'],
  [/报表核心页面|图表中心|图表【/, 'charts'],
  [/全局筛选后没有数据|筛选方案|未启用.*方案/, 'schemes'],
  [/看板方案|月度风险方案|目标不良率|预警不良率/, 'dash'],
  [/人员名单|人员筛选模式|人员组/, 'people'],
  [/每日检查量/, 'chk'],
  [/不良类型|新增不良代码/, 'defects'],
  [/没有数据|原表|xlsx|文件夹|扫描/, 'home'],
];
function pageLabel(p) { return PAGE_LABELS[p] || '生成报表'; }
function pageForError(text) {
  const s = String(text || '');
  for (const [re, page] of ERROR_TARGETS) if (re.test(s)) return { page, label: pageLabel(page) };
  return { page: 'home', label: '生成报表' };
}
function goToFix(text) { const t = pageForError(text); go(t.page); return t; }

let saveT = null, saveChain = Promise.resolve(), saveRevision = 0;
function touch() {
  const revision = ++saveRevision;
  S.saved = '保存中…'; drawTop();
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    const config = clone(S.cfg);
    saveChain = saveChain.catch(() => {}).then(async () => {
      const j = await api('/api/save', { config });
      if (revision === saveRevision) { S.saved = j.ok ? '已自动保存 ' + j.time : '保存失败'; drawTop(); drawNav(); }
    });
  }, 500);
}
const P_ = () => S.cfg.P;
const schemes = () => S.cfg.schemes;
const schemeNames = () => schemes().filter(s => s.enabled !== false).map(s => s.name);

/* ============ 配置检查 ============ */
function roleCols() { const r = {}; for (const c in S.cfg.fieldmap) { const ro = S.cfg.fieldmap[c].role; if (ro && ro !== '不使用' && !r[ro]) r[ro] = c; } return r; }
function checks() {
  const out = [], sc = S.scan, P = P_();
  const add = (level, text, page, hint) => out.push({ level, text, page, hint });
  if (!sc || !sc.rows) add('bad', S.linkedSource
    ? '还没有数据：请确认主程序「BI数据与导入」的下载文件夹里已有原表(xlsx)，再点【扫描数据】'
    : '还没有数据：请把原表(xlsx)放进“每日原表”文件夹，再点【扫描数据】', 'home');
  const r = roleCols();
  const need = [['责任员工', '责任员工'], ['责任工序', '责任工序'], ['不良代码', '不良代码']].filter(([k]) => !r[k]).map(x => x[1]);
  // Field mapping is a config problem, not a data problem. Checking it only
  // when a scan had rows let a bad mapping reach the engine and fail at run
  // time, while the check list showed an unrelated "no data" item instead.
  if (need.length || !(r['业务日期'] || r['记录时间'])) add('bad', '字段映射缺少必要用途：' + (need.concat(r['业务日期'] || r['记录时间'] ? [] : ['业务日期/记录时间'])).join('、'), 'data');
  const names = schemeNames();
  if (!names.length) add('bad', '没有启用的筛选方案', 'schemes');
  if (names.length && !names.includes(P['看板方案'])) add('bad', `看板方案【${P['看板方案']}】不存在或未启用`, 'dash');
  if (names.length && !names.includes(P['月度风险方案'])) add('bad', `月度风险方案【${P['月度风险方案']}】不存在或未启用`, 'dash');
  S.cfg.charts.filter(c => c.enabled !== false && c.scheme && !names.includes(c.scheme)).forEach(c => add('warn', `图表【${c.title}】引用的方案【${c.scheme}】不存在，将改用全部数据`, 'charts'));
  if (P['人员筛选模式'] !== '不筛选' && !S.cfg.people.length) add('bad', `人员筛选模式=${P['人员筛选模式']}，但人员名单是空的`, 'people');
  const unk = new Set(); schemes().filter(s => s.enabled !== false).forEach(s => { [...(s.emp_in || []), ...(s.emp_out || [])].forEach(g => { if (!S.cfg.people.some(p => (p.groups || []).includes(g))) unk.add(g); }); });
  if (unk.size) add('warn', '筛选方案引用了名单里不存在的人员组：' + [...unk].join('、'), 'schemes');
  if (!Object.keys(S.cfg.chk).length) add('warn', '没有填写每日检查量：只能看 pcs 与占比，无法计算不良率', 'chk');
  const tg = parseFloat(P['目标不良率']), wn = parseFloat(P['预警不良率']);
  if (tg && wn && tg >= wn) add('warn', '目标不良率应低于预警不良率', 'dash');
  if (sc && sc.items) { const have = sc.items.map(x => x.v); const miss = splitv(P['专项不良项目']).filter(x => !have.includes(x)); if (miss.length) add('warn', '专项不良项目在数据里没有出现：' + miss.join('、'), 'dash'); }
  const nw = Object.values(S.cfg.defects).filter(d => d.new).length;
  if (nw) add('info', `发现 ${nw} 个新增不良代码，建议到【不良类型】确认归类`, 'defects');
  // The last failed run is the real blocker: surface it as a fixable item too.
  // Without this the check list could say "no data" while the engine had
  // already imported rows and failed on something entirely different.
  if (S.run && S.run.error) {
    const t = pageForError(S.run.error);
    out.unshift({ level: 'bad', text: '上次生成失败：' + S.run.error, page: t.page, fix: true });
  }
  if (!out.some(x => x.level === 'bad' || x.level === 'warn')) out.unshift({ level: 'ok', text: '配置检查通过', page: null });
  return out;
}

/* ============ 外框 ============ */
function drawNav() {
  const nav = $('#nav'); nav.innerHTML = '';
  const ck = checks(), bad = {}, warn = {};
  ck.forEach(c => { if (!c.page) return; if (c.level === 'bad') bad[c.page] = (bad[c.page] || 0) + 1; else if (c.level === 'warn') warn[c.page] = (warn[c.page] || 0) + 1; });
  NAV.forEach(n => {
    if (n[0] === 'grp') nav.append(h('div', { class: 'grp' }, n[1]));
    else nav.append(h('a', { class: S.page === n[0] ? 'on' : '', onclick: () => go(n[0]) }, h('i', {}, icon(n[1])), n[2], bad[n[0]] ? h('span', { class: 'bd bad' }, bad[n[0]]) : warn[n[0]] ? h('span', { class: 'bd warn' }, warn[n[0]]) : null));
  });
  $('#sfoot').textContent = S.base ? '数据目录：' + S.base.split(/[\\/]/).slice(-2).join('/') : '';
}
function drawTop() {
  const t = $('#top'), ti = TITLES[S.page] || ['', ''], ck = checks();
  const nb = ck.filter(x => x.level === 'bad').length, nw = ck.filter(x => x.level === 'warn').length;
  t.innerHTML = '';
  t.append(h('div', {}, h('h1', {}, ti[0]), h('div', { class: 'sub' }, ti[1])), h('span', { class: 'sp' }),
    h('span', { class: 'pill ' + (nb ? 'bad' : nw ? 'warn' : 'ok'), style: { cursor: 'pointer' }, onclick: () => go('home') }, h('span', { class: 'dot' }), nb ? `${nb} 项必须处理` : nw ? `${nw} 项提醒` : '配置完整'),
    h('span', { class: 'pill' }, S.saved || '自动保存已开启'),
    ...(S.page !== 'home' ? [h('button', { class: 'btn pri', onclick: () => { go('home'); startRun(); } }, '▶ 生成报表')] : []));
}
function go(p) { S.page = p; render(); $('#content').scrollTop = 0; }
function pageFocusAfterRedraw(page) {
  const active = document.activeElement;
  if (page.dataset.renderedPage !== S.page || !page.contains(active) || active === page) return null;
  const path = [];
  for (let node = active; node !== page; node = node.parentElement) {
    path.unshift(Array.prototype.indexOf.call(node.parentElement.children, node));
  }
  function identity(node) {
    return JSON.stringify([node.tagName, node.type, node.id, node.getAttribute('role'),
      node.getAttribute('name'), node.getAttribute('aria-label'), node.getAttribute('placeholder'),
      node.tagName === 'BUTTON' ? node.textContent.trim() : '']);
  }
  const key = identity(active);
  const selection = typeof active.selectionStart === 'number'
    ? [active.selectionStart, active.selectionEnd, active.selectionDirection] : null;
  return () => {
    if (document.activeElement !== document.body) return;
    let node = path.reduce((parent, index) => parent?.children[index], page);
    if (!node || identity(node) !== key) {
      // Only a distinctly named control can be found again after changing rows.
      if (!active.id && !active.getAttribute('aria-label') && active.tagName !== 'BUTTON') return;
      const matching = [...page.getElementsByTagName(active.tagName)].filter(item => identity(item) === key);
      if (matching.length !== 1) return;
      node = matching[0];
    }
    if (node.matches(':disabled') || node.closest('[hidden], [inert]')) return;
    node.focus({ preventScroll:true });
    if (selection && typeof node.selectionStart === 'number') node.setSelectionRange(...selection);
  };
}
function render() {
  const el = $('#page');
  // Capture the current focus at each paint, including the paint after an async response.
  const restoreFocus = pageFocusAfterRedraw(el);
  drawNav(); drawTop();
  el.replaceChildren();
  el.dataset.renderedPage = S.page;
  try { PAGES[S.page](el); restoreFocus?.(); }
  catch (e) { console.error(e); el.append(banner('bad', '页面出错：' + e.message)); }
}

/* ============ 扫描 / 生成 ============ */
async function scan(force, silent) {
  if (S.scanning) return; S.scanning = true;
  if (!silent) busy('正在读取并分析原表…（首次约 5~20 秒）');
  const j = await api('/api/scan', { config: S.cfg, force: !!force });
  S.scanning = false; busy();
  if (j && j.ok !== false) {
    S.scan = j;
    if (typeof TR !== 'undefined') { TR.dirty = true; TR.sequence++; TR.pending = false; }
    if (j.raw_patch) { mergeDiscovered(j.raw_patch); touch(); }
    if (!silent) toast(j.rows ? `扫描完成：${fmt(j.rows)} 行，${j.days.length} 个生产日`
      : S.linkedSource ? '没有找到数据：请确认主程序「BI数据与导入」的下载文件夹里有原表(xlsx)'
      : '没有找到数据，请把原表放进“每日原表”文件夹', j.rows ? 'ok' : 'bad');
  }
  render();
  if (S.page === 'trends' && typeof loadTrend === 'function' && S.scan?.rows) loadTrend();
}
async function startRun() {
  if (S.run.running) return;
  // A recorded failure is informational and already has its own jump link;
  // it must not block a retry once the user fixed the underlying config.
  const bad = checks().filter(c => c.level === 'bad' && c.page !== 'home' && !c.fix);
  if (bad.length) { toast('请先处理：' + bad[0].text, 'bad'); go(bad[0].page); return; }
  S.run = { running: true, n: 0, log: [], error: null, result: null, t0: Date.now() };
  const j = await api('/api/run', { config: S.cfg });
  if (!j.ok) { S.run.running = false; return; }
  if (S.page === 'home') render();
  pollRun();
}
function runLogClass(line) {
  return /[✘✗✕×]|失败|错误/.test(line) ? 'e' : /警告/.test(line) ? 'w' : /完成/.test(line) ? 'k' : '';
}
function drawRunLog(box) {
  if (!box) return;
  box.innerHTML = '';
  S.run.log.forEach(line => {
    const cls = runLogClass(line), row = h('div', { class: cls }, line);
    if (cls === 'e') {
      const t = pageForError(line);
      row.append(h('a', { class: 'log-fix', onclick: () => go(t.page) }, `去【${t.label}】处理 ›`));
    }
    box.append(row);
  });
  box.scrollTop = box.scrollHeight;
}
async function pollRun() {
  const j = await api('/api/status?since=' + S.run.n);
  if (j && j.log) { S.run.log.push(...j.log); S.run.n = j.n; }
  drawRunLog($('#runlog'));
  if (j && j.done) {
    S.run.running = false; S.run.error = j.error; S.run.result = j.result;
    if (j.result) { S.last = Object.assign({ time: new Date().toLocaleString('zh-CN') }, j.result); delete S.last.raw; if (j.result.raw) { mergeDiscovered(j.result.raw); } scan(true, true); }
    toast(j.error ? '生成失败：' + j.error : '报表已生成', j.error ? 'bad' : 'ok');
    render(); return;
  }
  setTimeout(pollRun, 700);
}

/* ============ 启动 ============ */
async function boot() {
  const st = await api('/api/state');
  if (!st.config) { document.body.innerHTML = '<p style="padding:40px">无法连接到程序，请重新双击启动。</p>'; return; }
  S.cfg = st.config; S.meta = st.meta; S.last = st.last; S.base = st.base; S.first = st.first_run;
  S.linkedSource = st.linkedSource || '';
  S.inheritedFieldmap = st.inheritedFieldmap || null;
  fetch('/api/ping').catch(() => { }); setInterval(() => fetch('/api/ping').catch(() => { }), 4000);
  window.addEventListener('pagehide', () => navigator.sendBeacon && navigator.sendBeacon('/api/bye', '{}'));
  render();
  await scan(false, false);
  if (S.first) { S.first = false; touch(); }
}

function mergeDiscovered(patch) { for (const key of ['fieldmap', 'defects']) for (const [name, value] of Object.entries(patch[key] || {})) if (!(name in S.cfg[key])) S.cfg[key][name] = value; }
