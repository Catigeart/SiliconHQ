import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runShell } from '../../terminal/shell.js';
import { connect } from '../../terminal/transport.js';
import { verifyRelease } from './terminal-release.mjs';
import { verifyConfigCommands } from './config-command.mjs';

// Exercise both clients against one real DSH host and one synthetic-agent workflow.
export async function verifyTerminal({
  context,
  url,
  run,
  desktopBridge,
  cli,
  restartHost,
  stopHost,
}) {
  const page = await context.newPage();
  await page.goto(url);
  async function gui(method, payload) {
    return page.evaluate(
      async ({ method, payload }) => {
        const rpcId = crypto.randomUUID();
        const response = await fetch('/api/sihqCatalog/' + method, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ rpcId, payload }),
        });
        const { result } = await response.json();
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      },
      { method, payload },
    );
  }
  async function terminal(lines) {
    const input = new PassThrough(),
      output = new PassThrough();
    let transcript = '';
    output.on('data', (bytes) => (transcript += bytes.toString()));
    const shell = runShell(() => connect(url), { input, output, cwd: join(run, 'project') });
    input.end(lines.join('\n') + '\n');
    await shell;
    return transcript;
  }
  const { templates } = await gui('workflows', {});
  const index = templates.findIndex((item) => item.id === 'evidence');
  assert.ok(index >= 0);
  const task = '终端和 GUI 核对同一次提交';
  const started = await terminal(['/sihq run', String(index + 1), task, '/sihq status', '/exit']);
  for (const [i, template] of templates.entries())
    assert.ok(started.includes(i + 1 + '. ' + template.name));
  const sessionId = /会话：(\S+)/u.exec(started)?.[1];
  const jobId = /已启动，Job ID：(\S+)/u.exec(started)?.[1];
  assert.ok(jobId, started);
  const receipt = await gui('launchReceipt', { sessionId, token: jobId });
  assert.equal(receipt.jobId, jobId);
  const { items } = await gui('runHistory', { sessionId });
  assert.equal(items.filter((row) => row.prompt === task).length, 1);
  assert.ok(started.includes(receipt.flowId), started);
  const resumed = await terminal(['/sihq status', '/exit']);
  assert.ok(resumed.includes(receipt.flowId), resumed);
  assert.ok(resumed.includes(task), resumed);
  const close = page.locator('[aria-label="关闭"]').first();
  if (await close.isVisible()) await close.click();
  const project = page
    .locator('[role=treeitem][aria-expanded]')
    .filter({ has: page.getByText('SIHQ 测试项目', { exact: true }) });
  await project.waitFor();
  if ((await project.getAttribute('aria-expanded')) === 'false') await project.click();
  await page.locator('[data-row-key="session:' + sessionId + '"]').click();
  const editor = page.locator('[contenteditable=true]').first();
  await editor.fill('/sihq');
  await page.getByText('/sihq', { exact: true }).last().waitFor();
  await editor.press('Enter');
  await page.getByText('本会话运行记录', { exact: true }).last().click();
  await page
    .locator('article')
    .filter({ hasText: task })
    .getByRole('button', { name: '查看详情' })
    .click();
  await page.locator('[aria-label="SiliconHQ 运行详情"]').waitFor();

  const diff = templates.findIndex((item) => item.id === 'git') + 1;
  assert.ok(diff);
  const rejected = await terminal(['/sihq run', String(diff), '/exit']);
  assert.ok(rejected.includes('Git diff') && !rejected.includes('请输入任务'), rejected);
  const cwd = join(run, 'project');
  execFileSync('git', ['init', '--quiet'], { cwd });
  writeFileSync(join(cwd, 'review.txt'), 'terminal diff fixture\n');
  execFileSync('git', ['add', 'review.txt'], { cwd });
  const reviewed = await terminal(['/sihq run', String(diff), '核对暂存差异', '/exit']);
  const diffJob = /已启动，Job ID：(\S+)/u.exec(reviewed)?.[1];
  assert.ok(diffJob, reviewed);
  const diffReceipt = await gui('launchReceipt', { sessionId, token: diffJob });
  const detail = await gui('runDetail', { sessionId, id: diffReceipt.flowId });
  assert.equal(detail.name, templates[diff - 1].name);
  const saved = JSON.parse(
    readFileSync(join(run, 'home/.llm-coder/workflows', detail.id, 'workflow.json'), 'utf8'),
  );
  assert.match(
    JSON.parse(saved.dsh.handoff.find((source) => source.kind === 'diff').text).staged,
    /terminal diff fixture/,
  );
  await page.keyboard.press('Escape');
  await page.locator('[aria-label="插件"]').first().click();
  await page.locator('[aria-label="查看 dsh-sihq"]').first().click();
  const row = page
    .locator('article')
    .filter({ has: page.getByText(templates[index].name, { exact: true }) });
  await row.getByRole('button', { name: '编辑', exact: true }).click();
  const renamed = '终端可见的新流程名';
  await page.getByLabel('流程名称', { exact: true }).fill(renamed);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('article').getByText(renamed, { exact: true }).first().waitFor();
  const menu = await terminal(['/sihq run', '/cancel', '/exit']);
  assert.ok(menu.includes(renamed) && !menu.includes(templates[index].name), menu);
  await verifyConfigCommands({ url, run, page, sessionId, terminal });
  await page.close();
  if (desktopBridge)
    await verifyRelease({
      context,
      url,
      run,
      cli,
      restartHost,
      stopHost,
      sessionId,
      jobId,
      flowId: receipt.flowId,
    });
}
