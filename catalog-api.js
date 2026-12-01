import {
  templateEntries,
  catalogTemplates,
  availableProviders,
  launchConfig,
} from './workflow-catalog.js';
import { exportWorkflow, inspectImport, planImport } from './workflow-portable.js';
import { sessionWorkspace } from './dsh-workspace.js';
import { checkModel } from './model-route.js';
import { checkInstance, modelChoices } from './instance-health.js';
import { listPresetOptions, readonlyPreset } from './preset-options.js';
import {
  resolveRoute,
  inspectInstances,
  instanceRows,
  instancesOf,
  validateInstanceRepair,
  productEntries,
} from './agent-instances.js';
import { previewStepInput } from './step-prompt.js';
import { configSnapshot, configSchema, prepareChanges } from './config-changes.js';
import { workflowRowId } from './dist/workflow/rules.js';
import { inspectTemplates } from './workflow-templates.js';
import { backendKeyFor, inspectBackends } from './backend-definitions.js';
import { setting } from './profile-config.js';
import { routeFor, activationPrompt, hostSchema, routing } from './native.js';

export function registerCatalog(
  ctx,
  config,
  endpoint,
  knownProviderNames,
  controllers,
  sessionEndpoint = endpoint,
) {
  async function portableProviders() {
    const products = productEntries(ctx);
    const labels = new Map(
      inspectBackends(setting(config, 'customBackends', []))
        .filter((r) => r.value)
        .map((r) => [backendKeyFor(r.id), r.name]),
    );
    let presets = [];
    let presetError;
    try {
      presets = await listPresetOptions(ctx);
    } catch (error) {
      presetError = error.message;
    }
    return availableProviders(
      ctx.get('subagents'),
      config,
      knownProviderNames(ctx.get('subagents')),
      products,
    ).map((p) => ({
      ...p,
      ...(p.backendStatus !== 'conflict' && labels.has(p.name) && { label: labels.get(p.name) }),
      product: products.get(p.name)?.product,
      ...(p.agentPreset && { presets, ...(presetError && { presetError }) }),
      ...(p.agentPreset &&
        !presets.some((preset) => preset.id === readonlyPreset && !preset.broken) && {
          read: false,
          readRestriction: presetError || 'DSH 只读预设不可用',
        }),
    }));
  }
  endpoint('configSnapshot', () => configSnapshot(ctx));
  endpoint('configSchema', configSchema);
  function validate(snapshot, request, providers = portableProviders) {
    return prepareChanges(snapshot, request, providers, (route) => checkModel(ctx, route));
  }
  endpoint('prepareChanges', (request) => validate(configSnapshot(ctx), request));
  endpoint('exportWorkflow', ({ id }) => exportWorkflow(config, id));
  endpoint('inspectImport', async ({ file, instanceChoices }) =>
    inspectImport(file, await portableProviders(), config, instanceChoices),
  );
  endpoint(
    'prepareImport',
    async ({ file, choices, syncBudget, clearOverrides, instanceChoices, revision }) => {
      const snapshot = configSnapshot(ctx);
      const providers = await portableProviders();
      const { mutations, name, created, reused, changes } = planImport(
        {
          ...snapshot.builtin,
          templates: snapshot.workflows,
          agentInstances: snapshot.agents,
        },
        file,
        choices,
        providers,
        syncBudget,
        clearOverrides,
        instanceChoices,
      );
      const prepared = await validate(
        snapshot,
        { revision: revision ?? snapshot.revision, changes: mutations },
        async () => providers,
      );
      return { ...prepared, name, created, reused, changes };
    },
  );

  // Older clients request one normalized value. Validate it against the same live
  // settings as a current editor; shape-only previews remain usable without Settings.
  async function validateLegacy(change, overrides = {}) {
    if (!ctx.get('settings')) return;
    const snapshot = { ...configSnapshot(ctx), ...overrides };
    await validate(snapshot, { revision: snapshot.revision, changes: [change] });
  }
  endpoint('validateInstanceRepair', async ({ rows, index, value }) => {
    const fixed = validateInstanceRepair(rows, index, value);
    await validateLegacy({ kind: 'agent', op: 'repair', index, value: fixed }, { agents: rows });
    return fixed;
  });
  endpoint('validateTemplate', async ({ template }) => {
    const row = inspectTemplates([template], {
      instanceIds: new Set(instancesOf(config).map((i) => i.id)),
    })[0];
    if (!row.template) throw new Error(row.diagnostic);
    const exists = setting(config, 'templates', []).some((t) => workflowRowId(t) === row.id);
    await validateLegacy({
      kind: 'workflow',
      op: exists ? 'update' : 'create',
      id: row.id,
      value: row.template,
    });
    return row.template;
  });
  endpoint('validateRoles', async (draft) => {
    routing(launchConfig(config, 'siliconhq', draft), undefined);
    await validateLegacy({ kind: 'workflow', op: 'update', id: 'siliconhq', value: draft });
    return true;
  });
  /** @param {{inspectInstanceRows?: unknown[],inspectBackendRows?:unknown[]}} [options] */
  function workflows({ inspectInstanceRows, inspectBackendRows } = {}) {
    const entries = templateEntries(config);
    return {
      templates: catalogTemplates(config, entries),
      diagnostics: entries.filter((row) => row.diagnostic),
      ...(inspectInstanceRows && { instanceEntries: inspectInstances(inspectInstanceRows) }),
      ...(inspectBackendRows && {
        backendEntries: inspectBackends(inspectBackendRows).map(
          ({ index, id, name, diagnostic }) => ({ index, id, name, diagnostic }),
        ),
      }),
    };
  }
  endpoint('workflows', workflows);
  endpoint('providers', portableProviders);
  sessionEndpoint(
    'catalog',
    async ({ sessionId = undefined, inspectInstanceRows = undefined } = {}) => ({
      ...workflows({ inspectInstanceRows: inspectInstanceRows ?? instanceRows(config) }),
      providers: await portableProviders(),
      cwd: sessionId ? sessionWorkspace(ctx, sessionId) : undefined,
    }),
  );
  endpoint('previewStep', (payload) => {
    const service = ctx.get('subagents');
    const route = resolveRoute(payload.step, instancesOf(config));
    const spec = routeFor(service, route, payload.step.kind !== 'develop', ctx);
    const provider = service.getProvider(spec.provider);
    const structured = !!provider.capabilities.outputSchema;
    const { prompt, schema } = previewStepInput(payload);
    return {
      prompt: activationPrompt(prompt, schema, structured),
      structured,
      schema: structured ? hostSchema(schema) : schema,
    };
  });
  endpoint('modelChoices', (payload) => modelChoices(ctx, payload));
  const activeChecks = new Set();
  endpoint('instanceCheck', async (payload, signal) => {
    if (payload?.live !== true) return checkInstance(ctx, config, payload, signal);
    if (activeChecks.has(payload.id)) throw new Error('该实例正在执行实际委派测试');
    const controller = new AbortController();
    activeChecks.add(payload.id);
    controllers.add(controller);
    try {
      return await checkInstance(
        ctx,
        config,
        payload,
        AbortSignal.any([signal, controller.signal, AbortSignal.timeout(90000)]),
      );
    } finally {
      controllers.delete(controller);
      activeChecks.delete(payload.id);
    }
  });
  return portableProviders;
}
