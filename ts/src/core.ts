/** The error shape every appkit API answers with. Go: package apperr. */
export type ErrorBody = { error: { code: string; message: string; hint?: string; details?: Record<string, unknown> } };

/** A failure that is safe to show to the caller. */
export class AppError extends Error {
  readonly code: string;
  readonly status: number;
  readonly hint?: string;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, status: number, more: { hint?: string; details?: Record<string, unknown> } = {}) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    if (more.hint) this.hint = more.hint;
    if (more.details) this.details = more.details;
  }
}

/** The status and body to answer with. An error that is not an AppError says only "internal error"; log it yourself. */
export function errorResponse(error: unknown): { status: number; body: ErrorBody } {
  const e = error instanceof AppError ? error : new AppError("internal", "internal error", 500, { hint: "check server logs" });
  return { status: e.status, body: { error: { code: e.code, message: e.message, ...(e.hint && { hint: e.hint }), ...(e.details && { details: e.details }) } } };
}
