/** Every expected failure in the app. REST turns it into a status code, MCP into an isError tool result. */
export class AppError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
  toJSON() {
    return { error: { code: this.code, message: this.message, ...this.details } };
  }
}
