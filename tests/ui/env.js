// The environment the suite runs in. `@types/node` is not installed (nothing
// is: there is no node_modules), so `process` is typed here by hand.

/** @type {{ env: Record<string, string | undefined> }} */
const { env: environment } = /** @type {any} */ (globalThis).process;

/**
 * An environment variable the suite needs.
 *
 * @param {string} name
 * @param {string} [fallback] Used when it is not set.
 */
export function need(name, fallback) {
  const value = environment[name] ?? fallback;
  if (value === undefined) throw new Error(`${name} is not set: run the suite with devenv test`);
  return value;
}

/**
 * Runs a program and returns what it printed. Throws when it fails.
 *
 * @param {string} file
 * @param {string[]} args
 */
export function run(file, args) {
  const { execFileSync } = /** @type {any} */ (globalThis).process.getBuiltinModule(
    'node:child_process',
  );
  return /** @type {string} */ (execFileSync(file, args, { encoding: 'utf8' }));
}
