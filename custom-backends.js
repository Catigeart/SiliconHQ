import { executionRevision, recordBackendRevision } from './backend-revisions.js';
import { basename } from 'node:path';
import { backendKeyFor, inspectBackends, markBackendProvider } from './backend-definitions.js';
import { setting } from './profile-config.js';
import { officialProvider } from './product-adapter.js';

function environment(row) {
  const env = { ...row.env };
  for (const [key, source] of Object.entries(row.envFrom)) {
    const value = process.env[source];
    if (value === undefined) throw new Error('宿主未设置环境变量：' + source);
    env[key] = value;
  }
  return env;
}

// Preserve the official SDK framing and DSH process ownership. Only a native CLI
// launch can be substituted; reject a future SDK transport with incompatible argv.
export function claudeLaunch(spec, row) {
  const [executable, ...args] = spec.argv;
  if (
    !['claude', 'claude.exe'].includes(basename(executable).toLowerCase()) ||
    !args.includes('--output-format') ||
    !args.includes('stream-json')
  )
    throw new Error('当前 Claude SDK 的启动接口与自定义 CLI 选项不兼容');
  return {
    ...spec,
    argv: [
      row.command ?? executable,
      ...args,
      ...(row.effort ? ['--effort', row.effort] : []),
      ...(row.allowedTools.length ? ['--allowedTools', ...row.allowedTools] : []),
    ],
  };
}

async function startBackend(ctx, row, request) {
  const env = environment(row);
  const providerName = backendKeyFor(row.id);
  if (row.type === 'acp') {
    const acp = await import('@deepseek-ai/dsh-subagent-acp');
    const config = acp.Config({
      providerName,
      command: row.command,
      args: row.args,
      permission: row.permission,
      env,
    });
    return officialProvider(acp.apply, config, ctx.logger, ctx.subprocess).start(request);
  }
  const module = await import('@deepseek-ai/dsh-subagent-claude-code');
  const config = module.Config({
    providerName,
    model: row.model,
    permissionMode: row.permissionMode,
    env,
  });
  const subprocess =
    row.command || row.effort || row.allowedTools.length
      ? { spawn: (spec) => ctx.subprocess.spawn(claudeLaunch(spec, row)) }
      : ctx.subprocess;
  return officialProvider(module.apply, config, ctx.logger, subprocess).start(request);
}

export function registerCustomBackends(ctx, config) {
  const mounted = new Map();
  const occupied = new Set();
  let active = true;
  function reconcile() {
    occupied.clear();
    const next = new Map();
    for (const { value: backend } of inspectBackends(setting(config, 'customBackends', []))) {
      if (backend) next.set(backendKeyFor(backend.id), backend);
    }
    for (const [name, entry] of mounted) {
      if (!next.has(name)) {
        entry.dispose();
        mounted.delete(name);
      }
    }
    for (const [name, row] of next) {
      const existing = mounted.get(name);
      const revision = executionRevision(row);
      if (existing?.revision === revision) continue;
      // RC5 checks provider identity again immediately before invoking start.
      if (existing) {
        existing.dispose();
        mounted.delete(name);
      }
      if (ctx.subagents.getProvider(name)) {
        occupied.add(name);
        ctx.logger.warn('自定义后端注册名已被占用：%s', name);
        continue;
      }
      const provider = {
        name,
        inheritsParentContext: false,
        capabilities: {
          agentOptions: false,
          agentPreset: false,
          outputSchema: false,
          depthLimit: false,
        },
        start: (request) => startBackend(ctx, row, request),
      };
      markBackendProvider(provider);
      recordBackendRevision(provider, revision);
      mounted.set(name, { revision, dispose: ctx.subagents.registerProvider(provider) });
    }
  }
  reconcile();
  ctx.on('dispose', () => {
    active = false;
  });
  ctx.on('subagent/provider-removed', (name) => {
    if (occupied.has(name))
      queueMicrotask(() => {
        if (active) reconcile();
      });
  });
  ctx.on('settings/document-updated', (ns) => {
    if (ns === 'siliconhq-command') reconcile();
  });
}
