'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const model = require('../domain/guides'),
  navigation = require('../desktop/app/navigation-model');
const state = require('../domain/module-state');
const createClient = require('../desktop/app/module-state-client');
const createUI = require('../desktop/app/guide-ui')(model, createClient);

test('all 33 pages, 9 existing actions and 11 specific tools have real read-only instructions', () => {
  const expected = [
    ...navigation.routes.map((x) => x.id),
    ...navigation.actions.map((x) => 'action:' + x.id),
  ];
  assert.equal(model.all.length, 53);
  assert.equal(new Set(model.all.map((x) => x.id)).size, 53);
  for (const id of expected) assert.ok(model.get(id), id);
  for (const guide of model.all) {
    assert.ok(guide.steps.length >= 3);
    for (const step of guide.steps) assert.ok(step.title.trim() && step.body.trim(), guide.id);
  }
  assert.ok(model.search('BI 日报').some((x) => x.id === 'bi-daily'));
  assert.equal(model.search('__nothing__').length, 0);
  assert.equal(model.get('__proto__'), null);
  assert.ok(Object.isFrozen(model.get('home').steps));
});
test('progress is bounded to actual steps and rejects business payloads, future formats and unsafe IDs', () => {
  const a = { scope: 'global', module: 'guides' };
  assert.deepEqual(state.validate(a, {}), model.defaults());
  const original = model.defaults();
  const v = model.mark(original, 'bi-daily', 'paused', 2);
  assert.deepEqual(original, model.defaults());
  assert.deepEqual(v.progress['bi-daily'], { status: 'paused', step: 2 });
  for (const bad of [
    { ...v, version: 2 },
    { ...v, records: [] },
    { ...v, progress: [] },
    { ...v, progress: { unknown: { status: 'paused', step: 0 } } },
    { ...v, progress: { home: { status: 'paused', step: 999 } } },
    { ...v, progress: { home: { status: 'completed', step: -1 } } },
    { ...v, progress: { home: { status: 'new', step: 0 } } },
    { ...v, progress: { home: { status: 'paused', step: 0, sn: 'private' } } },
  ])
    assert.throws(() => state.validate(a, bad));
  assert.throws(() => model.mark(v, '__proto__', 'paused', 0));
  assert.throws(() => state.address({ scope: 'module', module: 'guides' }));
});

function harness(options = {}) {
  const nodes = [],
    calls = [],
    lifecycle = [],
    errors = [];
  let releaseRead;
  let stored = structuredClone(options.initial || model.defaults()),
    revision = options.initial ? 1 : 0;
  const control = { failSave: false, corrupt: !!options.corrupt };
  class Node {
    constructor(tag) {
      this.tagName = tag;
      this.children = [];
      this.listeners = {};
      this.value = '';
      nodes.push(this);
    }
    append(...children) {
      this.children.push(...children);
    }
    replaceChildren(...children) {
      this.children = children;
    }
    setAttribute(key, value) {
      this[key] = value;
    }
    addEventListener(name, fn) {
      this.listeners[name] = fn;
    }
    showModal() {
      this.open = true;
    }
    close() {
      this.open = false;
      this.listeners.close?.();
    }
    focus() {
      doc.focused = this;
    }
    click() {
      if (!this.disabled) return this.onclick?.();
    }
  }
  const doc = {
    createElement: (tag) => new Node(tag),
    querySelector: () => nodes.find((n) => n.tagName === 'dialog' && n.open),
  };
  doc.body = new Node('body');
  const api = async (method, value) => {
    calls.push({ method, value: structuredClone(value) });
    if (method === 'readModuleState') {
      if (value.module !== 'guides-v4')
        return { data: options.legacy?.[value.module] || model.defaults(), revision: 1, corrupt: false };
      if (options.deferRead)
        await new Promise((resolve) => {
          releaseRead = resolve;
        });
      return {
        data: structuredClone(stored),
        revision,
        corrupt: control.corrupt,
        warning: control.corrupt ? 'synthetic corrupt progress' : '',
      };
    }
    assert.equal(value.address.scope, 'global');
    assert.equal(value.address.module, 'guides-v4');
    assert.equal(value.expectedRevision, revision);
    if (method === 'saveModuleState') {
      if (control.failSave) throw Error('synthetic save failure');
      stored = model.validate(value.data);
    } else if (method === 'resetModuleState') {
      stored = model.defaults();
      control.corrupt = false;
    } else assert.fail('guide attempted an unrelated operation: ' + method);
    revision++;
    return { data: structuredClone(stored), revision, corrupt: false };
  };
  const ui = createUI({
    api,
    beforeOpen: async () => lifecycle.push('hidden'),
    afterClose: () => lifecycle.push('restored'),
    context: () => 'legacy-entry',
    allowed: options.allowed,
    onError: (error) => errors.push(error.message),
    document: doc,
  });
  const all = () => {
    const walk = (n) => [n, ...n.children.flatMap(walk)];
    return walk(doc.body);
  };
  const button = (text) => all().find((n) => n.tagName === 'button' && n.textContent === text);
  return {
    ui,
    doc,
    nodes,
    calls,
    lifecycle,
    errors,
    control,
    all,
    button,
    state: () => structuredClone(stored),
    releaseRead: () => releaseRead(),
    externalChange: (value) => {
      stored = structuredClone(value);
      revision++;
    },
  };
}
test('default help opens task choices, keeps the full list available, and filters by workspace', async () => {
  const h = harness({
    allowed: (id) => id.startsWith('bi-') && !navigation.getRoute(id)
      ? navigation.allows('bi-center', 'bi')
      : !navigation.getRoute(id) || navigation.allows(id, 'bi'),
  });
  await h.ui.open();
  const chooser = h.all().find((node) => node.className === 'guide-goals');
  const details = h.all().find((node) => node.className === 'guide-layout');
  assert.equal(chooser.hidden, false);
  assert.equal(details.hidden, true);
  assert.ok(h.button('把产量 Excel 加进来'));
  assert.ok(h.button('制作和打印标签'));
  assert.ok(!h.button('登记一条不良'));
  assert.deepEqual(h.state().progress, {});
  h.button('把产量 Excel 加进来').click();
  assert.equal(chooser.hidden, true);
  assert.equal(details.hidden, false);
  assert.ok(h.all().some((n) => n.tagName === 'h4' && n.textContent === '选产量文件'));
  h.button('下一步').click();
  h.button('选择其他任务').click();
  assert.equal(chooser.hidden, false);
  h.button('查看全部功能引导').click();
  assert.equal(details.hidden, false);
  assert.equal(h.doc.focused.type, 'search');
  h.button('选择其他任务').click();
  h.button('退出引导').click();
  await h.ui.flush();
  assert.deepEqual(h.state().progress, { 'bi-production-import': { status: 'paused', step: 1 } });
});

