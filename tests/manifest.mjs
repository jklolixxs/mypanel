import { writeFileSync } from 'node:fs';
import { manifest } from '../lifecycle.mjs';
// Maintainer tool. Never regenerate the expected checksums during installation.
writeFileSync(new URL('../SHA256SUMS', import.meta.url), manifest());
