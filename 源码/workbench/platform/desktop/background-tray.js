'use strict';
const { createHash } = require('node:crypto');
const path = require('node:path');

// Explorer remembers an unsigned executable's icon by GUID and executable path.
function trayGuid(exe, qaRoot) {
  const identity = 'bk-mpo/tray/' + path.win32.normalize(exe).toLowerCase() +
    (qaRoot ? '|qa:' + path.win32.resolve(qaRoot).toLowerCase() : '');
  const id = createHash('sha1')
    .update(Buffer.from('6ba7b8119dad11d180b400c04fd430c8', 'hex'))
    .update(identity).digest().subarray(0, 16);
  id[6] = (id[6] & 15) | 80;
  id[8] = (id[8] & 63) | 128;
  const hex = id.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function createBackgroundTray({ window, createIcon, buildMenu, check, quit, openSettings }) {
  let icon = null, parked = false, enabled = false, message = '';
  function restore() {
    if (window.isDestroyed()) return;
    parked = false;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }
  const tooltip = () => ('异常分析平台 · ' + (enabled ? '自动日报已启用' : '后台待命') +
    (message ? '\n' + message : '')).slice(0, 120);
  const menu = () => buildMenu([
    { label: '打开工作台', click: restore },
    { label: '后台设置', click: () => { restore(); openSettings(); } },
    { label: '立即检查日报', enabled, click: check },
    { type: 'separator' },
    { label: '完全退出', click: quit },
  ]);
  function ensure() {
    if (icon) return;
    const next = createIcon();
    try {
      next.setToolTip(tooltip());
      next.setContextMenu(menu());
      next.on('click', restore);
      icon = next;
    } catch (error) {
      next.destroy();
      throw error;
    }
  }
  return {
    ensure,
    restore,
    isReady: () => Boolean(icon),
    reportsEnabled: () => enabled,
    setEnabled(value) {
      if (enabled === Boolean(value)) return;
      enabled = Boolean(value);
      message = '';
      icon?.setContextMenu(menu());
      icon?.setToolTip(tooltip());
    },
    park() {
      ensure();
      window.hide();
      parked = true;
    },
    isParked: () => parked && !window.isDestroyed() && !window.isVisible(),
    update(value) {
      message = value || '';
      icon?.setToolTip(tooltip());
    },
    dispose() {
      parked = false;
      icon?.destroy();
      icon = null;
    },
  };
}
module.exports = { createBackgroundTray, trayGuid };