test('opening and leaving only the task choices does not mark any guide as started', async () => {
  const h = harness();
  await h.ui.open();
  h.button('退出引导').click();
  await h.ui.flush();
  assert.deepEqual(h.state().progress, {});
});
test('import demonstration advances, pauses, restarts, and only writes guide progress', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  await h.ui.open('analysis-studio', { autoplay: true });
  const preview = h.all().find((node) => node.className === 'guide-demo-action');
  assert.equal(preview.textContent, '确认文件可打开');
  t.mock.timers.tick(8500);
  assert.equal(preview.textContent, '识别最新文件表头');
  h.button('暂停演示').click();
  t.mock.timers.tick(17000);
  assert.equal(preview.textContent, '识别最新文件表头');
  h.button('自动演示').click();
  t.mock.timers.tick(8500);
  assert.equal(preview.textContent, '确认映射并保存来源');
  h.button('退出引导').click();
  t.mock.timers.tick(17000);
  await h.ui.flush();
  assert.deepEqual(h.state().progress['analysis-studio'], { status: 'paused', step: 2 });
  await h.ui.open('analysis-studio', { autoplay: true });
  assert.equal(preview.textContent, '确认文件可打开');
  h.button('退出引导').click();
  await h.ui.flush();
  assert(h.calls.every(({ method }) => ['readModuleState', 'saveModuleState'].includes(method)));
});

