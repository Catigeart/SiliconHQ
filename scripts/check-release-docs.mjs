import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json'));
const readme = read('README.md'),
  manual = read('docs/使用手册.md');
assert.ok(readme.includes('**SIHQ ' + pkg.version + '**'));
for (const doc of [readme, manual]) {
  assert.ok(doc.includes(pkg.name + '-' + pkg.version + '.tgz'));
  assert.ok(doc.includes(pkg.engines.node.slice(2)));
  assert.ok(doc.includes(pkg.engines.dsh));
}
assert.ok(manual.includes('插件 `' + pkg.version + '`'));
