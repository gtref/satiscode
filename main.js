process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';
const { app, BrowserWindow, ipcMain, dialog, Menu } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { runGitRequest } = require('./main/git-service');
const { SettingsManager } = require('./main/settings-manager');

let clangdProcess = null;
let clangdBuffer = Buffer.alloc(0);
let isQuitting = false;
let pyrightProcess = null;
let pyrightBuffer = Buffer.alloc(0);
const lspServers = new Map();
const lspServerProcesses = new Map();
const lspServerBuffers = new Map();
let settingsManager = null;
let terminalProcess = null;
let terminalSender = null;
let terminalStopping = null;
const terminalStopTimeout = 1000;

// Auto-updater setup (disabled in development)
if (app.isPackaged) {
  autoUpdater.autoDownload = true;

  function sendUpdaterStatus(status, details = {}) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('updater:status', { status, ...details });
    }
  }

  autoUpdater.on('checking-for-update', () => sendUpdaterStatus('checking'));
  autoUpdater.on('update-available', (info) => sendUpdaterStatus('available', { version: info.version }));
  autoUpdater.on('update-not-available', () => sendUpdaterStatus('not-available'));
  autoUpdater.on('error', (err) => sendUpdaterStatus('error', { message: err == null ? 'unknown' : err.message }));
  autoUpdater.on('download-progress', (progress) => {
    sendUpdaterStatus('downloading', {
      percent: progress.percent,
      bytesPerSecond: progress.bytesPerSecond,
      transferred: progress.transferred,
      total: progress.total
    });
  });
  autoUpdater.on('update-downloaded', (info) => {
  sendUpdaterStatus('downloaded', { version: info.version });
  const result = dialog.showMessageBoxSync({
    type: 'question',
    buttons: ['Restart', 'Later'],
    defaultId: 0,
    cancelId: 1,
    title: 'Update Ready',
    message: `Version ${info.version} has been downloaded. Restart to install?`
  });
  if (result === 0) {
    autoUpdater.quitAndInstall();
  }
});
}


// IPC handlers
ipcMain.handle('updater:check', () => {
  autoUpdater.checkForUpdates();
});
ipcMain.handle('updater:download', () => {
  autoUpdater.downloadUpdate();
});
ipcMain.handle('updater:quitAndInstall', () => {
  autoUpdater.quitAndInstall();
});


function sendToClangd(message) {
  if (!clangdProcess || clangdProcess.stdin.destroyed) return;
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii');
  clangdProcess.stdin.write(Buffer.concat([header, body]));
}

function sendToPyright(message) {
  if (!pyrightProcess || pyrightProcess.stdin.destroyed) return;
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii');
  pyrightProcess.stdin.write(Buffer.concat([header, body]));
}

function sendToLspServer(serverId, message) {
  const child = lspServerProcesses.get(serverId);
  if (!child || child.stdin.destroyed) return;
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii');
  child.stdin.write(Buffer.concat([header, body]));
}


function sendToRenderer(event, channel, ...args) {
  if (!event.sender.isDestroyed()) event.sender.send(channel, ...args);
}

function stopClangd() {
  if (clangdProcess) clangdProcess.kill();
  clangdProcess = null;
  clangdBuffer = Buffer.alloc(0);
}

function stopPyright() {
  if (pyrightProcess) pyrightProcess.kill();
  pyrightProcess = null;
  pyrightBuffer = Buffer.alloc(0);
}

function stopLspServer(serverId) {
  const child = lspServerProcesses.get(serverId);
  if (child) child.kill();
  lspServerProcesses.delete(serverId);
  lspServerBuffers.delete(serverId);
}

