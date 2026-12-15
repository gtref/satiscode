# SatisScript Language Server

This package provides an LSP server for `.ss` files using the SatisScript
syntax. It reports lexer and parser errors and provides keyword/variable
completion, keyword/variable hover information, and navigation to variable
declarations.

Supported syntax follows the SatisScript interpreter: `let` and `const`
declarations, assignments, `print(expression);`, `if`/`else` blocks,
condition-based `for` loops, arithmetic and comparison expressions, booleans,
quoted strings, `f"..."` interpolation with `${name}`, and `#` line comments.

## Run

```sh
npm install
npm run build
node dist/server.js --stdio
```

Run the LSP protocol tests with `npm test`.
