import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { connect } from '../../terminal/transport.js';

export async function verifyRelease({
  context,
  url,
  run,
  cli,
  restartHost,
  stopHost,
  sessionId,
  jobId,
  flowId,
}) {
  const call = await connect(url);
  const file = JSON.parse(
    readFileSync(new URL('../../examples/sansheng-liubu.sihq.json', import.meta.url), 'utf8'),
  );
  const inspect = await call('sihqCatalog/inspectImport', { file });
  // The isolated profile has a local scripted model and no product accounts.
  const choices = inspect.backends.map((b) => [b.source, 'spawn']);
  const prepared = await call('sihqCatalog/prepareImport', { file, choices });
  await call('settings/mutate', {
    ns: 'siliconhq-command',
    expectedRevision: prepared.revision,
    ops: prepared.ops,
  });
  const snapshot = JSON.parse(cli(['config', 'show']));
  const template = snapshot.workflows.find((t) => t.name === prepared.name);
  assert.ok(template);
  assert.equal(template.steps.at(-1).backend, 'spawn');
  assert.equal(template.steps.filter((s) => s.kind === 'approval').length, 2);
  const command = async (args) => {
    const { result } = await call('commands/execute', {
      agentId: sessionId,
      line: '/sihq ' + JSON.stringify(args),
      submittedAttachments: [],
    });
    assert.equal(result.kind, 'success', result.text);
  };
  const launch = await call('sihqCatalog/prepareLaunch', { sessionId, selected: template.id });
  assert.ok(launch.flow.preflight.ok, JSON.stringify(launch.flow.preflight));
  await command(['launch', launch.token, 'SMOKE_CABINET 完成只读演习']);
  const example = await call('sihqCatalog/launchReceipt', { sessionId, token: launch.token });
  const approved = new Set();
  const until = Date.now() + 60000;
  let detail;
  do {
    detail = await call('sihqCatalog/runDetail', { sessionId, id: example.flowId });
    if (detail.status === 'waiting_approval' && !approved.has(detail.pendingApproval.id)) {
      approved.add(detail.pendingApproval.id);
      await command([
        'workflow',
        'approve',
        example.flowId,
        detail.pendingApproval.id,
        '通过隔离测试草案',
      ]);
    } else if (detail.status !== 'running' && detail.status !== 'waiting_approval') break;
    await delay(150);
  } while (Date.now() < until);
  assert.equal(
    detail.status,
    'completed',
    JSON.stringify(detail.steps.map((s) => [s.name, s.status, s.error])),
  );
  assert.equal(approved.size, 2);
  assert.deepEqual(
    detail.steps.map((s) => s.id),
    file.workflow.template.steps.map((s) => s.id),
  );
  assert.match(cli([], '/sihq status\n/exit\n'), /sihq>/);
  // Open the persisted root before requesting its command receipt, just as the GUI does.
  async function reopen() {
    const fresh = await restartHost();
    const page = await context.newPage();
    await page.goto(fresh);
    const rpc = await connect(fresh);
    const row = page.locator('[data-row-key="session:' + sessionId + '"]');
    const project = page
      .locator('[role=treeitem][aria-expanded]')
      .filter({ has: page.getByText('SIHQ 测试项目', { exact: true }) });
    if ((await project.first().getAttribute('aria-expanded')) === 'false')
      await project.first().click();
    await row.click();
    const found = await rpc('sihqCatalog/launchReceipt', { sessionId, token: jobId });
    assert.equal(found.flowId, flowId);
    assert.equal(
      (await rpc('sihqCatalog/runHistory', { sessionId })).items.filter((i) => i.id === flowId)
        .length,
      1,
    );
    await page.close();
  }
  await reopen();
  await stopHost();
  const root = join(run, 'dsh', 'sessions');
  const paths = readdirSync(root).map((dir) => join(root, dir, sessionId, 'session.v4.jsonl.zstd'));
  const path = paths.find((p) => existsSync(p));
  assert.ok(path, 'root session persisted to disk');
  const stored = readFileSync(path),
    chunks = [];
  for (let offset = 0; offset < stored.length; ) {
    const { buffer, engine } = zstdDecompressSync(stored.subarray(offset), { info: true });
    chunks.push(buffer);
    offset += engine.bytesWritten;
  }
  const lines = Buffer.concat(chunks).toString().trimEnd().split('\n');
  let oldCount = 0;
  const frames = lines.map((line) => {
    const row = JSON.parse(line);
    if (row.type === 'plugin:dsh-sihq/launch') {
      row.type = 'sihq/launch';
      delete row.ignorable;
      line = JSON.stringify(row);
      oldCount++;
    }
    return zstdCompressSync(line + '\n', { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
  });
  assert.ok(oldCount > 0);
  const legacy = Buffer.concat(frames);
  writeFileSync(path, legacy);
  const repair = (...flags) => JSON.parse(cli(['repair-receipts', sessionId, ...flags]));
  assert.deepEqual(repair(), { sessionId, changed: false, receipts: oldCount });
  assert.deepEqual(readFileSync(path), legacy);
  const migrated = repair('--apply');
  assert.equal(migrated.receipts, oldCount);
  assert.equal(migrated.changed, true);
  assert.deepEqual(readFileSync(migrated.backup), legacy);
  assert.deepEqual(repair('--apply'), { sessionId, changed: false, receipts: 0 });
  await reopen();
}