function stopTerminal() {
  if (terminalStopping) return terminalStopping;
  const child = terminalProcess;
  if (!child) return;

  const windows = process.platform === 'win32';
  function signal(signalName) {
    if (!child.pid) return false;
    try {
      // POSIX shells run in their own process group, so commands receive the signal too.
      if (!windows) return process.kill(-child.pid, signalName);
      if (child.exitCode !== null || child.signalCode !== null) return false;
      return signalName === 0 || child.kill(signalName);
    } catch (error) {
      if (error.code === 'ESRCH') return false;
      console.warn('Unable to signal the integrated terminal:', error);
      return true;
    }
  }

  async function waitForTermination() {
    const deadline = Date.now() + terminalStopTimeout;
    while (signal(0)) {
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return true;
  }

  terminalStopping = (async () => {
    if (signal('SIGTERM') && !(await waitForTermination())) {
      signal('SIGKILL');
      await waitForTermination();
    }
  })().finally(() => {
    terminalProcess = null;
    terminalSender = null;
    terminalStopping = null;
  });
  return terminalStopping;
}

function recoverTerminal(child, error) {
  if (terminalProcess !== child || terminalStopping) return;
  if (!terminalSender.isDestroyed()) terminalSender.send('terminal:error', error.message);
  void stopTerminal();
}

function findProjectRoot(startPath) {
  let currentPath = path.resolve(startPath || process.cwd());
  while (true) {
    if (['compile_commands.json', '.clangd', '.git'].some((entry) => fs.existsSync(path.join(currentPath, entry)))) {
      return currentPath;
    }
    const parentPath = path.dirname(currentPath);
    if (parentPath === currentPath) return path.resolve(startPath || process.cwd());
    currentPath = parentPath;
  }
}

function findPythonProjectRoot(startPath) {
  let currentPath = path.resolve(startPath || process.cwd());
  while (true) {
    if (['pyproject.toml', 'pyrightconfig.json', 'setup.py', 'requirements.txt', '.git'].some((entry) => fs.existsSync(path.join(currentPath, entry)))) {
      return currentPath;
    }
    const parentPath = path.dirname(currentPath);
    if (parentPath === currentPath) return path.resolve(startPath || process.cwd());
    currentPath = parentPath;
  }
}

function gracefulStopClangd() {
  if (!clangdProcess) return Promise.resolve();
  const processToStop = clangdProcess;
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (clangdProcess === processToStop) stopClangd();
      resolve();
    };
    const timeout = setTimeout(finish, 1000);
    processToStop.once('exit', finish);
    sendToClangd({ jsonrpc: '2.0', id: Date.now(), method: 'shutdown', params: null });
    setTimeout(() => {
      if (!settled && !processToStop.killed) {
        sendToClangd({ jsonrpc: '2.0', method: 'exit', params: null });
      }
    }, 250);
  });
}

function gracefulStopPyright() {
  if (!pyrightProcess) return Promise.resolve();
  const processToStop = pyrightProcess;
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (pyrightProcess === processToStop) stopPyright();
      resolve();
    };
    const timeout = setTimeout(finish, 1000);
    processToStop.once('exit', finish);
    sendToPyright({ jsonrpc: '2.0', id: Date.now(), method: 'shutdown', params: null });
    setTimeout(() => {
      if (!settled && !processToStop.killed) {
        sendToPyright({ jsonrpc: '2.0', method: 'exit', params: null });
      }
    }, 250);
  });
}

function gracefulStopLspServer(serverId) {
  const processToStop = lspServerProcesses.get(serverId);
  if (!processToStop) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (lspServerProcesses.get(serverId) === processToStop) stopLspServer(serverId);
      resolve();
    };
    const timeout = setTimeout(finish, 1000);
    processToStop.once('exit', finish);
    sendToLspServer(serverId, { jsonrpc: '2.0', id: Date.now(), method: 'shutdown', params: null });
    setTimeout(() => {
      if (!settled && !processToStop.killed) {
        sendToLspServer(serverId, { jsonrpc: '2.0', method: 'exit', params: null });
      }
    }, 250);
  });
}

function getClangdPath() {
  const isWin = process.platform === 'win32';
  const clangdExecutable = isWin ? 'clangd.exe' : 'clangd';
  const baseDir = app.isPackaged ? process.resourcesPath : __dirname;
  return path.join(baseDir, 'bin', clangdExecutable);
}

function getPyrightPath() {
  const baseDir = app.isPackaged ? process.resourcesPath : __dirname;
  return path.join(baseDir, 'PythonLSP', 'pyright-langserver.js');
}

