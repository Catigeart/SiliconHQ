import { providerCapabilities } from '../provider-discovery.js';
import { registerReadonlyCodex } from '../codex-backend.js';
import { routeFor } from '../agent-routing.js';
import { assertBackendOwnership } from '../backend-definitions.js';
import { exportWorkflow, prepareImport } from '../workflow-portable.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareChanges } from '../config-changes.js';
import { claudeLaunch, registerCustomBackends } from '../custom-backends.js';

const empty = { revision: 1, builtin: {}, workflows: [], agents: [], selected: 'siliconhq' };
const backend = {
  kind: 'backend',
  op: 'create',
  id: 'writer',
  value: {
    name: 'Claude 统筹',
    type: 'claude-code',
    effort: 'ultracode',
    allowedTools: ['Workflow'],
  },
};
const agent = {
  kind: 'agent',
  op: 'create',
  id: 'team',
  value: { name: '团队', backend: 'sihq-backend:writer' },
};
const run = (changes) => prepareChanges(empty, { revision: 1, changes }, async () => []);

test('a batch resolves newly defined backends and refuses dangling or read-only references', async () => {
  const change = await run([backend, agent]);
  assert.equal(change.ops.find((o) => o.path[0] === 'customBackends').value[0].effort, 'ultracode');
  await assert.rejects(
    run([backend, agent, { kind: 'backend', op: 'delete', id: 'writer' }]),
    /团队/,
  );
  const workflow = {
    kind: 'workflow',
    op: 'create',
    id: 'read',
    value: {
      name: '读',
      steps: [
        { id: 'a', kind: 'read', name: '读', instructions: 'read', backend: 'sihq-agent:team' },
      ],
    },
  };
  await assert.rejects(run([backend, agent, workflow]), /无法强制只读/);
  await assert.rejects(
    run([{ ...backend, value: { ...backend.value, allowedTools: ['--permission-mode'] } }]),
    /工具名/,
  );
});

test('Claude launch preserves SDK framing and uses a native CLI path as one argument', () => {
  const spec = {
    argv: ['claude.exe', '--input-format', 'stream-json', '--output-format', 'stream-json'],
    cwd: 'workspace',
    env: { TEST: 'value' },
  };
  const native = {
    command: 'C:/Program Files/Claude/claude.exe',
    effort: 'ultracode',
    allowedTools: ['Workflow'],
  };
  const result = claudeLaunch(spec, native);
  assert.deepEqual(result.argv, [
    native.command,
    ...spec.argv.slice(1),
    '--effort',
    'ultracode',
    '--allowedTools',
    'Workflow',
  ]);
  assert.equal(result.env, spec.env);
  assert.throws(() => claudeLaunch({ ...spec, argv: ['node', 'cli.js'] }, native), /不兼容/);
});

test('execution changes replace the provider and removals release only the owned name', async () => {
  const providers = new Map(),
    events = new Map();
  const config = {
    customBackends: [
      { ...backend.value, id: 'writer', envFrom: { KEY: 'SIHQ_TEST_UNCONFIGURED_SOURCE' } },
    ],
  };
  const ctx = {
    on: (name, cb) => events.set(name, cb),
    subagents: {
      getProvider: (k) => providers.get(k),
      registerProvider: (p) => {
        providers.set(p.name, p);
        return () => providers.delete(p.name);
      },
    },
    logger: { warn() {} },
  };
  registerCustomBackends(ctx, config);
  const original = providers.get('sihq-backend:writer');
  await assert.rejects(original.start({}), /SIHQ_TEST_UNCONFIGURED_SOURCE/);
  config.customBackends[0].envFrom = { KEY: 'SIHQ_TEST_UPDATED_UNCONFIGURED_SOURCE' };
  events.get('settings/document-updated')('siliconhq-command');
  assert.notEqual(providers.get(original.name), original);
  await assert.rejects(
    providers.get(original.name).start({}),
    /SIHQ_TEST_UPDATED_UNCONFIGURED_SOURCE/,
  );
  config.customBackends = [];
  events.get('settings/document-updated')('siliconhq-command');
  assert.equal(providers.size, 0);
});

