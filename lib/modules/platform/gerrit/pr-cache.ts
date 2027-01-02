import { logger } from '../../../logger/index.ts';
import type { Pr } from '../types.ts';
import { PlatformPrCache } from '../utils/pr-cache.ts';
import { client } from './client.ts';
import type { GerritChange } from './schema.ts';
import type { GerritPrCacheData } from './types.ts';
import {
  REQUEST_DETAILS_FOR_PRS,
  convertGerritDateToISO,
  mapGerritChangeToPr,
} from './utils.ts';

/**
 * Page size for initial cache population (when cache is empty).
 */
const INITIAL_SYNC_PAGE_SIZE = 100;

/**
 * Page size for incremental cache updates (when cache exists).
 */
const INCREMENTAL_PAGE_SIZE = 20;

/**
 * Smart cache for Gerrit pull requests (changes).
 * Uses the Gerrit API's sorting by update time to efficiently sync changes.
 * Only fetches changes until we encounter ones that match our cache.
 */
export class GerritPrCache extends PlatformPrCache<Pr, GerritPrCacheData> {
  private readonly repository: string;

  private constructor(repository: string) {
    super({ platform: 'gerrit', createCache: () => ({ items: {} }) });
    this.repository = repository;
  }

  private static async init(repository: string): Promise<GerritPrCache> {
    const res = new GerritPrCache(repository);
    await res.ensureSynced();
    return res;
  }

  static async getPrs(repository: string): Promise<Pr[]> {
    const prCache: GerritPrCache = await GerritPrCache.init(repository);
    return prCache.getPrs();
  }

  static async setPr(repository: string, item: Pr): Promise<void> {
    const prCache: GerritPrCache = await GerritPrCache.init(repository);
    prCache.setPr(item);
  }

  /**
   * Reconciles a page of changes with the cache.
   *
   * Gerrit API returns changes sorted by last update time (most recent first).
   * When we encounter a change whose "updated" timestamp matches our cached
   * Pr's updatedAt, we finish reconciling the rest of this page and skip
   * further pages.
   *
   * @param changes Page of changes from Gerrit API
   * @returns true if more pages can be fetched, false if not needed
   */
  private reconcile(changes: GerritChange[]): boolean {
    const { items } = this.cache;
    let changeCount = 0;
    let needNextPage = true;

    for (const change of changes) {
      const cachedPr = items[change._number];
      const changeUpdatedAt = convertGerritDateToISO(change.updated);

      // If this change exists in cache and has the same updated timestamp, it
      // hasn't been modified. Since changes are sorted by update time, further
      // changes hasn't been modified either, but we still process the current
      // page as it's already fetched anyway.
      if (cachedPr?.updatedAt === changeUpdatedAt) {
        needNextPage = false;
        continue;
      }

      const pr = mapGerritChangeToPr(change);
      if (!pr) {
        continue;
      }

      items[change._number] = pr;
      changeCount++;
    }

    if (!needNextPage) {
      logger.debug(
        `Reconciled ${changeCount} changes on page; skipping further pages as the rest is already cached`,
      );
    }

    return needNextPage;
  }

  protected override async sync(): Promise<void> {
    logger.debug('Syncing Gerrit PR cache');

    // Determine page size based on whether cache exists
    const pageLimit = this.items.length
      ? INCREMENTAL_PAGE_SIZE
      : INITIAL_SYNC_PAGE_SIZE;

    // Use client.findChanges with pagination and early termination via reconcile.
    // Gerrit API returns changes sorted by update time (newest first),
    // so we can stop fetching once we hit the cached timestamp.
    await client.findChanges(this.repository, {
      branchName: '',
      state: 'all',
      pageLimit,
      requestDetails: REQUEST_DETAILS_FOR_PRS,
      shouldFetchNextPage: (changes: GerritChange[]) => {
        // reconcile returns true if we need the next page
        return this.reconcile(changes);
      },
    });

    this.updateItems();

    logger.debug(`Synced ${this.items.length} changes to cache`);
  }

  /**
   * Converts the cache items map to an array and sorts by updatedAt (most recent first).
   */
  protected override updateItems(): void {
    this.items = Object.values(this.cache.items).sort((a, b) => {
      // Sort by updatedAt descending (most recent first)
      if (!a.updatedAt || !b.updatedAt) {
        return 0;
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }
}
