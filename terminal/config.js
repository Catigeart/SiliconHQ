import { commitSettings } from './config-receipt.js';
import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';

export const commandHelp = {
  usage: 'dsh sihq <command>  (JSON output)',
  commands: [
    'config show',
    'repair-receipts SESSION_ID [--apply]',
    'config schema',
    'providers',
    'backend list',
    'backend get ID',
    'models BACKEND [PROVIDER [MODEL]]',
    'agent list',
    'agent get ID',
    'agent check ID [--live] [--require-pass]',
    'workflow list',
    'workflow get ID',
    'config validate FILE|-',
    'config apply FILE|-',
  ],
  changeFile: {
    revision: 'number from config show',
    changes: [
      {
        kind: 'agent',
        op: 'create',
        id: 'reviewer',
        value: { name: '只读审查员', backend: 'sihq-codex-readonly' },
      },
      {
        kind: 'workflow',
        op: 'create',
        id: 'review',
        value: {
          name: '独立审查',
          steps: [
            {
              id: 'read',
              name: '审查',
              kind: 'review',
              backend: 'sihq-agent:reviewer',
              instructions: '核对受跟踪的改动',
            },
          ],
        },
      },
    ],
  },
  operations: [
    'backend/agent/workflow: create or update {id,value}, delete {id}; agent/workflow delete supports replacement',
    'backend/agent/workflow: repair {index,value} to fix a damaged row, or {index} to remove it at the same revision',
    'workflow: copy {id,to,name}, default {id}',
  ],
  update:
    '自定义流程和实例按 ID 整条更新，从 get 结果修改。内置 siliconhq 支持部分字段更新。按数组顺序校验，一次提交。',
};

async function readChanges(path) {
  if (path === '-' && process.stdin.isTTY) throw new Error('请通过管道发送 JSON，或指定文件路径');
  const source = path === '-' ? await text(process.stdin) : await readFile(path, 'utf8');
  return JSON.parse(source.replace(/^\uFEFF/, ''));
}

export async function configCommand(args, connectDesktop) {
  const [group, action, id, model] = args;
  if (args.length === 1 && ['help', '--help', '-h'].includes(group)) return commandHelp;
  const call = await connectDesktop();
  const api = (name, payload = {}) => call('sihqCatalog/' + name, payload);
  if (group === 'providers' && args.length === 1) return api('providers');
  if (group === 'models' && args.length >= 2 && args.length <= 4)
    return api('modelChoices', { backend: action, provider: id, model });
  if (group === 'agent' && action === 'check' && id) {
    const flags = args.slice(3);
    if (
      new Set(flags).size !== flags.length ||
      flags.some((f) => !['--live', '--require-pass'].includes(f))
    )
      throw new Error('未知或重复的实例检查选项');
    return api('instanceCheck', { id, live: flags.includes('--live') });
  }
  if (group === 'config' && args.length === 2 && action === 'show') return api('configSnapshot');
  if (group === 'config' && args.length === 2 && action === 'schema') return api('configSchema');
  if (
    ['workflow', 'agent', 'backend'].includes(group) &&
    ((action === 'get' && args.length === 3) || (action === 'list' && args.length === 2))
  ) {
    const snapshot = await api('configSnapshot');
    const items =
      group === 'backend'
        ? snapshot.backends
        : group === 'agent'
          ? snapshot.agents
          : [{ id: 'siliconhq', ...snapshot.builtin }, ...snapshot.workflows];
    if (action === 'list')
      return {
        revision: snapshot.revision,
        items,
        ...(snapshot[group + 'Diagnostics']?.length && {
          diagnostics: snapshot[group + 'Diagnostics'],
        }),
      };
    const matches = items.filter((item) => typeof item?.id === 'string' && item.id.trim() === id);
    if (matches.length !== 1)
      throw new Error(
        matches.length ? 'ID 重复，请使用 list 的行号和 repair 修复' : '找不到 ID：' + id,
      );
    return { revision: snapshot.revision, value: matches[0] };
  }
  if (group === 'config' && ['validate', 'apply'].includes(action) && args.length === 3) {
    const request = await readChanges(id);
    const prepared = await api('prepareChanges', request);
    const { revision, ops, warnings } = prepared;
    if (action === 'validate') return prepared;
    if (!ops.length) return { revision, changed: false, ...(warnings && { warnings }) };
    const saved = await commitSettings({
      ...prepared,
      mutate: (ops, expectedRevision) =>
        call('settings/mutate', { ns: 'siliconhq-command', ops, expectedRevision }),
      readSnapshot: () => api('configSnapshot'),
    });
    return {
      revision: saved.revision,
      ...(saved.status === 'matched'
        ? { status: 'matched', message: '回执丢失，已读回确认当前配置符合请求。' }
        : { changed: true }),
      ...(warnings && { warnings }),
      changes: request.changes.map(({ kind, id, op, to, index }) => ({ kind, id, op, to, index })),
    };
  }
  throw new Error('无效命令或参数。运行 dsh sihq help 查看用法');
}
