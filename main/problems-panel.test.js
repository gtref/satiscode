const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const rootDir = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(rootDir, 'styles', 'style1.css'), 'utf8');

test('bottom panel remains persistent without open/close toggle controls or shortcuts', () => {
  assert.ok(html.includes('<section id="bottom-panel"'));
  assert.ok(!html.includes('toggleProblemsPanel'));
  assert.ok(!html.includes('id="bottom-panel" hidden'));
});

test('bottom panel tabs implement accessible roles, roving tabindex, and keyboard navigation', () => {
  assert.match(html, /id="bottom-panel-header"[^>]*role="tablist"/);
  assert.match(html, /id="problems-tab"[^>]*role="tab"[^>]*aria-selected="true"[^>]*aria-controls="problems-content"[^>]*tabindex="0"/);
  assert.match(html, /id="terminal-tab"[^>]*role="tab"[^>]*aria-selected="false"[^>]*aria-controls="terminal-content"[^>]*tabindex="-1"/);
  assert.ok(html.includes("event.key === 'ArrowRight'"));
  assert.ok(html.includes("event.key === 'ArrowLeft'"));
  assert.ok(html.includes("event.key === 'Home'"));
  assert.ok(html.includes("event.key === 'End'"));
  assert.ok(css.includes('.bottom-panel-tab:focus-visible'));
});

test('bottom panel and workspace CSS prevent clipping during resize and small windows', () => {
  assert.match(css, /#workspace\s*\{[^}]*min-width:\s*0;[^}]*min-height:\s*0;[^}]*overflow:\s*hidden;/s);
  assert.match(css, /#bottom-panel\s*\{[^}]*flex-shrink:\s*0;[^}]*min-height:\s*120px;[^}]*max-height:\s*calc\(100% - 120px\);/s);
  assert.ok(html.includes('clampBottomPanelHeight'));
  assert.ok(html.includes("window.addEventListener('resize'"));
});

test('diagnostics guard against stale URIs or inactive language servers and support problem navigation', () => {
  assert.ok(html.includes('function isDiagnosticsForCurrentDocument(diagUri, isServerActive)'));
  assert.ok(html.includes('isDiagnosticsForCurrentDocument(message.params?.uri, clangdStarted && isActiveCppLanguage())'));
  assert.ok(html.includes('isDiagnosticsForCurrentDocument(message.params?.uri, pyrightStarted && isActivePythonLanguage())'));
  assert.ok(html.includes('isDiagnosticsForCurrentDocument(message.params?.uri, fixsonStarted && isActiveJsonLanguage())'));
  assert.ok(html.includes('isDiagnosticsForCurrentDocument(message.params?.uri, fixmlStarted && isActiveXmlLanguage())'));
  assert.ok(html.includes('function navigateToProblem(problem)'));
  assert.ok(html.includes('window.editor.setPosition({ lineNumber: problem.startLineNumber, column: problem.startColumn })'));
  assert.ok(html.includes('window.editor.revealLineInCenter(problem.startLineNumber)'));
});