function startClangd(event, rootPath) {
  stopClangd();
  const projectRoot = findProjectRoot(rootPath);
  const clangdCommand = getClangdPath();

  const child = spawn(clangdCommand, ['--background-index', '--header-insertion=never'], {
    cwd: projectRoot,
    stdio: ['pipe', 'pipe', 'pipe']
  });
  clangdProcess = child;

  const processStarted = new Promise((resolve, reject) => {
    child.once('spawn', () => resolve({ projectRoot, command: clangdCommand }));
    child.once('error', reject);
  });

  child.stdout.on('data', (chunk) => {
    if (clangdProcess !== child) return;
    clangdBuffer = Buffer.concat([clangdBuffer, chunk]);
    while (true) {
      const headerEnd = clangdBuffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) break;
      const header = clangdBuffer.subarray(0, headerEnd).toString('ascii');
      const lengthMatch = header.match(/Content-Length:\s*(\d+)/i);
      if (!lengthMatch) {
        clangdBuffer = clangdBuffer.subarray(headerEnd + 4);
        continue;
      }
      const bodyLength = Number(lengthMatch[1]);
      const bodyStart = headerEnd + 4;
      if (clangdBuffer.length < bodyStart + bodyLength) break;
      const body = clangdBuffer.subarray(bodyStart, bodyStart + bodyLength).toString('utf8');
      clangdBuffer = clangdBuffer.subarray(bodyStart + bodyLength);
      try {
        sendToRenderer(event, 'clangd:message', JSON.parse(body));
      } catch (error) {
        console.error('Invalid clangd message:', error);
      }
    }
  });

  child.stderr.on('data', (chunk) => {
    if (clangdProcess !== child) return;
    sendToRenderer(event, 'clangd:stderr', chunk.toString());
  });
  child.on('error', (error) => {
    if (clangdProcess !== child) return;
    sendToRenderer(event, 'clangd:error', error.message);
  });
  child.on('exit', () => {
    if (clangdProcess !== child) return;
    sendToRenderer(event, 'clangd:exit');
    clangdProcess = null;
    clangdBuffer = Buffer.alloc(0);
  });

  return processStarted;
}

