// The environment the suite runs in. `@types/node` is not installed (nothing
// is: there is no node_modules), so the part of Node the suite uses is typed
// here by hand, and reached through `globalThis`.

/**
 * @typedef {object} NodeProcess
 * @property {Record<string, string | undefined>} env
 * @property {(name: 'node:child_process') => ChildProcessModule} getBuiltinModule
 *
 * @typedef {object} ChildProcessModule
 * @property {(
 *   file: string,
 *   args: string[],
 *   options: { encoding: 'utf8', timeout: number },
 *   callback: (error: Error | null, stdout: string) => void,
 * ) => unknown} execFile
 */

const node = /** @type {{ process: NodeProcess }} */ (/** @type {unknown} */ (globalThis)).process;

/**
 * An environment variable the suite needs.
 *
 * @param {string} name
 * @param {string} [fallback] Used when it is not set.
 */
export function need(name, fallback) {
  const value = node.env[name] ?? fallback;
  if (value === undefined) throw new Error(`${name} is not set: run the suite with devenv test`);
  return value;
}

/**
 * Runs a program and resolves with what it printed. Rejects when it fails or
 * does not finish within the timeout, which kills it.
 *
 * @param {string} file
 * @param {string[]} args
 * @param {number} [timeoutMs]
 * @returns {Promise<string>}
 */
export function run(file, args, timeoutMs = 30_000) {
  const { execFile } = node.getBuiltinModule('node:child_process');
  return new Promise((resolve, reject) => {
    execFile(file, args, { encoding: 'utf8', timeout: timeoutMs }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}
