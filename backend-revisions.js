import { createHash } from 'node:crypto';
import { backendKeyFor, backendPrefix, inspectBackends } from './backend-definitions.js';
import { setting } from './profile-config.js';

// A run stores only the digest. Resolve envFrom in the host at actual launch.
export function executionRevision({ id, name, ...definition }) {
  const stable = JSON.stringify(definition, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );
  return createHash('sha256').update(stable).digest('hex');
}

export function backendRevisions(config) {
  return (
    config.backendRevisions ??
    Object.fromEntries(
      inspectBackends(setting(config, 'customBackends', [])).flatMap((row) =>
        row.value ? [[backendKeyFor(row.id), executionRevision(row.value)]] : [],
      ),
    )
  );
}

export function pinBackend(route, revisions) {
  return route.backend?.startsWith(backendPrefix)
    ? { ...route, backendRevision: revisions[route.backend] ?? null }
    : route;
}

// A new round is an explicit confirmation boundary. Existing round records keep the old pins.
export function continuationBackends(plan, config) {
  const revisions = backendRevisions(config);
  const changed = new Set();
  function renew(route) {
    const current = pinBackend(route, revisions);
    if (current.backendRevision !== route.backendRevision) changed.add(route.backend);
    return current;
  }
  const routes = plan.template
    ? { template: { ...plan.template, steps: plan.template.steps.map(renew) } }
    : {
        roles: Object.fromEntries(
          Object.entries(plan.roles).map(([role, route]) => [role, renew(route)]),
        ),
      };
  return { plan: { ...plan, ...routes }, changed: [...changed] };
}

const mountedRevisions = new WeakMap();
export function recordBackendRevision(provider, revision) {
  mountedRevisions.set(provider, revision);
}

export function assertBackendRevision(service, name, revision) {
  if (!name?.startsWith(backendPrefix)) return;
  if (!revision || mountedRevisions.get(service?.getProvider(name)) !== revision)
    throw new Error(
      '自定义后端 ' +
        name +
        ' 的执行配置已变更或旧运行缺少版本。请重新预览，或在失败步骤中改派并确认当前实例。',
    );
}
