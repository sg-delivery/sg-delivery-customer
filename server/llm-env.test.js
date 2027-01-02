// Run: node --test server/llm-env.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeLlmConfig } = require('./ai');

const HEX64 = 'a'.repeat(64);

test('bare openrouter.ai base + hex-only key + free model', () => {
  const c = normalizeLlmConfig({ LLM_API_KEY: HEX64, LLM_BASE_URL: 'openrouter.ai', LLM_MODEL: 'openrouter/free' });
  assert.equal(c.baseUrl, 'https://openrouter.ai/api/v1');
  assert.equal(c.apiKey, 'sk-or-v1-' + HEX64);
  assert.equal(c.model, 'openrouter/free');
});

test('backticks/quotes/spaces stripped, full URL kept canonical', () => {
  const c = normalizeLlmConfig({ LLM_API_KEY: ' `sk-or-v1-' + HEX64 + '` ', LLM_BASE_URL: '`https://openrouter.ai/api/v1/`', LLM_MODEL: '"openrouter/free"' });
  assert.equal(c.baseUrl, 'https://openrouter.ai/api/v1');
  assert.equal(c.apiKey, 'sk-or-v1-' + HEX64);
  assert.equal(c.model, 'openrouter/free');
});

test('openrouter model alone triggers key prefix', () => {
  const c = normalizeLlmConfig({ LLM_API_KEY: HEX64, LLM_BASE_URL: '', LLM_MODEL: 'openrouter/free' });
  assert.equal(c.apiKey, 'sk-or-v1-' + HEX64);
});

test('other providers unchanged (Gemini), no prefix added', () => {
  const c = normalizeLlmConfig({ LLM_API_KEY: 'gemini-key-123', LLM_BASE_URL: 'https://generativelanguage.googleapis.com/v1beta/openai/', LLM_MODEL: 'gemini-flash-latest' });
  assert.equal(c.baseUrl, 'https://generativelanguage.googleapis.com/v1beta/openai');
  assert.equal(c.apiKey, 'gemini-key-123');
  assert.equal(c.model, 'gemini-flash-latest');
});

test('defaults when unset', () => {
  const c = normalizeLlmConfig({});
  assert.equal(c.baseUrl, 'https://api.openai.com/v1');
  assert.equal(c.model, 'gpt-4o-mini');
  assert.equal(c.apiKey, '');
});
