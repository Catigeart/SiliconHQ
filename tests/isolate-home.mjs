import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Repository tests exercise the real home-scoped workspace lease registry. Sibling
// suites need independent registries; children launched by a suite inherit its home.
if (process.env.NODE_TEST_CONTEXT && process.argv[1]?.endsWith('.test.mjs')) {
  const directory = mkdtempSync(join(tmpdir(), 'sihq-suite-home-'));
  process.env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] = directory;
  process.on('exit', () => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
}