function startPyright(event, rootPath) {
  stopPyright();

  const projectRoot = findPythonProjectRoot(rootPath);
  const pyrightCommand = getPyrightPath();

  const child = spawn(process.execPath, [pyrightCommand, '--stdio'], {
    cwd: projectRoot,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  pyrightProcess = child;

  const processStarted = new Promise((resolve, reject) => {
    child.once('spawn', () => resolve({ projectRoot, command: pyrightCommand }));
    child.once('error', reject);
  });

  child.stdout.on('data', (chunk) => {
    if (pyrightProcess !== child) return;
    pyrightBuffer = Buffer.concat([pyrightBuffer, chunk]);

    while (true) {
      const headerEnd = pyrightBuffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) break;

      const header = pyrightBuffer.subarray(0, headerEnd).toString('ascii');
      const lengthMatch = header.match(/Content-Length:\s*(\d+)/i);
      if (!lengthMatch) {
        pyrightBuffer = pyrightBuffer.subarray(headerEnd + 4);
        continue;
      }

      const bodyLength = Number(lengthMatch[1]);
      const bodyStart = headerEnd + 4;

      if (pyrightBuffer.length < bodyStart + bodyLength) break;

      const body = pyrightBuffer.subarray(bodyStart, bodyStart + bodyLength).toString('utf8');
      pyrightBuffer = pyrightBuffer.subarray(bodyStart + bodyLength);

      try {
        sendToRenderer(event, 'pyright:message', JSON.parse(body));
      } catch (error) {
        console.error('Invalid pyright message:', error);
      }
    }
  });

  child.stderr.on('data', (chunk) => {
    if (pyrightProcess !== child) return;
    const text = chunk.toString();
    if (text.includes('Python was not found; run without arguments to install from the Microsoft Store')) {
      return;
    }
    sendToRenderer(event, 'pyright:stderr', text);
  });

  child.on('error', (error) => {
    if (pyrightProcess !== child) return;
    sendToRenderer(event, 'pyright:error', error.message);
  });

  child.on('exit', () => {
    if (pyrightProcess !== child) return;
    sendToRenderer(event, 'pyright:exit');
    pyrightProcess = null;
    pyrightBuffer = Buffer.alloc(0);
  });

  return processStarted;
}

function registerLspServer(id, packageName) {
  if (!/^[a-z][a-z0-9-]*$/.test(id) || lspServers.has(id)) {
    throw new Error(`Invalid or duplicate LSP server id: ${id}`);
  }
  lspServers.set(id, { packageName });

  ipcMain.handle(`${id}:start`, (event, rootPath) => startLspServer(event, id, rootPath));
  ipcMain.on(`${id}:message`, (_event, message) => sendToLspServer(id, message));
  ipcMain.on(`${id}:stop`, () => stopLspServer(id));
}

function startLspServer(event, serverId, rootPath) {
  const server = lspServers.get(serverId);
  if (!server) throw new Error(`LSP server is not registered: ${serverId}`);
  stopLspServer(serverId);

  const projectRoot = path.resolve(rootPath || process.cwd());
  const command = app.isPackaged
    ? path.join(process.resourcesPath, server.packageName, 'dist', 'server.js')
    : path.join(__dirname, 'packages', server.packageName, 'dist', 'server.js');
  const child = spawn(process.execPath, [command, '--stdio'], {
    cwd: projectRoot,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  lspServerProcesses.set(serverId, child);
  lspServerBuffers.set(serverId, Buffer.alloc(0));

  const processStarted = new Promise((resolve, reject) => {
    child.once('spawn', () => resolve({ projectRoot, command }));
    child.once('error', reject);
  });

  child.stdout.on('data', (chunk) => {
    if (lspServerProcesses.get(serverId) !== child) return;
    let buffer = Buffer.concat([lspServerBuffers.get(serverId) || Buffer.alloc(0), chunk]);

    while (true) {
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) break;
      const header = buffer.subarray(0, headerEnd).toString('ascii');
      const lengthMatch = header.match(/Content-Length:\s*(\d+)/i);
      if (!lengthMatch) {
        buffer = buffer.subarray(headerEnd + 4);
        continue;
      }

      const bodyLength = Number(lengthMatch[1]);
      const bodyStart = headerEnd + 4;
      if (buffer.length < bodyStart + bodyLength) break;

      const body = buffer.subarray(bodyStart, bodyStart + bodyLength).toString('utf8');
      buffer = buffer.subarray(bodyStart + bodyLength);
      try {
        sendToRenderer(event, `${serverId}:message`, JSON.parse(body));
      } catch (error) {
        console.error(`Invalid ${serverId} LSP message:`, error);
      }
    }

    lspServerBuffers.set(serverId, buffer);
  });

  child.stderr.on('data', (chunk) => {
    if (lspServerProcesses.get(serverId) === child) {
      sendToRenderer(event, `${serverId}:stderr`, chunk.toString());
    }
  });
  child.on('error', (error) => {
    if (lspServerProcesses.get(serverId) === child) {
      sendToRenderer(event, `${serverId}:error`, error.message);
    }
  });
  child.on('exit', () => {
    if (lspServerProcesses.get(serverId) !== child) return;
    sendToRenderer(event, `${serverId}:exit`);
    lspServerProcesses.delete(serverId);
    lspServerBuffers.delete(serverId);
  });

  return processStarted;
}


let mainWindow;
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    icon: path.join(__dirname, 'assets', 'satiacode.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  // Build application menu with Update check
const isMac = process.platform === 'darwin';
  const menuTemplate = [
    // File menu
    {
      label: isMac ? app.name : 'File',
      submenu: [
        { label: 'New', accelerator: 'CmdOrCtrl+N', click: () => mainWindow.webContents.send('menu:new') },
        { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: () => mainWindow.webContents.send('menu:open') },
        { label: 'Open Folder…', click: () => mainWindow.webContents.send('menu:openFolder') },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => mainWindow.webContents.send('menu:save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => mainWindow.webContents.send('menu:saveAs') },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    // Edit menu
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    // View menu (reload / dev tools)
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    // Help menu (already present)
    {
      label: 'Help',
      submenu: [
        { label: 'Check for Updates', click: () => { autoUpdater.checkForUpdates(); } }
      ]
    }
  ];
  const menu = Menu.buildFromTemplate(menuTemplate);
  Menu.setApplicationMenu(menu);

  // Set up mainWindow event handlers
  mainWindow.webContents.on('console-message', (event) => {
    const { level, message, line, sourceId } = event;
    console.log(`[renderer:${level}] ${message} (${sourceId}:${line})`);
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('Renderer process exited:', details.reason);
  });

  mainWindow.loadFile('index.html');
}


app.whenReady().then(() => {
  settingsManager = new SettingsManager(app.getPath('userData'));
  createWindow();
  // Automatically check for updates on startup
  autoUpdater.checkForUpdatesAndNotify();
});

ipcMain.handle('settings:get', async () => {
  const settings = await settingsManager.getSettings();
  const { readNodeConfig } = require(path.join(__dirname, 'main', 'config-manager'));
  const nodeConfig = readNodeConfig([
    path.join(app.getPath('userData'), 'config.json'),
    app.isPackaged ? path.join(process.resourcesPath, 'config.json') : path.join(__dirname, 'config.json')
  ]);
  return {
    ...settings,
    node: nodeConfig.node || settings.nodeIsDetected === true
  };
});
ipcMain.handle('settings:setUserName', (_event, userName) => settingsManager.setUserName(userName));
ipcMain.handle('settings:setTheme', (_event, theme) => settingsManager.setTheme(theme));
ipcMain.handle('settings:setLanguage', (_event, language) => settingsManager.setLanguage(language));

// File Open Handler
ipcMain.handle('dialog:openFile', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    properties: ['openFile']
  });
  if (canceled) return null;
  const content = fs.readFileSync(filePaths[0], 'utf-8');
  return { path: filePaths[0], content };
});

// Folder Open Handler
ipcMain.handle('dialog:openFolder', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    properties: ['openDirectory']
  });
  if (canceled || filePaths.length === 0) return null;
  return filePaths[0];
});

