// Test helper. Loads extension/shared/audio-chain.js into a Node vm context
// and returns the PrePresenter object that the script exposes on its global.
// Each call makes a fresh context, so tests do not share state.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const CHAIN_PATH = resolve(here, '..', 'extension', 'shared', 'audio-chain.js');

export function loadPrePresenter() {
  const code = readFileSync(CHAIN_PATH, 'utf8');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: CHAIN_PATH });
  return sandbox.PrePresenter;
}
