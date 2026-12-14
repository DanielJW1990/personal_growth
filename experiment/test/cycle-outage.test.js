import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markAnalystOnline } from '../src/cycle.js';

test('recovery clears an offline analyst and reports when it went down', () => {
  const led = { analyst_status: { state: 'offline', kind: 'billing', offline_since: '2026-12-10' } };
  assert.equal(markAnalystOnline(led, '2026-12-14'), '2026-12-10');
  assert.deepEqual(led.analyst_status, { state: 'ok', last_checked: '2026-12-14' });
});

test('recovery does nothing when the analyst was never offline', () => {
  const led = {};
  assert.equal(markAnalystOnline(led, '2026-12-14'), null);
  assert.equal(led.analyst_status, undefined);
  const ok = { analyst_status: { state: 'ok', last_checked: '2026-12-01' } };
  assert.equal(markAnalystOnline(ok, '2026-12-14'), null);
  assert.equal(ok.analyst_status.last_checked, '2026-12-01');
});

test('a second good run after recovery stays quiet', () => {
  const led = { analyst_status: { state: 'offline', offline_since: '2026-12-10' } };
  assert.equal(markAnalystOnline(led, '2026-12-14'), '2026-12-10');
  assert.equal(markAnalystOnline(led, '2026-12-15'), null); // no repeat announcement
});
