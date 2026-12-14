import { test } from 'node:test';
import assert from 'node:assert/strict';

// config.js reads the environment at import time, so each case loads a fresh copy.
async function loadConfig(value) {
  const prior = process.env.ANALYST_MODEL;
  if (value === undefined) delete process.env.ANALYST_MODEL;
  else process.env.ANALYST_MODEL = value;
  try {
    return (await import(`../src/config.js?case=${Math.random()}`)).config;
  } finally {
    if (prior === undefined) delete process.env.ANALYST_MODEL;
    else process.env.ANALYST_MODEL = prior;
  }
}

test('analyst model defaults to Sonnet 5.5', async () => {
  assert.equal((await loadConfig(undefined)).analystModel, 'claude-sonnet-5-5');
});

test('an empty ANALYST_MODEL (an unset GitHub variable) falls back to the default', async () => {
  // The workflow always passes ${{ vars.ANALYST_MODEL }}, which is "" when unset.
  assert.equal((await loadConfig('')).analystModel, 'claude-sonnet-5-5');
  assert.equal((await loadConfig('  \n')).analystModel, 'claude-sonnet-5-5');
});

test('ANALYST_MODEL overrides the default', async () => {
  assert.equal((await loadConfig('claude-haiku-5-5')).analystModel, 'claude-haiku-5-5');
});
