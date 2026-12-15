# @ronna/fixsonc-lsp

A lightweight Language Server Protocol (LSP) server for JSONC (JSON with Comments and Trailing Commas) documents, built for Monaco Editor and standalone LSP client integrations.

---

## Features

- **JSONC Syntax Diagnostics:** Supports single-line (`//`) and block (`/* ... */`) comments as well as trailing commas, while detecting malformed syntax, unterminated block comments, and structural errors.
- **Property Completions:** Completion suggestions for common JSONC configuration keys.
- **Hover Documentation:** Quick-info hover tooltips for JSONC documents.
- **Standard Protocol Support:** JSON-RPC communication over standard I/O (`--stdio`).

---

## Requirements

- **Node.js:** Version 20.0 or higher.

---

## Usage

Launch `fixsonc-lsp` over standard I/O:

```bash
fixsonc-lsp --stdio
```

---

## Development & Testing

```bash
# Install dependencies
npm install

# Compile TypeScript and bundle into dist/server.js
npm run build

# Run TypeScript checks
npm run typecheck

# Run test suite
npm test
```

---

## License

Distributed under the [MIT License](LICENSE).
