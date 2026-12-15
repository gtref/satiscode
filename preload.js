const { contextBridge, ipcRenderer } = require('electron');
const hljs = require('highlight.js');
const { GitUi } = require('./UI/git_sidebar/gitui');
const { NodeSidebar } = require('./UI/node_sidebar/node-sidebar');
const { PythonSidebar } = require('./UI/Python_Sidebar/python-sidebar');

let gitUi = null;
let nodeSidebar = null;
let npmSidebar = null;
let pythonSidebar = null;
const gitApi = { run: (operation, workspace, args = []) => ipcRenderer.invoke('git:run', { operation, workspace, args }) };

globalThis.addEventListener('DOMContentLoaded', () => {
  const container = globalThis.document.getElementById('git-sidebar-mount');
  gitUi = new GitUi(container, { gitApi });
  gitUi.render();
  gitUi.initListeners();

  const inspectNode = (workspace) => ipcRenderer.invoke('node:inspectWorkspace', workspace);
  const nodeContainer = globalThis.document.getElementById('node-sidebar-mount');
  if (nodeContainer) {
    nodeSidebar = new NodeSidebar(nodeContainer, { mode: 'node', inspectNode });
    nodeSidebar.render();
    nodeSidebar.initListeners();
  }
  const npmContainer = globalThis.document.getElementById('npm-sidebar-mount');
  if (npmContainer) {
    npmSidebar = new NodeSidebar(npmContainer, { mode: 'npm', inspectNode });
    npmSidebar.render();
    npmSidebar.initListeners();
  }
  const pythonContainer = globalThis.document.getElementById('python-sidebar-mount');
  if (pythonContainer) {
    pythonSidebar = new PythonSidebar(pythonContainer, {
      inspectEnv: (workspace) => ipcRenderer.invoke('python:inspectEnv', workspace),
      onNavigate: (warning) => {
        const line = (warning.range?.start?.line ?? (warning.startLineNumber ? warning.startLineNumber - 1 : 0)) + 1;
        const column = (warning.range?.start?.character ?? (warning.startColumn ? warning.startColumn - 1 : 0)) + 1;
        globalThis.dispatchEvent(new globalThis.CustomEvent('satiscode:navigate', { detail: { lineNumber: line, column } }));
      }
    });
    pythonSidebar.render();
    pythonSidebar.initListeners();
  }
});

