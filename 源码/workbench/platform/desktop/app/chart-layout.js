'use strict';
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ChartLayout = api;
})(typeof window === 'object' ? window : null, () => {
  const instances = new WeakMap();
  const focusRequests = new WeakMap();
  const limit = (value, min, max) => Math.min(max, Math.max(min, value));
  const contentHeight = (value) => limit(Math.round(value), 200, 900);

  function moveItem(items, from, to) {
    if (from === to || from < 0 || from >= items.length || to < 0 || to >= items.length) return items;
    const result = items.slice();
    result.splice(to, 0, ...result.splice(from, 1));
    return result;
  }

  function sizeAfterDrag(item, measuredHeight, gridWidth, columns, dx, dy) {
    const threshold = limit(gridWidth * 0.22, 56, 144);
    let width = item.width;
    if (columns > 1 && Math.abs(dx) >= threshold) width = dx > 0 ? 2 : 1;
    const height = Math.abs(dy) < 6
      ? item.height
      : contentHeight((item.height || measuredHeight) + Math.round(dy / 10) * 10);
    return { ...item, width, height };
  }

  function handleButton(doc, mode, label) {
    const move = mode === 'move';
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'layout-grip layout-' + mode;
    button.dataset.layoutHandle = mode;
    const action = move ? '移动' : '调整大小';
    button.setAttribute('aria-label', action + ' · ' + label);
    button.title = action + '「' + label + '」' + (move
      ? '，拖动或按方向键换位置' : '，拖动底角调整。左右键调宽度，上下键调高度');
    const ns = 'http://www.w3.org/2000/svg';
    const svg = doc.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    const path = doc.createElementNS(ns, 'path');
    path.setAttribute('d', move ? 'M5 3h.1M10 3h.1M5 8h.1M10 8h.1M5 13h.1M10 13h.1' : 'M3 12l9-9M8 12l4-4');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', move ? '2.7' : '1.8');
    path.setAttribute('stroke-linecap', 'round');
    svg.append(path);
    button.append(svg);
    return button;
  }

  function attach({ grid, items = [], editing = false, onChange, getColumns, scope }) {
    instances.get(grid)?.destroy();
    if (!editing || !items.length) return { destroy() {} };
    const doc = grid.ownerDocument, view = doc.defaultView;
    const controls = [];
    const key = scope || grid.id || [...grid.classList].filter((name) => name !== 'layout-editing').join(' ');
    const saved = () => items.map(({ id, width, height }) => ({ id, width, height }));
    const cols = getColumns || (() => view.getComputedStyle(grid).gridTemplateColumns.split(/\s+/).length);
    const group = new view.AbortController();
    const options = { signal: group.signal };
    let gesture = null, active = true;

    grid.classList.add('layout-editing');
    const status = doc.createElement('span');
    status.className = 'layout-announcement';
    status.setAttribute('role', 'status');
    grid.insertAdjacentElement('afterend', status);

    function placement() {
      const area = grid.getBoundingClientRect();
      for (const { item, resize } of controls) {
        const rect = item.node.getBoundingClientRect();
        resize.dataset.edge = cols() > 1 && rect.left - area.left > area.width * 0.25 ? 'left' : 'right';
      }
    }

    function endGesture() {
      if (!gesture) return;
      const current = gesture;
      gesture = null;
      current.events.abort();
      view.cancelAnimationFrame(current.scrollFrame);
      current.overlay?.remove();
      delete current.item.node.dataset.layoutActive;
      if (current.handle.hasPointerCapture?.(current.pointer)) current.handle.releasePointerCapture(current.pointer);
    }

    function destroy() {
      if (!active) return;
      active = false;
      endGesture();
      observer?.disconnect();
      group.abort();
      for (const { item, move, resize } of controls) {
        move.remove();
        resize.remove();
        delete item.node.dataset.layoutCard;
      }
      grid.classList.remove('layout-editing');
      status.remove();
      instances.delete(grid);
    }

    function commit(result, handle, message, keyboard) {
      const focus = keyboard && { key, id: handle.closest('[data-layout-card]').dataset.layoutCard,
        mode: handle.dataset.layoutHandle, until: Date.now() + 1500, message };
      if (focus) focusRequests.set(doc, focus);
      status.textContent = message;
      onChange(result);
    }

    function heightOf(item) {
      const content = item.content || item.node.querySelector('.hs-panel-body,.lab-panel-content');
      return contentHeight(content?.getBoundingClientRect().height || 300);
    }

    function keyboard(event, index, mode) {
      const direction = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
      if (!direction || event.metaKey || event.ctrlKey || event.altKey || gesture) return;
      event.preventDefault();
      event.stopPropagation();
      const next = saved(), item = next[index];
      if (mode === 'move') {
        const target = limit(index + direction, 0, next.length - 1);
        if (target !== index) commit(moveItem(next, index, target), event.currentTarget,
          '已移到第 ' + (target + 1) + ' 个位置', true);
      } else {
        const previous = { ...item };
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') item.width = direction < 0 ? 1 : 2;
        else item.height = contentHeight((item.height || heightOf(items[index])) + direction * 20);
        if (item.width !== previous.width || item.height !== previous.height)
          commit(next, event.currentTarget, sizeText(item), true);
      }
    }

    function sizeText(item) {
      return (item.width === 2 ? '整行' : '半行') + ' · ' + (item.height ? item.height + ' 像素' : '自动高度');
    }

    function dropIndex(x, y) {
      const area = grid.getBoundingClientRect();
      if (x < area.left - 10 || x > area.right + 10 || y < area.top - 10 || y > area.bottom + 10) return -1;
      let nearest = -1, best = Infinity;
      for (const [index, item] of items.entries()) {
        const box = item.node.getBoundingClientRect();
        if (!box.width || !box.height) continue;
        const dx = Math.max(box.left - x, 0, x - box.right), dy = Math.max(box.top - y, 0, y - box.bottom);
        const distance = dx * dx + dy * dy;
        if (distance < best) { best = distance; nearest = index; }
      }
      return nearest;
    }

    function drawFeedback(current) {
      const { item, mode, index, x, y, startX, startY, edge } = current;
      if (!current.overlay) {
        current.overlay = doc.createElement('div');
        current.overlay.className = 'layout-preview';
        current.overlay.setAttribute('aria-hidden', 'true');
        current.badge = doc.createElement('span');
        current.overlay.append(current.badge);
        doc.body.append(current.overlay);
        item.node.dataset.layoutActive = mode;
      }
      const area = grid.getBoundingClientRect();
      const box = item.node.getBoundingClientRect();
      let { left, top, width, height } = box;
      if (mode === 'move') {
        current.target = dropIndex(x, y);
        const target = items[current.target];
        if (!target || current.target === index) { current.overlay.hidden = true; return; }
        ({ left, top, width, height } = target.node.getBoundingClientRect());
        const relation = current.target < index ? '之前' : '之后';
        current.badge.textContent = '移到「' + target.title + '」' + relation;
        current.overlay.dataset.mode = 'move';
      } else {
        const columns = cols(), dx = (x - startX) * (edge === 'left' ? -1 : 1);
        current.size = sizeAfterDrag(saved()[index], current.measuredHeight, area.width, columns, dx, y - startY);
        if (current.size.width !== item.width) {
          const gap = parseFloat(view.getComputedStyle(grid).columnGap) || 0;
          width = current.size.width === 2 ? area.width : (area.width - gap) / 2;
          left = area.left;
        }
        height += (current.size.height || current.measuredHeight) - (item.height || current.measuredHeight);
        current.badge.textContent = sizeText(current.size);
        current.overlay.dataset.mode = 'resize';
      }
      current.overlay.hidden = false;
      Object.assign(current.overlay.style, { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' });
    }

    function scrollArea() {
      for (let ancestor = grid.parentElement; ancestor; ancestor = ancestor.parentElement) {
        if (/(auto|scroll)/.test(view.getComputedStyle(ancestor).overflowY) && ancestor.scrollHeight > ancestor.clientHeight)
          return ancestor;
      }
      return doc.scrollingElement;
    }

    function scrollTick(current) {
      current.scrollFrame = 0;
      if (gesture !== current || !grid.isConnected) { endGesture(); return; }
      const scroller = current.scroller;
      if (!scroller) return;
      const bounds = scroller === doc.scrollingElement ? { top: 0, bottom: view.innerHeight } : scroller.getBoundingClientRect();
      const top = Math.max(bounds.top, 0), bottom = Math.min(bounds.bottom, view.innerHeight);
      if (current.y < top - 8 || current.y > bottom + 8) return;
      const step = current.y < top + 44 ? -12 : (current.y > bottom - 44 ? 12 : 0);
      if (!step) return;
      const before = scroller.scrollTop;
      scroller.scrollTop += step;
      if (scroller.scrollTop === before) return;
      drawFeedback(current);
      current.scrollFrame = view.requestAnimationFrame(() => scrollTick(current));
    }

    function start(event, index, mode) {
      if (event.button !== 0 || event.isPrimary === false || gesture) return;
      event.preventDefault();
      const handle = event.currentTarget, item = items[index];
      handle.focus({ preventScroll: true });
      const events = new view.AbortController();
      const listeners = { signal: events.signal };
      const current = { pointer: event.pointerId, handle, item, index, mode, events, edge: handle.dataset.edge,
        startX: event.clientX, startY: event.clientY, measuredHeight: heightOf(item), target: index, scroller: scrollArea() };
      gesture = current;
      handle.setPointerCapture?.(current.pointer);
      function update(e) {
        if (e.pointerId !== current.pointer) return;
        current.x = e.clientX; current.y = e.clientY;
        if (!current.overlay && Math.hypot(current.x - current.startX, current.y - current.startY) < 5) return;
        drawFeedback(current);
        if (mode === 'move' && !current.scrollFrame) scrollTick(current);
      }
      handle.addEventListener('pointermove', update, listeners);
      handle.addEventListener('pointerup', (e) => {
        if (e.pointerId !== current.pointer) return;
        update(e);
        const { target, size } = current;
        endGesture();
        if (!grid.isConnected) return;
        const next = saved();
        if (mode === 'move' && target >= 0 && target !== index) commit(moveItem(next, index, target), handle,
          '已移到第 ' + (target + 1) + ' 个位置', false);
        if (size && (size.width !== item.width || size.height !== item.height)) {
          next[index] = size;
          commit(next, handle, sizeText(size), false);
        }
      }, listeners);
      const cancel = (e) => { if (e.pointerId === current.pointer) endGesture(); };
      handle.addEventListener('pointercancel', cancel, listeners);
      handle.addEventListener('lostpointercapture', cancel, listeners);
      view.addEventListener('blur', endGesture, listeners);
      doc.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endGesture(); }
      }, { capture: true, signal: events.signal });
    }

    for (const [index, item] of items.entries()) {
      const { node, title } = item;
      node.dataset.layoutCard = item.id;
      const move = handleButton(doc, 'move', title), resize = handleButton(doc, 'resize', title);
      const header = item.header || node.querySelector('.hs-panel-heading,.lab-custom-panel-head') || node;
      header.prepend(move);
      node.append(resize);
      controls.push({ item, move, resize });
      for (const [mode, handle] of [['move', move], ['resize', resize]]) {
        handle.addEventListener('pointerdown', (event) => start(event, index, mode), options);
        handle.addEventListener('keydown', (event) => keyboard(event, index, mode), options);
      }
    }
    const observer = view.ResizeObserver ? new view.ResizeObserver(() => {
      if (grid.isConnected) placement();
      else destroy();
    }) : null;
    observer?.observe(grid);
    placement();
    const request = focusRequests.get(doc);
    if (request?.key === key) {
      focusRequests.delete(doc);
      if (request.until >= Date.now()) {
        controls.find(({ item }) => item.id === request.id)?.[request.mode]?.focus({ preventScroll: true });
        status.textContent = request.message;
      }
    }
    const api = { destroy };
    instances.set(grid, api);
    return api;
  }

  return { attach, moveItem, sizeAfterDrag };
});

