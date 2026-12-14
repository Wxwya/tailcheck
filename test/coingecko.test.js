import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UpstreamError, upstreamErrorMessage } from '../src/coingecko.js';

test('upstream 404 becomes a helpful mint-address message', () => {
  const { httpStatus, message } = upstreamErrorMessage(new UpstreamError(404, 'HTTP 404 from https://example/secret-path'));
  assert.equal(httpStatus, 404);
  assert.match(message, /mint address/);
  assert.ok(!message.includes('example'), 'upstream URL must not leak to the client');
});

test('upstream 429 and timeout map to retry messages', () => {
  assert.equal(upstreamErrorMessage(new UpstreamError(429, '')).httpStatus, 429);
  assert.equal(upstreamErrorMessage(new UpstreamError(0, '')).httpStatus, 502);
  assert.equal(upstreamErrorMessage(new Error('boom')).httpStatus, 502);
});
