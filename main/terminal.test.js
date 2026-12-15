const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function createHarness() {
  const children = [];
  const handlers = new Map();
  const listeners = new Map();
  const messages = [];
  const event = {
    sender: {
      isDestroyed: () => false,
      send: (...message) => messages.push(message)
    }
  };
  const context = vm.createContext({
    Buffer, console, process, setTimeout, clearTimeout,
    __dirname: path.resolve(__dirname, '..'),
    require(id) {
      if (id === 'electron') return {
        app: { whenReady: () => ({ then() {} }), on() {} },
        ipcMain: {
          handle: (name, handler) => handlers.set(name, handler),
          on: (name, listener) => listeners.set(name, listener)
        }
      };
      if (id === 'child_process') return {
        spawn(command, args, options) {
          const child = new EventEmitter();
          child.command = command;
          child.args = args;
          child.options = options;
          child.stdout = new EventEmitter();
          child.stderr = new EventEmitter();
          child.stdin = {
            destroyed: false,
            writes: [],
            write(input) { this.writes.push(input); }
          };
          child.kill = () => { child.killed = true; };
          children.push(child);
          return child;
        }
      };
      if (id === 'electron-updater') return { autoUpdater: { on() {} } };
      if (id === './main/git-service') return { runGitRequest() {} };
      if (id === './main/settings-manager') return { SettingsManager: class {} };
      return require(id);
    }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8'), context);
  return {
    children,
    handlers,
    listeners,
    messages,
    event,
    invoke: (name, ...args) => handlers.get(name)(event, ...args)
  };
}

test('integrated terminal starts in the workspace and streams shell output', async () => {
  const harness = createHarness();
  const workingDirectory = process.cwd();
  const starting = harness.invoke('terminal:start', workingDirectory);
  await new Promise((resolve) => setImmediate(resolve));
  const child = harness.children[0];
  child.emit('spawn');
  const result = await starting;

  const expectedCommand = process.platform === 'win32'
    ? process.env.ComSpec || 'cmd.exe'
    : process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
  const expectedArgs = process.platform === 'win32' ? ['/Q'] : ['-i'];
  assert.equal(result.workingDirectory, workingDirectory);
  assert.equal(child.command, expectedCommand);
  assert.deepEqual(JSON.parse(JSON.stringify(child.args)), expectedArgs);
  assert.equal(child.options.cwd, workingDirectory);
  assert.deepEqual(JSON.parse(JSON.stringify(child.options.stdio)), ['pipe', 'pipe', 'pipe']);
  assert.equal(child.options.windowsHide, true);

  child.stdout.emit('data', Buffer.from('terminal ready\r\n'));
  assert.deepEqual(harness.messages, [['terminal:output', 'terminal ready\r\n']]);
});

test('integrated terminal writes commands and reports process exit', async () => {
  const harness = createHarness();
  const starting = harness.invoke('terminal:start', process.cwd());
  await new Promise((resolve) => setImmediate(resolve));
  const child = harness.children[0];
  child.emit('spawn');
  await starting;

  await harness.invoke('terminal:write', 'echo hello');
  assert.deepEqual(child.stdin.writes, [`echo hello${process.platform === 'win32' ? '\r\n' : '\n'}`]);

  child.emit('exit', 0, null);
  assert.deepEqual(JSON.parse(JSON.stringify(harness.messages.at(-1))), ['terminal:exit', { code: 0, signal: null }]);
  assert.throws(() => harness.invoke('terminal:write', 'echo later'), /not running/i);
});

test('integrated terminal rejects invalid workspace directories without spawning a process', async () => {
  const harness = createHarness();

  await assert.rejects(harness.invoke('terminal:start', ''), /workspace directory is required/i);
  await assert.rejects(harness.invoke('terminal:start', __filename), /not a directory/i);
  assert.equal(harness.children.length, 0);
});
