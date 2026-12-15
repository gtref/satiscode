const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const VENV_CANDIDATES = ['.venv', 'venv', 'env', '.env', 'virtualenv'];
const PYTHON_ENV_KEYS = ['VIRTUAL_ENV', 'PYTHONPATH', 'PYTHONHOME', 'CONDA_PREFIX', 'PIP_INDEX_URL', 'PYTHONDONTWRITEBYTECODE', 'PYTHONUNBUFFERED'];

function getPythonExecutableInDir(dirPath) {
  const candidates = process.platform === 'win32'
    ? [path.join(dirPath, 'Scripts', 'python.exe'), path.join(dirPath, 'python.exe')]
    : [path.join(dirPath, 'bin', 'python3'), path.join(dirPath, 'bin', 'python')];
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function findPythonEnvDirectory(workspacePath) {
  if (!workspacePath || !fs.existsSync(workspacePath)) return null;
  for (const name of VENV_CANDIDATES) {
    const candidate = path.join(workspacePath, name);
    try {
      if (fs.statSync(candidate).isDirectory()) {
        const executable = getPythonExecutableInDir(candidate);
        if (executable) return { folderName: name, folderPath: candidate, executable };
      }
    } catch {
      // Ignore unreadable candidate directories.
    }
  }
  return null;
}

function parseDotEnv(content) {
  const entries = [];
  for (const rawLine of String(content || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    entries.push({ key, value, source: '.env' });
  }
  return entries;
}

function collectPythonEnvVars(workspacePath, envDir, processEnv = process.env) {
  const vars = [];
  const seen = new Set();

  const dotEnvPath = path.join(workspacePath, '.env');
  try {
    if (fs.existsSync(dotEnvPath) && fs.statSync(dotEnvPath).isFile()) {
      for (const entry of parseDotEnv(fs.readFileSync(dotEnvPath, 'utf8'))) {
        vars.push(entry);
        seen.add(entry.key);
      }
    }
  } catch {
    // Ignore unreadable .env files.
  }

  if (envDir && !seen.has('VIRTUAL_ENV')) {
    vars.push({ key: 'VIRTUAL_ENV', value: envDir.folderPath, source: 'workspace' });
    seen.add('VIRTUAL_ENV');
  }

  for (const key of PYTHON_ENV_KEYS) {
    if (!seen.has(key) && processEnv[key]) {
      vars.push({ key, value: processEnv[key], source: 'system' });
      seen.add(key);
    }
  }

  return vars;
}

function runExec(executor, command, args, cwd) {
  return new Promise((resolve) => {
    executor(command, args, { cwd, timeout: 5000 }, (error, stdout = '', stderr = '') => {
      resolve({ ok: !error, stdout: String(stdout).trim(), stderr: String(stderr).trim() });
    });
  });
}

async function inspectPythonEnvironment(workspacePath, options = {}) {
  if (!workspacePath || !path.isAbsolute(workspacePath)) {
    return {
      ok: false,
      error: 'A valid workspace path is required.',
      envFolder: null,
      pythonVersion: null,
      envVars: [],
      packages: []
    };
  }

  const resolvedWorkspace = path.resolve(workspacePath);
  const executor = options.executor || execFile;
  const envDir = findPythonEnvDirectory(resolvedWorkspace);
  const envVars = collectPythonEnvVars(resolvedWorkspace, envDir, options.processEnv);
  const pythonCommand = envDir?.executable || (process.platform === 'win32' ? 'python' : 'python3');

  let pythonVersion = null;
  const versionResult = await runExec(executor, pythonCommand, ['--version'], resolvedWorkspace);
  if (versionResult.ok) {
    pythonVersion = versionResult.stdout || versionResult.stderr || null;
  } else if (!envDir && process.platform !== 'win32') {
    const fallbackResult = await runExec(executor, 'python', ['--version'], resolvedWorkspace);
    if (fallbackResult.ok) pythonVersion = fallbackResult.stdout || fallbackResult.stderr || null;
  }

  let packages = [];
  if (pythonVersion) {
    const pipResult = await runExec(executor, pythonCommand, ['-m', 'pip', 'list', '--format=json'], resolvedWorkspace);
    if (pipResult.ok && pipResult.stdout) {
      try {
        const parsed = JSON.parse(pipResult.stdout);
        if (Array.isArray(parsed)) {
          packages = parsed
            .filter((pkg) => pkg && typeof pkg.name === 'string')
            .slice(0, 100)
            .map((pkg) => ({ name: pkg.name, version: String(pkg.version || '') }));
        }
      } catch {
        packages = [];
      }
    }
  }

  return {
    ok: true,
    workspace: resolvedWorkspace,
    envFolder: envDir ? envDir.folderPath : null,
    pythonExecutable: envDir ? envDir.executable : pythonVersion ? pythonCommand : null,
    pythonVersion,
    envVars,
    packages
  };
}

module.exports = {
  VENV_CANDIDATES,
  findPythonEnvDirectory,
  parseDotEnv,
  collectPythonEnvVars,
  inspectPythonEnvironment
};
