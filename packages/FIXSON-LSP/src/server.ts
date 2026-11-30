#!/usr/bin/env node

import {
    createConnection,
    TextDocuments,
    ProposedFeatures,
    TextDocumentSyncKind,
    Diagnostic,
    DiagnosticSeverity,
    CompletionItem,
    CompletionItemKind
} from "vscode-languageserver/node";

import { TextDocument } from "vscode-languageserver-textdocument";

interface ParseError {
    message: string;
    offset: number;
    length: number;
}

// Blanks out comments and trailing commas with spaces, so every remaining
// character keeps its offset in the original text.
function stripJsonc(text: string, allowTrailingComma: boolean): { stripped: string; unterminatedComment: number } {
    const chars = text.split("");
    let unterminatedComment = -1;
    let lastComma = -1;
    let previousToken = "";
    let index = 0;

    const blank = (from: number, to: number) => {
        for (let position = from; position < to; position++) {
            if (chars[position] !== "\n" && chars[position] !== "\r") chars[position] = " ";
        }
    };

    while (index < text.length) {
        const char = text[index];

        if (char === '"') {
            index++;
            while (index < text.length && text[index] !== '"' && text[index] !== "\n") {
                index += text[index] === "\\" ? 2 : 1;
            }
            index++;
            previousToken = '"';
            lastComma = -1;
        } else if (char === "/" && text[index + 1] === "/") {
            const lineEnd = text.indexOf("\n", index);
            const end = lineEnd === -1 ? text.length : lineEnd;
            blank(index, end);
            index = end;
        } else if (char === "/" && text[index + 1] === "*") {
            const close = text.indexOf("*/", index + 2);
            if (close === -1 && unterminatedComment === -1) unterminatedComment = index;
            const end = close === -1 ? text.length : close + 2;
            blank(index, end);
            index = end;
        } else if (/\s/.test(char)) {
            index++;
        } else {
            if (char === ",") {
                lastComma = /[[{,]/.test(previousToken) || previousToken === "" ? -1 : index;
            } else {
                if ((char === "}" || char === "]") && lastComma !== -1 && allowTrailingComma) {
                    chars[lastComma] = " ";
                }
                lastComma = -1;
            }
            previousToken = char;
            index++;
        }
    }

    return { stripped: chars.join(""), unterminatedComment };
}

function parseJsonc(text: string, errors: ParseError[], options?: { allowTrailingComma?: boolean }) {
    const { stripped, unterminatedComment } = stripJsonc(text, options?.allowTrailingComma === true);

    if (unterminatedComment !== -1) {
        errors.push({ message: "Unterminated block comment", offset: unterminatedComment, length: 2 });
        return;
    }

    try {
        JSON.parse(stripped);
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        const offset = getParseErrorOffset(stripped, message);
        errors.push({ message, offset, length: Math.min(1, text.length - offset) });
    }
}


const connection = createConnection(ProposedFeatures.all);

const documents = new TextDocuments(TextDocument);

function getParseErrorOffset(text: string, message: string) {
    const positionMatch = message.match(/position\s+(\d+)/i);
    if (positionMatch) {
        return Math.min(Number(positionMatch[1]), text.length);
    }

    const lineColumnMatch = message.match(/line\s+(\d+)\s+column\s+(\d+)/i);
    if (lineColumnMatch) {
        const line = Number(lineColumnMatch[1]) - 1;
        const column = Number(lineColumnMatch[2]) - 1;
        const lines = text.split("\n");
        return Math.min(
            lines.slice(0, line).reduce((length, value) => length + value.length + 1, 0) + column,
            text.length
        );
    }

    if (/unexpected end/i.test(message)) {
        return text.length;
    }

    let low = 0;
    let high = text.length;
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        const prefix = text.slice(0, middle + 1);
        let isValidOrIncomplete = false;
        try {
            JSON.parse(prefix);
            isValidOrIncomplete = true;
        } catch (error: unknown) {
            if (error instanceof Error && /unexpected end/i.test(error.message)) {
                isValidOrIncomplete = true;
            } else if (error instanceof Error) {
                const prefixPosition = error.message.match(/position\s+(\d+)/i);
                isValidOrIncomplete = Boolean(prefixPosition && Number(prefixPosition[1]) >= prefix.length);
            }
        }

        if (isValidOrIncomplete) {
            low = middle + 1;
        } else {
            high = middle;
        }
    }

    return low;
}

connection.onInitialize(() => {
    console.error("Fixson LSP started");
    return {
        capabilities: {
            textDocumentSync: TextDocumentSyncKind.Full,
            completionProvider: {},
            hoverProvider: true
        }
    };
});

documents.onDidChangeContent(({ document }) => {
    validateDocument(document);
});

documents.onDidOpen(({ document }) => {
    validateDocument(document);
});

function validateDocument(document: TextDocument) {
    const text = document.getText();
    const diagnostics: Diagnostic[] = [];

    const errors: ParseError[] = [];
    parseJsonc(text, errors, { allowTrailingComma: true });
    for (const err of errors) {
        const offset = err.offset;
        const end = offset + err.length;
        diagnostics.push({
            severity: DiagnosticSeverity.Error,
            range: {
                start: document.positionAt(offset),
                end: document.positionAt(end)
            },
            message: err.message,
            source: "fixson"
        });
    }

    connection.sendDiagnostics({ uri: document.uri, diagnostics });
}

const PROPERTY_SUGGESTIONS = [
    "name",
    "version",
    "description",
    "author",
    "license",
    "homepage",
    "repository",
    "dependencies"
];

connection.onCompletion((): CompletionItem[] => {
    return PROPERTY_SUGGESTIONS.map(label => ({
        label,
        kind: CompletionItemKind.Property
    }));
});

connection.onHover(() => {
    return {
        contents: {
            kind: "plaintext",
            value: "Fixson JSON Document"
        }
    };
});

documents.listen(connection);
connection.listen();
