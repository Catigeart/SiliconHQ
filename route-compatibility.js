// Catalog decisions use DSH's advertised capabilities. Dispatch resolves the live provider again.
export const customClaudeEfforts = /** @type {const} */ ([
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultracode',
]);
export const backendPrefix = 'sihq-backend:';
export const readonlyPreset = 'sihq-readonly';
export const readonlyBackend = 'sihq-codex-readonly';

/**
 * @param {any} base @param {any} route @param {boolean|undefined} read
 * @param {{named?:boolean, checkPresets?:boolean, allowOffline?:boolean}} [options]
 */
export function routeProblem(
  base,
  route,
  read,
  { named = true, checkPresets = true, allowOffline = false } = {},
) {
  const name = base?.name ?? route.backend;
  if (base?.backendStatus === 'conflict') return '后端注册名已被其他 provider 占用：' + name;
  if (read === false && name === readonlyBackend)
    return '开发步骤需要工作区写权限，不能使用只读后端 ' + name;
  if (name === readonlyBackend && route.provider) return '只读 Codex 的模型供应商由 Codex CLI 管理';
  if (read && name?.startsWith(backendPrefix))
    return '自定义进程后端无法强制只读，请用于开发步骤：' + name;
  if (
    name?.startsWith(backendPrefix) &&
    (route.model || route.provider || route.reasoningEffort || route.agentPreset)
  )
    return name + ' 的模型和权限选项由后端定义';
  if (!base || base.registered === false)
    return allowOffline
      ? undefined
      : '当前 DSH profile 未注册子 Agent provider “' + name + '”。请在插件页启用或更正其注册名。';
  if (route.product && route.product !== base.product)
    return '产品后端绑定已变化，请重新选择基础后端';
  const preset = route.agentPreset;
  if (preset) {
    if (!base.agentPreset) return name + ' 不支持独立指定 DSH Agent 预设';
    if (read !== undefined && read !== (preset === readonlyPreset))
      return read
        ? '只读步骤只接受 ' + readonlyPreset + ' 预设，请为开发预设选择开发步骤。'
        : '只读 Agent 预设不能用于开发步骤。';
    if (checkPresets && !base.presets?.some((p) => p.id === preset && !p.broken))
      return 'DSH Agent 预设不可用：' + preset;
  }
  if (read && !base.read)
    return (
      base.readRestriction ||
      name + ' 无法逐次指定只读预设。计划和审查可选择 spawn 或 ' + readonlyBackend
    );
  if (read === false && !base.develop) return base.restriction || name + ' 无法用于开发步骤';
  if (route.provider && base.product) return '产品后端的模型供应商由产品管理';
  if (
    (route.provider || route.model || route.reasoningEffort) &&
    !base.modelOverride &&
    !(named && base.product)
  )
    return name + ' 从 provider 自身配置读取模型，请清空该角色的模型覆盖。';
}
export function supportsRoute(base, route, read, named = true) {
  return !routeProblem(base, route, read, { named });
}

export const instanceSettingKeys = [
  'backend',
  'provider',
  'model',
  'reasoningEffort',
  'product',
  'agentPreset',
];
export function sameInstanceRoute(a, b) {
  return !!a && !!b && instanceSettingKeys.every((key) => (a[key] || '') === (b[key] || ''));
}

export function instanceProblem(providers, route, refs) {
  const base = providers.find((p) => p.name === route.backend);
  const problem = routeProblem(base, route, undefined);
  if (problem) return problem;
  for (const ref of refs) {
    const mismatch = routeProblem(base, route, ref.read);
    if (mismatch) return ref.label + '：' + mismatch;
  }
}

export function compatibleInstance(providers, route, refs) {
  return !instanceProblem(providers, route, refs);
}
