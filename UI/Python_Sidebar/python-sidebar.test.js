const assert = require('node:assert/strict');
const test = require('node:test');

const { PythonSidebar } = require('./python-sidebar');

function createFakeContainer() {
  const createEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      children: [],
      dataset: {},
      className: '',
      textContent: '',
      listeners: new Map(),
      ownerDocument: null,
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = [...nodes]; },
      addEventListener(type, fn) { this.listeners.set(type, fn); }
    };
    return el;
  };
  const doc = { createElement: (tag) => { const el = createEl(tag); el.ownerDocument = doc; return el; } };
  const container = createEl('div');
  container.ownerDocument = doc;
  return container;
}

function collectText(node) {
  let out = node.textContent || '';
  for (const child of node.children || []) out += ' ' + collectText(child);
  return out;
}

test('PythonSidebar renders environment variables, packages, and Pyright diagnostics', async () => {
  const container = createFakeContainer();
  const sidebar = new PythonSidebar(container, {
    inspectEnv: async () => ({
      ok: true,
      envFolder: '/proj/.venv',
      pythonVersion: 'Python 3.12.0',
      envVars: [{ key: 'VIRTUAL_ENV', value: '/proj/.venv' }],
      packages: [{ name: 'flask', version: '3.0.0' }]
    })
  });

  await sidebar.setWorkspace('/proj');
  sidebar.setWarnings([
    { severity: 2, message: 'Unused import "os"', range: { start: { line: 0, character: 7 } } }
  ]);

  const text = collectText(container);
  assert.match(text, /Python 3\.12\.0/);
  assert.match(text, /VIRTUAL_ENV/);
  assert.match(text, /flask/);
  assert.match(text, /Unused import "os" \(1:8\)/);
});
