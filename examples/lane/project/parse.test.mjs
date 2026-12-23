import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePort } from './parse.mjs';

test('a port inside the range is returned', () => {
  assert.equal(parsePort('8080'), 8080);
});

test('a port outside the range is refused', () => {
  assert.throws(() => parsePort('70000'), /bad port/);
});
