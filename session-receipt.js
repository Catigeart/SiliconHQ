import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';

// The RC5 record writer uses a private Session field. Resolve the SDK that owns
// the live Session, including when Desktop and the profile have separate installs.
const anchors = [
  ...(process.argv[1] && isAbsolute(process.argv[1]) ? [process.argv[1]] : []),
  ...(process.versions.electron && process['resourcesPath']
    ? [join(process['resourcesPath'], 'app.asar', 'dsh', 'package.json')]
    : []),
  import.meta.url,
];
export const receiptType = 'plugin:dsh-sihq/launch';
export const legacyReceiptType = 'sihq/launch';

export function hostLibrary(name, accepts = (_) => true) {
  for (const anchor of anchors) {
    const require = createRequire(anchor);
    let path;
    try {
      path = require.resolve(name);
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
      continue;
    }
    const module = require(path);
    if (accepts(module)) return module;
  }
  throw new Error('找不到兼容的 DSH 宿主模块 ' + name);
}

const writers = new WeakMap();
export function writeReceipt(session, data) {
  if (!session) return;
  let write = writers.get(session.constructor);
  if (!write) {
    write = hostLibrary(
      '@deepseek-ai/dsh-session',
      (module) => session instanceof module.Session,
    ).appendPluginRecord;
    writers.set(session.constructor, write);
  }
  return write(session, receiptType, data);
}

export function receiptOf(event, sessionId) {
  if (
    event?.type !== legacyReceiptType &&
    !(event?.type === receiptType && event.ignorable === true)
  )
    return;
  const data = event.data;
  if (data?.sessionId === sessionId && typeof data.jobId === 'string' && data.jobId) return data;
}
