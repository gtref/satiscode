#!/usr/bin/env node

import {
    CompletionItem,
    CompletionItemKind,
    createConnection,
    Diagnostic,
    DiagnosticSeverity,
    InsertTextFormat,
    Location,
    Position,
    ProposedFeatures,
    TextDocumentSyncKind,
    TextDocuments
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";

type TokenKind =
    | "identifier" | "number" | "string" | "fstring-start" | "fstring-end"
    | "let" | "const" | "if" | "else" | "print" | "for" | "true" | "false"
    | "+" | "-" | "*" | "/" | "=" | "==" | "<" | ">"
    | "{" | "}" | "(" | ")" | "," | ";" | "$" | "eof";

interface Token {
    kind: TokenKind;
    value: string;
    offset: number;
    end: number;
}

class SyntaxIssue extends Error {
    constructor(message: string, readonly offset: number, readonly length: number) {
        super(message);
    }
}

const KEYWORDS: Record<string, TokenKind> = {
    let: "let",
    const: "const",
    if: "if",
    else: "else",
    print: "print",
    for: "for",
    true: "true",
    false: "false"
};

function tokenize(source: string): Token[] {
    const tokens: Token[] = [];
    let index = 0;

    const add = (kind: TokenKind, value: string, offset: number, end = index) => {
        tokens.push({ kind, value, offset, end });
    };

    const syntaxIssue = (message: string, offset: number, length = 1): never => {
        throw new SyntaxIssue(message, offset, Math.max(0, length));
    };

    const tokenizeFString = () => {
        const start = index;
        const quote = source[index + 1];
        index += 2;
        add("fstring-start", source.slice(start, index), start);

        let textStart = index;
        while (index < source.length) {
            const char = source[index];
            if (char === quote) {
                if (index > textStart) add("string", source.slice(textStart, index), textStart, index);
                const end = ++index;
                add("fstring-end", quote, end - 1, end);
                return;
            }
            if (char === "\\") {
                index = Math.min(index + 2, source.length);
                continue;
            }
            if (char === "$" && source[index + 1] === "{") {
                if (index > textStart) add("string", source.slice(textStart, index), textStart, index);
                index += 2;
                if (!/[A-Za-z_]/.test(source[index] ?? "")) {
                    syntaxIssue("Expected a variable name in interpolation", index);
                }
                const nameStart = index++;
                while (/[A-Za-z0-9_]/.test(source[index] ?? "")) index++;
                add("identifier", source.slice(nameStart, index), nameStart, index);
                if (source[index] !== "}") {
                    syntaxIssue("Expected '}' after interpolated variable", index);
                }
                index++;
                textStart = index;
                continue;
            }
            index++;
        }

        syntaxIssue("Unterminated f-string", start, source.length - start);
    };

    while (index < source.length) {
        const char = source[index];
        if (/\s/.test(char)) {
            index++;
            continue;
        }
        if (char === "#") {
            while (index < source.length && source[index] !== "\n" && source[index] !== "\r") index++;
            continue;
        }
        if (char === "f" && (source[index + 1] === '"' || source[index + 1] === "'")) {
            tokenizeFString();
            continue;
        }
        if (/[A-Za-z_]/.test(char)) {
            const start = index++;
            while (/[A-Za-z0-9_]/.test(source[index] ?? "")) index++;
            const value = source.slice(start, index);
            add(KEYWORDS[value] ?? "identifier", value, start);
            continue;
        }
        if (/\d/.test(char)) {
            const start = index++;
            while (/\d/.test(source[index] ?? "")) index++;
            if (source[index] === "." && /\d/.test(source[index + 1] ?? "")) {
                index++;
                while (/\d/.test(source[index] ?? "")) index++;
            }
            add("number", source.slice(start, index), start);
            continue;
        }
        if (char === '"' || char === "'") {
            const start = index++;
            while (index < source.length && source[index] !== char) {
                if (source[index] === "\\") index++;
                index++;
            }
            if (source[index] !== char) syntaxIssue("Unterminated string", start, source.length - start);
            index++;
            add("string", source.slice(start, index), start);
            continue;
        }
        if (char === "=" && source[index + 1] === "=") {
            add("==", "==", index, index + 2);
            index += 2;
            continue;
        }
        const singleCharacterTokens: Partial<Record<string, TokenKind>> = {
            "+": "+", "-": "-", "*": "*", "/": "/", "=": "=",
            "<": "<", ">": ">", "{": "{", "}": "}", "(": "(",
            ")": ")", ",": ",", ";": ";", "$": "$"
        };
        const kind = singleCharacterTokens[char];
        if (kind) {
            add(kind, char, index, index + 1);
            index++;
            continue;
        }
        syntaxIssue(`Unexpected character '${char}'`, index);
    }

    tokens.push({ kind: "eof", value: "", offset: source.length, end: source.length });
    return tokens;
}

class Parser {
    private current = 0;

    constructor(private readonly tokens: Token[]) {}

    parse(): void {
        while (this.peek().kind !== "eof") this.parseStatement();
    }

    private peek(): Token {
        return this.tokens[this.current];
    }

    private advance(): Token {
        const token = this.peek();
        if (token.kind !== "eof") this.current++;
        return token;
    }

    private match(...kinds: TokenKind[]): boolean {
        if (!kinds.includes(this.peek().kind)) return false;
        this.advance();
        return true;
    }

    private consume(kind: TokenKind, message: string): Token {
        const token = this.peek();
        if (token.kind !== kind) {
            const found = token.value || (token.kind === "eof" ? "end of file" : token.kind);
            throw new SyntaxIssue(`${message}; found '${found}'`, token.offset, token.end - token.offset);
        }
        return this.advance();
    }

    private parseStatement(): void {
        switch (this.peek().kind) {
            case "let":
            case "const": {
                const declaration = this.advance();
                this.consume("identifier", `Expected a variable name after '${declaration.value}'`);
                this.consume("=", "Expected '=' after variable name");
                this.parseExpression();
                this.consume(";", "Expected ';' after variable declaration");
                return;
            }
            case "print":
                this.advance();
                this.parseExpression();
                this.consume(";", "Expected ';' after print statement");
                return;
            case "if":
            case "for":
                this.parseConditionalBlock();
                return;
            case "identifier":
                this.advance();
                this.consume("=", "Expected '=' after variable name");
                this.parseExpression();
                this.consume(";", "Expected ';' after assignment");
                return;
            default: {
                const token = this.peek();
                const found = token.value || (token.kind === "eof" ? "end of file" : token.kind);
                throw new SyntaxIssue(`Expected a statement; found '${found}'`, token.offset, token.end - token.offset);
            }
        }
    }

    private parseConditionalBlock(): void {
        const keyword = this.advance();
        this.consume("(", `Expected '(' after '${keyword.value}'`);
        this.parseExpression();
        this.consume(")", "Expected ')' after condition");
        this.parseBlock();
        if (keyword.kind === "if" && this.match("else")) this.parseBlock();
    }

    private parseBlock(): void {
        this.consume("{", "Expected '{' to start block");
        while (this.peek().kind !== "}" && this.peek().kind !== "eof") this.parseStatement();
        this.consume("}", "Expected '}' before end of file");
    }

    private parseExpression(): void {
        this.parseEquality();
    }

    private parseEquality(): void {
        this.parseComparison();
        while (this.match("==")) this.parseComparison();
    }

    private parseComparison(): void {
        this.parseTerm();
        while (this.match("<", ">")) this.parseTerm();
    }

    private parseTerm(): void {
        this.parseFactor();
        while (this.match("+", "-")) this.parseFactor();
    }

    private parseFactor(): void {
        this.parsePrimary();
        while (this.match("*", "/")) this.parsePrimary();
    }

    private parsePrimary(): void {
        if (this.match("number")) {
            const token = this.tokens[this.current - 1];
            if (!Number.isFinite(Number(token.value))) {
                throw new SyntaxIssue("Invalid number literal", token.offset, token.end - token.offset);
            }
            return;
        }
        if (this.match("string", "true", "false", "identifier")) return;
        if (this.match("(")) {
            this.parseExpression();
            this.consume(")", "Expected ')' after expression");
            return;
        }
        if (this.match("fstring-start")) {
            while (this.peek().kind !== "fstring-end" && this.peek().kind !== "eof") {
                if (this.match("string")) continue;
                this.consume("identifier", "Expected f-string text or a variable interpolation");
            }
            this.consume("fstring-end", "Expected closing quote for f-string");
            return;
        }

        const token = this.peek();
        const found = token.value || (token.kind === "eof" ? "end of file" : token.kind);
        throw new SyntaxIssue(`Expected an expression; found '${found}'`, token.offset, token.end - token.offset);
    }
}

interface Declaration {
    name: string;
    kind: "let" | "const";
    token: Token;
}

function declarations(tokens: Token[]): Declaration[] {
    const result: Declaration[] = [];
    for (let index = 0; index < tokens.length - 1; index++) {
        const token = tokens[index];
        if ((token.kind === "let" || token.kind === "const") && tokens[index + 1].kind === "identifier") {
            result.push({ name: tokens[index + 1].value, kind: token.kind, token: tokens[index + 1] });
        }
    }
    return result;
}

function validateDocument(document: TextDocument): void {
    const diagnostics: Diagnostic[] = [];
    const source = document.getText();
    try {
        const tokens = tokenize(source);
        new Parser(tokens).parse();
    } catch (error: unknown) {
        if (!(error instanceof SyntaxIssue)) throw error;
        const start = Math.min(error.offset, source.length);
        diagnostics.push({
            severity: DiagnosticSeverity.Error,
            range: {
                start: document.positionAt(start),
                end: document.positionAt(Math.min(start + error.length, source.length))
            },
            message: error.message,
            source: "satisscript"
        });
    }
    connection.sendDiagnostics({ uri: document.uri, diagnostics });
}

const KEYWORD_COMPLETIONS: CompletionItem[] = [
    { label: "let", kind: CompletionItemKind.Keyword, detail: "Declare a mutable variable" },
    { label: "const", kind: CompletionItemKind.Keyword, detail: "Declare an immutable variable" },
    { label: "if", kind: CompletionItemKind.Keyword, detail: "Conditional statement" },
    { label: "else", kind: CompletionItemKind.Keyword, detail: "Alternative conditional block" },
    { label: "for", kind: CompletionItemKind.Keyword, detail: "Condition-based loop" },
    { label: "true", kind: CompletionItemKind.Keyword, detail: "Boolean literal" },
    { label: "false", kind: CompletionItemKind.Keyword, detail: "Boolean literal" },
    {
        label: "print",
        kind: CompletionItemKind.Function,
        detail: "Print an expression",
        documentation: "Prints the value of an expression. Example: `print(\"Hello\");`"
    },
    {
        label: "print statement",
        kind: CompletionItemKind.Snippet,
        insertText: "print(${1:expression});",
        insertTextFormat: InsertTextFormat.Snippet,
        detail: "Print an expression"
    },
    {
        label: "if statement",
        kind: CompletionItemKind.Snippet,
        insertText: "if (${1:condition}) {\n\t$0\n}",
        insertTextFormat: InsertTextFormat.Snippet
    },
    {
        label: "for loop",
        kind: CompletionItemKind.Snippet,
        insertText: "for (${1:condition}) {\n\t$0\n}",
        insertTextFormat: InsertTextFormat.Snippet
    }
];

const KEYWORD_HOVER: Record<string, string> = {
    let: "`let name = expression;` declares a mutable, block-scoped variable.",
    const: "`const name = expression;` declares an immutable, block-scoped variable.",
    if: "`if (condition) { ... }` runs its block when the boolean condition is true. An optional `else` block handles the other case.",
    else: "Provides the alternative block for an `if` statement.",
    for: "`for (condition) { ... }` repeats its block while the boolean condition is true.",
    print: "`print(expression);` writes the expression value.",
    true: "Boolean literal.",
    false: "Boolean literal."
};

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);

