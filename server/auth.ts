import { createHash, randomBytes } from 'node:crypto';
import type { AppConfig } from './config.js';
import type { CatalogRoom } from './catalog.js';
import { RoomConfigurationError, RoomUnavailableError, SingleRoomAccess, type RoomAccess, type RoomLease } from './room-manager.js';
import type { Identity, Role, RoomStore } from './store.js';

/** Legacy cookie used by the single-room test harness. */
export const SESSION_COOKIE = 'tb_session';
/** Production cookies are scoped by room, so one browser can hold several rooms. */
export const SESSION_COOKIE_PREFIX = 'tb_session_';

/** Known room-state failures that must not surface as a generic 500. */
export class RoomAuthenticationError extends Error {
  constructor(readonly statusCode: 404 | 409, message: string) {
    super(message);
    this.name = 'RoomAuthenticationError';
  }
}

function acquireRoom(access: RoomAccess, roomId: string): RoomLease {
  try {
    return access.acquire(roomId);
  } catch (error) {
    if (error instanceof RoomUnavailableError) throw new RoomAuthenticationError(404, 'Комната больше недоступна.');
    if (error instanceof RoomConfigurationError) throw new RoomAuthenticationError(409, 'Комната настроена некорректно. Обратитесь к ведущему.');
    throw error;
  }
}

export function sessionCookieName(roomId: string, legacy = false): string {
  return legacy ? SESSION_COOKIE : `${SESSION_COOKIE_PREFIX}${roomId}`;
}

export interface AuthenticationResult {
  sessionId: string;
  identity: Identity;
  room: CatalogRoom;
}

/**
 * Resolves the room by HMAC (inside the catalog) and only then creates a
 * session in that room's own database. Failures are deliberately
 * indistinguishable: unknown, disabled and wrong-password rooms all return
 * `undefined`.
 */
export function authenticateRoom(
  input: unknown,
  access: RoomAccess,
  sessionDays: number,
  now = Date.now(),
): AuthenticationResult | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const body = input as Record<string, unknown>;
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const submittedRoomCode = typeof body.roomCode === 'string' ? body.roomCode : '';
  const role: Role | undefined = body.role === 'gm' || body.role === 'player' ? body.role : undefined;
  if (name.length < 1 || name.length > 40 || !role || !submittedRoomCode.trim() || submittedRoomCode.length > 128) return undefined;

  const room = access.findByCode(submittedRoomCode);
  if (!room || room.status !== 'active') return undefined;
  if (role === 'gm') {
    if (typeof body.gmPassword !== 'string' || !access.verifyGmPassword(room.id, body.gmPassword)) return undefined;
  }

  const lease = acquireRoom(access, room.id);
  try {
    const token = randomBytes(32).toString('base64url');
    const sessionId = sessionDigest(token);
    const expiresAt = now + sessionDays * 24 * 60 * 60 * 1000;
    if (!lease.store.createSession(sessionId, { name, role }, expiresAt)) return undefined;
    const identity = lease.store.getSession(sessionId);
    return identity ? { sessionId: token, identity, room } : undefined;
  } finally {
    lease.release();
  }
}

/** Legacy wrapper for the single-room tests. Production uses `authenticateRoom`. */
export function authenticate(
  input: unknown,
  config: AppConfig,
  store: RoomStore,
  now = Date.now(),
): AuthenticationResult | undefined {
  return authenticateRoom(input, new SingleRoomAccess(store, config), config.sessionDays, now);
}

export function sessionDigest(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex');
}
