/** dev-only：反向变异证据，仅在内存装载时让产品写目标路径。作者：Sam（@sam） */
import { appendFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { registerHooks, stripTypeScriptTypes } from 'node:module';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('/packages/agent-runtime/src/fs/io.ts')) return nextLoad(url, context);
    const original = readFileSync(new URL(url), 'utf8');
    const search = /const tempPath = join\(directoryPath, `\.aster-tmp-\$\{process\.pid\}-\$\{tempCounter\}-\$\{Date\.now\(\)\}`\);/;
    const mutated = original.replace(search, 'const tempPath = absPath;');
    if (mutated === original) throw new Error('mutation did not match product source');
    const record = `${JSON.stringify({ event: 'product-direct-write-mutation', originalSha256: createHash('sha256').update(original).digest('hex'), mutatedSha256: createHash('sha256').update(mutated).digest('hex') })}\n`;
    if (process.env.R01_MUTATION_REPORT) appendFileSync(process.env.R01_MUTATION_REPORT, record);
    process.stderr.write(record);
    return { format: 'module', source: stripTypeScriptTypes(mutated), shortCircuit: true };
  },
});
