const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function extractFunction(name) {
  const match = new RegExp(`(?:async )?function ${name}\\(`).exec(html);
  assert.ok(match, `index.html should define ${name}()`);
  let depth = 0;
  for (let index = html.indexOf('{', match.index); index < html.length; index++) {
    if (html[index] === '{') depth++;
    else if (html[index] === '}' && --depth === 0) return html.slice(match.index, index + 1);
  }
  throw new Error(`Could not find the end of ${name}()`);
}

class FakeElement {
  constructor() {
    this.children = [];
    this.dataset = {};
    this.hidden = false;
    this.className = '';
    this.title = '';
    this.text = '';
    this.clickListeners = [];
  }
  set innerHTML(value) { if (value === '') this.children = []; }
  set textContent(value) { this.text = value; }
  get textContent() { return this.text + this.children.map((child) => child.textContent).join(''); }
  append(...elements) { this.children.push(...elements); }
  appendChild(element) { this.children.push(element); }
  addEventListener(type, listener) { if (type === 'click') this.clickListeners.push(listener); }
  async click() { for (const listener of this.clickListeners) await listener(); }
}

// Runs the file tree functions from index.html against an in-memory folder listing.
function createTree(directories, separator) {
  const treeRoot = new FakeElement();
  const gitWorkspaces = [];
  const context = vm.createContext({
    currentDirectory: null,
    document: { getElementById: () => treeRoot, createElement: () => new FakeElement() },
    window: {
      getChevronIcon: () => '',
      getFolderIcon: () => '',
      getFileIcon: () => '',
      api: {
        listDirectory: async (directoryPath) => (directories[directoryPath] || []).map((name) => ({
          name,
          path: `${directoryPath}${separator}${name}`,
          isDirectory: `${directoryPath}${separator}${name}` in directories
        })),
        readFile: async (filePath) => ({ path: filePath, content: '' }),
        setGitWorkspace: async (workspace) => { gitWorkspaces.push(workspace); }
      }
    },
    tabManager: { getTabByFilePath: () => null, setActive() {}, openTab() {} },
    monaco: { Uri: { file: (filePath) => filePath }, editor: { getModel: () => null, createModel: () => ({}) } },
    activeLanguage: () => 'plaintext'
  });
  const names = ['renderDirectory', 'refreshFileTree', 'isInsideDirectory', 'openLoadedFile'];
  vm.runInContext(`${names.map(extractFunction).join('\n')}\nObject.assign(globalThis, { ${names.join(', ')} });`, context);

  const rows = (element = treeRoot, depth = 0) => element.children.flatMap((child) => {
    if (child.className === 'tree-entry') return [`${'  '.repeat(depth)}${child.textContent}`];
    return child.className === 'tree-children' && !child.hidden ? rows(child, depth + 1) : [];
  });
  const findRow = (name, element = treeRoot) => {
    for (const child of element.children) {
      if (child.className === 'tree-entry' && child.textContent === name) return child;
      const found = findRow(name, child);
      if (found) return found;
    }
    return null;
  };

  return { context, gitWorkspaces, rows, click: (name) => findRow(name).click() };
}

test('opening a file inside the open folder keeps the tree root and expanded folders', async () => {
  const tree = createTree({
    '/work/app': ['src', 'README.md'],
    '/work/app/src': ['deep', 'main.py'],
    '/work/app/src/deep': ['inner.py']
  }, '/');

  await tree.context.refreshFileTree('/work/app');
  await tree.click('src');
  const expanded = ['app', '  src', '    deep', '    main.py', '  README.md'];
  assert.deepEqual(tree.rows(), expanded);

  await tree.click('main.py');

  assert.deepEqual(tree.rows(), expanded);
  assert.equal(tree.context.currentDirectory, '/work/app');
  assert.deepEqual(tree.gitWorkspaces, ['/work/app']);
});

test('Windows paths inside the open folder keep the tree root', async () => {
  const tree = createTree({
    'C:\\work\\app': ['src'],
    'C:\\work\\app\\src': ['main.py']
  }, '\\');

  await tree.context.refreshFileTree('C:\\work\\app');
  await tree.click('src');
  await tree.click('main.py');
  await tree.context.openLoadedFile({ path: 'c:\\Work\\App\\src\\main.py', content: '' });

  assert.deepEqual(tree.rows(), ['app', '  src', '    main.py']);
  assert.equal(tree.context.currentDirectory, 'C:\\work\\app');
});

test('opening a file outside the open folder browses that file\'s folder', async () => {
  const tree = createTree({
    '/work/app': ['main.py'],
    '/work/app-old': ['legacy.py']
  }, '/');

  await tree.context.openLoadedFile({ path: '/work/app/main.py', content: '' });
  assert.deepEqual(tree.rows(), ['app', '  main.py']);

  await tree.context.openLoadedFile({ path: '/work/app-old/legacy.py', content: '' });
  assert.deepEqual(tree.rows(), ['app-old', '  legacy.py']);
  assert.equal(tree.context.currentDirectory, '/work/app-old');
});
