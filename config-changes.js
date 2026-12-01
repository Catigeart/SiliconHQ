import { changedRows } from './terminal/config-receipt.js';
import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { inspectInstances, instancesOf, instanceSchema, resolveRoute } from './agent-instances.js';
import { inspectTemplates, diffReview, workflowTemplateSchema } from './workflow-templates.js';
import { launchConfig } from './workflow-catalog.js';
import { builtinRoute, routing } from './native.js';
import {
  sameInstanceRoute,
  compatibleInstance,
  instanceProblem,
  routeProblem,
} from './route-compatibility.js';
import {
  builtinRoles,
  backendKey,
  isAgentStep,
  roleLabels,
  defaultRoleFields,
  instanceKey,
  workflowRowId,
} from './dist/workflow/rules.js';
import {
  builtinSettings,
  defaults,
  newTemplate,
  usages,
  replaceUsages,
} from './workflow-settings-model.js';
import {
  inspectBackends,
  backendCapabilities,
  backendKeyFor,
  backendPrefix,
  backendReferences,
  backendSchema,
} from './backend-definitions.js';

export const settingsNamespace = 'siliconhq-command';
const id = z.string().trim().min(1).max(80);
const target = { kind: z.enum(['workflow', 'agent', 'backend']), id };
const changeSchema = z.discriminatedUnion('op', [
  z.strictObject({
    ...target,
    op: z.enum(['create', 'update']),
    value: z.record(z.string(), z.unknown()),
  }),
  z.strictObject({ ...target, op: z.literal('delete'), replacement: id.optional() }),
  z.strictObject({ kind: z.literal('workflow'), id, op: z.literal('copy'), to: id, name: id }),
  z.strictObject({ kind: z.literal('workflow'), id, op: z.literal('default') }),
  z.strictObject({
    kind: target.kind,
    op: z.literal('repair'),
    index: z.number().int().nonnegative(),
    value: z.record(z.string(), z.unknown()).optional(),
  }),
]);

const builtinPatch = z
  .strictObject({
    id: z.literal('siliconhq').optional(),
    ...Object.fromEntries(
      Object.keys(defaultRoleFields).map((key) => [key, z.string().optional()]),
    ),
    reviewPolicy: z.enum(['strict', 'blocking']).optional(),
    maxRepairs: z.int().min(0).max(2).optional(),
  })
  .describe('内置 siliconhq 支持按字段更新。');

export function configSchema() {
  const input = (schema) => z.toJSONSchema(schema, { io: 'input' });
  const [write, remove, copy, makeDefault, repair] = changeSchema.options;
  const customId = id.regex(/^(?!siliconhq$)[\s\S]+$/, 'siliconhq 为内置流程保留');
  // The envelope supplies value.id. Domain validators receive the complete row.
  const optionalId = (shape) => z.strictObject({ ...shape.shape, id: shape.shape.id.optional() });
  const writes = (kind, key, value) => write.extend({ kind: z.literal(kind), id: key, value });
  const fixes = (kind, value) => repair.extend({ kind: z.literal(kind), value: value.optional() });
  const backendValue = z.union(backendSchema.options.map(optionalId));
  const changes = changeRequest(
    z.union([
      writes('agent', instanceSchema.shape.id, optionalId(instanceSchema)),
      writes('backend', backendSchema.options[0].shape.id, backendValue),
      writes('workflow', customId, optionalId(workflowTemplateSchema)),
      write.extend({
        kind: z.literal('workflow'),
        op: z.literal('update'),
        id: z.literal('siliconhq'),
        value: builtinPatch,
      }),
      remove.extend({ kind: z.enum(['agent', 'backend']) }),
      remove.extend({ kind: z.literal('workflow'), id: customId }),
      copy,
      makeDefault,
      fixes('agent', instanceSchema),
      fixes('backend', backendSchema),
      fixes('workflow', workflowTemplateSchema.safeExtend({ id: customId })),
    ]),
  );
  return {
    backend: input(backendSchema),
    agent: input(instanceSchema),
    workflow: input(workflowTemplateSchema),
    builtin: input(builtinPatch),
    changes: input(changes),
  };
}