test('damaged and duplicate backend rows remain individually repairable alongside usable rows', async () => {
  const row = { ...backend.value, id: backend.id };
  const healthy = { ...row, id: 'healthy', name: 'Healthy' };
  const config = { ...empty, backends: [null, row, { ...row, name: 'duplicate' }, healthy] };
  const providers = new Map(),
    events = new Map();
  const ctx = {
    on: (k, fn) => events.set(k, fn),
    logger: { warn() {} },
    subagents: {
      getProvider: (k) => providers.get(k),
      registerProvider(p) {
        providers.set(p.name, p);
        return () => providers.delete(p.name);
      },
    },
  };
  const settings = { customBackends: config.backends };
  registerCustomBackends(ctx, settings);
  assert.deepEqual([...providers.keys()], ['sihq-backend:healthy']);
  const change = (changes) =>
    prepareChanges(config, { revision: 1, changes }, async () => [
      { name: 'spawn', read: true, develop: true },
    ]);
  assert.equal(
    (await change([{ ...agent, value: { name: 'Independent', backend: 'spawn' } }])).ops.length,
    1,
  );
  await assert.rejects(change([{ kind: 'backend', op: 'repair', index: 2, value: row }]), /重复/);
  const repaired = await change([
    { kind: 'backend', op: 'repair', index: 2, value: { ...row, id: 'other', name: 'fixed' } },
    { kind: 'backend', op: 'repair', index: 0 },
  ]);
  settings.customBackends = repaired.ops[0].value;
  events.get('settings/document-updated')('siliconhq-command');
  assert.deepEqual([...providers.keys()].sort(), [
    'sihq-backend:healthy',
    'sihq-backend:other',
    'sihq-backend:writer',
  ]);
  await assert.rejects(change([{ kind: 'backend', op: 'repair', index: 3 }]), /需要修复/);
  await assert.rejects(
    prepareChanges(
      {
        ...config,
        agents: [{ id: 'team', name: 'Team', backend: 'sihq-backend:bad' }],
        backends: [{ id: 'bad' }],
      },
      { revision: 1, changes: [{ kind: 'backend', op: 'repair', index: 0 }] },
      async () => [],
    ),
    /仍被引用/,
  );
});

test('a foreign provider cannot claim a configured SIHQ identity at validation or dispatch', async () => {
  const name = 'sihq-backend:writer';
  const foreign = {
    name,
    capabilities: { agentOptions: true, agentPreset: true },
    start: () => assert.fail('foreign dispatch'),
  };
  const registry = new Map([[name, foreign]]),
    events = new Map();
  const ctx = {
    on: (k, f) => events.set(k, f),
    logger: { warn() {} },
    subagents: {
      getProvider: (k) => registry.get(k),
      registerProvider(p) {
        registry.set(p.name, p);
        return () => registry.delete(p.name);
      },
    },
  };
  const rows = [{ ...backend.value, id: 'writer' }];
  registerCustomBackends(ctx, { customBackends: rows });
  const list = async () => providerCapabilities(ctx.subagents, [name], []);
  assert.equal((await list())[0].backendStatus, 'conflict');
  await assert.rejects(
    prepareChanges(empty, { revision: 1, changes: [backend, agent] }, list),
    /占用/,
  );
  await assert.rejects(
    prepareChanges({ ...empty, backends: rows }, { revision: 1, changes: [agent] }, list),
    /占用/,
  );
  assert.throws(() => routeFor(ctx.subagents, { backend: name }, false), /占用/);
  assert.throws(() => assertBackendOwnership(ctx.subagents, name), /占用/);
  registry.delete(name);
  events.get('subagent/provider-removed')(name);
  await Promise.resolve();
  assert.equal((await list())[0].backendStatus, 'ready');
  assert.equal(routeFor(ctx.subagents, { backend: name }, false).provider, name);
});

test('configuration, import and dispatch agree on a known incompatible route, and offline work stays editable', async () => {
  const flow = {
    id: 'review',
    name: 'Review',
    steps: [
      {
        id: 'dev',
        name: 'Build',
        kind: 'develop',
        instructions: 'build',
        backend: 'sihq-codex-readonly',
      },
    ],
  };
  let readonly;
  registerReadonlyCodex({
    subagents: {
      registerProvider(p) {
        readonly = p;
      },
    },
  });
  const service = { getProvider: (key) => (key === readonly.name ? readonly : undefined) };
  const bases = providerCapabilities(service, ['sihq-codex-readonly'], []);
  const save = (flow) =>
    prepareChanges(
      empty,
      { revision: 1, changes: [{ kind: 'workflow', op: 'create', id: flow.id, value: flow }] },
      async () => bases,
    );
  await assert.rejects(save(flow), /Build.*开发步骤需要工作区写权限/);
  const file = exportWorkflow({ templates: [flow] }, flow.id);
  assert.throws(
    () => prepareImport({}, file, [['sihq-codex-readonly', 'sihq-codex-readonly']], bases),
    /开发步骤需要工作区写权限/,
  );
  assert.throws(() => routeFor(service, flow.steps[0], false), /开发步骤需要工作区写权限/);
  const result = await save({ ...flow, steps: [{ ...flow.steps[0], backend: 'offline' }] });
  assert.equal(result.ops.length, 1);
  assert.match(result.warnings[0], /Build.*offline/);
});

