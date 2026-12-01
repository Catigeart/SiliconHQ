import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { launchTransportError, submitWithReceipt } from '../terminal/launch-receipt.js';
import { spawnSync } from 'node:child_process';
import { runShell } from '../terminal/shell.js';

for (const newTask of [false, true])
  test(
    'lost launch acknowledgement: ' +
      (newTask
        ? 'explicit second job preserves both tokens'
        : 'checking the original never resubmits'),
    async () => {
      const tokens = [],
        lookups = [];
      let previews = 0,
        available = false;
      const input = new PassThrough(),
        output = new PassThrough();
      let transcript = '';
      output.on('data', (chunk) => (transcript += chunk));
      const cwd = process.cwd();
      async function call(method, params) {
        switch (method) {
          case 'workspace/create':
            return { workspace: { workspaceId: 'w', sessionIds: ['sihq-w'] } };
          case 'commands/list':
            return {};
          case 'sihqCatalog/workflows':
            return { templates: [{ id: 'w', name: 'Workflow' }] };
          case 'sihqCatalog/prepareLaunch':
            return {
              token: 'token-' + ++previews,
              cwd,
              flow: { summary: 'summary', rules: 'rules', preflight: { ok: true } },
            };
          case 'commands/execute':
            tokens.push(JSON.parse(params.line.slice(6))[1]);
            throw new Error('reply lost');
          case 'sihqCatalog/launchReceipt':
            lookups.push(params.token);
            if (!available && lookups.length <= (newTask ? 2 : 1))
              throw new Error('not yet recorded');
            available = true;
            return { jobId: 'job-' + params.token };
          case 'sihqCatalog/runHistory':
            return { items: [] };
          default:
            assert.fail(method);
        }
      }
      const done = runShell(async () => call, { input, output, cwd });
      input.end(
        [
          '/sihq run',
          '1',
          'task',
          '/sihq run',
          ...(newTask ? ['2', '1', 'next'] : ['1']),
          '/sihq status',
          '/exit',
        ].join('\n') + '\n',
      );
      await done;
      assert.deepEqual(tokens, newTask ? ['token-1', 'token-2'] : ['token-1']);
      assert.deepEqual(
        lookups,
        newTask ? ['token-1', 'token-2', 'token-1', 'token-2'] : ['token-1', 'token-1'],
      );
      assert.match(transcript, /已启动，Job ID：job-token-1/);
    },
  );

test('continuing the built-in workflow explicitly enables per-role report handoff with no shared references', async () => {
  const input = new PassThrough(),
    output = new PassThrough();
  const launched = [];
  const cwd = process.cwd();
  async function call(method, params) {
    switch (method) {
      case 'workspace/create':
        return { workspace: { workspaceId: 'w', sessionIds: ['sihq-w'] } };
      case 'commands/list':
        return {};
      case 'sihqCatalog/prepareContinuation':
        return {
          token: 'next',
          cwd,
          flow: {
            summary: 'SiliconHQ',
            rules: '本轮确认',
            routeTargets: [],
            canInheritReports: true,
            preflight: { ok: true },
          },
        };
      case 'sihqCatalog/contextSources':
        return { items: [] };
      case 'commands/execute':
        launched.push(JSON.parse(params.line.slice(6)));
        return { result: { kind: 'success' } };
      case 'sihqCatalog/launchReceipt':
        return { jobId: 'ok' };
      default:
        assert.fail(method);
    }
  }
  const done = runShell(async () => call, { input, output, cwd });
  input.end(['/sihq continue flow', '1', 'next task', '/exit'].join('\n') + '\n');
  await done;
  assert.deepEqual(launched, [['launch', 'next', 'next task', '[]', '--inherit-reports']]);
});

test('Desktop admission failures are definite, while a gateway error or lost response remains uncertain', async () => {
  for (const e of [
    Object.assign(new Error('Desktop HTTP'), { status: 401 }),
    new Error('transport failure for /api/commands/execute: HTTP 403'),
    { message: 'transport failure for /api/commands/execute: HTTP 401', code: 'rpc/failed' },
  ]) {
    let lookups = 0;
    await assert.rejects(
      submitWithReceipt(
        () => {
          throw launchTransportError(e);
        },
        () => {
          lookups++;
        },
      ),
      (err) => err.code === 'sihq/desktop-rejected' && !err.deliveryUnknown,
    );
    assert.equal(lookups, 0);
  }
  for (const e of [
    new Error('gateway HTTP 403'),
    Object.assign(new Error('Desktop HTTP'), { status: 503 }),
    new Error('connection lost'),
  ])
    assert.ok(
      (
        await submitWithReceipt(
          () => {
            throw launchTransportError(e);
          },
          () => ({ jobId: 'original' }),
        )
      ).receipt.jobId,
    );
});

