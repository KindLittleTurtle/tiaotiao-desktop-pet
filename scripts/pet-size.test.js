const test = require('node:test');
const assert = require('node:assert');
const { expectedPetSize, needsSizeReset } = require('../runtime/electron/pet-size');

test('expected pet window size follows the 192x208 cell at every scale', () => {
  assert.deepEqual(expectedPetSize(1), { width: 192, height: 208 });
  assert.deepEqual(expectedPetSize(1.25), { width: 240, height: 260 });
  assert.deepEqual(expectedPetSize(0.75), { width: 144, height: 156 });
  assert.deepEqual(expectedPetSize(undefined), { width: 192, height: 208 });
  assert.deepEqual(expectedPetSize(0), { width: 192, height: 208 });
});

test('small rounding drift is tolerated but real enlargement is corrected', () => {
  assert.equal(needsSizeReset({ width: 192, height: 208 }, 1), false);
  assert.equal(needsSizeReset({ width: 193, height: 209 }, 1), false);
  assert.equal(needsSizeReset({ width: 209, height: 208 }, 1), true);
  assert.equal(needsSizeReset({ width: 384, height: 416 }, 1), true);
  assert.equal(needsSizeReset({ width: 240, height: 260 }, 1.25), false);
  assert.equal(needsSizeReset({ width: 300, height: 260 }, 1.25), true);
  assert.equal(needsSizeReset(null, 1), false);
});
