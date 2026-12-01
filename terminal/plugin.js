import { runShell } from './shell.js';
import { connect } from './transport.js';
import { configCommand } from './config.js';
import { randomUUID } from 'node:crypto';
import { fstatSync, openSync } from 'node:fs';
import { ReadStream } from 'node:tty';

const key = 'dsh-sihq-terminal/desktop';
export const inject = ['profileContext', 'credentials'];

export function apply(ctx) {
  if (ctx.profileContext.name === 'desktop') {
    ctx.inject(['webServer', 'connection'], async (host) => {
      const origin = host.webServer.getOrigin();
      if (!['127.0.0.1', '[::1]'].includes(new URL(origin).hostname))
        throw new Error('终端连接要求 Desktop 监听本机回环地址');
      const url = host.connection.authenticatedUrl(origin);
      const generation = randomUUID();
      await host.credentials.modifyRecord(key, async () => ({
        kind: 'grant',
        payload: { url, pid: process.pid, generation },
      }));
      host.on('dispose', () =>
        host.credentials.modifyRecord(key, async (current) =>
          current?.payload?.generation === generation ? { kind: 'grant', payload: {} } : undefined,
        ),
      );
    });
    return;
  }
  if (ctx.profileContext.name !== 'sihq') return;
  const exit = ctx.get('appExit');
  async function main() {
    await ctx.get('loader')?.await();
    async function connectDesktop() {
      const pairing = (await ctx.credentials.readRecord(key))?.payload;
      if (!pairing?.pid) throw new Error('请先打开已安装 SiliconHQ 的 DeepSeek Harness Desktop。');
      try {
        process.kill(pairing.pid, 0);
      } catch {
        throw new Error('请打开 DeepSeek Harness Desktop 后重试。');
      }
      return connect(pairing.url);
    }
    const args = ctx.get('cmdlineArgs')?.get() ?? [];
    if (args[0] === 'repair-receipts') {
      if (
        !args[1] ||
        args[1].startsWith('-') ||
        args.length > 3 ||
        (args.length === 3 && args[2] !== '--apply')
      )
        throw new Error('用法：dsh sihq repair-receipts <会话 ID> [--apply]');
      const { repairReceipts } = await import('./repair-receipts.js');
      const result = await repairReceipts(
        ctx.get('sessionPersistence'),
        args[1],
        args[2] === '--apply',
      );
      process.stdout.write(JSON.stringify(result) + '\n');
      return 0;
    }
    if (args.length) {
      const result = await configCommand(args, connectDesktop);
      process.stdout.write(JSON.stringify(result) + '\n');
      return args[0] === 'agent' &&
        args[1] === 'check' &&
        args.slice(3).includes('--require-pass') &&
        result.status !== 'pass'
        ? 1
        : 0;
    }
    // Desktop's Windows Electron launcher can present NUL as fd 0 even
    // when attached to a console. Redirected pipes/files are genuine input.
    if (
      process.platform === 'win32' &&
      process.versions.electron &&
      process.stdout.isTTY &&
      !process.stdin.isTTY &&
      fstatSync(0).isCharacterDevice()
    ) {
      // readline needs write access to change the Windows console input mode.
      const input = new ReadStream(openSync('\\\\.\\CONIN$', 'r+'));
      try {
        await runShell(connectDesktop, { input });
      } finally {
        input.destroy();
      }
    } else {
      await runShell(connectDesktop);
    }
  }
  void main().then(
    (code) => exit(code ?? 0),
    (e) => {
      console.error(JSON.stringify({ error: e.code ?? 'sihq/error', message: e.message }));
      exit(1);
    },
  );
}
