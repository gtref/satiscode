# Adding an editor language server

The desktop editor has a shared stdio process bridge and a renderer-side LSP
registration API. New Node-based LSP packages can use these instead of adding
their own IPC channels and duplicating completion, hover, diagnostics, and
definition plumbing.

## 1. Build the server package

Each package should expose `dist/server.js`, accept `--stdio`, and provide a
build script. Add its build and typecheck commands to the root `package.json`.

## 2. Register the server process

At the bottom of `main.js`, register the server ID and package directory:

```js
registerLspServer('example', 'EXAMPLE-LSP');
```

The shared process bridge launches
`packages/EXAMPLE-LSP/dist/server.js --stdio` in development and resolves the
same package under Electron's resources directory when packaged. It also
handles LSP message framing and process lifecycle. The ID is the IPC namespace
used by the renderer.

The preload exposes the generic methods:

```js
window.api.startLanguageServer(id, rootPath);
window.api.sendLanguageServerMessage(id, message);
window.api.stopLanguageServer(id);
window.api.onLanguageServerMessage(id, callback);
window.api.onLanguageServerError(id, callback);
window.api.onLanguageServerStderr(id, callback);
window.api.onLanguageServerExit(id, callback);
```

## 3. Register the language in the editor

In the renderer script in `index.html`, add a configuration using
`registerLspServer`:

```js
const exampleLsp = registerLspServer({
  id: 'example',
  name: 'Example',
  languageId: 'example',
  extensions: ['.ex'],
  matches: () => activeLanguage(currentFilePath) === 'example',
  status: {
    starting: 'exampleStarting',
    ready: 'exampleReady',
    unavailable: 'exampleUnavailable'
  },
  capabilities: { completion: true, hover: true, definition: true },
  completionTriggerCharacters: ['.']
});
```

The registry connects LSP diagnostics to the Problems panel, manages request
timeouts and document lifecycle, and installs the requested Monaco providers.
Call `registerLspProviders(exampleLsp)` after Monaco loads. Add the extension to
language detection and the language selector, and register Monaco language
configuration/tokenization if syntax highlighting is needed.

## 4. Package and test it

Add `packages/EXAMPLE-LSP/dist` to `extraResources` in `package.json` (including
platform-specific resource lists where applicable). Add an integration test
that checks the registered process path and framed message forwarding, then run
`npm run typecheck` and `npm test`.
