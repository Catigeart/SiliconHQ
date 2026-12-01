const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function sameDraftValue(a, b) {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((value, i) => sameDraftValue(value, b[i]));
  if (!record(a) || !record(b)) return false;
  const keys = Object.keys(a).filter((key) => a[key] !== undefined);
  return (
    keys.length === Object.keys(b).filter((key) => b[key] !== undefined).length &&
    keys.every((key) => sameDraftValue(a[key], b[key]))
  );
}

const listFields = { templates: 'workflows', agentInstances: 'agents', customBackends: 'backends' };
const rowId = (row) => (typeof row?.id === 'string' ? row.id.trim() : '');
function groupRows(rows) {
  const groups = new Map();
  for (const row of rows) {
    const id = rowId(row);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return groups;
}

// Limit readback to rows affected by this write. Other editors can change independent rows.
export function changedRows(original, ops) {
  const targets = {};
  for (const {
    path: [key],
    value,
  } of ops) {
    if (!Object.hasOwn(listFields, key)) continue;
    const before = groupRows(original[key]),
      after = groupRows(value);
    const ids = new Set([...before.keys(), ...after.keys()]);
    const changed = [...ids].filter((id) => !sameDraftValue(before.get(id), after.get(id)));
    if (changed.length) targets[key] = changed;
  }
  return targets;
}

export async function commitSettings({ ops, targets, revision, mutate, readSnapshot }) {
  try {
    const saved = await mutate(ops, revision);
    return { status: 'committed', revision: saved?.revision };
  } catch (error) {
    if (
      error.deliveryUnknown === false ||
      error.code?.startsWith?.('settings/') ||
      [400, 401, 403, 409, 422].includes(error.status)
    )
      throw error;
    let snapshot;
    try {
      snapshot = await readSnapshot();
    } catch {
      throw Object.assign(
        new Error('提交回执丢失，暂时无法核实。请重新连接后读取配置。', { cause: error }),
        { code: 'sihq/config-unconfirmed' },
      );
    }
    const matches = ops.every(({ path: [key], value }) => {
      const current = Object.hasOwn(listFields, key)
        ? snapshot[listFields[key]]
        : key === 'selectedTemplate'
          ? snapshot.selected
          : snapshot.builtin[key];
      const ids = targets?.[key];
      if (!ids) return sameDraftValue(current, value);
      if (!Array.isArray(current)) return false;
      const actual = groupRows(current),
        expected = groupRows(value);
      return ids.every((id) => sameDraftValue(actual.get(id), expected.get(id)));
    });
    if (!matches || snapshot.revision <= revision)
      throw Object.assign(
        new Error('提交回执丢失，读回的配置与请求或预期版本有差异。请核对当前配置后再提交。', {
          cause: error,
        }),
        { code: 'sihq/config-differs' },
      );
    return { status: 'matched', revision: snapshot.revision };
  }
}
