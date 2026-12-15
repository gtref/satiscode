const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

function parseNodeConfig(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { node: false };
    }
    return { node: parsed.node === true };
  } catch {
    return { node: false };
  }
}

function readNodeConfig(configPaths = []) {
  for (const configPath of configPaths) {
    if (!configPath) continue;
    try {
      if (fs.existsSync(configPath) && fs.statSync(configPath).isFile()) {
        return parseNodeConfig(fs.readFileSync(configPath, 'utf8'));
      }
    } catch {
      // Try next config location.
    }
  }
  return { node: false };
}

function runCommand(executor, command, args, cwd) {
  return new Promise((resolve) => {
    executor(command, args, { cwd, timeout: 5000, shell: process.platform === 'win32' }, (error, stdout = '', stderr = '') => {
      resolve({ ok: !error, stdout: String(stdout).trim(), stderr: String(stderr).trim() });
    });
  });
}

async function inspectNodeWorkspace(workspacePath, options = {}) {
  const executor = options.executor || execFile;
  const cwd = workspacePath && path.isAbsolute(workspacePath) ? path.resolve(workspacePath) : process.cwd();

  const [nodeResult, npmResult] = await Promise.all([
    runCommand(executor, 'node', ['--version'], cwd),
    runCommand(executor, 'npm', ['--version'], cwd)
  ]);

  let packageName = null;
  let scripts = [];
  let dependencies = [];

  const pkgPath = path.join(cwd, 'package.json');
  try {
    if (fs.existsSync(pkgPath) && fs.statSync(pkgPath).isFile()) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      packageName = typeof pkg.name === 'string' ? pkg.name : null;
      if (pkg.scripts && typeof pkg.scripts === 'object') {
        scripts = Object.entries(pkg.scripts).map(([name, command]) => ({ name, command: String(command) }));
      }
      const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      dependencies = Object.entries(allDeps).map(([name, version]) => ({ name, version: String(version) }));
    }
  } catch {
    // Ignore malformed workspace package.json.
  }

  return {
    ok: true,
    nodeVersion: nodeResult.ok ? nodeResult.stdout : null,
    npmVersion: npmResult.ok ? npmResult.stdout : null,
    packageName,
    scripts,
    dependencies
  };
}

module.exports = {
  parseNodeConfig,
  readNodeConfig,
  inspectNodeWorkspace
};
