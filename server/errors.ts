/** Command validation failures that map to a safe HTTP/WebSocket error response. */
export class BoardCommandError extends Error {
  readonly code?: string;
  readonly statusCode: number;

  constructor(message: string, options: { code?: string; statusCode?: number } = {}) {
    super(message);
    this.name = 'BoardCommandError';
    this.code = options.code;
    this.statusCode = options.statusCode ?? 400;
  }
}
