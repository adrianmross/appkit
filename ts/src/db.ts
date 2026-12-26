/** The part of Cloudflare's D1Database this package uses, so an app's own binding fits without a dependency on its types. */
export interface Statement {
  bind(...values: unknown[]): Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}
export interface Database {
  prepare(sql: string): Statement;
  /** Runs every statement in one transaction, or none of them. */
  batch(statements: Statement[]): Promise<unknown>;
}