test('a preview pins only execution settings and can confirm a changed instance on reassignment', async () => {
  const { launchConfig } = await import('../workflow-catalog.js');
  const { continuationBackends } = await import('../backend-revisions.js');
  const { resolveStartPlan } = await import('../native.js');
  const { reassignmentOptions, resolveReassignment } = await import('../workflow-reassignment.js');
  const events = new Map(),
    providers = new Map();
  const subagents = {
    getProvider: (n) => providers.get(n),
    registerProvider: (p) => {
      providers.set(p.name, p);
      return () => providers.delete(p.name);
    },
  };
  const ctx = {
    subagents,
    on: (n, cb) => events.set(n, cb),
    logger: { warn() {} },
    get: (n) => (n === 'subagents' ? subagents : undefined),
  };
  const conf = {
    customBackends: [
      {
        id: 'writer',
        name: 'writer',
        type: 'acp',
        command: 'fixture-a',
        envFrom: { CONFIG: 'NOT_A_CREDENTIAL' },
      },
    ],
    agentInstances: [{ id: 'developer', name: 'Dev', backend: 'sihq-backend:writer' }],
    templates: [
      {
        id: 'w',
        name: 'Work',
        steps: [
          {
            id: 'dev',
            kind: 'develop',
            instructions: 'code',
            name: 'Dev',
            backend: 'sihq-agent:developer',
          },
        ],
      },
    ],
  };
  registerCustomBackends(ctx, conf);
  const preview = launchConfig(conf, 'w');
  const frozen = resolveStartPlan(preview, 's', 'w'),
    route = frozen.template.steps[0];
  const old = subagents.getProvider(route.backend);
  const update = () => events.get('settings/document-updated')('siliconhq-command');
  conf.customBackends[0].name = 'display rename';
  update();
  assert.equal(subagents.getProvider(route.backend), old);
  assert.equal(routeFor(subagents, route, false).provider, route.backend);
  conf.customBackends.push({ id: 'other', name: 'Other', type: 'acp', command: 'other' });
  update();
  assert.equal(routeFor(subagents, route, false).provider, route.backend);
  conf.customBackends[0].command = 'fixture-b';
  update();
  assert.notEqual(subagents.getProvider(route.backend), old);
  assert.throws(
    () => routeFor(subagents, resolveStartPlan(preview, 's', 'w').template.steps[0], false),
    /配置已变更/,
  );
  assert.ok(!JSON.stringify(frozen).includes('NOT_A_CREDENTIAL'));
  const fresh = resolveStartPlan(conf, 's', 'w').template.steps[0];
  const renewed = continuationBackends(frozen, conf);
  assert.deepEqual(renewed.changed, [route.backend]);
  assert.equal(renewed.plan.template.steps[0].backendRevision, fresh.backendRevision);
  assert.notEqual(frozen.template.steps[0].backendRevision, fresh.backendRevision);
  const legacy = { ...route };
  delete legacy.backendRevision;
  const nextBuiltin = continuationBackends({ session: 's', roles: { developer: legacy } }, conf);
  assert.deepEqual(nextBuiltin.changed, [route.backend]);
  assert.equal(nextBuiltin.plan.roles.developer.backendRevision, fresh.backendRevision);
  assert.equal(routeFor(subagents, fresh, false).provider, route.backend);
  const flow = {
    id: 'f',
    cwd: process.cwd(),
    status: 'failed',
    dsh: frozen,
    graph: { batch: ['run'] },
    steps: [{ runId: 'run', executionId: 'e', node: 'dev', stage: 'implement', status: 'failed' }],
  };
  const { options } = await reassignmentOptions(ctx, conf, flow, 'e');
  assert.equal(options[0].id, 'developer');
  const request = {
    executionId: 'e',
    instanceId: 'developer',
    confirmed: true,
    revision: options[0].revision,
  };
  assert.equal(
    resolveReassignment(conf, flow, request).route.backendRevision,
    fresh.backendRevision,
  );
  conf.customBackends[0].command = 'fixture-c';
  update();
  assert.throws(() => resolveReassignment(conf, flow, request), /重新选择/);
});
