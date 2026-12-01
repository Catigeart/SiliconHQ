// DSH config cells expose get(); snapshots and exported settings use ordinary values.
export function setting(config, key, fallback) {
  const cell = config?.[key];
  return cell?.get ? cell.get() : (cell ?? fallback);
}

// Preserve row positions even when IDs are absent or repeated in an older profile.
/** @template T
 * @param {any[]} rows
 * @param {import('zod').ZodType<T>} schema
 * @param {string} noun
 * @returns {{index:number, id:string, name:string, value?:T, diagnostic?:string}[]}
 */
export function inspectNamedRows(rows, schema, noun) {
  if (!Array.isArray(rows)) throw new Error(noun + '配置必须是数组');
  const ids = rows.map((row) => (typeof row?.id === 'string' ? row.id.trim() : ''));
  const counts = new Map();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  return rows.map((row, index) => {
    const id = ids[index];
    const name = (typeof row?.name === 'string' && row.name.trim()) || '未命名' + noun;
    const entry = { index, id, name };
    if (id && counts.get(id) > 1) return { ...entry, diagnostic: noun + ' ID 重复：' + id };
    const parsed = schema.safeParse(row);
    return parsed.success
      ? { ...entry, value: parsed.data }
      : {
          ...entry,
          diagnostic: parsed.error.issues
            .map((issue) => [issue.path.join('.'), issue.message].filter(Boolean).join('：'))
            .join('；'),
        };
  });
}