export function configSnapshot(ctx) {
  const settings = ctx.get('settings');
  const descriptor = settings
    ?.describe({ redactSecrets: true })
    .find((item) => item.ns === settingsNamespace);
  if (!descriptor) throw new Error('找不到 SiliconHQ 的 DSH Settings 配置');
  const value = { ...defaults, templates: [diffReview], ...descriptor.value };
  const diagnostics = (rows) =>
    rows
      .filter((row) => row.diagnostic)
      .map(({ index, id, name, diagnostic }) => ({ index, id, name, diagnostic }));
  return {
    revision: descriptor.revision,
    writable: settings.writable,
    selected: backendKey(value.selectedTemplate),
    builtin: builtinSettings(value),
    workflows: value.templates,
    agents: value.agentInstances,
    backends: value.customBackends,
    backendDiagnostics: diagnostics(inspectBackends(value.customBackends)),
    agentDiagnostics: diagnostics(inspectInstances(value.agentInstances)),
    workflowDiagnostics: diagnostics(templateRows(value)),
  };
}

function uniqueIndex(rows, key, wanted) {
  const index = rows.findIndex((row) => key(row) === wanted);
  if (index >= 0 && rows.slice(index + 1).some((row) => key(row) === wanted))
    throw new Error('ID 重复，请按行修复：' + wanted);
  return index;
}

function replaceRow(rows, index, item) {
  if (index < 0) return [...rows, item];
  return rows.map((row, i) => (i === index ? item : row));
}

function changeBackend(config, c, index) {
  const rows = config.customBackends;
  if (c.op === 'delete') {
    if (c.replacement) throw new Error('请先将引用改到其他后端，再删除后端');
    const refs = backendReferences(config, c.id);
    if (refs.length) throw new Error('后端仍被引用：' + refs.join('、'));
    config.customBackends = rows.filter((_, i) => i !== index);
    return;
  }
  const item = backendSchema.parse({ ...c.value, id: c.id });
  if (rows.some((r, i) => i !== index && backendKey(r?.name) === item.name))
    throw new Error('后端名称重复');
  config.customBackends = replaceRow(rows, index, item);
}

function repairBackend(config, change) {
  const rows = config.customBackends;
  const broken = inspectBackends(rows)[change.index];
  if (!broken?.diagnostic) throw new Error('请选择需要修复的后端行');
  const next =
    change.value === undefined
      ? rows.filter((_, index) => index !== change.index)
      : replaceRow(rows, change.index, backendSchema.parse(change.value));
  if (change.value !== undefined) {
    const fixed = inspectBackends(next)[change.index];
    if (fixed.diagnostic) throw new Error(fixed.diagnostic);
    if (next.some((row, i) => i !== change.index && backendKey(row?.name) === fixed.name))
      throw new Error('后端名称重复');
  }
  if (
    broken.id &&
    !next.some((row) => typeof row?.id === 'string' && row.id.trim() === broken.id)
  ) {
    const refs = backendReferences(config, broken.id);
    if (refs.length) throw new Error('后端仍被引用：' + refs.join('、'));
  }
  config.customBackends = next;
}

function providersForChanges(live, rows, originalIds) {
  const listed = new Map(live.map((provider) => [provider.name, provider]));
  const providers = live.filter((provider) => !provider.name.startsWith(backendPrefix));
  for (const { value: backend } of inspectBackends(rows)) {
    if (!backend) continue;
    const key = backendKeyFor(backend.id);
    const current = listed.get(key);
    if (!originalIds.has(key) && (!current || current.backendStatus === 'offline')) {
      providers.push(backendCapabilities(backend));
    } else if (current) providers.push(current);
  }
  return providers;
}

function templateRows(config) {
  return inspectTemplates(config.templates, {
    instanceIds: new Set(instancesOf(config).map((i) => i.id)),
  });
}

