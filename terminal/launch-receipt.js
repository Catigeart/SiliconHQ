// The RC5 Web carrier exposes HTTP failures only in this transport-specific message.
export function launchTransportError(error) {
  const message = error?.message ?? String(error);
  const status =
    error?.status ??
    Number(/^transport failure for \/api\/commands\/execute: HTTP (401|403)$/.exec(message)?.[1]);
  if (status === 401 || status === 403) {
    const hint = status === 401 ? '请重新连接 Desktop。' : '请核对 Desktop 的连接地址与请求来源。';
    return Object.assign(
      new Error('Desktop 已拒绝提交（HTTP ' + status + '）。' + hint, { cause: error }),
      { code: 'sihq/desktop-rejected', status, deliveryUnknown: false },
    );
  }
  return Object.assign(new Error(message, { cause: error }), {
    code: error?.code,
    deliveryUnknown: true,
  });
}

export function commandResult(response) {
  const result = response?.result;
  if (!result?.kind) throw launchTransportError(new Error('宿主未返回指令结果'));
  if (result.kind !== 'success') throw new Error(result.text || '宿主拒绝执行指令');
  return result;
}

// Both clients reconcile a possibly delivered command with its original preview token.
export async function submitWithReceipt(send, readReceipt) {
  let result, deliveryError;
  try {
    result = await send();
  } catch (error) {
    if (!error.deliveryUnknown) throw error;
    deliveryError = error;
  }
  let receipt;
  try {
    receipt = await readReceipt();
  } catch {
    // The receipt can also be recovered from this session's launch events later.
  }
  if (deliveryError && !receipt?.jobId && !receipt?.flowId && !receipt?.error) throw deliveryError;
  return { result, receipt };
}
