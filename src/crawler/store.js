/** Persistence for crawl results, on top of the existing `pages` table / PageService (app/crawler/store.py). */

import { connect, getPool, runQuery } from '../db/pool.js';
import { ConflictError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { urlKey } from '../utils/urls.js';
import { PageService } from '../db/queries/pages.js';

/**
 * Store interface used by the crawler (the in-memory fake in tests implements the same methods):
 *   existingUrls(siteId) -> Map(urlKey -> stored url)
 *   upsertPage(siteId, page) -> id
 *   updateStatus(siteId, url, { httpStatus, redirectUrl }) -> boolean
 *   rollback()
 *   siteLock(siteId, fn) -> result of fn (throws ConflictError CRAWL_IN_PROGRESS if held)
 */
export class PgCrawlStore {
  constructor(pool = getPool()) {
    this.pool = pool;
    this.pages = new PageService(pool);
  }

  async existingUrls(siteId) {
    const { rows } = await runQuery(this.pool, 'SELECT url FROM pages WHERE site_id = $1', [siteId]);
    return new Map(rows.map((r) => [urlKey(r.url), r.url]));
  }

  async upsertPage(siteId, page) {
    const [id] = await this.pages.upsertPages(siteId, [page]);
    return id;
  }

  /** Update only status/redirect of an existing page (keeps its content). True if found. */
  async updateStatus(siteId, url, { httpStatus, redirectUrl }) {
    const result = await runQuery(
      this.pool,
      `UPDATE pages SET http_status = $1, redirect_url = $2, updated_at = now()
        WHERE site_id = $3 AND url = $4`,
      [httpStatus, redirectUrl, siteId, url],
    );
    return result.rowCount > 0;
  }

  async rollback() {
    // Every statement autocommits on the pool; nothing to roll back.
  }

  /**
   * Session-level PostgreSQL advisory lock on a dedicated connection. Prevents two crawls of the
   * same site running concurrently (a pooled connection could be reused by other queries).
   * If the lock or unlock statement fails, the session may still hold the lock, so the connection
   * is destroyed instead of going back to the pool (closing it makes PostgreSQL drop the lock).
   */
  async siteLock(siteId, fn) {
    const client = await connect(this.pool);
    const key = `crawl:${siteId}`;
    let brokenConnection;
    try {
      let rows;
      try {
        ({ rows } = await runQuery(client, 'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired', [key]));
      } catch (err) {
        brokenConnection = err;
        throw err;
      }
      if (!rows[0].acquired) {
        throw new ConflictError('A crawl for this site is already running', { code: 'CRAWL_IN_PROGRESS' });
      }
      try {
        return await fn();
      } finally {
        try {
          await runQuery(client, 'SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key]);
        } catch (err) {
          // Don't hide fn's result/error; dropping the connection below releases the lock.
          brokenConnection = err;
          logger.warn(`Advisory unlock failed for ${key}; closing the connection to release it (${err.message})`);
        }
      }
    } finally {
      client.release(brokenConnection);
    }
  }
}
