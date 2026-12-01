import { randomUUID } from 'node:crypto';
import { link, lstat, open, readFile, rename, rm } from 'node:fs/promises';
import { basename } from 'node:path';
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { hostLibrary, legacyReceiptType, receiptOf, receiptType } from '../session-receipt.js';

// Only the physical row envelope changes. Keep message text, compact streams,
// sequence references, and the fork boundary exactly as the host wrote them.
function inspect(bytes, compressed, id, format) {
  const frames = [];
  if (compressed) {
    let offset = 0;
    while (offset < bytes.length) {
      const frame = /** @type {any} */ (zstdDecompressSync(bytes.subarray(offset), { info: true }));
      if (!frame.engine.bytesWritten) throw new Error('Zstandard 帧不完整');
      frames.push(frame.buffer);
      offset += frame.engine.bytesWritten;
    }
  }
  const plain = compressed ? Buffer.concat(frames) : bytes;
  const text = new TextDecoder('utf-8', { fatal: true }).decode(plain);
  if (!text.endsWith('\n')) throw new Error('会话日志末行不完整');
  const lines = text.slice(0, -1).split('\n');
  const restore = format.createRestore(JSON.parse(lines[0]), {
    recovery: 'strict',
    validation: 'current',
  });
  if (restore.header.id !== id || restore.header.version !== 4) throw new Error('会话头不匹配');
  let count = 0;
  for (let i = 1; i < lines.length; i++) {
    const row = JSON.parse(lines[i]);
    if (row.type === legacyReceiptType) {
      if (typeof row.data?.sessionId !== 'string' || !receiptOf(row, row.data.sessionId))
        throw new Error('旧回执结构异常');
      row.type = receiptType;
      row.ignorable = true;
      lines[i] = JSON.stringify(row);
      count++;
    }
    restore.decodeRow(row);
  }
  restore.finish();
  return { count, lines };
}

function encode(lines, compressed) {
  const encodeFrame = (text) =>
    zstdCompressSync(text, { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
  if (!compressed) return Buffer.from(lines.join('\n') + '\n');
  // Desktop reads the header frame independently. Each subsequent row is a
  // complete frame, so a later interrupted append cannot truncate earlier rows.
  return Buffer.concat(lines.map((line) => encodeFrame(line + '\n')));
}

export async function repairReceipts(store, id, apply) {
  // RC5's JSONL backend owns the path lookup and native cross-process writer lease.
  if (
    store?.name !== 'session-persistence-jsonl' ||
    !store.stat ||
    !store.acquireWriteLease ||
    !store.locate
  )
    throw new Error('修复需要 DSH RC5 的 JSONL 会话存储。');
  const snapshot = await store.stat(id);
  const path = snapshot?.location?.path;
  if (!path || !['session.v4.jsonl', 'session.v4.jsonl.zstd'].includes(basename(path)))
    throw new Error('找不到此 ID 的 V4 会话日志');
  const compressed = path.endsWith('.zstd');
  const { sessionFormatCatalog } = hostLibrary('@deepseek-ai/dsh-session-format-catalog');
  const load = async () => {
    const stat = await lstat(path);
    if (!stat.isFile()) throw new Error('需要普通会话日志文件');
    return inspect(await readFile(path), compressed, id, sessionFormatCatalog);
  };
  if (store.locate(snapshot.header).path !== path) throw new Error('会话目录与 DSH 记录不一致');
  if (!apply) return { sessionId: id, receipts: (await load()).count, changed: false };
  const lease = await store.acquireWriteLease(snapshot.header);
  const staged = path + '.' + randomUUID() + '.tmp';
  try {
    const current = await load();
    if (!current.count) return { sessionId: id, receipts: 0, changed: false };
    const file = await open(staged, 'wx', 0o600);
    try {
      await file.writeFile(encode(current.lines, compressed));
      await file.sync();
    } finally {
      await file.close();
    }
    const verified = inspect(await readFile(staged), compressed, id, sessionFormatCatalog);
    if (
      verified.count ||
      verified.lines.length !== current.lines.length ||
      verified.lines.some((line, i) => line !== current.lines[i])
    )
      throw new Error('修复副本与预期不一致');
    const backup = path + '.' + randomUUID() + '.sihq-backup';
    await link(path, backup);
    await rename(staged, path);
    return { sessionId: id, receipts: current.count, changed: true, backup };
  } finally {
    try {
      await rm(staged, { force: true });
    } finally {
      await lease.release();
    }
  }
}
