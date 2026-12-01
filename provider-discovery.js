import { developmentRestriction } from './product-adapter.js';
import { externalBridge, instancePrefix } from './agent-instances.js';

import { backendRegistration } from './backend-definitions.js';
import { readonlyBackend } from './route-compatibility.js';

// RC5 exposes getProvider and lifecycle events but has no public enumeration
// method. Use the registry only to bootstrap already-mounted custom backends.
function initialNames(service) {
  return typeof service?.providers?.keys === 'function' ? service.providers.keys() : [];
}

export function observeProviderNames(ctx) {
  const names = new Set();
  let current;
  ctx.on?.('subagent/provider-added', (provider) => names.add(provider.name));
  ctx.on?.('subagent/provider-removed', (name) => names.delete(name));
  return (service) => {
    if (service !== current) {
      current = service;
      // Preserve lifecycle facts received before the first catalog request.
      for (const name of initialNames(service)) names.add(name);
    }
    return names;
  };
}

export function providerCapabilities(
  service,
  configuredNames,
  knownNames = initialNames(service),
  products = new Map(),
) {
  const configured = new Set(
    configuredNames.filter(
      (name) =>
        typeof name === 'string' &&
        name &&
        name !== externalBridge &&
        !name.startsWith(instancePrefix),
    ),
  );
  const names = new Set([
    'spawn',
    'fork',
    'codex',
    'claude-code',
    'sihq-codex-readonly',
    ...configured,
    ...knownNames,
  ]);
  return [...names].sort().flatMap((name) => {
    if (name === externalBridge) return [];
    const provider = service?.getProvider(name);
    if (!provider && !configured.has(name)) return [];
    return [liveCapabilities(name, provider, products.get(name))];
  });
}

/** @param {string} name @param {any} provider @param {any} [product] */
export function liveCapabilities(name, provider, product = undefined) {
  const backendStatus = backendRegistration(name, provider);
  const registered = !!provider && backendStatus !== 'conflict';
  const agentPreset =
    registered && !!provider.capabilities.agentPreset && !provider.inheritsParentContext;
  const restriction =
    backendStatus === 'conflict'
      ? '后端注册名已被其他 provider 占用：' + name
      : developmentRestriction(product);
  return {
    name,
    registered,
    agentPreset,
    ...(backendStatus && { backendStatus }),
    ...(product && { product: product.product }),
    read: registered && (name === readonlyBackend || agentPreset),
    develop: registered && name !== readonlyBackend && !restriction,
    ...(restriction && { restriction }),
    modelOverride: registered && !!provider.capabilities.agentOptions,
    ...(registered &&
      provider.agentRouteDefaults && { routeDefaults: provider.agentRouteDefaults }),
  };
}
