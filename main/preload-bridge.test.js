const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const rootDir = path.resolve(__dirname, '..');

function loadPreloadApi() {
  const invocations = [];
  const sent = [];
  const listeners = [];
  let api = null;
  const context = vm.createContext({
    console,
    addEventListener() {},
    require(id) {
      if (id === 'electron') return {
        contextBridge: { exposeInMainWorld: (name, value) => { if (name === 'api') api = value; } },
        ipcRenderer: {
          invoke: (...args) => { invocations.push(args); return Promise.resolve(); },
          send: (...args) => sent.push(args),
          on: (...args) => listeners.push(args)
        }
      };
      if (id === 'highlight.js') return { getLanguage: () => null, highlight: () => ({ value: '' }) };
      if (id === './UI/git_sidebar/gitui') return { GitUi: class {} };
      if (id === './UI/node_sidebar/node-sidebar') return { NodeSidebar: class {} };
      if (id === './UI/Python_Sidebar/python-sidebar') return { PythonSidebar: class {} };
      return require(id);
    }
  });
  vm.runInContext(fs.readFileSync(path.join(rootDir, 'preload.js'), 'utf8'), context);
  return { api, invocations, sent, listeners };
}

test('preload exposes every window.api method the renderer calls', () => {
  const { api } = loadPreloadApi();
  const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  const used = [...new Set([...html.matchAll(/window\.api\.([A-Za-z_$][\w$]*)/g)].map((match) => match[1]))];

  assert.ok(used.length > 0, 'index.html should call window.api');
  const missing = used.filter((name) => typeof api[name] !== 'function');
  assert.deepEqual(missing, []);
});

test('setLanguage forwards the selected interface language to the main process', async () => {
  const { api, invocations } = loadPreloadApi();

  await api.setLanguage('es');

  assert.deepEqual(invocations, [['settings:setLanguage', 'es']]);
});

test('generic LSP bridge starts, sends to, and subscribes to a registered server', async () => {
  const { api, invocations, sent, listeners } = loadPreloadApi();
  const callback = () => {};

  await api.startLanguageServer('satisscript', 'C:\\workspace');
  api.sendLanguageServerMessage('satisscript', { jsonrpc: '2.0', method: 'initialized' });
  api.stopLanguageServer('satisscript');
  api.onLanguageServerMessage('satisscript', callback);
  api.onLanguageServerError('satisscript', callback);

  assert.deepEqual(invocations, [['satisscript:start', 'C:\\workspace']]);
  assert.deepEqual(sent.slice(0, 2), [
    ['satisscript:message', { jsonrpc: '2.0', method: 'initialized' }],
    ['satisscript:stop']
  ]);
  assert.equal(listeners[0][0], 'satisscript:message');
  assert.equal(listeners[1][0], 'satisscript:error');
});

test('integrated terminal starts, accepts input, and forwards output subscriptions', async () => {
  const { api, invocations, listeners } = loadPreloadApi();
  const callback = () => {};

  await api.startTerminal('C:\\workspace');
  await api.writeTerminal('echo hello');
  api.onTerminalOutput(callback);
  api.onTerminalError(callback);
  api.onTerminalExit(callback);

  assert.deepEqual(invocations, [
    ['terminal:start', 'C:\\workspace'],
    ['terminal:write', 'echo hello']
  ]);
  assert.deepEqual(listeners.map(([channel]) => channel), [
    'terminal:output',
    'terminal:error',
    'terminal:exit'
  ]);
});