contextBridge.exposeInMainWorld('api', {
  highlightCode: (code, language) => hljs.getLanguage(language)
    ? hljs.highlight(code, { language }).value
    : null,
  openFile: () => ipcRenderer.invoke('dialog:openFile'),
  readFile: (filePath) => ipcRenderer.invoke('file:read', filePath),
  getWorkspacePath: () => ipcRenderer.invoke('app:workspacePath'),
  saveFile: (data) => ipcRenderer.invoke('file:save', data),
  listDirectory: (directoryPath) => ipcRenderer.invoke('directory:list', directoryPath),
  openFolder: () => ipcRenderer.invoke('dialog:openFolder'),
  startTerminal: (directoryPath) => ipcRenderer.invoke('terminal:start', directoryPath),
  writeTerminal: (input) => ipcRenderer.invoke('terminal:write', input),
  onTerminalOutput: (callback) => ipcRenderer.on('terminal:output', (_event, output) => callback(output)),
  onTerminalError: (callback) => ipcRenderer.on('terminal:error', (_event, error) => callback(error)),
  onTerminalExit: (callback) => ipcRenderer.on('terminal:exit', (_event, exit) => callback(exit)),
  setGitWorkspace: (workspace) => gitUi?.setWorkspace(workspace),
  setNodeWorkspace: (workspace) => Promise.all([nodeSidebar?.setWorkspace(workspace), npmSidebar?.setWorkspace(workspace)]),
  inspectNodeWorkspace: (workspace) => ipcRenderer.invoke('node:inspectWorkspace', workspace),
  setPythonWorkspace: (workspace) => pythonSidebar?.setWorkspace(workspace),
  setPythonWarnings: (warnings, uri) => pythonSidebar?.setWarnings(warnings, uri),
  inspectPythonEnv: (workspace) => ipcRenderer.invoke('python:inspectEnv', workspace),
  gitBlame: (workspace, filePath) => gitApi.run('blame', workspace, [filePath]),
  updaterCheck: () => ipcRenderer.invoke('updater:check'),
  updaterDownload: () => ipcRenderer.invoke('updater:download'),
  updaterQuitAndInstall: () => ipcRenderer.invoke('updater:quitAndInstall'),
  onUpdaterStatus: (callback) => ipcRenderer.on('updater:status', (_event, status) => callback(status)),
  setUserName: (userName) => ipcRenderer.invoke('settings:setUserName', userName),
  setTheme: (theme) => ipcRenderer.invoke('settings:setTheme', theme),
  setLanguage: (language) => ipcRenderer.invoke('settings:setLanguage', language),
  getSettings: () => ipcRenderer.invoke('settings:get'),

  exit: () => ipcRenderer.invoke('app:exit'),

  // --- CLANGD ---
  startClangd: (rootPath) => ipcRenderer.invoke('clangd:start', rootPath),
  sendClangdMessage: (message) => ipcRenderer.send('clangd:message', message),
  stopClangd: () => ipcRenderer.send('clangd:stop'),
  onClangdMessage: (callback) => ipcRenderer.on('clangd:message', (_event, message) => callback(message)),
  onClangdStderr: (callback) => ipcRenderer.on('clangd:stderr', (_event, message) => callback(message)),
  onClangdError: (callback) => ipcRenderer.on('clangd:error', (_event, message) => callback(message)),

  // --- PYRIGHT ---
  startPyright: (rootPath) => ipcRenderer.invoke('pyright:start', rootPath),
  sendPyrightMessage: (message) => ipcRenderer.send('pyright:message', message),
  stopPyright: () => ipcRenderer.send('pyright:stop'),
  onPyrightMessage: (callback) => ipcRenderer.on('pyright:message', (_event, message) => callback(message)),
  onPyrightStderr: (callback) => ipcRenderer.on('pyright:stderr', (_event, message) => callback(message)),
  onPyrightError: (callback) => ipcRenderer.on('pyright:error', (_event, message) => callback(message)),
  onPyrightExit: (callback) => ipcRenderer.on('pyright:exit', () => callback()),

  // --- FIXSON ---
  startFixson: (rootPath) => ipcRenderer.invoke('fixson:start', rootPath),
  sendFixsonMessage: (message) => ipcRenderer.send('fixson:message', message),
  stopFixson: () => ipcRenderer.send('fixson:stop'),
  onFixsonMessage: (callback) => ipcRenderer.on('fixson:message', (_event, message) => callback(message)),
  onFixsonStderr: (callback) => ipcRenderer.on('fixson:stderr', (_event, message) => callback(message)),
  onFixsonError: (callback) => ipcRenderer.on('fixson:error', (_event, message) => callback(message)),
  onFixsonExit: (callback) => ipcRenderer.on('fixson:exit', () => callback()),

  // --- FIXML ---
  startFixml: (rootPath) => ipcRenderer.invoke('fixml:start', rootPath),
  sendFixmlMessage: (message) => ipcRenderer.send('fixml:message', message),
  stopFixml: () => ipcRenderer.send('fixml:stop'),
  onFixmlMessage: (callback) => ipcRenderer.on('fixml:message', (_event, message) => callback(message)),
  onFixmlStderr: (callback) => ipcRenderer.on('fixml:stderr', (_event, message) => callback(message)),
  onFixmlError: (callback) => ipcRenderer.on('fixml:error', (_event, message) => callback(message)),
  onFixmlExit: (callback) => ipcRenderer.on('fixml:exit', () => callback()),

  startLanguageServer: (serverId, rootPath) => ipcRenderer.invoke(`${serverId}:start`, rootPath),
  sendLanguageServerMessage: (serverId, message) => ipcRenderer.send(`${serverId}:message`, message),
  stopLanguageServer: (serverId) => ipcRenderer.send(`${serverId}:stop`),
  onLanguageServerMessage: (serverId, callback) => ipcRenderer.on(`${serverId}:message`, (_event, message) => callback(message)),
  onLanguageServerStderr: (serverId, callback) => ipcRenderer.on(`${serverId}:stderr`, (_event, message) => callback(message)),
  onLanguageServerError: (serverId, callback) => ipcRenderer.on(`${serverId}:error`, (_event, message) => callback(message)),
  onLanguageServerExit: (serverId, callback) => ipcRenderer.on(`${serverId}:exit`, () => callback())
});
