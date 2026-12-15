const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function createHarness({ kill = () => false, platform = process.platform, setTimer = setTimeout, now = Date.now } = {}) {
  const children = [];
  let recordChild;
  const spawned = new Promise((resolve) => { recordChild = resolve; });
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
    Buffer, console, clearTimeout,
    process: { platform, env: process.env, kill },
    setTimeout: setTimer,
    Date: { now },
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
          child.pid = 123 + children.length;
          child.exitCode = null;
          child.signalCode = null;
          child.stdin = new EventEmitter();
          child.stdin.destroyed = false;
          child.stdin.writes = [];
          child.stdin.write = function (input, callback) {
            this.writes.push(input);
            callback();
          };
          child.kill = (signal) => {
            child.signalCode = signal;
            return true;
          };
          children.push(child);
          recordChild(child);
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
    spawned,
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
  const child = await harness.spawned;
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
  const child = await harness.spawned;
  child.emit('spawn');
  await starting;

  await harness.invoke('terminal:write', 'echo hello');
  assert.deepEqual(child.stdin.writes, [`echo hello${process.platform === 'win32' ? '\r\n' : '\n'}`]);

  child.exitCode = 0;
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

test('integrated terminal rejects asynchronous input errors and reports recovery once', async () => {
  const harness = createHarness();
  const starting = harness.invoke('terminal:start', process.cwd());
  const child = await harness.spawned;
  child.emit('spawn');
  await starting;

  child.stdin.write = (_input, callback) => {
    queueMicrotask(() => {
      const error = Object.assign(new Error('broken pipe'), { code: 'EPIPE' });
      callback(error);
      child.stdin.emit('error', error);
    });
  };
  await assert.rejects(harness.invoke('terminal:write', 'echo hello'), /broken pipe/);
  assert.deepEqual(harness.messages, [['terminal:error', 'broken pipe']]);
  assert.throws(() => harness.invoke('terminal:write', 'echo later'), /not running/i);
});

test('POSIX terminal shutdown signals the group and escalates if a descendant remains', async () => {
  const signals = [];
  let clock = 0;
  let groupAlive = true;
  const harness = createHarness({
    platform: 'linux',
    now: () => clock,
    setTimer: (callback, delay) => {
      clock += delay;
      queueMicrotask(callback);
    },
    kill: (pid, signal) => {
      if (signal !== 0) signals.push([pid, signal]);
      if (signal === 'SIGKILL') groupAlive = false;
      return groupAlive;
    }
  });
  const starting = harness.invoke('terminal:start', process.cwd());
  const child = await harness.spawned;
  child.emit('spawn');
  await starting;
  assert.equal(child.options.detached, true);

  child.exitCode = 0;
  child.emit('exit', 0, null);
  assert.deepEqual(signals, [[-child.pid, 'SIGTERM']]);
  assert.throws(() => harness.invoke('terminal:write', 'echo later'), /not running/i);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(signals, [[-child.pid, 'SIGTERM'], [-child.pid, 'SIGKILL']]);
});
