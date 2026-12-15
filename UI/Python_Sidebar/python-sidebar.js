class PythonSidebar {
  constructor(containerEl, options = {}) {
    this.containerEl = containerEl;
    this.inspectEnv = options.inspectEnv || null;
    this.onNavigate = options.onNavigate || null;
    this.workspace = null;
    this.warnings = [];
    this.warningsUri = '';
    this.envState = {
      loading: false,
      envFolder: null,
      pythonVersion: null,
      envVars: [],
      packages: [],
      error: ''
    };
    this.listening = false;
  }

  initListeners() {
    if (!this.containerEl || this.listening) return;
    this.listening = true;
    this.containerEl.addEventListener('click', (event) => {
      const refreshBtn = event.target.closest?.('[data-python-action="refresh"]');
      if (refreshBtn) {
        void this.refresh();
        return;
      }
      const warningEl = event.target.closest?.('[data-warning-index]');
      if (warningEl && typeof this.onNavigate === 'function') {
        const warning = this.warnings[Number(warningEl.dataset.warningIndex)];
        if (warning) this.onNavigate(warning);
      }
    });
  }

  async setWorkspace(workspace) {
    this.workspace = workspace || null;
    if (!this.workspace) {
      this.envState = { loading: false, envFolder: null, pythonVersion: null, envVars: [], packages: [], error: '' };
      this.render();
      return;
    }
    await this.refresh();
  }

  setWarnings(warnings = [], uri = '') {
    this.warnings = Array.isArray(warnings) ? warnings : [];
    this.warningsUri = uri || '';
    this.render();
  }

  async refresh() {
    if (!this.workspace || typeof this.inspectEnv !== 'function') {
      this.render();
      return;
    }
    this.envState = { ...this.envState, loading: true, error: '' };
    this.render();
    try {
      const result = await this.inspectEnv(this.workspace);
      this.envState = {
        loading: false,
        envFolder: result?.envFolder || null,
        pythonVersion: result?.pythonVersion || null,
        envVars: Array.isArray(result?.envVars) ? result.envVars : [],
        packages: Array.isArray(result?.packages) ? result.packages : [],
        error: result?.ok === false ? (result.error || 'Unable to inspect Python environment.') : ''
      };
    } catch (error) {
      this.envState = {
        ...this.envState,
        loading: false,
        error: error?.message || String(error)
      };
    }
    this.render();
  }

  create(tagName, properties = {}, text = '') {
    const element = this.containerEl.ownerDocument.createElement(tagName);
    Object.assign(element, properties);
    if (text) element.textContent = text;
    return element;
  }

  render() {
    if (!this.containerEl || !this.containerEl.ownerDocument) return;
    const panel = this.create('section', { className: 'python-panel' });

    const header = this.create('div', { className: 'python-header' });
    header.append(this.create('h2', { className: 'python-title' }, 'Python'));
    const refreshBtn = this.create('button', { type: 'button', className: 'python-refresh-btn', disabled: !this.workspace || this.envState.loading }, 'Refresh');
    refreshBtn.dataset.pythonAction = 'refresh';
    header.append(refreshBtn);
    panel.append(header);

    if (this.envState.error) {
      panel.append(this.create('p', { className: 'python-message python-message--error' }, this.envState.error));
    } else if (!this.workspace) {
      panel.append(this.create('p', { className: 'python-message' }, 'Open a folder to inspect Python environment and packages.'));
    } else if (this.envState.loading) {
      panel.append(this.create('p', { className: 'python-message' }, 'Inspecting Python environment…'));
    } else {
      const summary = this.create('p', { className: 'python-message' }, this.envState.pythonVersion || 'Python not found in workspace or PATH.');
      panel.append(summary);
      if (this.envState.envFolder) {
        panel.append(this.create('p', { className: 'python-env-path', title: this.envState.envFolder }, `Env: ${this.envState.envFolder}`));
      }
    }

    // Pyright Linting Warnings
    panel.append(this.create('h3', { className: 'python-section-title' }, `Pyright Diagnostics (${this.warnings.length})`));
    const warningsList = this.create('ul', { className: 'python-list' });
    if (!this.warnings.length) {
      warningsList.append(this.create('li', { className: 'python-empty' }, 'No Pyright warnings or errors.'));
    } else {
      this.warnings.forEach((warning, index) => {
        const item = this.create('li', { className: 'python-warning-entry' });
        item.dataset.warningIndex = String(index);
        const severity = warning.severity === 2 ? 'Warning' : warning.severity === 1 ? 'Error' : 'Info';
        const line = (warning.range?.start?.line ?? (warning.startLineNumber ? warning.startLineNumber - 1 : 0)) + 1;
        const col = (warning.range?.start?.character ?? (warning.startColumn ? warning.startColumn - 1 : 0)) + 1;
        item.append(
          this.create('span', { className: `python-badge python-badge--${severity.toLowerCase()}` }, severity),
          this.create('span', { className: 'python-item-text', title: warning.message }, `${warning.message} (${line}:${col})`)
        );
        warningsList.append(item);
      });
    }
    panel.append(warningsList);

    // Environment Variables
    panel.append(this.create('h3', { className: 'python-section-title' }, `Environment Variables (${this.envState.envVars.length})`));
    const envList = this.create('ul', { className: 'python-list' });
    if (!this.envState.envVars.length) {
      envList.append(this.create('li', { className: 'python-empty' }, 'No Python environment variables detected.'));
    } else {
      for (const entry of this.envState.envVars) {
        const item = this.create('li', { className: 'python-env-entry', title: `${entry.key}=${entry.value}` });
        item.append(
          this.create('span', { className: 'python-env-key' }, entry.key),
          this.create('span', { className: 'python-env-value' }, entry.value)
        );
        envList.append(item);
      }
    }
    panel.append(envList);

    // Installed Packages
    panel.append(this.create('h3', { className: 'python-section-title' }, `Packages (${this.envState.packages.length})`));
    const pkgList = this.create('ul', { className: 'python-list' });
    if (!this.envState.packages.length) {
      pkgList.append(this.create('li', { className: 'python-empty' }, 'No packages listed.'));
    } else {
      for (const pkg of this.envState.packages) {
        const item = this.create('li', { className: 'python-package-entry' });
        item.append(
          this.create('span', { className: 'python-pkg-name' }, pkg.name),
          this.create('span', { className: 'python-pkg-version' }, pkg.version)
        );
        pkgList.append(item);
      }
    }
    panel.append(pkgList);

    this.containerEl.replaceChildren(panel);
  }
}

module.exports = { PythonSidebar };
