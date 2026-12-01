import { prepareNextRound, roundReports, inheritRoleReports } from './continue.js';
import { commandResult, launchTransportError, submitWithReceipt } from './launch-receipt.js';
import { createInterface } from 'node:readline';
import { realpath } from 'node:fs/promises';
import { relative } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

/** @param {Function} connect @param {{input?:NodeJS.ReadableStream & {isTTY?:boolean}, output?:NodeJS.WritableStream & {isTTY?:boolean}, cwd?:string}} [options] */
export async function runShell(
  connect,
  { input = process.stdin, output = process.stdout, cwd = process.cwd() } = {},
) {
  const terminal = Boolean(input.isTTY && output.isTTY);
  const rl = createInterface({ input, output, terminal, crlfDelay: Infinity });
  const lines = rl[Symbol.asyncIterator]();
  const say = (text) => output.write(stripVTControlCharacters(text) + '\n');
  const ask = async (prompt) => {
    if (terminal) {
      rl.setPrompt(prompt);
      rl.prompt();
    } else {
      output.write(prompt);
    }
    const line = await lines.next();
    return line.done ? undefined : line.value.trim();
  };
  const help =
    '/sihq run 启动工作流 · /sihq continue <运行ID> 续轮并选择执行者 · /sihq status [ID] 查看本会话运行或详情 · /sihq session <ID> 切换会话 · /exit 退出（PowerShell 配置命令见 dsh sihq help）';
  let sessionId;
  // Keep unresolved submissions across session switches, including explicitly started new jobs.
  const pending = new Map();
  const outstanding = () =>
    [...pending].filter(([, session]) => session === sessionId).map(([token]) => token);
  async function session(call, requested) {
    if (sessionId && !requested) return;
    const { workspace } = await call('workspace/create', { request: { path: cwd } });
    const id = requested || 'sihq-' + workspace.workspaceId;
    if (workspace.sessionIds.includes(id)) {
      await call('commands/list', { agentId: id });
      sessionId = id;
    } else {
      if (requested) throw new Error('该会话不属于当前项目。');
      const result = await call('session/create', {
        request: { workspaceId: workspace.workspaceId, sessionId: id },
      });
      sessionId = result.sessionId;
      await call('session/rename', { request: { sessionId, title: 'SiliconHQ 终端' } });
    }
    say('项目：' + cwd + '　会话：' + sessionId);
    return sessionId;
  }
  function showReceipt(token, receipt) {
    if (receipt?.error) {
      pending.delete(token);
      throw new Error(receipt.error);
    }
    if (!receipt?.jobId) throw new Error('等待宿主返回 Job ID，请用 /sihq status 核对。');
    pending.delete(token);
    say('已启动，Job ID：' + receipt.jobId);
  }
  async function reconcile(call) {
    for (const token of outstanding()) {
      try {
        showReceipt(token, await call('sihqCatalog/launchReceipt', { sessionId, token }));
      } catch (error) {
        say('请求 ' + token + ' · ' + error.message);
      }
    }
  }
  say(help);
  try {
    for (;;) {
      const command = await ask('sihq> ');
      if (command === undefined || command === '/exit') break;
      if (!command) continue;
      try {
        const target = /^\/sihq session (\S+)$/.exec(command);
        const status = /^\/sihq status(?: --offset (\d+)| ([^\s-]\S*))?$/.exec(command);
        const nextRound = /^\/sihq continue (\S+)$/.exec(command);
        if (!target && !status && !nextRound && command !== '/sihq run') {
          say(help);
          continue;
        }
        const call = await connect();
        if (target) {
          await session(call, target[1]);
          continue;
        }
        await session(call);
        if (status) {
          await reconcile(call);
          if (status[2]) {
            say(
              JSON.stringify(
                await call('sihqCatalog/runDetail', { sessionId, id: status[2] }),
                null,
                2,
              ),
            );
            continue;
          }
          const { items, partial, nextOffset } = await call('sihqCatalog/runHistory', {
            sessionId,
            offset: Number(status[1] ?? 0),
            limit: 25,
          });
          if (partial) say('部分历史记录暂时无法读取，请稍后刷新。');
          if (!items.length) say('本会话暂无运行记录。');
          for (const row of items) say([row.id, row.status, row.stage, row.prompt].join(' · '));
          if (nextOffset != null) say('下一页：/sihq status --offset ' + nextOffset);
          continue;
        }
        if (outstanding().length) {
          say('前一次提交尚未确认。1. 核对原任务（回车）  2. 明确新建另一项任务  /cancel 返回');
          const choice = await ask('> ');
          if (choice === undefined || choice === '/exit') return;
          if (choice !== '2') {
            if (choice !== '/cancel') await reconcile(call);
            continue;
          }
        }
        let plan;
        if (nextRound) {
          plan = await prepareNextRound(call, sessionId, nextRound[1], ask, say);
        } else {
          const { templates } = await call('sihqCatalog/workflows');
          say('请选择工作流（/cancel 返回）：');
          templates.forEach((flow, i) => say(i + 1 + '. ' + flow.name));
          let flow;
          while (!flow) {
            const value = await ask('> ');
            if (value === undefined || value === '/exit') return;
            if (value === '/cancel') break;
            flow = /^[1-9]\d*$/.test(value) && templates[Number(value) - 1];
            if (!flow) say('请输入列表中的编号。');
          }
          if (!flow) continue;
          plan = await call('sihqCatalog/prepareLaunch', { sessionId, selected: flow.id });
        }
        if (relative(await realpath(cwd), await realpath(plan.cwd))) {
          throw new Error(
            '会话当前工作目录已切换到 ' + plan.cwd + '。请在该目录运行终端或在 GUI 中切回原项目。',
          );
        }
        say(plan.flow.summary);
        say(plan.flow.rules);
        for (const item of plan.flow.preflight.warnings ?? [])
          say('待实际委派确认 · ' + item.step + ' · ' + item.message);
        if (!plan.flow.preflight.ok) {
          for (const d of plan.flow.preflight.diagnostics) say(d.step + ' · ' + d.message);
          continue;
        }
        if (plan.flow.inheritsParentHistory)
          say('本轮的 fork Agent 还会继承父会话已完成轮次的历史。');
        const ids = nextRound ? await roundReports(call, sessionId, plan.token, ask, say) : [];
        const inheritReports =
          nextRound && plan.flow.canInheritReports && (await inheritRoleReports(ask, say));
        say(nextRound ? '请输入本轮追加需求（/cancel 返回）：' : '请输入任务（/cancel 返回）：');
        const task = await ask('> ');
        if (task === undefined || task === '/exit') return;
        if (!task || task === '/cancel') continue;
        const token = plan.token;
        const line =
          '/sihq ' +
          JSON.stringify([
            'launch',
            token,
            task,
            ...(ids.length || inheritReports ? [JSON.stringify(ids)] : []),
            ...(inheritReports ? ['--inherit-reports'] : []),
          ]);
        const send = async () => {
          let response;
          try {
            response = await call('commands/execute', {
              agentId: sessionId,
              line,
              submittedAttachments: [],
            });
          } catch (error) {
            throw launchTransportError(error);
          }
          return commandResult(response);
        };
        pending.set(token, sessionId);
        try {
          const { receipt } = await submitWithReceipt(send, () =>
            call('sihqCatalog/launchReceipt', { sessionId, token }),
          );
          if (receipt?.jobId || receipt?.error) showReceipt(token, receipt);
          else say('已提交，等待宿主回执。可用 /sihq status 核对。');
        } catch (error) {
          if (!error.deliveryUnknown) pending.delete(token);
          throw error;
        }
      } catch (e) {
        if (e.exitShell) return;
        say(e.message);
        if (outstanding().length) say('可用 /sihq status 核对提交结果。');
      }
    }
  } finally {
    rl.close();
  }
}