async function checkWorkflowRoutes(config, id, providers, warnings, verifyModel) {
  const instances = instancesOf(config);
  const validBackends = new Set(
    inspectBackends(config.customBackends)
      .filter((entry) => entry.value)
      .map((entry) => backendKeyFor(entry.id)),
  );
  const steps =
    id === 'siliconhq'
      ? builtinRoles.map((role) => ({
          route: builtinRoute(config, role),
          name: roleLabels[role] ?? '反馈',
          read: role !== 'developer',
        }))
      : config.templates
          .find((t) => workflowRowId(t) === id)
          .steps.filter(isAgentStep)
          .map((step) => ({
            route: step,
            name: step.name,
            read: step.kind !== 'develop',
          }));
  for (const { route, name, read } of steps) {
    const resolved = resolveRoute(route, instances);
    const instance = resolved.instanceId && instances.find((i) => i.id === resolved.instanceId);
    if (instance && (route.model || route.provider || route.reasoningEffort))
      throw new Error(
        name + '：模型供应商、模型和思考强度由命名实例决定，请清除步骤上的模型覆盖。',
      );
    const effective = instance || resolved;
    const key = effective.backend;
    const base = providers.find((p) => p.name === key);
    if (key.startsWith(backendPrefix) && !validBackends.has(key))
      throw new Error(name + '：找不到有效的自定义后端：' + key);
    const problem = routeProblem(base, effective, read, { named: !!instance, allowOffline: true });
    if (problem) throw new Error(name + '：' + problem);
    await verifyModel(effective, base, name);
  }
}

function checkedTemplate(config, value) {
  const [row] = inspectTemplates([value], {
    instanceIds: new Set(instancesOf(config).map((i) => i.id)),
  });
  if (!row.template) throw new Error(row.diagnostic);
  return row.template;
}

async function changeAgent(config, c, providers, index, verifyModel) {
  const refs = usages(config, instanceKey(c.id));
  const rows = config.agentInstances;
  if (c.op === 'delete') {
    if (refs.length || c.replacement) {
      const next = instancesOf(config).find((i) => i.id === c.replacement && i.id !== c.id);
      if (!next || !compatibleInstance(providers, next, refs))
        throw new Error('请指定兼容的替换实例。引用位置：' + refs.map((r) => r.label).join('、'));
      await verifyModel(
        next,
        providers.find((p) => p.name === next.backend),
        next.name,
      );
      for (const op of replaceUsages(config, refs, instanceKey(next.id)))
        config[op.path[0]] = op.value;
    }
    config.agentInstances = rows.filter((_, i) => i !== index);
    return;
  }
  const candidate = { ...c.value, id: c.id };
  for (const field of ['agentPreset', 'provider', 'model', 'reasoningEffort', 'product'])
    if (candidate[field] === '') delete candidate[field];
  const [entry] = inspectInstances([candidate]);
  if (!entry.instance) throw new Error(entry.diagnostic);
  const item = entry.instance;
  if (rows.some((row, i) => i !== index && row?.name?.trim?.() === item.name))
    throw new Error('Agent 实例名称重复：' + item.name);
  const base = providers.find((p) => p.name === item.backend);
  if (base?.backendStatus === 'conflict') throw new Error(base.restriction);
  const renameOffline =
    (!base || base.registered === false) &&
    c.op === 'update' &&
    sameInstanceRoute(rows[index], item);
  if (!renameOffline) {
    const problem = instanceProblem(providers, item, refs);
    if (problem) throw new Error('实例路由不兼容：' + problem);
    if (item.reasoningEffort && !item.model && !base?.routeDefaults?.model)
      throw new Error('选择模型后再设置思考强度。');
    if (base.product) item.product = base.product;
  }
  await verifyModel(item, base, item.name);
  config.agentInstances = replaceRow(rows, index, item);
}

function changeWorkflow(config, c, index) {
  const builtin = c.id === 'siliconhq';
  if (c.op === 'default') {
    if (!builtin) checkedTemplate(config, config.templates[index]);
    config.selectedTemplate = c.id;
  } else if (c.op === 'copy') {
    if (c.to === 'siliconhq' || uniqueIndex(config.templates, workflowRowId, c.to) >= 0)
      throw new Error('目标流程 ID 已存在');
    const seed = newTemplate(
      c.id,
      config,
      config.templates.filter((t) => t?.name),
    );
    config.templates = [
      ...config.templates,
      checkedTemplate(config, { ...seed, id: c.to, name: c.name }),
    ];
  } else if (c.op === 'delete') {
    if (builtin) throw new Error('内置流程不能删除');
    config.templates = config.templates.filter((_, i) => i !== index);
    if (config.selectedTemplate === c.id || c.replacement) {
      const next = c.replacement ?? 'siliconhq';
      if (next !== 'siliconhq')
        checkedTemplate(
          config,
          config.templates[uniqueIndex(config.templates, workflowRowId, next)],
        );
      if (config.selectedTemplate === c.id) config.selectedTemplate = next;
    }
  } else if (builtin) {
    const parsed = builtinPatch.safeParse(c.value);
    if (!parsed.success) throw new Error('内置流程字段无效：' + parsed.error.message);
    const { id: builtinId, ...patch } = parsed.data;
    Object.assign(config, patch);
    if (Object.keys(c.value).some((k) => Object.hasOwn(defaultRoleFields, k)))
      routing(launchConfig(config, 'siliconhq', undefined), undefined);
  } else {
    config.templates = replaceRow(
      config.templates,
      index,
      checkedTemplate(config, { ...c.value, id: c.id }),
    );
  }
}

