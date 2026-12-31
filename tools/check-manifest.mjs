#!/usr/bin/env node
// Checks extension/manifest.json. Paths resolve from this script's folder and
// from extension/, not from the current folder.
// Success: one line on stdout, exit 0. Failure: one message on stderr, exit 1.
import { readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const EXT = resolve(here, '..', 'extension');
const MANIFEST = join(EXT, 'manifest.json');

const isPlainObject = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);

function check() {
  let m;
  try {
    m = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  } catch (e) {
    return { error: `cannot read or parse ${MANIFEST}: ${e.message}` };
  }
  if (!isPlainObject(m)) return { error: 'manifest.json is not a JSON object' };

  const errors = [];
  const named = []; // [label, path relative to extension/]
  const addPath = (label, p) => {
    if (typeof p !== 'string' || p === '') errors.push(`${label} is not a path string`);
    else named.push([label, p]);
  };

  if (m.manifest_version !== 3) {
    errors.push(`manifest_version is ${JSON.stringify(m.manifest_version)}, expected 3`);
  }
  if (typeof m.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(m.version)) {
    errors.push(`version ${JSON.stringify(m.version)} is not three dot-separated numbers`);
  }

  if (isPlainObject(m.background) && m.background.service_worker !== undefined) {
    addPath('background.service_worker', m.background.service_worker);
  }

  if (m.content_scripts !== undefined) {
    if (!Array.isArray(m.content_scripts)) {
      errors.push('content_scripts is not an array');
    } else {
      m.content_scripts.forEach((cs, i) => {
        if (!isPlainObject(cs) || cs.js === undefined) return;
        if (!Array.isArray(cs.js)) {
          errors.push(`content_scripts[${i}].js is not an array`);
          return;
        }
        cs.js.forEach((p, j) => addPath(`content_scripts[${i}].js[${j}]`, p));
      });
    }
  }

  if (m.icons !== undefined) {
    if (!isPlainObject(m.icons)) errors.push('icons is not an object');
    else for (const [size, p] of Object.entries(m.icons)) addPath(`icons[${size}]`, p);
  }

  if (m.action !== undefined) {
    if (!isPlainObject(m.action)) {
      errors.push('action is not an object');
    } else {
      const icon = m.action.default_icon;
      if (typeof icon === 'string') addPath('action.default_icon', icon);
      else if (isPlainObject(icon)) {
        for (const [size, p] of Object.entries(icon)) addPath(`action.default_icon[${size}]`, p);
      } else if (icon !== undefined) {
        errors.push('action.default_icon is not a string or an object');
      }
      if (m.action.default_popup !== undefined) addPath('action.default_popup', m.action.default_popup);
    }
  }

  for (const [label, p] of named) {
    const full = resolve(EXT, p);
    if (!existsSync(full) || !statSync(full).isFile()) {
      errors.push(`${label} names "${p}", which is not a file under extension/`);
    }
  }

  if (errors.length > 0) return { error: `manifest check failed: ${errors.join('; ')}` };
  return { ok: `manifest OK: manifest_version 3, version ${m.version}, ${named.length} named files present` };
}

const result = check();
if (result.error) {
  process.stderr.write(`${result.error}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`${result.ok}\n`);
  process.exitCode = 0;
}
