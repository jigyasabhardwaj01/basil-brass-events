/**
 * The only place in the codebase that knows a database exists.
 *
 * `engine.ts` is pure and must stay that way, so nothing here is imported
 * from it and nothing there is imported from here. The API routes are the
 * seam: they read state through this file, hand plain values to the engine,
 * and write the engine's decisions back.
 */
import { neon } from '@neondatabase/serverless';

export type Row = Record<string, unknown>;

let cached: ReturnType<typeof neon> | null = null;

/**
 * Lazily resolved so that importing this module never throws. A missing
 * DATABASE_URL should surface as a clear API error, not as a build failure.
 */
export function sql() {
  if (!cached) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set');
    cached = neon(url);
  }
  return cached;
}

/** True when the app has somewhere to persist to. */
export function hasDatabase(): boolean {
  return Boolean(process.env.DATABASE_URL);
}
