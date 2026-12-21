import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// Build IDs change every build. Include only the parser and its transitive
// website dependencies (templates, decorators and helpers).
export function parserRevisions(root = fileURLToPath(new URL('../src/engine/websites/', import.meta.url))) {
    const modules = new Map();
    function visit(file, seen) {
        if (seen.has(file)) return;
        if (!modules.has(file)) {
            const source = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
            const imports = ts.preProcessFile(source).importedFiles
                .map(item => item.fileName)
                .filter(name => name.startsWith('.'))
                .map(name => resolve(dirname(file), name))
                .filter(name => !relative(root, name).startsWith('..'))
                .map(name => [name + '.ts', join(name, 'index.ts'), name].find(path => /\.(ts|js|json)$/.test(path) && existsSync(path)))
                .filter(Boolean);
            modules.set(file, { imports, hash: createHash('sha256').update(source).digest('hex') });
        }
        seen.add(file);
        for (const dependency of modules.get(file).imports) visit(dependency, seen);
    }
    const revisions = {};
    for (const folder of [root, join(root, '_mocks_')]) {
        const index = readFileSync(join(folder, '_index.ts'), 'utf8');
        for (const [, key, source] of index.matchAll(/^export\s*{\s*default as (\w+)\s*}\s*from\s*['"](.+?)['"]/gm)) {
            const files = new Set();
            visit(resolve(folder, source + '.ts'), files);
            const hashes = [...files].map(file => modules.get(file).hash).sort();
            revisions[key] = createHash('sha256').update(hashes.join('')).digest('hex').slice(0, 16);
        }
    }
    return revisions;
}
