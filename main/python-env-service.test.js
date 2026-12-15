const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { parseDotEnv, findPythonEnvDirectory, inspectPythonEnvironment } = require('./python-env-service');

test('parseDotEnv parses key/value pairs and ignores comments', () => {
  const entries = parseDotEnv('# comment\nDEBUG="true"\nPYTHONPATH=./src\nEMPTY=\n');
  assert.deepEqual(entries, [
    { key: 'DEBUG', value: 'true', source: '.env' },
    { key: 'PYTHONPATH', value: './src', source: '.env' },
    { key: 'EMPTY', value: '', source: '.env' }
  ]);
});

test('findPythonEnvDirectory detects workspace venv folder', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'satiscode-py-env-'));
  try {
    const venvDir = path.join(tempDir, '.venv');
    const binDir = path.join(venvDir, process.platform === 'win32' ? 'Scripts' : 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const exePath = path.join(binDir, process.platform === 'win32' ? 'python.exe' : 'python');
    fs.writeFileSync(exePath, '');

    const found = findPythonEnvDirectory(tempDir);
    assert.equal(found.folderName, '.venv');
    assert.equal(found.executable, exePath);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('inspectPythonEnvironment collects .env variables, python version, and packages', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'satiscode-py-inspect-'));
  try {
    fs.writeFileSync(path.join(tempDir, '.env'), 'API_KEY=secret\nMODE=dev\n');
    const result = await inspectPythonEnvironment(tempDir, {
      processEnv: { PYTHONPATH: '/custom/lib' },
      executor: (_cmd, args, _opts, cb) => {
        if (args[0] === '--version') cb(null, 'Python 3.12.1', '');
        else cb(null, JSON.stringify([{ name: 'pytest', version: '8.0.0' }]), '');
      }
    });

    assert.equal(result.ok, true);
    assert.equal(result.pythonVersion, 'Python 3.12.1');
    assert.deepEqual(result.packages, [{ name: 'pytest', version: '8.0.0' }]);
    assert.ok(result.envVars.some((entry) => entry.key === 'API_KEY' && entry.value === 'secret'));
    assert.ok(result.envVars.some((entry) => entry.key === 'PYTHONPATH' && entry.value === '/custom/lib'));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
