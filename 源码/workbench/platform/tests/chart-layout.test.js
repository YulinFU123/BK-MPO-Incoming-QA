'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { moveItem, sizeAfterDrag } = require('../desktop/app/chart-layout');

test('moving an existing card changes only its position and preserves the source order until committed', () => {
  const items = ['trend', 'process', 'reasons', 'workers'].map((id) => ({ id, width: 1, height: null }));
  assert.deepEqual(moveItem(items, 0, 2).map((item) => item.id), ['process', 'reasons', 'trend', 'workers']);
  assert.deepEqual(moveItem(items, 3, 0).map((item) => item.id), ['workers', 'trend', 'process', 'reasons']);
  assert.equal(moveItem(items, 1, -1), items);
  assert.equal(moveItem(items, 1, 4), items);
  assert.deepEqual(items.map((item) => item.id), ['trend', 'process', 'reasons', 'workers']);
});

test('responsive resize preserves automatic height on horizontal drag and stored desktop width on a narrow screen', () => {
  const auto = { id: 'trend', width: 1, height: null };
  assert.deepEqual(sizeAfterDrag(auto, 377, 1140, 2, 170, 3), { ...auto, width: 2 });
  const wide = { ...auto, width: 2 };
  assert.deepEqual(sizeAfterDrag(wide, 377, 420, 1, -190, 31), { ...wide, height: 407 });
  assert.deepEqual(sizeAfterDrag(auto, 377, 1140, 2, 7, 2), auto);
});

test('height respects the accepted configuration range and wider drags cannot create a third column', () => {
  const item = { id: 'rank', width: 2, height: 490 };
  assert.deepEqual(sizeAfterDrag(item, 310, 1000, 2, -300, -568), { ...item, width: 1, height: 200 });
  assert.deepEqual(sizeAfterDrag(item, 310, 1000, 2, 2500, 1111), { ...item, width: 2, height: 900 });
});
