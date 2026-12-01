import React from 'react';
import { RowRepair } from './row-repair.js';
import { mergeDraft } from './drafts.js';
import { backendPrefix, customClaudeEfforts } from '../route-compatibility.js';
import { Actions, DraftConflicts, button, h, panelStyle } from './ui.js';

const initial = () => ({
  id: '',
  name: '',
  type: 'acp',
  command: '',
  args: [],
  permission: 'reject',
  model: '',
  effort: '',
  permissionMode: 'dontAsk',
  allowedTools: [],
  variables: [],
});

function editValue(row) {
  const { env, envFrom, ...fields } = row;
  return {
    ...initial(),
    ...fields,
    variables: ['env', 'envFrom'].flatMap((source) =>
      Object.entries((source === 'env' ? env : envFrom) ?? {}).map(([key, value]) => ({
        source,
        key,
        value,
      })),
    ),
  };
}

function definition(form) {
  const env = Object.create(null),
    envFrom = Object.create(null);
  const names = new Set();
  for (const { source, key, value } of form.variables) {
    if (!key.trim() || names.has(key.trim().toUpperCase()))
      throw new Error('请填写不同的环境变量名');
    names.add(key.trim().toUpperCase());
    (source === 'env' ? env : envFrom)[key.trim()] = value;
  }
  const base = { id: form.id.trim(), name: form.name.trim(), type: form.type, env, envFrom };
  return form.type === 'acp'
    ? { ...base, command: form.command, args: form.args, permission: form.permission }
    : {
        ...base,
        ...(form.command.trim() && { command: form.command }),
        ...(form.model.trim() && { model: form.model }),
        ...(form.effort && { effort: form.effort }),
        permissionMode: form.permissionMode,
        allowedTools: form.allowedTools,
      };
}

function field(label, control) {
  return h(
    'label',
    { style: { display: 'grid', gap: 4 } },
    label,
    React.cloneElement(control, { 'aria-label': label }),
  );
}
function select(value, options, change) {
  return h(
    'select',
    { value, onChange: (e) => change(e.target.value) },
    options.map(([key, label]) => h('option', { key, value: key }, label)),
  );
}