test('agent check prints structured health results and only strict checks change the exit code', () => {
  const entry = new URL('../terminal/plugin.js', import.meta.url).href;
  for (const [status, flags, code] of [
    ['fail', [], 0],
    ['fail', ['--require-pass'], 1],
    ['unconfirmed', ['--require-pass'], 1],
    ['pass', ['--require-pass', '--live'], 0],
    ['pass', ['--live', '--live'], 1],
  ]) {
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        'import {apply} from ' +
          JSON.stringify(entry) +
          '; ' +
          'const flags=' +
          JSON.stringify(flags) +
          ',status=' +
          JSON.stringify(status) +
          ';' +
          "globalThis.fetch=async (url,opts)=>opts.method==='POST'?Response.json({rpcId:JSON.parse(opts.body).rpcId,result:{ok:true,value:{status,mode:JSON.parse(opts.body).payload.live?'live':'static'}}}):new Response(null,{status:303,headers:{'set-cookie':'dsh-auth-test=x'}});" +
          "apply({profileContext:{name:'sihq'},credentials:{readRecord:async()=>({payload:{pid:process.pid,url:'http://127.0.0.1:43210'}})},get:k=>({appExit:c=>{process.exitCode=c},cmdlineArgs:{get:()=>['agent','check','a',...flags]}})[k]});",
      ],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, code, result.stderr);
    if (flags.length === 2 && flags[0] === flags[1]) assert.match(result.stderr, /重复/);
    else
      assert.deepEqual(JSON.parse(result.stdout), {
        status,
        mode: flags.includes('--live') ? 'live' : 'static',
      });
  }
});

test('uncertain settings writes read back just the affected rows and never repeat a mutation', async () => {
  const { changedRows, commitSettings } = await import('../terminal/config-receipt.js');
  const a = { id: 'a', name: 'old' },
    b = { id: 'b' },
    next = { ...a, name: 'new' };
  const ops = [{ op: 'set', path: ['agentInstances'], value: [next, b] }];
  const targets = changedRows({ agentInstances: [a, b] }, ops);
  let writes = 0;
  const attempt = (readSnapshot) =>
    commitSettings({
      ops,
      targets,
      revision: 1,
      mutate: async () => {
        writes++;
        throw Error('connection lost');
      },
      readSnapshot,
    });
  assert.deepEqual(
    await attempt(async () => ({ revision: 3, agents: [next, { ...b, name: 'unrelated' }] })),
    { status: 'matched', revision: 3 },
  );
  await assert.rejects(
    attempt(async () => ({ revision: 1, agents: [a, b] })),
    { code: 'sihq/config-differs' },
  );
  await assert.rejects(
    attempt(async () => ({ revision: 3, agents: [{ ...a, name: 'concurrent' }, b] })),
    { code: 'sihq/config-differs' },
  );
  await assert.rejects(
    attempt(async () => {
      throw Error('offline');
    }),
    { code: 'sihq/config-unconfirmed' },
  );
  assert.equal(writes, 4);
});

test('terminal history follows the server cursor and opens details in the same session', async () => {
  const input = new PassThrough(),
    output = new PassThrough();
  let transcript = '';
  output.on('data', (s) => (transcript += s));
  const offsets = [];
  input.end('/sihq status\n/sihq status --offset 25\n/sihq status flow26\n/exit\n');
  await runShell(
    async () => async (method, p) => {
      if (method === 'workspace/create')
        return { workspace: { workspaceId: 'w', sessionIds: ['sihq-w'] } };
      if (method === 'commands/list') return {};
      assert.equal(p.sessionId, 'sihq-w');
      if (method === 'sihqCatalog/runDetail') {
        assert.equal(p.id, 'flow26');
        return { summary: 'detail-view' };
      }
      assert.equal(method, 'sihqCatalog/runHistory');
      offsets.push(p.offset);
      return { items: [{ id: 'flow' + (p.offset + 1) }], nextOffset: p.offset ? null : 25 };
    },
    { input, output, cwd: process.cwd() },
  );
  assert.deepEqual(offsets, [0, 25]);
  assert.match(transcript, /下一页.*25/);
  assert.match(transcript, /detail-view/);
});
