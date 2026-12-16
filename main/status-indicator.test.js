const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const rootDir = path.resolve(__dirname, '..');

test('style1.css defines all status indicator CSS variables and states', () => {
  const css = fs.readFileSync(path.join(rootDir, 'styles', 'style1.css'), 'utf8');
  for (const token of ['--status-starting:', '--status-operational:', '--status-warning:', '--status-error:', '--status-offline:']) {
    assert.ok(css.includes(token), `Missing CSS variable ${token}`);
  }
  for (const state of ['starting', 'operational', 'warning', 'error', 'offline']) {
    assert.ok(css.includes(`#ideStatus[data-state="${state}"]::before`), `Missing state rule for ${state}`);
  }
});

test('index.html implements conditional setSatiscodeStatus and details dropdown', () => {
  const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  assert.match(html, /function setSatiscodeStatus\(state, message, details = ''\)/);
  assert.ok(html.includes('id="ideStatusDetails"'));
  assert.ok(html.includes("validStates.has(state)"));
});
