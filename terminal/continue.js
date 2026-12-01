async function nextAnswer(ask) {
  const line = await ask('> ');
  if (line === undefined || line === '/exit') throw Object.assign(new Error(), { exitShell: true });
  if (line === '/cancel') throw new Error('已取消续轮。');
  return line;
}

// The host supplies the same eligible routes and preview used by the GUI.
export async function prepareNextRound(call, sessionId, id, ask, say) {
  const prepare = (extra = {}) =>
    call('sihqCatalog/prepareContinuation', { sessionId, id, ...extra });
  const initial = await prepare();
  const changes = new Map();
  const targets = initial.flow.routeTargets;
  if (!targets) throw new Error('请将 Desktop 的 SIHQ 主插件升级到支持续轮换后端的版本。');
  async function choose(prompt, labels) {
    say(prompt);
    labels.forEach((label, i) => say(i + 1 + '. ' + label));
    for (;;) {
      const value = await nextAnswer(ask);
      if (!value) return -1;
      const i = Number(value) - 1;
      if (/^[1-9]\d*$/.test(value) && i < labels.length) return i;
      say('请输入列表中的编号或直接回车。');
    }
  }
  while (targets.length) {
    const i = await choose(
      '选择要换执行者的步骤（回车确认，/cancel 返回）',
      targets.map(
        (t) =>
          t.label +
          ' · ' +
          (t.options.find((o) => o.key === changes.get(t.id))?.label ?? t.previous),
      ),
    );
    if (i < 0) break;
    const t = targets[i];
    const j = await choose(
      '选择本轮执行者（回车恢复上轮指派）',
      t.options.map((o) => o.label),
    );
    if (j < 0) changes.delete(t.id);
    else changes.set(t.id, t.options[j].key);
  }
  return changes.size
    ? prepare({
        replaces: initial.token,
        routes: [...changes].map(([target, backend]) => ({ target, backend })),
      })
    : initial;
}

export async function roundReports(call, sessionId, token, ask, say) {
  const request = { sessionId, token };
  const { items } = await call('sihqCatalog/contextSources', { ...request, compact: true });
  const reports = items.filter((x) => x.kind === 'report');
  if (!reports.length) return [];
  say('发送给本轮 Agent 的上轮报告（编号用空格分隔，直接回车跳过）');
  reports.forEach((row, i) => say(i + 1 + '. ' + row.label));
  for (;;) {
    const line = await nextAnswer(ask);
    if (!line) return [];
    const tokens = line.split(/\s+/);
    if (tokens.every((n) => /^[1-9]\d*$/.test(n) && Number(n) <= reports.length)) {
      const ids = [...new Set(tokens.map((n) => reports[Number(n) - 1].id))];
      await Promise.all(ids.map((id) => call('sihqCatalog/contextReference', { ...request, id })));
      return ids;
    }
    say('请输入可见的报告编号。');
  }
}

export async function inheritRoleReports(ask, say) {
  say('让内置角色各自继承自己的上轮报告？输入 1 继承，直接回车跳过（/cancel 返回）');
  for (;;) {
    const choice = await nextAnswer(ask);
    if (choice === '' || choice === '1') return choice === '1';
    say('请输入 1 或直接回车。');
  }
}
