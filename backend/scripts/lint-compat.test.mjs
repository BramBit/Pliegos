import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = new URL('./lint-compat.mjs', import.meta.url);
const config = new URL('../../biome.json', import.meta.url);
const typescript = dirname(
  createRequire(script).resolve('typescript/package.json'),
);
const biome = fileURLToPath(import.meta.resolve('@biomejs/biome/bin/biome'));
const moduleFile = 'backend/src/modules/fixture.ts';
const nestedDefault =
  'export function read(env: unknown) { ([{ env } = process] = []); return env; }';

function writeFixture(t, source, path) {
  const temporary = mkdtempSync(join(tmpdir(), 'pliegos-lint-test-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const workspace = realpathSync(temporary);
  const file = join(workspace, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, source);
  return { workspace, file };
}

function runNode(args, cwd) {
  const result = spawnSync(process.execPath, args, {
    cwd,
    encoding: 'utf8',
    timeout: 15_000,
    env: { SystemRoot: process.env.SystemRoot },
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

// These fixtures exercise the branches that Biome's built-in rules miss.
const compatibilityCases = [
  [
    'object binding in a parameter default',
    'export function read({ env } = process) { return env; }',
    'error no-restricted-properties',
  ],
  [
    'nested binding with a computed env key',
    "const [{ ['env']: env } = process] = []; export { env };",
    'error no-restricted-properties',
  ],
  [
    'nested assignment default',
    nestedDefault,
    'error no-restricted-properties',
  ],
  [
    'config may destructure env',
    nestedDefault,
    null,
    'backend/src/config/fixture.ts',
  ],
  [
    'spec may destructure env',
    nestedDefault,
    null,
    'backend/src/modules/fixture.spec.ts',
  ],
  [
    'test may destructure env',
    nestedDefault,
    null,
    'backend/src/modules/fixture.test.ts',
  ],
  [
    'another property may be destructured',
    'export function read({ pid } = process) { return pid; }',
  ],
  [
    'trailing block ts-ignore',
    'export const first = 1; /* @ts-ignore */\nexport const next: number = "";',
    'error ts-directive',
  ],
  [
    'ts-nocheck header',
    '// @ts-nocheck\nexport const value = 1;',
    'error ts-directive',
  ],
  [
    'ts-expect-error without a description',
    '// @ts-expect-error\nexport const value: number = "";',
    'error ts-directive',
  ],
  [
    'ts-expect-error with a description',
    '// @ts-expect-error: fixture deliberately rejects a string\nexport const value: number = "";',
  ],
  [
    'text inside a string is not a directive',
    'export const value = "// @ts-ignore";',
  ],
  [
    'global require',
    'export const dependency = require("node:path");',
    'error no-require-imports',
  ],
  [
    'import equals require',
    'import path = require("node:path"); export { path };',
    'error no-require-imports',
  ],
  [
    'locally bound require',
    'export function load(require: (id: string) => unknown) { return require("local"); }',
  ],
  [
    'unused underscore catch binding remains a warning',
    'try { throw 1; } catch (_error) { console.log("handled"); }',
    'warning unused-catch',
  ],
  [
    'used catch binding',
    'try { throw 1; } catch (_error) { console.log(_error); }',
  ],
  [
    'destructured value used only in a type query',
    'const { marker } = { marker: 1 }; export type Value = typeof marker;',
    'warning unused-runtime-binding',
  ],
  [
    'value used only in a type export',
    'const marker = 1; export type { marker };',
    'warning unused-runtime-binding',
  ],
  [
    'value used at runtime and as a type',
    'const marker = 1; export { marker }; export type Value = typeof marker;',
  ],
  [
    'destructuring with one never-reassigned binding',
    'let [first, second] = [1, 2]; second++; export { first, second };',
    'error prefer-const',
  ],
  [
    'single assignment in the declaration scope',
    'let value: number; value = 1; export { value };',
    'error prefer-const',
  ],
  [
    'reassigned binding may use let',
    'let value = 1; value++; export { value };',
  ],
  [
    'implicit arguments accessed by index',
    'export function first() { return arguments[0]; }',
    'error prefer-rest-params',
  ],
  [
    'arguments length is allowed',
    'export function count() { return arguments.length; }',
  ],
  [
    'variadic apply preserves its receiver',
    'export function call(fn: (...args: number[]) => number, args: number[]) { return fn.apply(null, args); }',
    'error prefer-spread',
  ],
  [
    'apply with fixed arguments is permitted',
    'export function call(fn: (value: number) => number) { return fn.apply(null, [1]); }',
  ],
  [
    'empty generic constraint',
    'export function identity<T extends {}>(value: T) { return value; }',
    'error no-empty-object-type',
  ],
  [
    'empty interface with one base',
    'interface Base { value: number; } export interface Alias extends Base {}',
    'error no-empty-object-type',
  ],
  ['explicit interface members', 'export interface Value { value: number; }'],
];

for (const [
  name,
  source,
  diagnostic,
  path = moduleFile,
] of compatibilityCases) {
  test(`compatibility: ${name}`, (t) => {
    const { workspace, file } = writeFixture(t, source, path);
    const scripts = join(workspace, 'backend', 'scripts');
    const modules = join(workspace, 'backend', 'node_modules');
    mkdirSync(scripts, { recursive: true });
    mkdirSync(modules);
    symlinkSync(typescript, join(modules, 'typescript'), 'junction');
    const runner = join(scripts, 'lint-compat.mjs');
    copyFileSync(script, runner);

    const { status, stderr, stdout } = runNode([runner, '.'], workspace);
    assert.equal(status, diagnostic?.startsWith('error ') ? 1 : 0, stderr);
    assert.equal(stdout, '');
    const diagnostics = stderr
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const match = /^(.*):\d+:\d+ ((?:error|warning) [\w-]+): /.exec(line);
        assert.ok(match, line);
        assert.equal(normalize(match[1]), file);
        return match[2];
      });
    assert.deepEqual(diagnostics, diagnostic ? [diagnostic] : []);
  });
}

// Biome owns the remaining cases. Exercise the checked-in override and severities.
const biomeCases = [
  [
    'direct env access',
    'export const value = process.env;',
    'error lint/nursery/noJsRestrictedProperties',
  ],
  [
    'computed env access',
    'export const value = process["env"];',
    'error lint/nursery/noJsRestrictedProperties',
  ],
  [
    'optional env access',
    'export const value = process?.env;',
    'error lint/nursery/noJsRestrictedProperties',
  ],
  [
    'env destructuring',
    'const { env } = process; export { env };',
    'error lint/nursery/noJsRestrictedProperties',
  ],
  [
    'config env access',
    'export const value = process.env;',
    null,
    'backend/src/config/fixture.ts',
  ],
  [
    'spec env access',
    'export const value = process.env;',
    null,
    'backend/src/modules/fixture.spec.ts',
  ],
  [
    'test env access',
    'export const value = process.env;',
    null,
    'backend/src/modules/fixture.test.ts',
  ],
  [
    'explicit any',
    'export const value: any = 1;',
    'warning lint/suspicious/noExplicitAny',
  ],
  [
    'unused variable',
    'const value = 1;',
    'warning lint/correctness/noUnusedVariables',
  ],
  [
    'unused parameter',
    'export function count(value: number) { return 1; }',
    'warning lint/correctness/noUnusedFunctionParameters',
  ],
  [
    'underscore parameter',
    'export function count(_value: number) { return 1; }',
  ],
  [
    'unused import',
    'import { join } from "node:path";',
    'warning lint/correctness/noUnusedImports',
  ],
];

for (const [name, source, diagnostic, path = moduleFile] of biomeCases) {
  test(`Biome: ${name}`, (t) => {
    const { workspace } = writeFixture(t, source, path);
    copyFileSync(config, join(workspace, 'biome.json'));
    const { status, stdout, stderr } = runNode(
      [biome, 'lint', '--vcs-enabled=false', '--reporter=json', '.'],
      workspace,
    );
    assert.equal(status, diagnostic?.startsWith('error ') ? 1 : 0, stderr);
    assert.deepEqual(
      JSON.parse(stdout).diagnostics.map(
        ({ severity, category }) => `${severity} ${category}`,
      ),
      diagnostic ? [diagnostic] : [],
    );
  });
}