// Build a single DSH mutation against the exact snapshot observed by the caller.
// Only touched rows are validated, so unrelated legacy rows survive normal edits.
function changeRequest(change) {
  return z.strictObject({
    revision: z.number().int().nonnegative(),
    changes: z.array(change).min(1).max(256),
  });
}
const requestSchema = changeRequest(changeSchema);
/** @param {any} snapshot @param {any} request @param {Function} loadProviders @param {(route:any)=>Promise<{state:string,detail:string}>} [inspectModel] */
export async function prepareChanges(snapshot, request, loadProviders, inspectModel = undefined) {
  const { revision, changes } = requestSchema.parse(request);
  if (revision !== snapshot.revision)
    throw Object.assign(new Error('配置版本已变化，请重新读取后合并'), {
      code: 'settings/conflict',
    });
  const original = {
    ...snapshot.builtin,
    templates: snapshot.workflows,
    agentInstances: snapshot.agents,
    customBackends: snapshot.backends ?? [],
    selectedTemplate: backendKey(snapshot.selected),
  };
  const config = { ...original };
  const rowFields = { workflow: 'templates', agent: 'agentInstances', backend: 'customBackends' };
  // Only original rows can be named by a repair index. Appends never move them.
  const positions = Object.fromEntries(
    Object.entries(rowFields).map(([kind, field]) => [
      kind,
      original[field].map((_, index) => index),
    ]),
  );
  let live;
  const originalIds = new Set(
    inspectBackends(original.customBackends)
      .filter((r) => r.value)
      .map((r) => backendKeyFor(r.id)),
  );
  const warnings = new Set();
  const modelChecks = new Map();
  async function verifyModel(route, base, label) {
    if (!base || base.registered === false) {
      warnings.add(label + '：后端未就绪：' + route.backend);
      return;
    }
    if (
      !inspectModel ||
      base.backendStatus === 'planned' ||
      !(route.provider || route.model || route.reasoningEffort || base.routeDefaults)
    )
      return;
    const selection = {
      backend: route.backend,
      product: base.product,
      provider: route.provider,
      model: route.model,
      reasoningEffort: route.reasoningEffort,
    };
    const key = JSON.stringify(selection);
    if (!modelChecks.has(key)) modelChecks.set(key, inspectModel(selection));
    let check;
    try {
      check = await modelChecks.get(key);
    } catch (error) {
      throw new Error(label + '：' + error.message, { cause: error });
    }
    if (check.state === 'unconfirmed') warnings.add(label + '：' + check.detail);
  }
  async function providers() {
    live ??= await loadProviders();
    return providersForChanges(live, config.customBackends, originalIds);
  }
  async function checkNewBackend(id) {
    const key = backendKeyFor(id);
    live ??= await loadProviders();
    const current = live.find((p) => p.name === key);
    if (current?.backendStatus === 'conflict') throw new Error(current.restriction);
  }
  async function repair(c) {
    if (c.kind === 'backend') {
      repairBackend(config, c);
      if (c.value) await checkNewBackend(config.customBackends[c.index].id);
    } else {
      const agent = c.kind === 'agent';
      const key = agent ? 'agentInstances' : 'templates';
      const rows = config[key];
      const broken = (agent ? inspectInstances(rows) : templateRows(config))[c.index];
      if (!broken?.diagnostic) throw new Error('请选择需要修复的配置行');
      let newId;
      if (c.value === undefined) config[key] = rows.filter((_, i) => i !== c.index);
      else {
        newId = id.parse(c.value.id);
        if (rows.some((r, i) => i !== c.index && backendKey(r?.id) === newId))
          throw new Error('ID 已被占用，请另取一个 ID');
        if (agent)
          await changeAgent(config, { ...c, id: newId }, await providers(), c.index, verifyModel);
        else {
          config.templates = replaceRow(rows, c.index, checkedTemplate(config, c.value));
          await checkWorkflowRoutes(config, newId, await providers(), warnings, verifyModel);
        }
      }
      if (broken.id && !config[key].some((r) => backendKey(r?.id) === broken.id)) {
        if (agent) {
          const refs = usages(config, instanceKey(broken.id));
          if (refs.length) throw new Error('实例仍被引用：' + refs.map((r) => r.label).join('、'));
        } else if (config.selectedTemplate === broken.id && broken.id !== 'siliconhq')
          config.selectedTemplate = newId ?? 'siliconhq';
      }
    }
  }
  for (const [n, c] of changes.entries()) {
    try {
      if (c.op === 'repair') {
        const field = rowFields[c.kind];
        const index = positions[c.kind].indexOf(c.index);
        if (index < 0 || !isDeepStrictEqual(original[field][c.index], config[field][index]))
          throw new Error('原配置行不存在或已在本批次中变更，请重新读取');
        await repair({ ...c, index });
        if (c.value === undefined) positions[c.kind].splice(index, 1);
        else positions[c.kind][index] = -1;
        continue;
      }
      const agent = c.kind === 'agent';
      const backend = c.kind === 'backend';
      const index =
        agent || backend
          ? uniqueIndex(
              backend ? config.customBackends : config.agentInstances,
              (row) => (typeof row?.id === 'string' ? row.id.trim() : ''),
              c.id,
            )
          : uniqueIndex(config.templates, workflowRowId, c.id);
      const exists = index >= 0 || (c.kind === 'workflow' && c.id === 'siliconhq');
      if (c.op === 'create' ? exists : !exists) throw new Error(exists ? 'ID 已存在' : 'ID 不存在');
      if (
        'value' in c &&
        c.value.id !== undefined &&
        (typeof c.value.id !== 'string' || c.value.id.trim() !== c.id)
      )
        throw new Error('配置 ID 与目标 ID 不一致');
      if (index >= 0 && (c.kind !== 'workflow' || c.id !== 'siliconhq')) {
        if (c.op === 'delete') positions[c.kind].splice(index, 1);
        else if (c.op === 'update') positions[c.kind][index] = -1;
      }
      if (backend) {
        changeBackend(config, c, index);
        if (c.op === 'create') await checkNewBackend(c.id);
        else if (c.op === 'update') {
          const base = (await providers()).find((p) => p.name === backendKeyFor(c.id));
          if (base?.backendStatus === 'conflict') throw new Error(base.restriction);
        }
      } else if (agent) {
        await changeAgent(config, c, await providers(), index, verifyModel);
      } else {
        changeWorkflow(config, c, index);
        const onlyPolicy =
          c.id === 'siliconhq' &&
          c.op === 'update' &&
          Object.keys(c.value).every((k) => ['id', 'reviewPolicy', 'maxRepairs'].includes(k));
        if (!onlyPolicy && ['create', 'update', 'copy', 'default'].includes(c.op))
          await checkWorkflowRoutes(
            config,
            c.op === 'copy' ? c.to : c.id,
            await providers(),
            warnings,
            verifyModel,
          );
      }
    } catch (e) {
      throw new Error(
        'changes[' +
          n +
          '] ' +
          c.kind +
          ' ' +
          ('id' in c ? c.id : '第 ' + (c.index + 1) + ' 行') +
          '：' +
          e.message,
      );
    }
  }
  const ops = Object.keys(original)
    .filter((k) => !isDeepStrictEqual(config[k], original[k]))
    .map((key) => ({ op: 'set', path: [key], value: config[key] }));
  const targets = changedRows(original, ops);
  return {
    revision,
    ops,
    ...(Object.keys(targets).length && { targets }),
    ...(warnings.size > 0 && { warnings: [...warnings] }),
  };
}
