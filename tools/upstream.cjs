// Convert selected 1Panel utilities to ESM. Run against the pinned tree described in NOTICE.md.
const fs = require('node:fs'),
  path = require('node:path'),
  { stripTypeScriptTypes } = require('node:module');
const src = (name) =>
  fs
    .readFileSync(path.join(process.argv[2], 'frontend/src/utils', name + '.ts'), 'utf8')
    .replaceAll('\r', '');
const size = src('size'),
  monitor = src('monitor-export'),
  ssl = src('ssl-domain');
const result = stripTypeScriptTypes(
  [
    size.slice(0, size.indexOf('export function computeSize2')),
    ssl,
    monitor
      .slice(monitor.indexOf('const formatCell'), monitor.indexOf('const jsonItem'))
      .replace('dateFormatRFC3339(cell)', 'cell.toISOString()')
      .replace('const csvLine', 'export const csvLine'),
  ].join('\n')
)
  .replace(/[ \t]+$/gm, '')
  .replace(/\n{3,}/g, '\n\n');
fs.writeFileSync(
  path.join(__dirname, '../ui/reference.js'),
  '// SPDX-License-Identifier: GPL-3.0-only\n// Derived from 1Panel (FIT2CLOUD) 0cbe8518, modified 2026-12-20 for mypanel.\n// size.ts, ssl-domain.ts and monitor-export.ts. See NOTICE.md and LICENSE.\n' +
    result
);
