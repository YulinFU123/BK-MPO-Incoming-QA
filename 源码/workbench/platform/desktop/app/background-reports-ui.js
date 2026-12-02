'use strict';

function refreshVisibleBackgroundReports() {
  const section = document.getElementById('labBackgroundReports');
  if (!document.hidden && section?.open) section.dispatchEvent(new Event('background-resume'));
}
document.addEventListener('visibilitychange', refreshVisibleBackgroundReports);
window.addEventListener('focus', refreshVisibleBackgroundReports);

window.renderBackgroundReports = (body, { api, el, btn, disclosure, flush, sources, activeSource }) => {
  const section = disclosure('后台日报');
  section.id = 'labBackgroundReports';
  body.append(section);
  const summary = section.querySelector('summary');
  const badge = el('small', '', 'lab-muted');
  summary.append(' ', badge);
  const panel = el('div', undefined, 'lab-background-settings');
  section.append(panel);
  const choices = sources.filter((s) => s.kind === 'defects' && s.confirmed);
  let busy = false, timer, request = 0, selectedId = '';
  let state = null;
  const message = el('p', '', 'lab-muted');
  message.setAttribute('role', 'status');
  const warnings = el('details');
  warnings.append(el('summary', '查看待重试文件'));
  const warningList = el('ul');
  warnings.append(warningList);
  let checkButton, shownWarnings = '';

  function drawStatus() {
    badge.textContent = state?.enabled ? (state.running ? '正在处理' : '已启用') : (state ? '未启用' : '');
    if (checkButton) checkButton.disabled = busy || state.running;
    const items = state?.warnings || [];
    warnings.hidden = !items.length;
    const signature = JSON.stringify(items);
    if (signature !== shownWarnings) {
      warningList.replaceChildren(...items.map(item => el('li', item)));
      shownWarnings = signature;
    }
  }

  function draw() {
    if (!section.isConnected) return;
    panel.replaceChildren();
    checkButton = null;
    drawStatus();
    const text = state?.enabled
      ? '关窗口后到系统托盘继续运行。要把窗口打开或彻底退出，请点托盘里的工作台图标。'
      : '开启后每分钟检查新文件，按「每日导表配置」里的常用工序规则和每日筛选更新 Excel。关窗口后，此工作区会保持打开。';
    panel.append(el('p', text));
    if (!state) { panel.append(message); return; }
    if (state.enabled) {
      const sourceName = sources.find((s) => s.id === state.sourceId)?.name || '来源已移除';
      panel.append(el('p', '不良来源　' + sourceName), el('p', '输出目录　' + (state.reportDirectory || state.outputFolder)));
      const tools = el('div', undefined, 'lab-toolbar');
      const check = btn('立即检查', () => perform('check'));
      checkButton = check;
      check.disabled = busy || state.running;
      const disable = btn('停用后台日报', () => perform('disable'));
      disable.disabled = busy;
      const open = btn('打开日报文件夹', () => perform('openFolder'));
      open.disabled = busy;
      tools.append(open, check, disable);
      panel.append(tools);
    } else if (choices.length) {
      const label = el('label', '不良来源', 'lab-field');
      const select = el('select');
      select.setAttribute('aria-label', '后台日报的不良来源');
      if (choices.length > 1) select.add(new Option('请选择不良来源', ''));
      choices.forEach((s) => select.add(new Option(s.name, s.id)));
      const preferred = [selectedId, state.sourceId, activeSource].find((id) => choices.some((s) => s.id === id));
      select.value = preferred || (choices.length === 1 ? choices[0].id : '');
      selectedId = select.value;
      label.append(select);
      const start = btn('选择输出目录并启用', () => perform('enable'), true);
      start.disabled = busy || !selectedId;
      select.onchange = () => { selectedId = select.value; start.disabled = !selectedId; };
      const tools = el('div', undefined, 'lab-toolbar');
      tools.append(label, start);
      panel.append(tools, el('p', '首次生成最近一个已结束且有匹配不良的业务日报。之后收到新文件、补录或产量变更，会更新受影响的日报。', 'lab-muted'));
    } else {
      panel.append(el('p', '先在下方添加 BI 文件夹，核对表头并保存来源，即可启用后台日报。'));
    }
    panel.append(message, warnings);
  }

  function scheduleStatus() {
    clearTimeout(timer);
    if (!section.isConnected || !section.open || !state?.enabled) return;
    timer = setTimeout(() => {
      if (!section.isConnected || !section.open) return;
      if (document.hidden) scheduleStatus();
      else perform('status');
    }, 5000);
  }

  async function perform(action) {
    if (busy) return;
    clearTimeout(timer);
    const ticket = ++request;
    let redraw = action !== 'status' || !state;
    busy = action !== 'status';
    if (busy) {
      message.textContent = action === 'enable' ? '请选择日报输出目录…' : '正在处理…';
      draw();
    }
    try {
      if (action === 'enable' || action === 'check') await flush();
      const next = await api('backgroundReports', { action, ...(action === 'enable' ? { sourceId: selectedId } : {}) });
      if (ticket !== request || !section.isConnected) return;
      redraw ||= !state || state.enabled !== next.enabled || state.sourceId !== next.sourceId ||
        state.outputFolder !== next.outputFolder || state.reportDirectory !== next.reportDirectory;
      state = next;
      if (action === 'enable' || action === 'disable') window.dispatchEvent(new Event('background-reports-changed'));
      const time = state.lastRun ? new Date(state.lastRun) : null;
      const lastRun = time && Number.isFinite(time.getTime()) ? time.toLocaleString('zh-CN', { hour12: false }) : '';
      message.textContent = [lastRun && '最近检查 ' + lastRun, state.lastMessage].filter(Boolean).join('　');
    } catch (error) {
      if (ticket === request) message.textContent = error.message || '未能读取后台任务状态。';
    } finally {
      if (ticket === request && section.isConnected) {
        busy = false;
        if (redraw) draw();
        else drawStatus();
        scheduleStatus();
      }
    }
  }
  section.addEventListener('toggle', () => {
    clearTimeout(timer);
    if (section.open) perform('status');
  });
  section.addEventListener('background-resume', () => perform('status'));
  draw();
  perform('status');
};
