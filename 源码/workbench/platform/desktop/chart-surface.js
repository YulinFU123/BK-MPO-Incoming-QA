'use strict';
((factory) => {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.ChartSurface = api;
})(() => {
  const finite = (value) => typeof value === 'number' && Number.isFinite(value);
  function scale(values, integer = false) {
    const valid = values.filter(finite),
      low = Math.min(0, ...valid),
      high = Math.max(0, ...valid);
    const span = high - low || 1;
    const rough = span / 4,
      power = 10 ** Math.floor(Math.log10(rough));
    const nice = [1, 2, 2.5, 5, 10].find((n) => n * power >= rough) * power;
    const step = integer ? Math.max(1, Math.ceil(nice)) : nice;
    const min = Math.floor(low / step) * step,
      max = Math.ceil((high || step) / step) * step;
    const ticks = [];
    for (let i = 0; i <= Math.round((max - min) / step); i++)
      ticks.push(Number((min + i * step).toPrecision(12)));
    return Object.freeze({ min, max, step, ticks: Object.freeze(ticks) });
  }
  function format(value, percent = false) {
    if (!finite(value)) return '缺少数据';
    if (percent)
      return (
        (value * 100).toLocaleString('zh-CN', {
          maximumFractionDigits: value && Math.abs(value) < 0.001 ? 3 : 2,
        }) + '%'
      );
    return value.toLocaleString('zh-CN', { maximumFractionDigits: 4 });
  }
  function layout(labels, series, { percent = false, minimumWidth = 480, compact = false, height } = {}) {
    if (
      !Array.isArray(labels) ||
      !Array.isArray(series) ||
      !series.length ||
      series.some((line) => !Array.isArray(line.values) || line.values.length !== labels.length)
    )
      throw Error('图表周期与数据长度不一致。');
    const values = series.flatMap((line) => line.values);
    const domain = scale(values, !percent && values.filter(finite).every(Number.isInteger));
    const chars = values.reduce((max, value) =>
      finite(value) ? Math.max(max, format(value, percent).length) : max, 1);
    const labelChars = Math.max(
      0,
      ...labels.map((label) =>
        [...String(label)].reduce((sum, char) => sum + (char.charCodeAt(0) > 255 ? 2 : 1), 0),
      ),
    );
    const gap = compact
        ? Math.max(42, chars * 6 + 14, labelChars * 5.5 + 12)
        : Math.max(56, Math.max(chars, 6) * 7.2 + 22, labelChars * 7 + 16),
      left = compact
        ? Math.max(40, format(domain.max, percent).length * 6 + 14)
        : Math.max(68, format(domain.max, percent).length * 7 + 20),
      right = compact ? 12 : 32;
    const width = Math.max(minimumWidth, left + right + Math.max(1, labels.length) * gap);
    return {
      domain,
      width,
      left,
      right,
      top: compact ? 28 : 38,
      bottom: compact ? 48 : 82,
      height: Number.isFinite(height) ? Math.max(160, height) : compact ? 200 : 320,
      gap,
    };
  }
  const svgNS = 'http://www.w3.org/2000/svg';
  function element(tag, attrs = {}, text) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function svg(tag, attrs = {}, text) {
    const node = document.createElementNS(svgNS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    if (text !== undefined) node.textContent = text;
    return node;
  }
  const renderedData = new WeakMap();
  function animateUpdate(node, key, data) {
    const owner = node?.ownerDocument;
    const browser = owner?.defaultView;
    if (!key || typeof node?.animate !== 'function' || !browser) return;
    let cache = renderedData.get(owner);
    if (!cache) {
      cache = new Map();
      renderedData.set(owner, cache);
    }
    const signature = JSON.stringify(data);
    const previous = cache.get(key);
    cache.delete(key);
    cache.set(key, signature);
    if (cache.size > 96) cache.delete(cache.keys().next().value);
    const theme = owner.documentElement?.dataset;
    if (signature === previous || [theme?.theme, theme?.fusionTheme, theme?.uiTheme].includes('contrast') ||
        browser.matchMedia('(prefers-reduced-motion: reduce)').matches ||
        browser.matchMedia('(forced-colors: active)').matches) return;
    // Only the new chart is visible. Its points and labels are always at their actual coordinates.
    node.animate([{ opacity: 0.88 }, { opacity: 1 }], {
      duration: 175, easing: 'cubic-bezier(0.2, 0.72, 0.25, 1)',
    });
  }
  function feedback({ prompt, onReadout, onMarkChange } = {}) {
    const hint = prompt || '移到数据点查看数值，点击选中。';
    const readout = element('p', { class: 'cs-mark-readout', 'data-chart-readout': '', role: 'status' }, hint);
    let selected, hovered, focused, active;
    const update = (target) => {
      const item = target || hovered || focused || selected;
      const label = item && (item === selected ? '已选中 · ' + item.message : item.message + ' · ' + item.action);
      if (readout.textContent !== (label || hint)) readout.textContent = label || hint;
      if (item) onReadout?.(item.message);
      if (active !== item) {
        active = item;
        onMarkChange?.(item?.node);
      }
    };
    function bind(node, message, activate, { expanded = false } = {}) {
      const item = { node, message, expanded, action: activate ? '点击查看明细' : '点击选中' };
      const nativeButton = node.tagName?.toLowerCase() === 'button';
      node.setAttribute('data-chart-mark', '');
      if (!nativeButton) {
        node.setAttribute('role', 'button');
        node.setAttribute('tabindex', '0');
      }
      if (!node.hasAttribute('aria-label'))
        node.setAttribute('aria-label', item.message + '，' + item.action);
      if (!expanded) node.setAttribute('aria-pressed', 'false');
      function setSelection(record, pressed) {
        if (pressed) record.node.setAttribute('data-chart-selected', '');
        else record.node.removeAttribute('data-chart-selected');
        if (!record.expanded) record.node.setAttribute('aria-pressed', String(pressed));
      }
      node.onpointerenter = () => {
        hovered = item;
        node.setAttribute('data-chart-hovered', '');
        update();
      };
      node.onpointerleave = node.onpointercancel = () => {
        node.removeAttribute('data-chart-hovered');
        if (hovered === item) hovered = undefined;
        update();
      };
      node.onfocus = () => {
        focused = item;
        update(item);
      };
      node.onblur = () => {
        if (focused === item) focused = undefined;
        update();
      };
      const select = (open = true) => {
        if (selected && selected !== item) setSelection(selected, false);
        selected = item;
        setSelection(item, true);
        update(item);
        if (open) return activate?.();
      };
      node.onclick = () => select();
      if (!nativeButton) node.onkeydown = (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          select();
        }
      };
      return () => select(false);
    }
    return { readout, bind };
  }
  function inspect(scroll, chart, metricLabel, pointAction) {
    const marks = scroll.querySelectorAll('[data-chart-index]');
    if (!marks.length) return;
    const hints = feedback({ prompt: pointAction
      ? '移到图形查看数值，点击有记录的图形查看明细。'
      : '移到图形查看数值，点击保持高亮。' });
    scroll.before(hints.readout);
    const percent = chart.metric === 'rate';
    for (const mark of marks) {
      const index = Number(mark.getAttribute('data-chart-index'));
      const point = chart.data[index];
      hints.bind(mark, point.label + '，' + metricLabel + ' ' + format(point.value, percent), pointAction?.(index));
    }
  }
  function valueLabelPositions(values, x, y, height, percent) {
    const points = values.flatMap((value, index) => finite(value) ? [{ index, x: x(index), y: y(value) }] : []);
    const occupied = [];
    const placements = new Map();
    for (const point of points) {
      const halfWidth = format(values[point.index], percent).length * 4 + 4;
      for (const baseline of [point.y - 13, point.y + 22]) {
        if (baseline < 15 || baseline > height - 49) continue;
        const box = {
          left: point.x - halfWidth, right: point.x + halfWidth,
          top: baseline - 13, bottom: baseline + 3,
        };
        if (occupied.some((other) => box.left < other.right && box.right > other.left &&
          box.top < other.bottom && box.bottom > other.top)) continue;
        if (points.some((other) => other.index !== point.index &&
          other.x > box.left - 5 && other.x < box.right + 5 &&
          other.y > box.top - 5 && other.y < box.bottom + 5)) continue;
        placements.set(point.index, baseline);
        occupied.push(box);
        break;
      }
    }
    return placements;
  }
  function activeGuide(graphic, labels, values, height, percent) {
    const guide = svg('g', { class: 'cs-active-guide', 'aria-hidden': 'true', display: 'none' });
    const line = svg('line', { class: 'cs-active-stem' });
    const ring = svg('circle', { r: 9, class: 'cs-active-ring' });
    const value = svg('text', { 'text-anchor': 'middle', class: 'cs-active-value' });
    const date = svg('text', { 'text-anchor': 'middle', class: 'cs-active-date' });
    guide.append(line, ring, value, date);
    graphic.append(guide);
    const annotations = [...graphic.querySelectorAll('[data-chart-annotation]')];
    let suppressed = [];
    return (point) => {
      for (const annotation of suppressed) annotation.removeAttribute('visibility');
      suppressed = [];
      if (!point) {
        guide.setAttribute('display', 'none');
        graphic.removeAttribute('data-active-period');
        return;
      }
      const index = Number(point.getAttribute('data-period'));
      const x = point.getAttribute('cx'), y = Number(point.getAttribute('cy'));
      const valueY = y - 16;
      const number = format(values[index], percent);
      suppressed = annotations.filter((annotation) => {
        const annotationIndex = Number(annotation.getAttribute('data-period'));
        if (index === annotationIndex) return true;
        const dx = Math.abs(Number(annotation.getAttribute('x')) - Number(x));
        if (annotation.getAttribute('data-chart-annotation') === 'date')
          return dx < (labels[index].length + annotation.textContent.length) * 4 + 4;
        return dx < (number.length + annotation.textContent.length) * 4 + 5 &&
          Math.abs(Number(annotation.getAttribute('y')) - valueY) < 17;
      });
      for (const annotation of suppressed) annotation.setAttribute('visibility', 'hidden');
      graphic.setAttribute('data-active-period', String(index));
      guide.removeAttribute('display');
      for (const [node, attrs] of [
        [line, { x1: x, x2: x, y1: y, y2: height - 30 }],
        [ring, { cx: x, cy: y }],
        [value, { x, y: valueY }],
        [date, { x, y: height - 18 }],
      ]) for (const [name, attr] of Object.entries(attrs)) node.setAttribute(name, String(attr));
      value.textContent = number;
      date.textContent = labels[index];
    };
  }
  function plot(labels, lines, options, geometry, hints, seriesOffset = 0) {
    const { domain, width, left, right, top, bottom, height, gap } = geometry;
    const plotHeight = height - top - bottom;
    const x = (i) =>
      labels.length < 2
        ? (left + width - right) / 2
        : left + gap / 2 + (i * (width - left - right - gap)) / (labels.length - 1);
    const y = (value) => top + ((domain.max - value) / (domain.max - domain.min)) * plotHeight;
    const fitted = options.fitted;
    const placements = fitted && valueLabelPositions(lines[0].values, x, y, height, options.percent);
    const graphic = svg('svg', {
      width,
      height,
      viewBox: `0 0 ${width} ${height}`,
      class: 'chart-surface-svg',
      role: 'group',
      'aria-label': options.title + '，单位' + options.unit,
    });
    for (const value of domain.ticks) {
      graphic.append(
        svg('line', { x1: left, x2: width - right, y1: y(value), y2: y(value), class: 'cs-grid' }),
      );
    }
    labels.forEach((label, i) => {
      if (options.showLabel && !options.showLabel(i)) return;
      graphic.append(
        svg(
          'text',
          {
            x: x(i), y: height - 18, 'text-anchor': 'middle', class: 'cs-axis', 'data-period': i,
            ...(fitted ? { 'data-chart-annotation': 'date' } : {}),
          },
          label,
        ),
      );
    });
    if (fitted) {
      const values = lines[0].values;
      const halfStep = labels.length > 1 ? (x(1) - x(0)) / 2 : gap / 2;
      for (let first = 0; first < values.length; first++) {
        if (finite(values[first])) continue;
        let last = first;
        while (last + 1 < values.length && !finite(values[last + 1])) last++;
        graphic.append(svg('line', {
          x1: Math.max(left, x(first) - halfStep + 2),
          x2: Math.min(width - right, x(last) + halfStep - 2),
          y1: height - 34, y2: height - 34, class: 'cs-gap-run',
          'data-start': first, 'data-end': last,
        }));
        first = last;
      }
    }
    lines.forEach((line, index) => {
      let d = '', previous = -1;
      line.values.forEach((value, i) => {
        if (!finite(value)) return;
        const adjacent = previous >= 0 && previous === i - 1;
        const periodBreak = previous < line.breakBefore && line.breakBefore <= i;
        d += (adjacent && !periodBreak ? ' L' : ' M') + x(i) + ',' + y(value);
        if (options.bridgeMissing && previous >= 0 && !adjacent && !periodBreak) {
          graphic.append(svg('line', {
            x1: x(previous), y1: y(line.values[previous]), x2: x(i), y2: y(value),
            class: 'cs-gap-bridge', 'aria-hidden': 'true',
          }));
        }
        previous = i;
      });
      const path = svg('path', { d, class: 'cs-line', 'data-series': (seriesOffset + index) % 4 });
      graphic.append(path);
    });
    labels.forEach((_label, i) => {
      const placed = [];
      const entries = lines
        .map((line, index) => ({ line, index, value: line.values[i] }))
        .filter((item) => finite(item.value))
        .sort((a, b) => y(a.value) - y(b.value));
      for (const { line, index, value } of entries) {
        const seriesIndex = seriesOffset + index,
          xx = x(i),
          yy = y(value);
        let labelY = yy - 12;
        while (placed.some((at) => Math.abs(at - labelY) < 19)) labelY += 20;
        placed.push(labelY);
        const point = options.pointNode?.(seriesIndex, i) || svg('circle');
        for (const [key, value] of Object.entries({
          cx: xx,
          cy: yy,
          r: 4.5,
          'data-period': i,
          'data-series': seriesIndex % 4,
        }))
          point.setAttribute(key, String(value));
        point.classList.add('cs-point');
        if (options.isPeak?.(i)) point.setAttribute('data-chart-peak', '');
        const message =
          (options.fullLabels?.[i] || labels[i]) +
          '，' +
          line.name +
          '：' +
          format(value, options.percent) +
          (options.percent || options.unit === line.name ? '' : ' ' + options.unit);
        const activate = options.pointAction?.(i) || (options.onPoint && (() => options.onPoint(seriesIndex, i)));
        const restoreSelection = hints.bind(point, message, activate);
        point.append(svg('title', {}, message));
        if (fitted) {
          fitted.marks.set(i, { point, restoreSelection });
          labelY = placements.get(i);
        }
        if (labelY === undefined) {
          graphic.append(point);
          continue;
        }
        const label = fitted ? svg('g', {
          'data-period': i, 'data-chart-annotation': 'value', x: xx, y: labelY,
        }) : graphic;
        if (fitted || Math.abs(labelY - (yy - 12)) > 2)
          label.append(
            svg('line', {
              x1: xx,
              x2: xx,
              y1: fitted && labelY < yy ? yy - 6 : yy + 6,
              y2: fitted && labelY < yy ? labelY + 2 : labelY - 11,
              class: 'cs-leader',
              'data-series': seriesIndex % 4,
            }),
          );
        graphic.append(point);
        label.append(
          svg(
            'text',
            {
              x: xx,
              y: labelY,
              'text-anchor': 'middle',
              class: 'cs-value',
              'data-value': value,
              'data-series': seriesIndex % 4,
              'data-period': i,
            },
            format(value, options.percent),
          ),
        );
        if (fitted) graphic.append(label);
      }
      lines.forEach((line, index) => {
        if (!fitted && !finite(line.values[i]))
          graphic.append(
            svg(
              'text',
              {
                x: x(i),
                y: height - 48 - index * 15,
                'text-anchor': 'middle',
                class: 'cs-missing',
                'aria-label': labels[i] + '，' + line.name + '缺少数据',
              },
              '缺数',
            ),
          );
      });
    });
    if (fitted) fitted.showGuide = activeGuide(graphic, labels, lines[0].values, height, options.percent);
    const axis = svg('svg', {
      width: left,
      height,
      viewBox: `0 0 ${left} ${height}`,
      class: 'cs-fixed-axis',
      role: 'img',
      'aria-label': '纵轴，单位' + options.unit,
    });
    axis.append(
      svg('rect', { width: left - 5, height, class: 'cs-axis-background' }),
      svg('text', { x: 8, y: 17, class: 'cs-unit' }, options.unit),
    );
    for (const value of domain.ticks)
      axis.append(
        svg(
          'text',
          { x: left - 12, y: y(value) + 4, 'text-anchor': 'end', class: 'cs-axis cs-y-label' },
          format(value, options.percent),
        ),
      );
    const row = element('div', { class: 'cs-canvas-row' });
    axis.style.marginRight = -left + 'px';
    axis.style.width = left + 'px';
    axis.style.height = height + 'px';
    row.append(axis, graphic);
    return row;
  }
  function createFitted({ labels, fullLabels, values, title, metricLabel, percent, pointAction, isPeak, bridgeMissing, motionKey }) {
    const series = [{ name: metricLabel, values }];
    const base = layout(labels, series, { percent, compact: true });
    const figure = element('figure', { class: 'chart-surface cs-fitted' });
    const scroll = element('div', {
      class: 'cs-scroll cs-fitted-plot',
      role: 'region',
      'aria-label': title,
    });
    let hints, fitted;
    const missing = values.filter((value) => !finite(value)).length;
    const gapNote = missing ? element('p', { class: 'cs-gap-note' }, '灰色虚线表示该时段缺少数据。') : null;
    figure.append(scroll, ...(gapNote ? [gapNote] : []));
    let lastWidth, lastHeight;
    function paint() {
      const bounds = scroll.getBoundingClientRect?.();
      const available = scroll.clientWidth ? Math.min(scroll.clientWidth, Math.floor(bounds.width)) : 480;
      const height = scroll.clientHeight ? Math.min(scroll.clientHeight, Math.floor(bounds.height) - 1) : 240;
      if (lastWidth === available && lastHeight === height) return;
      lastWidth = available;
      lastHeight = height;
      const left = Math.max(base.left, ...base.domain.ticks.map((tick) => format(tick, percent).length * 7 + 16));
      const right = Math.max(29, Math.ceil(Math.min(base.gap, 96) / 2));
      const gap = Math.max(24, right * 2 - 24);
      const width = Math.max(available, left + right + gap + Math.max(0, labels.length - 1) * 12);
      const pitch = (width - left - right - gap) / Math.max(1, labels.length - 1);
      const stride = Math.max(1, Math.ceil(base.gap / pitch));
      const last = labels.length - 1;
      const showTick = (i) => last < 2 || i === last || (i % stride === 0 && last - i >= stride);
      const selected = fitted && [...fitted.marks].find(([, mark]) => mark.point.hasAttribute('data-chart-selected'))?.[0];
      const focused = fitted && [...fitted.marks].find(([, mark]) => mark.point === document.activeElement)?.[0];
      const state = { marks: new Map() };
      fitted = state;
      const settings = {
        title, unit: metricLabel, percent, fullLabels, pointAction, isPeak, bridgeMissing,
        showLabel: showTick, fitted: state,
      };
      const oldReadout = hints?.readout;
      hints = feedback({
        prompt: pointAction ? '移到节点看日期和数值，点击查看有记录的明细。' : undefined,
        onMarkChange: (point) => state.showGuide?.(point),
      });
      if (oldReadout) oldReadout.remove();
      scroll.before(hints.readout);
      figure.style.setProperty('--cs-height', height + 'px');
      scroll.tabIndex = width > available ? 0 : -1;
      scroll.replaceChildren(plot(labels, series, settings, {
        ...base, left, right, width, height, gap, top: 38, bottom: 43,
      }, hints));
      if (!oldReadout) animateUpdate(scroll, motionKey, [title, metricLabel, fullLabels || labels, values]);
      fitted.marks.get(selected)?.restoreSelection();
      fitted.marks.get(focused)?.point.focus({ preventScroll: true });
    }
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(() => {
        if (scroll.isConnected) paint();
        else observer.disconnect();
      });
      observer.observe(scroll);
    } else paint();
    return figure;
  }
  function create({
    labels,
    series,
    title = '数量趋势',
    unit = '条记录',
    percent = false,
    dataTable = true,
    motionKey,
    ...options
  }) {
    const geometry = layout(labels, series, {
      percent,
      minimumWidth: options.minimumWidth || 480,
      compact: options.compact === true,
      height: options.height,
    });
    const wrapper = element('figure', { class: 'chart-surface' });
    wrapper.style.setProperty('--cs-height', geometry.height + 'px');
    const legend = element('figcaption', { class: 'cs-legend' });
    series.forEach((line, i) => {
      const item = element('span', { class: 'cs-key', 'data-series': i % 4 });
      item.append(element('i', { 'aria-hidden': 'true' }), document.createTextNode(line.name));
      legend.append(item);
    });
    legend.append(element('small', {}, '单位：' + unit));
    const scroll = element('div', {
      class: 'cs-scroll',
      tabindex: '0',
      role: 'region',
      'aria-label': title + '，可横向滚动查看全部' + labels.length + '个周期',
    });
    const settings = { ...options, title, unit, percent };
    const hints = feedback({
      prompt: options.onPoint ? '移到节点查看数值，点击查看对应明细。' : '移到节点查看数值，点击保持高亮。',
      onReadout: options.onReadout,
    });
    if (series.length > 2) {
      series.forEach((line, index) => {
        const pane = element('section', { class: 'cs-series-pane' });
        pane.append(
          element('strong', {}, line.name),
          plot(labels, [line], settings, geometry, hints, index),
        );
        scroll.append(pane);
      });
    } else scroll.append(plot(labels, series, settings, geometry, hints));
    wrapper.append(
      legend,
      ...(!options.onReadout ? [hints.readout] : []),
      scroll,
      element(
        'p',
        { class: 'cs-caption' },
        labels.length + '个周期。每个点直接标数，横线对应左侧刻度。' +
          (options.bridgeMissing ? '灰色虚线跨过缺数时段。' : '缺少数据处断线。') +
          '可横向滚动查看全部。',
      ),
    );
    if (dataTable) {
      const detail = element('details', { class: 'cs-data' }),
        table = element('table');
      const head = element('tr');
      for (const text of ['周期', ...series.map((line) => line.name + '（' + unit + '）')])
        head.append(element('th', { scope: 'col' }, text));
      const thead = element('thead');
      thead.append(head);
      table.append(thead);
      const tbody = element('tbody');
      labels.forEach((label, i) => {
        const row = element('tr');
        row.append(element('th', { scope: 'row' }, options.fullLabels?.[i] || label));
        series.forEach((line) => row.append(element('td', {}, format(line.values[i], percent))));
        tbody.append(row);
      });
      table.append(tbody);
      detail.append(element('summary', {}, '查看完整图表数据'), table);
      wrapper.append(detail);
    }
    animateUpdate(scroll, motionKey, [title, unit, percent, options.fullLabels || labels, series]);
    return wrapper;
  }
  return Object.freeze({ scale, format, layout, create, createFitted, feedback, inspect, animateUpdate });
});
