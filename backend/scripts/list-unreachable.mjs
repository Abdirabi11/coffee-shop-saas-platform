// Lists the TypeScript files under src/ that nothing runs: not reachable by
// static or dynamic imports from src/server.ts, a file in scripts/, the seed,
// or a declaration file. Read-only.
//
//   node scripts/list-unreachable.mjs [--server-only]
//
// --server-only starts from src/server.ts alone. Imports are read with the
// TypeScript parser, so commented-out ones don't count. Exits 1 if anything
// is unreachable, 2 if an import can't be resolved, as the list would be wrong.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("..", import.meta.url));
const rel = (file) => path.relative(root, file);
const walk = (dir) =>
    readdirSync(path.join(root, dir), { recursive: true })
        .map((name) => path.join(root, dir, name))
        .filter((file) => /\.(ts|mts|js|mjs)$/.test(file) && statSync(file).isFile());

const sources = walk("src");
const declarations = sources.filter((file) => file.endsWith(".d.ts"));
const roots = process.argv.includes("--server-only")
    ? [path.join(root, "src/server.ts")]
    : [path.join(root, "src/server.ts"), path.join(root, "src/config/seed.ts"), ...declarations, ...walk("scripts")];

const problems = [];

// Every relative module a file names: import, export from, import(),
// import("x").Type and require()
function importsOf(file) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const found = [];
    const add = (node, specifier) => {
        while (specifier && ts.isAsExpression(specifier)) specifier = specifier.expression;
        const at = `${rel(file)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
        if (specifier && ts.isStringLiteralLike(specifier)) {
            if (specifier.text.startsWith(".")) found.push({ at, specifier: specifier.text });
        } else {
            problems.push(`${at}: import of an expression, can't tell which file`);
        }
    };
    const visit = (node) => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
            add(node, node.moduleSpecifier);
        } else if (ts.isImportTypeNode(node)) {
            add(node, node.argument.literal);
        } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
            || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
            add(node, node.arguments[0]);
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
}

const reached = new Set();
const queue = [...roots];
while (queue.length > 0) {
    const file = queue.pop();
    if (reached.has(file)) continue;
    reached.add(file);
    for (const { at, specifier } of importsOf(file)) {
        // Node ignores a ?query when it finds the file
        const target = path.resolve(path.dirname(file), specifier.replace(/\?.*$/, ""));
        // The exact name on disk: macOS would accept another case, Linux not
        if (!existsSync(target) || !statSync(target).isFile() || !readdirSync(path.dirname(target)).includes(path.basename(target))) {
            problems.push(`${at}: cannot resolve "${specifier}"`);
        } else if (/\.(ts|mts|js|mjs)$/.test(target)) {
            queue.push(target);
        }
    }
}

if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(2);
}

const unreachable = sources.filter((file) => !reached.has(file)).map(rel).sort();
if (unreachable.length > 0) console.log(unreachable.join("\n"));
console.error(`${unreachable.length} unreachable of ${sources.length} files in src/`);
process.exit(unreachable.length > 0 ? 1 : 0);