ipcMain.handle('file:read', async (_event, filePath) => ({
  path: filePath,
  content: await fs.promises.readFile(filePath, 'utf-8')
}));

ipcMain.handle('app:workspacePath', () => process.cwd());

ipcMain.handle('terminal:start', async (event, directoryPath) => {
  if (typeof directoryPath !== 'string' || !directoryPath.trim()) {
    throw new TypeError('A workspace directory is required to open a terminal.');
  }

  const workingDirectory = path.resolve(directoryPath);
  if (!(await fs.promises.stat(workingDirectory)).isDirectory()) {
    throw new Error(`Terminal working directory is not a directory: ${workingDirectory}`);
  }

  const command = process.platform === 'win32'
    ? process.env.ComSpec || 'cmd.exe'
    : process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
  const args = process.platform === 'win32' ? ['/Q'] : ['-i'];

  while (terminalProcess) await stopTerminal();
  if (isQuitting) throw new Error('The application is quitting.');
  const child = spawn(command, args, {
    cwd: workingDirectory,
    detached: process.platform !== 'win32',
    env: process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  });
  terminalProcess = child;
  terminalSender = event.sender;

  child.stdout.on('data', (chunk) => {
    if (terminalProcess === child && !terminalStopping && !terminalSender.isDestroyed()) {
      terminalSender.send('terminal:output', chunk.toString());
    }
  });
  child.stderr.on('data', (chunk) => {
    if (terminalProcess === child && !terminalStopping && !terminalSender.isDestroyed()) {
      terminalSender.send('terminal:output', chunk.toString());
    }
  });
  child.stdin.on('error', (error) => recoverTerminal(child, error));
  child.once('exit', (code, signal) => {
    if (terminalProcess !== child || terminalStopping) return;
    if (terminalSender && !terminalSender.isDestroyed()) {
      terminalSender.send('terminal:exit', { code, signal });
    }
    void stopTerminal();
  });
  return new Promise((resolve, reject) => {
    let started = false;
    child.once('spawn', () => {
      started = true;
      resolve({ workingDirectory, command });
    });
    child.on('error', (error) => {
      if (!started) {
        if (terminalProcess === child) {
          terminalProcess = null;
          terminalSender = null;
        }
        reject(error);
      } else {
        recoverTerminal(child, error);
      }
    });
  });
});

