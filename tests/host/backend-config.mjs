import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';

export async function verifyBackendConfig(cmd, submit, page, run, saveBuiltinBudget) {
  const id = 'terminal-acp',
    backend = 'sihq-backend:' + id,
    agent = 'agent-acp-test';
  const fixture = join(run, 'test-agent.cjs');
  writeFileSync(
    fixture,
    `
    const lines = require('node:readline').createInterface({input:process.stdin});
    const send = data => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...data})+'\\n');
    lines.on('line',line=>{
      const q=JSON.parse(line);
      if(q.method==='initialize')send({id:q.id,result:{protocolVersion:1,agentCapabilities:{}}});
      if(q.method==='session/new')send({id:q.id,result:{sessionId:'test'}});
      if(q.method==='session/prompt'){
        if(process.env.TEST_INPUT)require('node:fs').writeFileSync(process.env.TEST_INPUT,JSON.stringify(q.params));
        send({method:'session/update',params:{sessionId:'test',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:process.env.TEST_REPLY}}}});
        send({id:q.id,result:{stopReason:'end_turn'}});
      }
    });`,
  );
  const value = {
    name: 'ACP 配置验收',
    type: 'acp',
    command: 'node',
    args: [fixture],
    env: { TEST_REPLY: 'SIHQ_OK' },
  };
  const batch = [
    { kind: 'backend', id, op: 'create', value },
    { kind: 'agent', id: agent, op: 'create', value: { name: 'ACP 连接验收', backend } },
  ];
  await submit(batch, 'validate');
  assert.ok(!(await cmd('providers')).some((p) => p.name === backend));
  await submit(batch);
  assert.ok((await cmd('providers')).some((p) => p.name === backend && p.registered));
  const result = await cmd('agent', 'check', agent, '--live');
  assert.equal(result.checks.at(-1).state, 'pass', JSON.stringify(result));
  await assert.rejects(submit([{ kind: 'backend', id, op: 'delete' }]), /仍被引用/);
  await saveBuiltinBudget();
  await page.getByRole('button', { name: '管理后端', exact: true }).click();
  await page
    .getByRole('article')
    .filter({ hasText: value.name })
    .getByRole('button', { name: '编辑', exact: true })
    .click();
  await page.getByLabel('后端名称', { exact: true }).fill('GUI 改名的 ACP');
  const latest = await cmd('workflow', 'get', 'siliconhq');
  await submit(
    [
      {
        kind: 'workflow',
        op: 'update',
        id: 'siliconhq',
        value: { maxRepairs: latest.value.maxRepairs === 1 ? 0 : 1 },
      },
    ],
    'apply',
    latest.revision,
  );
  await page.getByRole('button', { name: '保存后端', exact: true }).click();
  await page.getByText('GUI 改名的 ACP', { exact: true }).waitFor();
  const edited = await cmd('backend', 'get', id);
  assert.equal(edited.value.name, 'GUI 改名的 ACP');
  await page
    .locator('article')
    .filter({ hasText: edited.value.name })
    .getByRole('button', { name: '编辑', exact: true })
    .click();
  await page.getByLabel('后端名称', { exact: true }).fill('GUI 的草稿');
  await submit(
    [
      {
        kind: 'backend',
        op: 'update',
        id,
        value: { ...edited.value, name: 'CLI 保存值', permission: 'allow' },
      },
    ],
    'apply',
    edited.revision,
  );
  await page.getByRole('button', { name: '冲突处采用我的草稿' }).click();
  await page.getByRole('button', { name: '保存后端', exact: true }).click();
  await page.locator('article').filter({ hasText: 'GUI 的草稿' }).waitFor();
  assert.equal((await cmd('backend', 'get', id)).value.permission, 'allow');
  await page.getByRole('button', { name: '新建后端', exact: true }).click();
  await page.getByLabel('后端名称', { exact: true }).fill('GUI Claude');
  await page.getByLabel('后端 ID', { exact: true }).fill('gui-claude');
  await page.getByLabel('后端类型', { exact: true }).selectOption('claude-code');
  await page.getByLabel('思考模式', { exact: true }).selectOption('ultracode');
  await page.getByRole('button', { name: '添加工具', exact: true }).click();
  await page
    .getByRole('textbox', { name: '预授权工具（如 Workflow） 1', exact: true })
    .fill('Workflow');
  await page.getByRole('button', { name: '保存后端', exact: true }).click();
  const row = page.getByRole('article').filter({ hasText: 'GUI Claude' });
  await row.waitFor();
  const claude = (await cmd('backend', 'get', 'gui-claude')).value;
  assert.equal(claude.effort, 'ultracode');
  assert.deepEqual(claude.allowedTools, ['Workflow']);
  await row.getByRole('button', { name: '删除', exact: true }).click();
  await row.getByRole('button', { name: '确认删除', exact: true }).click();
  await row.waitFor({ state: 'detached' });
  assert.ok(!(await cmd('providers')).some((p) => p.name === 'sihq-backend:gui-claude'));
  await page.getByRole('button', { name: '返回工作流', exact: true }).click();
  const { revision } = await cmd('config', 'show');
  await submit(
    [
      { kind: 'agent', id: agent, op: 'delete' },
      { kind: 'backend', id, op: 'delete' },
    ],
    'apply',
    revision,
  );
}

export async function verifyBackendRepair(cmd, page, transport) {
  const { items, revision } = await cmd('backend', 'list');
  const good = { type: 'acp', id: 'healthy', name: 'Healthy', command: 'node' };
  const dup = { ...good, id: 'repair-me', name: 'Duplicate A' };
  const foreign = { ...good, id: 'occupied', name: 'Local conflicting definition' };
  await transport('settings/mutate', {
    ns: 'siliconhq-command',
    expectedRevision: revision,
    ops: [
      {
        op: 'set',
        path: ['customBackends'],
        value: [...items, null, dup, { ...dup, name: 'Duplicate B' }, good, foreign],
      },
    ],
  });
  const providers = await cmd('providers');
  assert.equal(providers.find((p) => p.name === 'sihq-backend:healthy').registered, true);
  assert.equal(providers.find((p) => p.name === 'sihq-backend:repair-me').registered, false);
  assert.equal(providers.find((p) => p.name === 'sihq-backend:occupied').backendStatus, 'conflict');
  const diagnostics = (await cmd('backend', 'list')).diagnostics;
  assert.equal(diagnostics.length, 3);
  await page.getByRole('button', { name: '管理后端', exact: true }).click();
  await page
    .getByText(/注册名已被其他 provider 占用/)
    .first()
    .waitFor();
  const broken = page.getByRole('article', { name: /Duplicate B/ });
  await broken.getByRole('button', { name: '修复后端' }).click();
  await broken.getByRole('textbox').fill(JSON.stringify({ ...good, id: 'fixed', name: 'Fixed' }));
  await broken.getByRole('button', { name: '保存修复' }).click();
  await page.locator('article').getByText('Fixed', { exact: true }).waitFor();
  const missing = page.getByRole('article', { name: /未命名后端/ });
  await missing.getByRole('button', { name: '删除后端' }).click();
  await missing.getByRole('button', { name: '确认删除' }).click();
  await missing.waitFor({ state: 'detached' });
  const restored = await cmd('backend', 'list');
  assert.equal(restored.diagnostics, undefined);
  assert.equal(
    (await cmd('providers')).find((p) => p.name === 'sihq-backend:repair-me').registered,
    true,
  );
  await page.getByRole('button', { name: '返回工作流', exact: true }).click();
}
