const assert = require("node:assert/strict");
const cp = require("node:child_process");
const path = require("node:path");
const test = require("node:test");

test("SatisScript serves grammar diagnostics, completions, hover, and definition", async () => {
    const server = cp.spawn(
        process.execPath,
        [path.join(__dirname, "dist", "server.js"), "--stdio"],
        { stdio: ["pipe", "pipe", "pipe"] }
    );
    let buffer = Buffer.alloc(0);
    const messages = [];
    const waiters = [];

    server.stdout.on("data", (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        while (true) {
            const headerEnd = buffer.indexOf("\r\n\r\n");
            if (headerEnd < 0) return;
            const header = buffer.subarray(0, headerEnd).toString("ascii");
            const lengthMatch = header.match(/Content-Length:\s*(\d+)/i);
            assert.ok(lengthMatch, "server response has a content length");
            const bodyStart = headerEnd + 4;
            const bodyLength = Number(lengthMatch[1]);
            if (buffer.length < bodyStart + bodyLength) return;
            const message = JSON.parse(buffer.subarray(bodyStart, bodyStart + bodyLength).toString("utf8"));
            buffer = buffer.subarray(bodyStart + bodyLength);
            messages.push(message);
            for (let index = waiters.length - 1; index >= 0; index--) {
                if (waiters[index].predicate(message, messages.length - 1)) {
                    waiters.splice(index, 1)[0].resolve(message);
                }
            }
        }
    });

    function send(message) {
        const body = Buffer.from(JSON.stringify(message), "utf8");
        server.stdin.write(Buffer.concat([
            Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"),
            body
        ]));
    }

    function waitFor(predicate, fromIndex = 0) {
        const matches = (message, index) => index >= fromIndex && predicate(message);
        const existing = messages.find(matches);
        if (existing) return Promise.resolve(existing);
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error("Timed out waiting for LSP response")), 3000);
            waiters.push({
                predicate: matches,
                resolve: (message) => {
                    clearTimeout(timeout);
                    resolve(message);
                }
            });
        });
    }

    const uri = "file:///sample.ss";
    try {
        send({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { processId: process.pid, rootUri: null, capabilities: {} }
        });
        const initialized = await waitFor((message) => message.id === 1);
        assert.equal(initialized.result.capabilities.textDocumentSync, 1);
        assert.equal(initialized.result.capabilities.hoverProvider, true);
        assert.equal(initialized.result.capabilities.definitionProvider, true);
        send({ jsonrpc: "2.0", method: "initialized", params: {} });

        const validSource = [
            "let i = 0;",
            "for (i < 2) {",
            "  print(f\"Number: ${i}\");",
            "  i = i + 1;",
            "}",
            "let error = \"error\"; # error",
            "print(f\"Final Number is ${i}\");"
        ].join("\n");
        send({
            jsonrpc: "2.0",
            method: "textDocument/didOpen",
            params: {
                textDocument: { uri, languageId: "satisscript", version: 1, text: validSource }
            }
        });
        const validDiagnostics = await waitFor((message) =>
            message.method === "textDocument/publishDiagnostics" && message.params.uri === uri
        );
        assert.deepEqual(validDiagnostics.params.diagnostics, []);

        send({
            jsonrpc: "2.0",
            id: 2,
            method: "textDocument/completion",
            params: { textDocument: { uri }, position: { line: 6, character: 0 } }
        });
        const completion = await waitFor((message) => message.id === 2);
        assert.ok(completion.result.some((item) => item.label === "let"));
        assert.ok(completion.result.some((item) => item.label === "for loop"));
        assert.ok(completion.result.some((item) => item.label === "i"));
        assert.ok(completion.result.some((item) => item.label === "error"));

        send({
            jsonrpc: "2.0",
            id: 3,
            method: "textDocument/hover",
            params: { textDocument: { uri }, position: { line: 2, character: 4 } }
        });
        const hover = await waitFor((message) => message.id === 3);
        assert.match(hover.result.contents.value, /writes the expression value/);

        send({
            jsonrpc: "2.0",
            id: 4,
            method: "textDocument/definition",
            params: { textDocument: { uri }, position: { line: 2, character: 20 } }
        });
        const definition = await waitFor((message) => message.id === 4);
        assert.equal(definition.result.uri, uri);
        assert.deepEqual(definition.result.range.start, { line: 0, character: 4 });

        send({
            jsonrpc: "2.0",
            method: "textDocument/didChange",
            params: {
                textDocument: { uri, version: 2 },
                contentChanges: [{ text: "let total = 1\nprint(total);" }]
            }
        });
        const invalidDiagnostics = await waitFor((message) =>
            message.method === "textDocument/publishDiagnostics" &&
            message.params.uri === uri &&
            message.params.diagnostics.length > 0
        );
        assert.equal(invalidDiagnostics.params.diagnostics[0].source, "satisscript");
        assert.match(invalidDiagnostics.params.diagnostics[0].message, /Expected ';'/);
        assert.deepEqual(invalidDiagnostics.params.diagnostics[0].range.start, { line: 1, character: 0 });

        const repairBoundary = messages.length;
        send({
            jsonrpc: "2.0",
            method: "textDocument/didChange",
            params: {
                textDocument: { uri, version: 3 },
                contentChanges: [{ text: "let total = 1;\nprint(total);" }]
            }
        });
        const clearedDiagnostics = await waitFor((message) =>
            message.method === "textDocument/publishDiagnostics" &&
            message.params.uri === uri &&
            message.params.diagnostics.length === 0,
            repairBoundary
        );
        assert.deepEqual(clearedDiagnostics.params.diagnostics, []);

        const scopedSource = [
            "let constructor = 1;",
            "if (true) {",
            "  print(constructor);",
            "  const constructor = 2;",
            '  print(f"constructor: ${constructor}");',
            "  let toString = 3;",
            "  print(toString);",
            "}",
            'print(constructor); # constructor',
            'print("constructor");',
            "print(toString);"
        ];
        const scopeBoundary = messages.length;
        send({
            jsonrpc: "2.0",
            method: "textDocument/didChange",
            params: {
                textDocument: { uri, version: 4 },
                contentChanges: [{ text: scopedSource.join("\n") }]
            }
        });
        const scopeDiagnostics = await waitFor((message) =>
            message.method === "textDocument/publishDiagnostics" && message.params.uri === uri,
            scopeBoundary
        );
        assert.deepEqual(scopeDiagnostics.params.diagnostics, []);

        let id = 5;
        async function requestAt(method, line, character) {
            const requestId = ++id;
            send({
                jsonrpc: "2.0", id: requestId, method: `textDocument/${method}`,
                params: { textDocument: { uri }, position: { line, character } }
            });
            return (await waitFor((message) => message.id === requestId)).result;
        }

        for (const [line, character, declarationLine, declarationColumn, kind, name] of [
            [2, 8, 0, 4, "let", "constructor"],
            [4, scopedSource[4].lastIndexOf("constructor"), 3, 8, "const", "constructor"],
            [6, 8, 5, 6, "let", "toString"],
            [8, 6, 0, 4, "let", "constructor"]
        ]) {
            const target = await requestAt("definition", line, character);
            assert.deepEqual(target.range.start, { line: declarationLine, character: declarationColumn });
            const info = await requestAt("hover", line, character);
            assert.ok(info.contents.value.includes(`\`${kind} ${name}\``));
        }
        for (const [line, character] of [[4, 11], [8, 22], [9, 7], [10, 6]]) {
            assert.equal(await requestAt("hover", line, character), null);
            assert.equal(await requestAt("definition", line, character), null);
        }
    } finally {
        const exited = new Promise((resolve) => server.once("exit", resolve));
        server.kill();
        await exited;
    }
});
