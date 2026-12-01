import { z } from 'zod';
import { inspectNamedRows } from './profile-config.js';
import { usages } from './workflow-settings-model.js';

import { backendKey } from './dist/workflow/rules.js';
import { backendPrefix, customClaudeEfforts, readonlyBackend } from './route-compatibility.js';
export { backendPrefix };
export const backendKeyFor = (id) => backendPrefix + id;
const text = z.string().trim().min(1);
const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
const plainValue = z
  .string()
  .max(32768)
  .refine((s) => !s.includes('\0'), '值不能包含 NUL');
const common = {
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/, 'ID 使用小写字母、数字、连字符或下划线'),
  name: text.max(80),
  env: z.record(envName, plainValue).default({}),
  envFrom: z.record(envName, envName).default({}),
};
export const backendSchema = z
  .discriminatedUnion('type', [
    z.strictObject({
      ...common,
      type: z.literal('acp'),
      command: text.max(32768),
      args: z.array(plainValue).max(256).default([]),
      permission: z.enum(['reject', 'allow']).default('reject'),
    }),
    z.strictObject({
      ...common,
      type: z.literal('claude-code'),
      command: text.max(32768).optional(),
      model: text.max(256).optional(),
      effort: z.enum(customClaudeEfforts).optional(),
      permissionMode: z.enum(['dontAsk', 'acceptEdits', 'auto']).default('dontAsk'),
      allowedTools: z
        .array(text.max(256).regex(/^[A-Za-z][^\r\n\0]*$/, '请填写 Claude 工具名或权限规则'))
        .max(128)
        .default([]),
    }),
  ])
  .superRefine((row, ctx) => {
    const seen = new Set();
    for (const key of [...Object.keys(row.env), ...Object.keys(row.envFrom)]) {
      if (seen.has(key.toUpperCase()))
        ctx.addIssue({ code: 'custom', message: '环境变量重复：' + key });
      seen.add(key.toUpperCase());
    }
  });

export function backendReferences(config, id) {
  const name = backendKeyFor(id);
  return [
    ...config.agentInstances
      .filter((a) => backendKey(a?.backend) === name)
      .map((a) => 'Agent · ' + a.name),
    ...usages(config, name).map((ref) => ref.label),
  ];
}

export const inspectBackends = (rows) => inspectNamedRows(rows, backendSchema, '后端');

const ownedProviders = new WeakMap();
export function markBackendProvider(provider) {
  ownedProviders.set(provider, provider.name);
}

function ownedName(name) {
  return name === readonlyBackend || name?.startsWith(backendPrefix);
}

export function backendRegistration(name, provider) {
  if (!ownedName(name)) return undefined;
  if (!provider) return 'offline';
  return ownedProviders.get(provider) === name ? 'ready' : 'conflict';
}

export function assertBackendOwnership(service, name) {
  if (!ownedName(name)) return;
  const status = backendRegistration(name, service?.getProvider?.(name));
  if (status && status !== 'ready') throw new Error('后端未注册或注册名已被占用：' + name);
}

export function backendCapabilities(row) {
  return {
    name: backendKeyFor(row.id),
    label: row.name,
    backendStatus: 'planned',
    read: false,
    develop: true,
    agentPreset: false,
    modelOverride: false,
  };
}
