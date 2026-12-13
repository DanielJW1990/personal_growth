import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tickersToPrice } from '../src/deposit.js';

const led = {
  inception: { date: '2026-01-01', deposit_dkk: 20000 },
  fills: [
    { action: 'buy', instrument: 'Novo', ticker: 'NOVO-B.CO', shares: 8, price_dkk: 300, fee_dkk: 0 },
    { action: 'buy', instrument: 'ASML', ticker: 'ASML.AS', shares: 1, price_dkk: 900, fee_dkk: 0 },
  ],
  cash_flows: [],
  snapshots: [],
};

test('tickersToPrice lists every open holding', () => {
  // Regression: this read a field that does not exist on computePortfolio's
  // result, so the deposit script threw before it could price anything.
  const out = tickersToPrice(led);
  assert.deepEqual(out.sort(), ['ASML.AS', 'NOVO-B.CO']);
});

test('tickersToPrice is empty for an all-cash book, and never throws', () => {
  assert.deepEqual(tickersToPrice({ ...led, fills: [] }), []);
});

test('tickersToPrice drops a position that was fully sold', () => {
  const sold = {
    ...led,
    fills: [
      ...led.fills,
      { action: 'sell', instrument: 'ASML', ticker: 'ASML.AS', shares: 1, price_dkk: 950, fee_dkk: 0 },
    ],
  };
  assert.deepEqual(tickersToPrice(sold), ['NOVO-B.CO']);
});