export function BackendManager({
  rows,
  entries,
  providers,
  revision,
  writable,
  busy,
  writeChange,
  notice,
  notify,
  back,
}) {
  const [draft, setDraft] = React.useState(null);
  const [deleting, setDeleting] = React.useState(null);
  const id = draft?.value.id.trim();
  const matching = id ? rows.filter((row) => row?.id === id) : [];
  const current = draft?.base && matching.length === 1 ? editValue(matching[0]) : undefined;
  const merged = draft && mergeDraft(draft.base, draft.value, current);
  const form = merged?.value ?? draft?.value;
  function resolve(choice) {
    const value = mergeDraft(draft.base, draft.value, current, choice).value;
    setDraft(value ? { base: current, value } : null);
  }
  function edit(key, value) {
    setDraft({ base: current, value: { ...form, [key]: value } });
  }
  function input(key, options = {}) {
    return h('input', { value: form[key], onChange: (e) => edit(key, e.target.value), ...options });
  }
  function list(key, label, add) {
    const values = form[key];
    return h(
      'fieldset',
      null,
      h('legend', null, label),
      values.map((value, i) =>
        h(
          Actions,
          { key: i },
          h('input', {
            'aria-label': label + ' ' + (i + 1),
            value,
            onChange: (e) =>
              edit(
                key,
                values.map((v, j) => (j === i ? e.target.value : v)),
              ),
          }),
          button('移除', () =>
            edit(
              key,
              values.filter((_, j) => j !== i),
            ),
          ),
        ),
      ),
      button(add, () => edit(key, [...values, ''])),
    );
  }
  function begin(row) {
    const base = row ? editValue(row) : undefined;
    setDraft({ base, value: base ?? initial() });
    setDeleting(null);
    notify('');
  }
  async function save() {
    try {
      const value = definition(form);
      if (
        await writeChange(
          { kind: 'backend', op: draft.base ? 'update' : 'create', id: value.id, value },
          revision,
          '后端已保存，可以在 Agent 实例和开发步骤中选择。',
        )
      )
        setDraft(null);
    } catch (e) {
      notify(e.message);
    }
  }
  return h(
    'section',
    { style: { display: 'grid', gap: 10, maxWidth: 760 } },
    h(Actions, null, h('h3', null, '自定义后端'), button('返回工作流', back, busy || !!form)),
    notice && h('p', { role: 'status' }, notice),
    !form &&
      h(
        React.Fragment,
        null,
        h('p', null, '后端决定如何启动程序；Agent 实例和工作流可以复用同一后端。'),
        button('新建后端', () => begin(null), busy || !writable, { variant: 'outline' }),
        ...entries.map((entry) => {
          const row = rows[entry.index];
          if (entry.diagnostic)
            return h(RowRepair, {
              key: 'row-' + entry.index,
              title: '第 ' + (entry.index + 1) + ' 行 · ' + entry.name,
              noun: '后端',
              raw: row,
              diagnostic: entry.diagnostic,
              revision,
              disabled: busy || !writable,
              deleteText: '删除这行后端配置？',
              openEditor: undefined,
              transform: undefined,
              helperLabel: undefined,
              save: (value, version) =>
                writeChange(
                  {
                    kind: 'backend',
                    op: 'repair',
                    index: entry.index,
                    ...(value !== undefined && { value }),
                  },
                  version,
                  '后端配置已更新。',
                ),
            });
          if (!row || row.id !== entry.id) return null;
          const provider = providers.find((p) => p.name === backendPrefix + row.id);
          return h(
            'article',
            { key: row.id, style: panelStyle },
            h('strong', null, row.name),
            provider?.backendStatus === 'conflict' &&
              h('p', { role: 'alert' }, provider.restriction),
            h('small', null, row.id + ' · ' + (row.type === 'acp' ? 'ACP' : 'Claude Code')),
            h(
              Actions,
              null,
              button(writable ? '编辑' : '查看', () => begin(row), busy),
              button('删除', () => setDeleting({ id: row.id, revision }), busy || !writable),
            ),
            deleting?.id === row.id &&
              h(
                Actions,
                null,
                '删除「' + row.name + '」？',
                button('取消', () => setDeleting(null), busy),
                button(
                  '确认删除',
                  async () => {
                    if (
                      await writeChange(
                        { kind: 'backend', id: row.id, op: 'delete' },
                        deleting.revision,
                        '后端已删除。',
                      )
                    )
                      setDeleting(null);
                  },
                  busy,
                ),
              ),
          );
        }),
      ),
    form &&
      h(
        React.Fragment,
        null,
        h(
          'fieldset',
          {
            disabled: busy || !writable || !merged.value || !!merged.conflicts.length,
            style: panelStyle,
          },
          h('legend', null, draft.base ? '编辑后端' : '新建后端'),
          field('后端名称', input('name')),
          field('后端 ID', input('id', { disabled: !!draft.base, placeholder: '如 antigravity' })),
          field(
            '后端类型',
            select(
              form.type,
              [
                ['acp', 'ACP 兼容程序'],
                ['claude-code', 'Claude Code'],
              ],
              (v) => edit('type', v),
            ),
          ),
          field(
            form.type === 'acp'
              ? 'ACP 可执行程序'
              : 'Claude CLI 可执行文件（留空使用 SDK 自带版本）',
            input('command'),
          ),
          form.type === 'acp'
            ? h(
                React.Fragment,
                null,
                list('args', '启动参数（按顺序）', '添加参数'),
                field(
                  'ACP 权限请求',
                  select(
                    form.permission,
                    [
                      ['reject', '自动拒绝'],
                      ['allow', '自动允许'],
                    ],
                    (v) => edit('permission', v),
                  ),
                ),
              )
            : h(
                React.Fragment,
                null,
                field('Claude 模型', input('model', { placeholder: '沿用 Claude 默认模型' })),
                field(
                  '思考模式',
                  select(
                    form.effort,
                    [['', '沿用默认'], ...customClaudeEfforts.map((v) => [v, v])],
                    (v) => edit('effort', v),
                  ),
                ),
                field(
                  'Claude 权限模式',
                  select(
                    form.permissionMode,
                    ['dontAsk', 'acceptEdits', 'auto'].map((v) => [v, v]),
                    (v) => edit('permissionMode', v),
                  ),
                ),
                list('allowedTools', '预授权工具（如 Workflow）', '添加工具'),
              ),
          h(
            'fieldset',
            null,
            h('legend', null, '子进程环境变量'),
            h('small', null, '固定值会保存在配置中。密钥请选“引用宿主变量”，填写变量名。'),
            ...form.variables.map((item, i) => {
              const update = (k, v) =>
                edit(
                  'variables',
                  form.variables.map((x, j) => (j === i ? { ...x, [k]: v } : x)),
                );
              return h(
                Actions,
                { key: i },
                h('input', {
                  'aria-label': '子进程变量名',
                  value: item.key,
                  onChange: (e) => update('key', e.target.value),
                }),
                select(
                  item.source,
                  [
                    ['env', '固定值'],
                    ['envFrom', '引用宿主变量'],
                  ],
                  (v) => update('source', v),
                ),
                h('input', {
                  'aria-label': item.source === 'env' ? '变量值' : '宿主变量名',
                  value: item.value,
                  onChange: (e) => update('value', e.target.value),
                }),
                button('移除', () =>
                  edit(
                    'variables',
                    form.variables.filter((_, j) => j !== i),
                  ),
                ),
              );
            }),
            button('添加变量', () =>
              edit('variables', [...form.variables, { source: 'env', key: '', value: '' }]),
            ),
          ),
        ),
        !merged.value &&
          !merged.conflicts.length &&
          h('p', { role: 'alert' }, '这个后端已在其他窗口删除。'),
        merged.conflicts.length > 0 &&
          h(DraftConflicts, { conflicts: merged.conflicts, resolve, disabled: busy || !writable }),
        h(
          Actions,
          null,
          button(
            '保存后端',
            save,
            busy || !writable || !!merged.conflicts.length || !merged.value,
            {
              variant: 'outline',
            },
          ),
          button(
            '取消',
            () => {
              setDraft(null);
              notify('');
            },
            busy,
          ),
        ),
      ),
  );
}
