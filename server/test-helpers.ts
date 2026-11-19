import { deflateSync } from 'node:zlib';
import type { WebSocket } from 'ws';
import type { AppConfig } from './config.js';

/** Shared test configuration; override only the fields a scenario cares about. */
export function configFor(dataDir: string, overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    host: '127.0.0.1',
    port: 0,
    dataDir,
    roomName: 'Campaign',
    roomCode: 'room-code-with-enough-length',
    gmPassword: 'gm-password-with-enough-length',
    sessionDays: 30,
    cookieSecure: false,
    maxUploadBytes: 25 * 1024 * 1024,
    ...overrides,
  };
}

/** Minimal valid 1×1 PNG used by image and asset scenarios. */
export function pngFixture(red = 180): Buffer {
  const crc32 = (bytes: Buffer) => {
    let crc = 0xffffffff;
    for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1; }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (name: string, data: Buffer) => {
    const type = Buffer.from(name); const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([type, data])));
    return Buffer.concat([length, type, data, crc]);
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(1, 0); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from([0, red, 45, 60, 255]))), chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** multipart/form-data body with a single `image` field. */
export function multipart(boundary: string, filename: string, mime: string, data: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`),
    data,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
}

/** Waits for the first WebSocket message matching `predicate`. */
export function nextMessage(
  socket: WebSocket,
  predicate: (message: Record<string, unknown>) => boolean,
  label = 'WebSocket message',
  timeoutMs = 3000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off('message', listener);
      reject(new Error(`${label} timeout`));
    }, timeoutMs);
    const listener = (raw: WebSocket.RawData) => {
      const message = JSON.parse(raw.toString()) as Record<string, unknown>;
      if (!predicate(message)) return;
      clearTimeout(timeout);
      socket.off('message', listener);
      resolve(message);
    };
    socket.on('message', listener);
  });
}
