const assert = require('node:assert/strict');
const test = require('node:test');

const { NodeSidebar } = require('./node-sidebar');

function createFakeContainer() {
  const createEl = (tag) => ({
    tagName: tag.toUpperCase(),
    children: [],
    dataset: {},
    className: '',
    textContent: '',
    ownerDocument: null,
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    addEventListener() {}
  });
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

test('NodeSidebar renders Node.js and npm views', async () => {
  const nodeContainer = createFakeContainer();
  const npmContainer = createFakeContainer();
  const inspectNode = async () => ({
    ok: true,
    nodeVersion: 'v22.0.0',
    npmVersion: '10.9.0',
    packageName: 'satiscode',
    scripts: [{ name: 'start', command: 'electron .' }],
    dependencies: [{ name: 'monaco-editor', version: '0.58.0' }]
  });

  const nodeSidebar = new NodeSidebar(nodeContainer, { mode: 'node', inspectNode });
  const npmSidebar = new NodeSidebar(npmContainer, { mode: 'npm', inspectNode });
  await Promise.all([nodeSidebar.setWorkspace('/proj'), npmSidebar.setWorkspace('/proj')]);

  const nodeText = collectText(nodeContainer);
  assert.match(nodeText, /Node: v22\.0\.0/);
  assert.match(nodeText, /monaco-editor/);

  const npmText = collectText(npmContainer);
  assert.match(npmText, /npm: 10\.9\.0/);
  assert.match(npmText, /start/);
});
