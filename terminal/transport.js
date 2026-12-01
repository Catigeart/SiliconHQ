import { randomUUID } from 'node:crypto';

export async function connect(ownerUrl) {
  const url = new URL(ownerUrl);
  if (!['127.0.0.1', '[::1]'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol))
    throw new Error('连接地址必须属于本机 DSH 宿主');
  const auth = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10000) });
  const cookie = auth.headers
    .getSetCookie()
    .find((x) => x.startsWith('dsh-auth-'))
    ?.split(';')[0];
  await auth.body?.cancel();
  if (auth.status !== 303 || !cookie) throw new Error('Desktop 登录已失效，请重新连接。');
  return async (method, params = {}) => {
    const rpcId = randomUUID();
    const payload = method.startsWith('sihqCatalog/') ? params : { args: params };
    const response = await fetch(new URL('/api/' + method, url.origin), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(
        method === 'sihqCatalog/instanceCheck' && params.live ? 100000 : 60000,
      ),
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', method, rpcId, payload }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(
        new Error(method + ' · HTTP ' + response.status + '，请检查 Desktop 与 SiliconHQ 插件。'),
        { status: response.status, code: 'sihq/desktop-http' },
      );
    }
    const reply = await response.json();
    if (reply.rpcId !== rpcId) throw new Error('宿主回执不匹配');
    if (!reply.result?.ok)
      throw Object.assign(new Error(reply.result?.error?.message || '宿主请求失败'), {
        code: reply.result?.error?.code,
        deliveryUnknown: false,
      });
    return reply.result.value;
  };
}