ipcMain.handle('terminal:write', (_event, input) => {
  if (typeof input !== 'string') throw new TypeError('Terminal input must be a string.');
  if (!terminalProcess || terminalStopping || terminalProcess.stdin.destroyed) {
    throw new Error('The terminal process is not running.');
  }
  const child = terminalProcess;
  return new Promise((resolve, reject) => {
    child.stdin.write(`${input}${process.platform === 'win32' ? '\r\n' : '\n'}`, (error) => {
      if (error) {
        recoverTerminal(child, error);
        reject(error);
      } else {
        resolve();
      }
    });
  });
});

// File Save Handler
ipcMain.handle('file:save', async (event, { filePath, content }) => {
  let targetPath = filePath;
  if (!targetPath) {
    const { canceled, filePath: savePath } = await dialog.showSaveDialog();
    if (canceled) return null;
    targetPath = savePath;
  }
  fs.writeFileSync(targetPath, content, 'utf-8');
  return targetPath;
});

ipcMain.handle('directory:list', async (_event, directoryPath) => {
  const entries = await fs.promises.readdir(directoryPath, { withFileTypes: true });
  return entries
    .filter((entry) => !entry.name.startsWith('.') && entry.name !== 'node_modules')
    .map((entry) => ({ name: entry.name, path: path.join(directoryPath, entry.name), isDirectory: entry.isDirectory() }))
    .sort((left, right) => Number(right.isDirectory) - Number(left.isDirectory) || left.name.localeCompare(right.name));
});

ipcMain.handle('git:run', (_event, request) => runGitRequest(request));
ipcMain.handle('node:inspectWorkspace', (_event, workspacePath) => {
  const { inspectNodeWorkspace } = require(path.join(__dirname, 'main', 'config-manager'));
  return inspectNodeWorkspace(workspacePath);
});

ipcMain.handle('python:inspectEnv', (_event, workspacePath) => {
  const { inspectPythonEnvironment } = require(path.join(__dirname, 'main', 'python-env-service'));
  return inspectPythonEnvironment(workspacePath);
});

ipcMain.handle('clangd:start', (event, rootPath) => startClangd(event, rootPath));
ipcMain.on('clangd:message', (_event, message) => sendToClangd(message));
ipcMain.on('clangd:stop', stopClangd);
ipcMain.handle('pyright:start', (event, rootPath) => startPyright(event, rootPath));
ipcMain.on('pyright:message', (_event, message) => sendToPyright(message));
ipcMain.on('pyright:stop', stopPyright);
registerLspServer('fixson', 'FIXSON-LSP');
registerLspServer('fixsonc', 'FIXSONC-LSP');
registerLspServer('fixml', 'FIXML-LSP');
registerLspServer('satisscript', 'SATISSCRIPT-LSP');

ipcMain.handle('app:exit', async () => {
  isQuitting = true;
  await Promise.all([
    gracefulStopClangd(),
    gracefulStopPyright(),
    stopTerminal(),
    ...[...lspServers.keys()].map(gracefulStopLspServer)
  ]);
  app.quit();
});
app.on('before-quit', (event) => {
  if (isQuitting) return;
  isQuitting = true;
  event.preventDefault();
  Promise.all([
    gracefulStopClangd(),
    gracefulStopPyright(),
    stopTerminal(),
    ...[...lspServers.keys()].map(gracefulStopLspServer)
  ]).finally(() => app.quit());
});
app.on('will-quit', () => {
  stopClangd();
  stopPyright();
  for (const serverId of lspServers.keys()) stopLspServer(serverId);
});