connection.onInitialize(() => ({
    capabilities: {
        textDocumentSync: TextDocumentSyncKind.Full,
        completionProvider: { triggerCharacters: ["$", "{"] },
        hoverProvider: true,
        definitionProvider: true
    }
}));

documents.onDidOpen(({ document }) => validateDocument(document));
documents.onDidChangeContent(({ document }) => validateDocument(document));

connection.onCompletion(({ textDocument }): CompletionItem[] => {
    const document = documents.get(textDocument.uri);
    if (!document) return KEYWORD_COMPLETIONS;

    let names = new Set<string>();
    try {
        names = new Set(declarations(tokenize(document.getText())).map(({ name }) => name));
    } catch (error: unknown) {
        if (!(error instanceof SyntaxIssue)) throw error;
    }
    const variableItems = [...names].sort().map((name): CompletionItem => ({
        label: name,
        kind: CompletionItemKind.Variable
    }));
    return [...KEYWORD_COMPLETIONS, ...variableItems];
});

function wordAt(document: TextDocument, position: Position): { word: string; start: number; end: number } | null {
    const source = document.getText();
    const offset = document.offsetAt(position);
    let start = offset;
    let end = offset;
    while (start > 0 && /[A-Za-z0-9_]/.test(source[start - 1])) start--;
    while (end < source.length && /[A-Za-z0-9_]/.test(source[end])) end++;
    return start === end ? null : { word: source.slice(start, end), start, end };
}

