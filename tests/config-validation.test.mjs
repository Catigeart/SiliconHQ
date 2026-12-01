import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { prepareChanges, configSchema } from '../config-changes.js';
import { routeFor } from '../agent-routing.js';
import { registerReadonlyCodex } from '../codex-backend.js';
import { checkModel } from '../model-route.js';
import { backendReferences } from '../backend-definitions.js';
const agent = { id: 'a', name: 'A', backend: 'spawn', provider: 'registered', model: 'base' };
const config = {
  revision: 1,
  selected: 'broken',
  builtin: {},
  backends: [],
  agents: [agent],
  workflows: [{ id: 'broken' }, null],
};
const base = { name: 'spawn', read: true, develop: true, modelOverride: true };
const flow = {
  id: 'fixed',
  name: 'Fixed',
  steps: [{ id: 's', kind: 'read', name: 'Read', backend: 'sihq-agent:a', instructions: 'read' }],
};
const ctx = {
  get(key) {
    if (key === 'llm')
      return {
        listProviders: () => [{ id: 'registered' }],
        resolveCallConfig: async ({ model }) => {
          if (model === 'disabled') throw Error('disabled model');
        },
      };
  },
};
const prepare = (changes, snapshot = config) =>
  prepareChanges(
    snapshot,
    { revision: 1, changes },
    async () => [base],
    (r) => checkModel(ctx, r),
  );
test('repair uses ordinary route checks, leaves unrelated damage intact and follows a repaired default', async () => {
  const fix = (value) => prepare([{ kind: 'workflow', op: 'repair', index: 0, value }]);
  for (const field of ['provider', 'model', 'reasoningEffort']) {
    const value = { ...flow, steps: [{ ...flow.steps[0], [field]: 'ignored' }] };
    await assert.rejects(fix(value), /Read.*命名实例/);
    await assert.rejects(
      prepare([{ kind: 'workflow', op: 'create', id: value.id, value }]),
      /Read.*命名实例/,
    );
  }
  await assert.rejects(
    fix({
      ...flow,
      steps: [{ ...flow.steps[0], kind: 'develop', backend: 'sihq-codex-readonly' }],
    }),
    /写权限/,
  );
  for (const provider of ['missing', 'registered']) {
    await assert.rejects(
      fix({
        ...flow,
        steps: [{ ...flow.steps[0], backend: 'spawn', provider, model: 'disabled' }],
      }),
      provider === 'missing' ? /未注册模型供应商/ : /disabled model/,
    );
  }
  const { ops } = await fix(flow);
  assert.equal(ops.find((o) => o.path[0] === 'selectedTemplate').value, flow.id);
  assert.deepEqual(
    ops.find((o) => o.path[0] === 'templates').value.map((r) => r?.id),
    ['fixed', undefined],
  );
});
test('agent repair cannot orphan a reference or introduce an incompatible route', async () => {
  const snapshot = { ...config, agents: [{ id: 'a' }], workflows: [flow] };
  const change = (value) => prepare([{ kind: 'agent', op: 'repair', index: 0, value }], snapshot);
  await assert.rejects(change(undefined), /仍被引用/);
  await assert.rejects(change({ ...agent, id: 'other' }), /仍被引用/);
  await assert.rejects(change({ ...agent, model: 'disabled' }), /disabled model/);
  await assert.rejects(change({ ...agent, backend: 'offline' }), /不兼容/);
  assert.deepEqual((await change(agent)).ops[0].value, [agent]);
  await assert.rejects(
    prepare([{ kind: 'agent', op: 'repair', index: 0, value: agent }]),
    /需要修复/,
  );
  assert.deepEqual(
    backendReferences(
      { agentInstances: [{ name: 'Old', backend: ' sihq-backend:old ' }], templates: [] },
      'old',
    ),
    ['Agent · Old'],
  );
});
test('builtin roles reject dormant model fields on named agents', async () => {
  await assert.rejects(
    prepare([
      {
        kind: 'workflow',
        op: 'update',
        id: 'siliconhq',
        value: { reviewer: 'sihq-agent:a', reviewerModel: 'ignored' },
      },
    ]),
    /审查.*命名实例/,
  );
});
test('reserved read-only name only becomes available when the SIHQ provider is registered', async () => {
  const key = 'sihq-codex-readonly',
    listeners = new Map();
  const registry = new Map([[key, { name: key, capabilities: { agentOptions: true } }]]);
  const service = {
    getProvider: (k) => registry.get(k),
    registerProvider: (p) => registry.set(p.name, p),
  };
  registerReadonlyCodex({ subagents: service, on: (e, f) => listeners.set(e, f) });
  assert.throws(() => routeFor(service, { backend: key }, true), /占用/);
  registry.delete(key);
  listeners.get('subagent/provider-removed')(key);
  await Promise.resolve();
  assert.equal(routeFor(service, { backend: key }, true).provider, key);
});

test('repair positions address rows of the initial revision, including identical malformed rows', async () => {
  for (const [kind, field, key] of [
    ['workflow', 'workflows', 'templates'],
    ['agent', 'agents', 'agentInstances'],
    ['backend', 'backends', 'customBackends'],
  ]) {
    const snapshot = {
      ...config,
      agents: [],
      workflows: [],
      backends: [],
      [field]: [null, null, { id: 'keep' }],
    };
    const repair = (index) => ({ kind, op: 'repair', index });
    for (const changes of [
      [repair(0), repair(1)],
      [repair(1), repair(0)],
    ]) {
      const result = await prepare(changes, snapshot);
      assert.deepEqual(result.ops.find((op) => op.path[0] === key).value, [{ id: 'keep' }]);
    }
    await assert.rejects(prepare([repair(0), repair(0)], snapshot), /本批次/);
  }
});

test('deleting a legacy whitespace-padded default switches the default in the same mutation', async () => {
  const result = await prepare([{ kind: 'workflow', op: 'delete', id: 'fixed' }], {
    ...config,
    selected: ' fixed ',
    workflows: [flow],
  });
  assert.equal(result.ops.find((op) => op.path[0] === 'selectedTemplate').value, 'siliconhq');
});

test('the published input schema distinguishes builtin patches from full custom definitions', () => {
  const { changes, builtin } = configSchema();
  assert.ok(builtin.properties.reviewer);
  const validator = z.fromJSONSchema(changes);
  const accepts = (kind, op, id, value) =>
    validator.safeParse({ revision: 2, changes: [{ kind, op, id, value }] }).success;
  assert.ok(accepts('workflow', 'update', 'siliconhq', { maxRepairs: 1 }));
  assert.equal(accepts('workflow', 'update', 'siliconhq', { name: 'renamed' }), false);
  assert.equal(accepts('workflow', 'create', 'siliconhq', { maxRepairs: 1 }), false);
  assert.equal(accepts('workflow', 'update', 'custom', { maxRepairs: 1 }), false);
  assert.ok(accepts('workflow', 'create', 'custom', { name: flow.name, steps: flow.steps }));
  assert.ok(accepts('agent', 'create', 'a', { name: 'A', backend: 'spawn' }));
  assert.ok(
    accepts('backend', 'create', 'writer', { name: 'Writer', type: 'acp', command: 'test' }),
  );
  assert.equal(accepts('backend', 'create', 'writer', { name: 'Writer', type: 'acp' }), false);
});
