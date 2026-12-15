class NodeSidebar {
  constructor(containerEl, options = {}) {
    this.containerEl = containerEl;
    this.mode = options.mode === 'npm' ? 'npm' : 'node';
    this.inspectNode = options.inspectNode || null;
    this.workspace = null;
    this.state = {
      loading: false,
      nodeVersion: null,
      npmVersion: null,
      packageName: null,
      scripts: [],
      dependencies: [],
      error: ''
    };
    this.listening = false;
  }

  initListeners() {
    if (!this.containerEl || this.listening) return;
    this.listening = true;
    this.containerEl.addEventListener('click', (event) => {
      if (event.target.closest?.('[data-node-action="refresh"]')) {
        void this.refresh();
      }
    });
  }

  async setWorkspace(workspace) {
    this.workspace = workspace || null;
    await this.refresh();
  }

  async refresh() {
    if (typeof this.inspectNode !== 'function') {
      this.render();
      return;
    }
    this.state = { ...this.state, loading: true, error: '' };
    this.render();
    try {
      const result = await this.inspectNode(this.workspace);
      this.state = {
        loading: false,
        nodeVersion: result?.nodeVersion || null,
        npmVersion: result?.npmVersion || null,
        packageName: result?.packageName || null,
        scripts: Array.isArray(result?.scripts) ? result.scripts : [],
        dependencies: Array.isArray(result?.dependencies) ? result.dependencies : [],
        error: ''
      };
    } catch (error) {
      this.state = { ...this.state, loading: false, error: error?.message || String(error) };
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
    const panel = this.create('section', { className: 'node-panel' });

    const header = this.create('div', { className: 'node-header' });
    header.append(this.create('h2', { className: 'node-title' }, this.mode === 'npm' ? 'npm' : 'Node.js'));
    const refreshBtn = this.create('button', { type: 'button', className: 'node-refresh-btn', disabled: this.state.loading }, 'Refresh');
    refreshBtn.dataset.nodeAction = 'refresh';
    header.append(refreshBtn);
    panel.append(header);

    if (this.state.error) {
      panel.append(this.create('p', { className: 'node-message node-message--error' }, this.state.error));
    } else if (this.state.loading) {
      panel.append(this.create('p', { className: 'node-message' }, 'Checking Node.js environment…'));
    } else if (this.mode === 'node') {
      panel.append(this.create('p', { className: 'node-message' }, `Node: ${this.state.nodeVersion || 'not detected'}`));
      panel.append(this.create('p', { className: 'node-message' }, `npm: ${this.state.npmVersion || 'not detected'}`));
      if (this.state.packageName) {
        panel.append(this.create('p', { className: 'node-message' }, `Package: ${this.state.packageName}`));
      }
      panel.append(this.create('h3', { className: 'node-section-title' }, `Dependencies (${this.state.dependencies.length})`));
      const depList = this.create('ul', { className: 'node-list' });
      if (!this.state.dependencies.length) {
        depList.append(this.create('li', { className: 'node-empty' }, 'No dependencies found.'));
      } else {
        for (const dep of this.state.dependencies) {
          const item = this.create('li', { className: 'node-entry' });
          item.append(this.create('span', { className: 'node-entry-name' }, dep.name), this.create('span', { className: 'node-entry-meta' }, dep.version));
          depList.append(item);
        }
      }
      panel.append(depList);
    } else {
      panel.append(this.create('p', { className: 'node-message' }, `npm: ${this.state.npmVersion || 'not detected'}`));
      panel.append(this.create('h3', { className: 'node-section-title' }, `Scripts (${this.state.scripts.length})`));
      const scriptList = this.create('ul', { className: 'node-list' });
      if (!this.state.scripts.length) {
        scriptList.append(this.create('li', { className: 'node-empty' }, 'No npm scripts in package.json.'));
      } else {
        for (const script of this.state.scripts) {
          const item = this.create('li', { className: 'node-entry', title: script.command });
          item.append(this.create('span', { className: 'node-entry-name' }, script.name), this.create('span', { className: 'node-entry-meta' }, script.command));
          scriptList.append(item);
        }
      }
      panel.append(scriptList);
    }

    this.containerEl.replaceChildren(panel);
  }
}

module.exports = { NodeSidebar };
