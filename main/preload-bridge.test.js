const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const rootDir = path.resolve(__dirname, '..');

function loadPreloadApi() {
  const invocations = [];
  let api = null;
  const context = vm.createContext({
    console,
    addEventListener() {},
    require(id) {
      if (id === 'electron') return {
        contextBridge: { exposeInMainWorld: (name, value) => { if (name === 'api') api = value; } },
        ipcRenderer: {
          invoke: (...args) => { invocations.push(args); return Promise.resolve(); },
          send() {},
          on() {}
        }
      };
      if (id === 'highlight.js') return { getLanguage: () => null, highlight: () => ({ value: '' }) };
      if (id === './UI/git_sidebar/gitui') return { GitUi: class {} };
      return require(id);
    }
  });
  vm.runInContext(fs.readFileSync(path.join(rootDir, 'preload.js'), 'utf8'), context);
  return { api, invocations };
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