connection.onHover(({ textDocument, position }) => {
    const document = documents.get(textDocument.uri);
    if (!document) return null;
    const symbol = wordAt(document, position);
    if (!symbol) return null;

    const keywordHelp = KEYWORD_HOVER[symbol.word];
    if (keywordHelp) {
        return {
            contents: { kind: "markdown", value: keywordHelp },
            range: { start: document.positionAt(symbol.start), end: document.positionAt(symbol.end) }
        };
    }

    let tokens: Token[];
    try {
        tokens = tokenize(document.getText());
    } catch (error: unknown) {
        if (error instanceof SyntaxIssue) return null;
        throw error;
    }
    const declaration = declarations(tokens).find(({ name }) => name === symbol.word);
    if (!declaration) return null;
    return {
        contents: {
            kind: "markdown",
            value: `\`${declaration.kind} ${declaration.name}\` — ${declaration.kind === "let" ? "mutable" : "immutable"} variable.`
        },
        range: { start: document.positionAt(symbol.start), end: document.positionAt(symbol.end) }
    };
});

connection.onDefinition(({ textDocument, position }): Location | null => {
    const document = documents.get(textDocument.uri);
    if (!document) return null;
    const symbol = wordAt(document, position);
    if (!symbol || KEYWORD_HOVER[symbol.word]) return null;

    let tokens: Token[];
    try {
        tokens = tokenize(document.getText());
    } catch (error: unknown) {
        if (error instanceof SyntaxIssue) return null;
        throw error;
    }
    const declaration = declarations(tokens).find(({ name }) => name === symbol.word);
    if (!declaration) return null;
    return {
        uri: document.uri,
        range: {
            start: document.positionAt(declaration.token.offset),
            end: document.positionAt(declaration.token.end)
        }
    };
});

documents.listen(connection);
connection.listen();
