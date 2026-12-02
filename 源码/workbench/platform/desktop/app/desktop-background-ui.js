'use strict';

window.createDesktopBackgroundUI = ({ api, beforeOpen, afterClose, configure }) => {
  const dialog = document.getElementById('desktopBackgroundDialog');
  const control = (name) => dialog.querySelector('[data-bg="' + name + '"]');
  const command = (action) => api('backgroundReports', { action });
  let status = null, opening = false, activeCommand = false, request = 0;
  let poll, trigger, statusError = false;

  function buttonTitle() {
    if (!status) return '后台运行与自动日报';
    const report = status.enabled ? '自动日报已启用' : '自动日报未启用';
    return (status.trayReady ? '托盘图标已就绪' : '托盘图标暂时不可用') + ' · ' + report;
  }
  function paintButton(button) {
    button.dataset.ready = String(Boolean(status?.trayReady));
    button.title = buttonTitle();
    button.setAttribute('aria-label', '后台，' + button.title);
  }
  function button(className) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = className + ' desktop-background-trigger';
    item.textContent = '后台';
    item.setAttribute('aria-haspopup', 'dialog');
    item.setAttribute('aria-controls', dialog.id);
    paintButton(item);
    item.onclick = () => open(item);
    return item;
  }
  function errorMessage(text = '') {
    control('error').textContent = text;
    control('error').hidden = !text;
  }
  function paint() {
    document.querySelectorAll('.desktop-background-trigger').forEach(paintButton);
    const tray = control('tray'), report = control('report');
    tray.textContent = status ? (status.trayReady ? '已就绪' : '暂时不可用') : '状态待确认';
    tray.dataset.on = String(Boolean(status?.trayReady));
    report.textContent = status ? (status.enabled ? (status.running ? '正在处理' : '已启用') : '未启用') : '状态待确认';
    report.dataset.on = String(Boolean(status?.enabled));
    const settings = control('settings');
    settings.hidden = !status?.available;
    const otherDialog = document.querySelector('dialog[open]:not(#desktopBackgroundDialog)');
    settings.textContent = status?.enabled ? '管理自动日报' : '配置自动日报';
    control('description').textContent = status?.enabled
      ? '收起窗口后，程序会继续检查新文件并更新日报。'
      : (status?.available ? '选好不良来源和日报保存位置，程序就能自动更新日报。' : '先打开一个 BI 导入不良工作区，再到这里配置自动日报。');
    control('message').textContent = status?.lastMessage || '';
    control('message').hidden = !status?.lastMessage;
    control('park').disabled = activeCommand || !status?.trayReady;
    for (const name of ['exit', 'windows', 'settings']) control(name).disabled = activeCommand;
    if (otherDialog && status?.available) {
      settings.disabled = true;
      control('description').textContent = '先完成已打开的窗口，再配置自动日报。';
    }
  }
  async function refresh() {
    const ticket = ++request;
    try {
      const current = await command('desktopStatus');
      if (ticket !== request) return;
      status = current;
      if (statusError) errorMessage();
      statusError = false;
      paint();
    } catch (error) {
      if (ticket !== request) return;
      status = null;
      paint();
      if (dialog.open) {
        statusError = true;
        errorMessage(error.message || '未能读取后台状态。');
      }
    }
  }
  async function open(from) {
    if (dialog.open || opening) return;
    opening = true;
    trigger = from || document.activeElement;
    try {
      let nativeError;
      try { await beforeOpen(); } catch (error) { nativeError = error; }
      dialog.showModal();
      errorMessage(nativeError?.message);
      paint();
      clearInterval(poll);
      poll = setInterval(() => { if (!document.hidden && !activeCommand) void refresh(); }, 5000);
      await refresh();
    } finally {
      opening = false;
    }
  }
  async function act(action) {
    if (activeCommand) return;
    activeCommand = true;
    errorMessage();
    paint();
    try {
      await command(action);
      if (action !== 'taskbarSettings' && dialog.open) dialog.close();
    } catch (error) {
      errorMessage(error.message || '操作未完成，请重试。');
    } finally {
      activeCommand = false;
      paint();
    }
  }
  control('close').onclick = () => dialog.close();
  control('park').onclick = () => act('park');
  control('exit').onclick = () => act('exit');
  control('windows').onclick = () => act('taskbarSettings');
  control('settings').onclick = () => {
    trigger = null;
    dialog.close();
    configure();
  };
  dialog.addEventListener('close', () => {
    clearInterval(poll);
    if (trigger?.isConnected && trigger.getClientRects().length) trigger.focus({ preventScroll: true });
    afterClose();
  });
  const refreshIfNative = () => {
    if (window.workbench?.onOpenBackground) void refresh();
  };
  window.addEventListener('focus', refreshIfNative);
  window.addEventListener('background-reports-changed', refreshIfNative);
  refreshIfNative();
  return { button, open, isOpen: () => opening || dialog.open, refresh: refreshIfNative };
};
