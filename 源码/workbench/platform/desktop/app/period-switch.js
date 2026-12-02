'use strict';
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PeriodSwitch = api;
})(typeof window === 'object' ? window : null, () => {
  const periods = [
    ['day', '每日'],
    ['week', '每周'],
    ['month', '每月'],
  ];
  const statesByDocument = new WeakMap();
  const duration = 280;
  const settle = 0.72;
  const easeOut = (value) => 1 - (1 - value) ** 3;

  function positionAt({ from, to, began }, now) {
    const progress = Math.max(0, (now - began) / duration);
    if (progress >= 1) return to;
    const distance = to - from;
    const overshoot = to + Math.sign(distance) * Math.min(0.07, Math.abs(distance) * 0.1);
    if (progress <= settle) return from + (overshoot - from) * easeOut(progress / settle);
    const bounce = (progress - settle) / (1 - settle);
    return overshoot + (to - overshoot) * bounce ** 2 * (3 - 2 * bounce);
  }

  function showIndicator(indicator, index, state, { defaultView: browser, documentElement }) {
    const reduced = documentElement?.dataset?.theme === 'contrast' ||
      documentElement?.dataset?.uiTheme === 'contrast' ||
      browser?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
      browser?.matchMedia?.('(forced-colors: active)').matches;
    const now = browser?.performance?.now() ?? Date.now();
    const previous = state.travel;
    if (index < 0 || reduced || !previous || previous.to < 0) {
      state.travel = { from: index, to: index, began: now - duration };
      return;
    }
    if (previous.to !== index)
      state.travel = { from: positionAt(previous, now), to: index, began: now };

    const travel = state.travel;
    const remaining = duration - (now - travel.began);
    if (remaining <= 0 || travel.from === travel.to || !indicator.animate) return;
    // New queries replace the surrounding DOM. Resume from the same position and time.
    const offsets = Array.from({ length: 17 }, (_, step) => step / 16);
    const peak = (travel.began + duration * settle - now) / remaining;
    if (peak > 0 && peak < 1) offsets.push(peak);
    const frames = offsets.sort((a, b) => a - b).map((offset) => ({
      offset,
      transform: `translateX(${100 * positionAt(travel, now + remaining * offset)}%)`,
    }));
    indicator.animate(frames, { duration: remaining });
  }

  function create({ label = '分析周期', selected, onSelect, motionKey = label }) {
    let states = statesByDocument.get(document);
    if (!states) {
      states = new Map();
      statesByDocument.set(document, states);
    }
    const state = states.get(motionKey) || {};
    states.set(motionKey, state);

    const group = document.createElement('div');
    group.className = 'period-switch';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    if (selected) group.setAttribute('data-selected-period', selected);

    const indicator = document.createElement('span');
    indicator.className = 'period-switch-indicator';
    indicator.setAttribute('aria-hidden', 'true');
    group.append(indicator);
    showIndicator(indicator, periods.findIndex(([id]) => id === selected), state, document);

    const buttons = periods.map(([id, caption], index) => {
      const button = document.createElement('button');
      button.className = 'period-switch-button';
      button.type = 'button';
      button.setAttribute('data-period', id);
      button.setAttribute('aria-pressed', String(id === selected));
      button.textContent = caption;
      button.onclick = (event) => {
        if (event?.detail === 0) state.focusPeriod = id;
        return onSelect(id);
      };
      button.onkeydown = (event) => {
        const target = { ArrowLeft: () => (index + 2) % 3, ArrowRight: () => (index + 1) % 3,
          Home: () => 0, End: () => 2 }[event.key]?.();
        if (target === undefined) return;
        // Keep focus with the result even when the page recreates the switch.
        event.preventDefault();
        state.focusPeriod = periods[target][0];
        buttons[target].focus();
        onSelect(state.focusPeriod);
      };
      group.append(button);
      return button;
    });

    if (state.focusPeriod === selected && selected) {
      queueMicrotask(() => {
        const active = document.activeElement;
        if (!group.isConnected || state.focusPeriod !== selected) return;
        if (!active || active === document.body || group.contains(active))
          buttons[periods.findIndex(([id]) => id === selected)]?.focus({ preventScroll: true });
        state.focusPeriod = '';
      });
    }
    return group;
  }

  return Object.freeze({ create });
});
