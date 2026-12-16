const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { parseNodeConfig, readNodeConfig, inspectNodeWorkspace } = require('./config-manager');

test('parseNodeConfig reads boolean node flag safely', () => {
  assert.deepEqual(parseNodeConfig('{"node": true}'), { node: true });
  assert.deepEqual(parseNodeConfig('{"node": false}'), { node: false });
  assert.deepEqual(parseNodeConfig('{"node": "true"}'), { node: false });
  assert.deepEqual(parseNodeConfig('not-json'), { node: false });
});

test('readNodeConfig reads first existing config.json', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'satiscode-node-cfg-'));
  try {
    const missing = path.join(tempDir, 'missing.json');
    const configPath = path.join(tempDir, 'config.json');
    fs.writeFileSync(configPath, '{"node": true}\n');
    assert.deepEqual(readNodeConfig([missing, configPath]), { node: true });
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('inspectNodeWorkspace reads node/npm versions and workspace package.json', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'satiscode-node-ws-'));
  try {
    fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify({
      name: 'demo-app',
      scripts: { test: 'node --test', build: 'tsc' },
      dependencies: { express: '^5.0.0' }
    }));

    const info = await inspectNodeWorkspace(tempDir, {
      executor: (cmd, _args, _opts, cb) => {
        if (cmd === 'node') cb(null, 'v22.0.0', '');
        else cb(null, '10.9.0', '');
      }
    });

    assert.equal(info.nodeVersion, 'v22.0.0');
    assert.equal(info.npmVersion, '10.9.0');
    assert.equal(info.packageName, 'demo-app');
    assert.deepEqual(info.scripts, [
      { name: 'test', command: 'node --test' },
      { name: 'build', command: 'tsc' }
    ]);
    assert.deepEqual(info.dependencies, [{ name: 'express', version: '^5.0.0' }]);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
