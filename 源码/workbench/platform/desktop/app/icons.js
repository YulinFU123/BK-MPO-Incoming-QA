'use strict';
// Only the controls that also appear without text need a symbol.
const sidebarIcons = Object.freeze({
  sidebar: 'M2 3h12v10H2ZM6 3v10',
  'sidebar-close': 'm4 4 8 8m0-8-8 8',
  'sidebar-search': 'M7 2.7a4.3 4.3 0 1 0 0 8.6 4.3 4.3 0 0 0 0-8.6Zm3.2 7.4 3.2 3.2',
});
window.WorkbenchIcons = Object.freeze({
  create(name, size = 17) {
    if (Object.hasOwn(sidebarIcons, name)) {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      for (const [key, value] of Object.entries({
        viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor',
        'stroke-width': 1.45, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
        focusable: 'false',
      })) svg.setAttribute(key, value);
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', sidebarIcons[name]);
      svg.append(path);
      return svg;
    }
    const placeholder = document.createElement('span');
    placeholder.className = 'decorative-icon';
    placeholder.hidden = true;
    placeholder.setAttribute('aria-hidden', 'true');
    return placeholder;
  },
});
