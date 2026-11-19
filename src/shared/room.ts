/**
 * Room identifiers are lowercase slugs: they appear in `/room/<id>`, on disk
 * under `data/rooms/<id>` and in the catalog.
 */
export const ROOM_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function isRoomId(value: string): boolean {
  return ROOM_ID_PATTERN.test(value);
}
