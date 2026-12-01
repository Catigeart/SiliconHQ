import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { configCommand } from '../../terminal/config.js';
import { connect } from '../../terminal/transport.js';
import { verifyWorkflowRepair, verifyInstanceRepair } from './instance-repair.mjs';
import { verifyBackendConfig, verifyBackendRepair } from './backend-config.mjs';

export async function verifyConfigCommands({ url, run, page, sessionId, terminal }) {
  const cmd = (...args) => configCommand(args, () => connect(url));
  let { revision } = await cmd('config', 'show');
  const file = join(run, 'config-changes.json');
  const agent = 'terminal-test-reader',
    workflow = 'terminal-test-review';
  const copy = workflow + '-copy';
  async function submit(changes, action = 'apply', version = revision) {
    writeFileSync(file, JSON.stringify({ revision: version, changes }));
    const result = await cmd('config', action, file);
    if (action === 'apply') revision = result.revision;
    return result;
  }
  const change = (kind, op, id, extra = {}) => ({ kind, op, id, ...extra });
  async function saveBuiltinBudget() {
    const before = await cmd('workflow', 'get', 'siliconhq');
    const budget = before.value.maxRepairs === 1 ? 2 : 1;
    const builtinRow = page
      .locator('article')
      .filter({ has: page.getByText('SiliconHQ 开发流程', { exact: true }) });
    await builtinRow.getByRole('button', { name: '编辑', exact: true }).click();
    await page.getByRole('combobox', { name: /修复次数总上限/ }).selectOption(String(budget));
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await builtinRow.waitFor();
    const saved = await cmd('workflow', 'get', 'siliconhq');
    assert.equal(saved.value.maxRepairs, budget);
    assert.ok(!Object.hasOwn(saved.value, 'customBackends'));
    revision = saved.revision;
  }
  await saveBuiltinBudget();
  await verifyBackendConfig(cmd, submit, page, run, saveBuiltinBudget);
  const transport = await connect(url);
  // Exercise both uncertain commits and stale previews against the real RC5 registry.
  const proof = 'preview-version-check';
  const definition = { type: 'acp', name: '版本校验', command: 'unused-fixture-a' };
  const proofFlow = {
    name: '版本校验工作流',
    steps: [
      {
        id: 'dev',
        name: 'Dev',
        kind: 'develop',
        backend: 'sihq-backend:' + proof,
        instructions: 'probe',
      },
    ],
  };
  await submit([
    change('backend', 'create', proof, { value: definition }),
    change('workflow', 'create', proof, { value: proofFlow }),
  ]);
  const preview = await transport('sihqCatalog/prepareLaunch', { sessionId, selected: proof });
  assert.ok(preview.flow.preflight.ok);
  writeFileSync(
    file,
    JSON.stringify({
      revision,
      changes: [
        change('backend', 'update', proof, {
          value: { ...definition, command: 'unused-fixture-b' },
        }),
      ],
    }),
  );
  let writes = 0;
  const recovered = await configCommand(
    ['config', 'apply', file],
    async () => async (method, args) => {
      const reply = await transport(method, args);
      if (method === 'settings/mutate') {
        writes++;
        throw Error('simulated lost acknowledgement');
      }
      return reply;
    },
  );
  assert.equal(recovered.status, 'matched');
  assert.equal(writes, 1);
  revision = recovered.revision;
  const staleLaunch = await transport('commands/execute', {
    agentId: sessionId,
    line: '/sihq ' + JSON.stringify(['launch', preview.token, 'probe']),
    submittedAttachments: [],
  });
  assert.notEqual(staleLaunch.result.kind, 'success');
  assert.match(staleLaunch.result.text, /执行配置已变更/);
  const refreshed = await transport('sihqCatalog/prepareLaunch', {
    sessionId,
    selected: proof,
    replaces: preview.token,
  });
  assert.ok(refreshed.flow.preflight.ok);
  // Continue a real spawn delegation through the official ACP adapter in the same DSH host.
  const backend = 'sihq-backend:' + proof;
  const captured = join(run, 'round-acp-input.json');
  const transferStep = proofFlow.steps[0];
  await submit([
    change('backend', 'update', proof, {
      value: {
        ...definition,
        command: 'node',
        args: [join(run, 'test-agent.cjs')],
        env: {
          TEST_INPUT: captured,
          TEST_REPLY: JSON.stringify({
            summary: 'ACP finished',
            outcome: 'implemented',
            changes: [],
            validations: [],
            remaining: [],
          }),
        },
      },
    }),
    change('workflow', 'update', proof, {
      value: {
        ...proofFlow,
        steps: [{ ...transferStep, backend: 'sihq-agent:quick', instructions: 'SMOKE_TRANSFER' }],
      },
    }),
  ]);
  const start = await transport('sihqCatalog/prepareLaunch', { sessionId, selected: proof });
  const started = await transport('commands/execute', {
    agentId: sessionId,
    line: '/sihq ' + JSON.stringify(['launch', start.token, 'first task']),
    submittedAttachments: [],
  });
  assert.equal(started.result.kind, 'success', started.result.text);
  const { flowId } = await transport('sihqCatalog/launchReceipt', {
    sessionId,
    token: start.token,
  });
  const record = join(run, 'home/.llm-coder/workflows', flowId, 'workflow.json');
  async function completed(round) {
    for (let i = 0; i < 160; i++) {
      const data = JSON.parse(readFileSync(record, 'utf8'));
      if ((data.round ?? 1) === round && data.status === 'completed') return data;
      assert.notEqual(data.status, 'failed', JSON.stringify(data.steps.at(-1)));
      await delay(125);
    }
    throw Error('Round did not finish: ' + round);
  }
  const first = await completed(1);
  const check = await transport('sihqCatalog/prepareContinuation', { sessionId, id: flowId });
  const index = check.flow.routeTargets[0].options.findIndex((option) => option.key === backend);
  assert.ok(index >= 0);
  const transcript = await terminal([
    '/sihq continue ' + flowId,
    '1',
    String(index + 1),
    '',
    '1',
    'second task',
    '/exit',
  ]);
  assert.match(transcript, /已启动，Job ID/);
  const second = await completed(2);
  assert.equal(first.dsh.template.steps[0].instanceId, 'quick');
  assert.equal(second.dsh.template.steps[0].backend, backend);
  const handoff = second.dsh.handoff.find((source) => source.kind === 'report');
  assert.equal(JSON.parse(handoff.text).summary, 'SMOKE_TRANSFER');
  const prompt = JSON.parse(readFileSync(captured, 'utf8'))
    .prompt.map((p) => p.text)
    .join(' ');
  assert.ok(
    prompt.includes(
      JSON.stringify({ kind: handoff.kind, label: handoff.label, text: handoff.text }),
    ),
  );
  assert.ok(prompt.includes('second task'));
  assert.equal((await cmd('workflow', 'get', proof)).value.steps[0].backend, 'sihq-agent:quick');
  await submit([change('workflow', 'delete', proof), change('backend', 'delete', proof)]);

  await verifyBackendRepair(cmd, page, transport);
  assert.ok((await cmd('workflow', 'list')).diagnostics.some((d) => d.id === 'broken'));
  await verifyWorkflowRepair(page);
  assert.ok(!(await cmd('workflow', 'list')).diagnostics?.some((d) => d.id === 'broken'));
  await verifyInstanceRepair(page);
  const fileToImport = await transport('sihqCatalog/exportWorkflow', { id: 'evidence' });
  const importPlan = (file, version) =>
    transport('sihqCatalog/prepareImport', {
      file,
      revision: version,
      choices: [['spawn', 'spawn']],
      instanceChoices: [['quick', 'new']],
    });
  const version = (await cmd('config', 'show')).revision;
  await assert.rejects(
    importPlan(
      {
        ...fileToImport,
        instances: fileToImport.instances.map((i) => ({ ...i, provider: 'sihq-not-registered' })),
      },
      version,
    ),
    /未注册模型供应商/,
  );
  const imported = await importPlan(fileToImport, version);
  assert.ok(imported.ops.some((op) => op.path[0] === 'templates'));
  await assert.rejects(
    importPlan(fileToImport, version - 1),
    (e) => e.code === 'settings/conflict',
  );
  revision = (await cmd('config', 'show')).revision;
  const route = { backend: 'spawn', provider: 'sihq-test', model: 'quick', reasoningEffort: 'low' };
  const flow = {
    name: '终端创建的审查',
    steps: [
      {
        id: 'read',
        name: '检查报告',
        kind: 'read',
        backend: 'sihq-agent:' + agent,
        instructions: 'SMOKE_READ',
      },
    ],
  };
  const create = [
    change('agent', 'create', agent, { value: { name: '终端审查员', ...route } }),
    change('workflow', 'create', workflow, { value: flow }),
    change('workflow', 'default', workflow),
  ];
  assert.ok((await cmd('config', 'schema')).workflow.properties.steps);
  assert.ok((await cmd('providers')).some((p) => p.name === 'spawn'));
  assert.ok((await cmd('models', 'spawn', 'sihq-test')).models.some((m) => m.id === 'quick'));
  const wrongDev = {
    ...flow,
    steps: [{ ...flow.steps[0], kind: 'develop', backend: 'sihq-codex-readonly' }],
  };
  await assert.rejects(
    transport('sihqCatalog/validateTemplate', { template: { id: 'bad-readonly', ...wrongDev } }),
    /写权限/,
  );
  await assert.rejects(
    transport('sihqCatalog/validateInstanceRepair', {
      rows: [null],
      index: 0,
      value: {
        id: 'bad',
        name: 'Bad',
        backend: 'spawn',
        provider: 'sihq-not-registered',
        model: 'quick',
      },
    }),
    /未注册模型供应商/,
  );
  await assert.rejects(
    submit([change('workflow', 'create', 'bad-readonly', { value: wrongDev })], 'validate'),
    /检查报告.*写权限/,
  );
  const missingProvider = {
    ...flow.steps[0],
    backend: 'spawn',
    provider: 'sihq-not-registered',
    model: 'quick',
  };
  await assert.rejects(
    submit(
      [
        change('workflow', 'create', 'missing-llm', {
          value: { ...flow, steps: [missingProvider] },
        }),
      ],
      'validate',
    ),
    /未注册模型供应商/,
  );
  await assert.rejects(
    submit(
      [
        create[0],
        change('workflow', 'create', workflow, {
          value: {
            ...flow,
            steps: [{ ...flow.steps[0], model: 'ignored' }],
          },
        }),
      ],
      'validate',
    ),
    /命名实例/,
  );
  await submit(create, 'validate');
  await assert.rejects(cmd('agent', 'get', agent));
  const stale = revision;
  await submit(create);
  assert.equal((await cmd('config', 'show')).selected, workflow);
  assert.equal((await cmd('agent', 'get', agent)).value.reasoningEffort, 'low');
  await assert.rejects(submit(create, 'apply', stale), (e) => e.code === 'settings/conflict');
  await assert.rejects(submit([change('agent', 'delete', agent)]), /替换/);
  const title = 'GUI 原地修改终端流程';
  const guiRow = page
    .locator('article')
    .filter({ has: page.getByText(flow.name, { exact: true }) });
  await guiRow.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByLabel('流程名称', { exact: true }).fill(title);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('article').getByText(title, { exact: true }).first().waitFor();
  const edited = await cmd('workflow', 'get', workflow);
  assert.equal(edited.value.name, title);
  revision = edited.revision;
  const reviewedTitle = '命令行更新后的审查';
  await submit([
    change('workflow', 'update', workflow, { value: { ...edited.value, name: reviewedTitle } }),
    change('agent', 'update', agent, { value: { name: '终端审查员二版', ...route } }),
    change('workflow', 'copy', workflow, { to: copy, name: '终端流程副本' }),
  ]);
  await page.locator('article').getByText(reviewedTitle, { exact: true }).first().waitFor();
  assert.equal((await cmd('workflow', 'get', copy)).value.steps[0].backend, 'sihq-agent:' + agent);
  // Run the CLI-authored workflow from the actual GUI chat composer.
  await page.locator('[data-row-key="session:' + sessionId + '"]').click();
  const editor = page.locator('[contenteditable=true]').first();
  await editor.fill('/sihq');
  await editor.press('Enter');
  await page.getByText(reviewedTitle, { exact: true }).last().click();
  const dialog = page.getByRole('dialog', { name: reviewedTitle, exact: true });
  const modelLog = join(run, 'model.jsonl');
  const prior = readFileSync(modelLog, 'utf8').length;
  await dialog.getByRole('textbox', { name: '任务', exact: true }).fill('从 GUI 验证终端作者配置');
  const launched = page.waitForResponse(
    (r) => r.url().endsWith('/sihqCatalog/launchReceipt') && r.request().method() === 'POST',
  );
  await dialog.getByRole('button', { name: '开始执行', exact: true }).click();
  const receipt = (await (await launched).json()).result.value;
  assert.ok(receipt.jobId);
  const saved = JSON.parse(
    readFileSync(join(run, 'home/.llm-coder/workflows', receipt.flowId, 'workflow.json'), 'utf8'),
  );
  const step = saved.dsh.template.steps[0];
  assert.equal(step.instanceId, agent);
  assert.equal(step.model, route.model);
  assert.equal(step.reasoningEffort, route.reasoningEffort);
  const seen = () =>
    readFileSync(modelLog, 'utf8')
      .slice(prior)
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .some(
        (event) =>
          event.event === 'start' && event.tag === 'SMOKE_READ' && event.model === route.model,
      );
  const until = Date.now() + 15000;
  while (!seen() && Date.now() < until) await delay(100);
  assert.ok(seen(), 'the configured test provider actually received the selected model');

  await submit([
    change('agent', 'delete', agent, { replacement: 'quick' }),
    change('workflow', 'delete', workflow, { replacement: copy }),
  ]);
  assert.equal((await cmd('config', 'show')).selected, copy);
  assert.equal((await cmd('workflow', 'get', copy)).value.steps[0].backend, 'sihq-agent:quick');
  await submit([change('workflow', 'delete', copy)]);
  assert.equal((await cmd('config', 'show')).selected, 'siliconhq');
  const wrong = [
    create[0],
    change('workflow', 'create', workflow, {
      value: { ...flow, steps: [{ ...flow.steps[0], backend: 'sihq-agent:missing' }] },
    }),
  ];
  await assert.rejects(submit(wrong), /找不到引用/);
  await assert.rejects(cmd('agent', 'get', agent));
  const { value: builtin } = await cmd('workflow', 'get', 'siliconhq');
  await submit([
    change('workflow', 'update', 'siliconhq', { value: { ...builtin, maxRepairs: 0 } }),
  ]);
  assert.equal((await cmd('workflow', 'get', 'siliconhq')).value.maxRepairs, 0);
  await assert.rejects(submit([change('workflow', 'delete', 'siliconhq')]), /内置/);
}