test('exit and Escape are available at every step and persist an independent resumable cursor', async () => {
  const h = harness();
  await h.ui.open('legacy-entry');
  const dialog = h.nodes.find((n) => n.tagName === 'dialog');
  for (let i = 0; i < model.get('legacy-entry').steps.length; i++) {
    assert.ok(h.button('退出引导'));
    if (i) h.button('下一步').click();
  }
  let prevented = false;
  dialog.listeners.cancel({
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(h.ui.isOpen(), false);
  await h.ui.flush();
  assert.deepEqual(h.state().progress['legacy-entry'], { status: 'paused', step: 4 });
  assert.deepEqual(h.lifecycle, ['hidden', 'restored']);
  await h.ui.open('legacy-entry');
  assert.ok(h.button('完成引导'));
  h.button('完成引导').click();
  await h.ui.flush();
  assert.equal(h.state().progress['legacy-entry'].status, 'completed');
  await h.ui.open('bi-daily');
  h.button('跳过本功能').click();
  await h.ui.flush();
  assert.equal(h.state().progress['bi-daily'].status, 'skipped');
  assert.equal(h.state().progress['legacy-entry'].status, 'completed');
  assert.ok(h.calls.every((x) => ['readModuleState', 'saveModuleState'].includes(x.method)));
});
test('a new UI session restores progress and can replay completed guides without executing their actions', async () => {
  const saved = model.mark(model.defaults(), 'action:export-records', 'completed', 2);
  const h = harness({ initial: saved });
  await h.ui.open('action:export-records');
  assert.ok(h.button('下一步'));
  h.button('下一步').click();
  h.ui.close();
  await h.ui.flush();
  const other = harness({ initial: h.state() });
  await other.ui.open('action:export-records');
  assert.equal(other.button('上一步').disabled, false);
  other.button('重新开始').click();
  assert.equal(other.button('上一步').disabled, true);
  other.ui.close();
  await other.ui.flush();
  assert.ok(other.calls.every((x) => !/export|delete|import|saveRecord/i.test(x.method)));
});
test('a late progress read cannot overwrite steps changed by the reader or hold the original page hidden', async () => {
  const initial = model.mark(model.defaults(), 'bi-trends', 'completed', 3);
  const h = harness({ initial, deferRead: true });
  const opened = h.ui.open('legacy-entry');
  await Promise.resolve();
  h.button('下一步').click();
  h.ui.close();
  assert.equal(h.ui.isOpen(), false, 'exit works while read is pending');
  assert.deepEqual(h.lifecycle, ['hidden', 'restored']);
  h.releaseRead();
  await opened;
  await h.ui.flush();
  assert.deepEqual(h.state().progress['legacy-entry'], { status: 'paused', step: 1 });
  assert.equal(h.state().progress['bi-trends'].status, 'completed');
});
test('failed progress writes allow immediate exit, report failure and can be retried', async () => {
  const h = harness();
  await h.ui.open('home');
  h.control.failSave = true;
  h.button('下一步').click();
  h.ui.close();
  assert.equal(h.ui.isOpen(), false);
  assert.equal(await h.ui.flush(), false);
  assert.ok(h.errors.some((x) => x.includes('save failure')));
  h.control.failSave = false;
  assert.equal(await h.ui.flush(), true);
  assert.equal(h.state().progress.home.step, 1);
});
test('explicit retry preserves another window progress and reapplies only locally touched guides', async () => {
  const h = harness();
  await h.ui.open('legacy-entry');
  h.externalChange(model.mark(model.defaults(), 'bi-daily', 'completed', 3));
  h.button('下一步').click();
  assert.equal(await h.ui.flush(), false, 'stale revisions cannot silently overwrite');
  await h.button('重试保存进度').click();
  assert.equal(await h.ui.flush(), true);
  assert.deepEqual(h.state().progress['bi-daily'], { status: 'completed', step: 3 });
  assert.deepEqual(h.state().progress['legacy-entry'], { status: 'paused', step: 1 });
  h.ui.close();
  await h.ui.flush();
});
test('corrupt progress never silently saves and reset requires a separate confirmation', async () => {
  const h = harness({ corrupt: true });
  await h.ui.open('home');
  h.button('下一步').click();
  assert.equal(await h.ui.flush(), false);
  await h.button('重置引导进度').click();
  assert.equal(h.calls.filter((x) => x.method === 'resetModuleState').length, 0);
  h.all().find((n) => n.type === 'checkbox').checked = true;
  await h.button('重置引导进度').click();
  assert.equal(h.calls.filter((x) => x.method === 'resetModuleState').length, 1);
  assert.deepEqual(h.state(), model.defaults());
  h.ui.close();
  await h.ui.flush();
});
test('library search does not navigate or interrupt current guide and cannot open over another modal', async () => {
  const h = harness();
  await h.ui.open('home');
  const input = h.all().find((n) => n.type === 'search');
  input.value = '__missing__';
  input.oninput();
  assert.ok(h.all().some((n) => n.textContent?.includes('没有匹配的引导')));
  input.value = '二维码';
  input.oninput();
  const chosen = h
    .all()
    .find((n) => n.tagName === 'button' && n.textContent === '夹具标签制作与排版 · 未阅读');
  chosen.click();
  assert.ok(h.all().some((n) => n.tagName === 'h3' && n.textContent === '夹具标签制作与排版'));
  h.ui.close();
  await h.ui.flush();
  const other = h.doc.createElement('dialog');
  other.open = true;
  h.doc.body.append(other);
  await h.ui.open('home');
  assert.equal(h.ui.isOpen(), false);
  assert.ok(h.errors.some((x) => x.includes('当前弹窗')));
});
test('an expanded guide catalog imports old learning progress read-only into a separate namespace', async () => {
  const old = model.mark(model.defaults(), 'legacy-entry', 'paused', 2);
  const h = harness({ legacy: { 'guides-v3': old } });
  await h.ui.open('legacy-entry');
  assert.ok(h.all().some((n) => n.textContent === '第 3 步，共 5 步'));
  await h.ui.flush();
  assert.deepEqual(h.state().progress['legacy-entry'], old.progress['legacy-entry']);
  const writes = h.calls.filter((x) => x.method === 'saveModuleState');
  assert.ok(writes.length);
  assert.ok(writes.every((x) => x.value.address.module === 'guides-v4'));
  h.ui.close();
  await h.ui.flush();
});
