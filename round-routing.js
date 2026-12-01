import { z } from 'zod';
import { instancesOf, resolveRoute, routeLabel } from './agent-instances.js';
import { backendRevisions, pinBackend, continuationBackends } from './backend-revisions.js';
import { stepWithOverride } from './workflow-reassignment.js';
import { supportsRoute } from './route-compatibility.js';
import { instanceKey, isAgentStep, roleLabels } from './dist/workflow/rules.js';

const choicesSchema = z.array(
  z.strictObject({ target: z.string().min(1), backend: z.string().min(1) }),
);
export function continuationRoutes(previous, config, providers, choices = []) {
  const renewed = continuationBackends(previous, config);
  const instances = instancesOf(config);
  const revisions = backendRevisions(config);
  const byName = new Map(providers.map((p) => [p.name, p]));
  const candidates = [
    ...instances.map((i) => ({
      key: instanceKey(i.id),
      label: [i.name, i.backend, i.model, i.reasoningEffort].filter(Boolean).join(' · '),
      route: i,
    })),
    ...providers.map((p) => ({
      key: p.name,
      label: p.label ? p.label + ' · ' + p.name : p.name,
      route: { backend: p.name },
    })),
  ];
  const overrides = new Map();
  for (const { target, backend } of choicesSchema.parse(choices)) {
    if (overrides.has(target)) throw new Error('执行者设置重复：' + target);
    overrides.set(target, backend);
  }
  const targets = [];
  const usedBackends = new Set();
  function resolve(target, label, read, old) {
    const options = candidates
      .filter((c) => supportsRoute(byName.get(c.route.backend), c.route, read))
      .map(({ key, label }) => ({ key, label }));
    const selected = overrides.get(target);
    let route = old;
    if (selected !== undefined) {
      if (!options.some((o) => o.key === selected))
        throw new Error(label + '：所选执行者已失效或与步骤权限不兼容');
      route = stepWithOverride(
        old,
        pinBackend(resolveRoute({ backend: selected }, instances), revisions),
      );
      overrides.delete(target);
    } else usedBackends.add(route.backend);
    targets.push({
      id: target,
      label,
      previous: old.instanceId
        ? routeLabel(old)
        : [old.backend, old.provider, old.model, old.reasoningEffort, old.agentPreset]
            .filter(Boolean)
            .join(' · '),
      selected: selected ?? '',
      options,
    });
    return route;
  }
  const { plan } = renewed;
  if (plan.template)
    plan.template.steps = plan.template.steps.map((step) =>
      isAgentStep(step) ? resolve(step.id, step.name, step.kind !== 'develop', step) : step,
    );
  else {
    // Earlier runs used the developer route for feedback. Snapshot that fallback
    // before changing either assignment, so their read/write capabilities remain independent.
    if (!plan.roles.feedback && plan.roles.developer) plan.roles.feedback = plan.roles.developer;
    for (const [key, route] of Object.entries(plan.roles))
      plan.roles[key] = resolve(key, roleLabels[key] ?? '开发反馈', key !== 'developer', route);
  }
  if (overrides.size)
    throw new Error('这轮没有可更换执行者的步骤：' + [...overrides.keys()].join('、'));
  return { plan, targets, changed: renewed.changed.filter((name) => usedBackends.has(name)) };
}
