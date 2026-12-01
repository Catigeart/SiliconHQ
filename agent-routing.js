import { assertBackendRevision } from './backend-revisions.js';
import { assertBackendOwnership } from './backend-definitions.js';
import { liveCapabilities } from './provider-discovery.js';
import { routeProblem } from './route-compatibility.js';
import { delegationDepthOptions } from './delegation-depth.js';
import { readonlyCodex } from './codex-backend.js';
import {
  checkProductWorkspace,
  externalBridge,
  productEntries,
  selectProductSpec,
} from './product-adapter.js';
import { validatePreset, readonlyPreset as readPreset } from './preset-options.js';
import { effectiveAgentRoute, checkHostProvider, checkModel } from './model-route.js';

/** @param {any} service @param {any} route @param {boolean} readOnly @param {any} [ctx] @param {any} [parent] @param {string} [cwd] */
export function routeFor(
  service,
  route,
  readOnly,
  ctx = undefined,
  parent = undefined,
  cwd = undefined,
) {
  if (route.backend === externalBridge)
    assertBackendOwnership(service, route.baseBackend ?? route.provider);
  if (route.backendRevision !== undefined)
    assertBackendRevision(service, route.backend, route.backendRevision);
  const product = ctx && productEntries(ctx).get(route.baseBackend ?? route.backend);
  if (ctx && route.product && route.product !== product?.product)
    throw new Error('产品后端绑定已变化，请重新选择基础后端');

  if (route.backend === externalBridge && ctx) {
    const requested = {
      provider: route.backend,
      agentOptions: {
        provider: route.baseBackend,
        model: route.model,
        reasoningEffort: route.reasoningEffort,
      },
    };
    const selected = selectProductSpec(ctx, route, requested);
    if (selected.provider !== route.backend)
      route = {
        ...route,
        backend: selected.provider,
        provider: undefined,
        model: undefined,
        reasoningEffort: undefined,
      };
  }
  const provider = service?.getProvider(route.backend);
  const bridge = route.backend === externalBridge;
  const caps = liveCapabilities(route.backend, provider, product);
  const problem = routeProblem(caps, bridge ? { ...route, provider: undefined } : route, readOnly, {
    named: false,
    checkPresets: false,
  });
  if (problem) throw new Error(problem);
  if (!readOnly && ctx) checkProductWorkspace(ctx, provider, parent, cwd);
  if (route.provider || route.model || route.reasoningEffort)
    route = effectiveAgentRoute(route, provider);
  checkHostProvider(ctx, route, provider);
  return {
    provider: route.backend,
    ...delegationDepthOptions(service, provider, parent),
    ...(readOnly && route.backend !== readonlyCodex && { agentPreset: readPreset }),
    ...(route.agentPreset && { agentPreset: route.agentPreset }),
    ...(route.provider || route.model || route.reasoningEffort
      ? {
          agentOptions: {
            ...(route.provider && { provider: route.provider }),
            ...(route.backend === externalBridge &&
              product?.product && { expectedProduct: product.product }),
            ...(route.model && { model: route.model }),
            ...(route.reasoningEffort && { reasoningEffort: route.reasoningEffort }),
          },
        }
      : {}),
  };
}

// Health checks, workflow preflight and every fresh dispatch validate the effective spec.
/** @param {{cwd?: string, includeCatalog?: boolean}} [options] */
export async function checkedRoute(
  ctx,
  service,
  route,
  readOnly,
  parent = undefined,
  options = {},
) {
  const { includeCatalog = false, cwd } = options;
  const spec = routeFor(service, route, readOnly, ctx, parent, cwd);
  await validatePreset(ctx, spec.agentPreset);
  const instance =
    route.backend === externalBridge
      ? { ...route, backend: route.baseBackend ?? route.provider, provider: undefined }
      : { ...route, ...(!route.product && spec.agentOptions) };
  const modelCheck = await checkModel(ctx, instance, includeCatalog, parent);
  return { spec, modelCheck };
}
