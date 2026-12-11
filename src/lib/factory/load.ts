import { repo } from '@/lib/data';
import { factoryViewOf } from '@/lib/data/logic';
import { noteForSheet, pageNotesOf, NOTE_ACTIONS } from '@/lib/page-notes';
import { today } from '@/lib/dates';
import { jobCardOf, sortCards, type FactoryJobCard } from './board';
import { FEED_ACTIONS } from './changes';
import { FACTORY_ACTIONS, isFactoryJob } from './steps';
import { livePayments, poolStateOf, type PoolPayment } from './pool';
import { loadPool } from './pool-load';
import { finalPhotosOf, photoProgressOf, shipBlockedReason } from '@/lib/final-photos';

/**
 * What the factory's pages read. SERVER ONLY.
 *
 * Two rules, both enforced here so no page can forget them:
 *   - only orders that pass `isFactoryJob` are ever loaded for the factory;
 *   - what leaves is a `FactoryJobCard` or a `FactoryOrderView` — both built
 *     field by field, neither carrying a price.
 */

// FACTORY_ACTIONS carries the money and finished-photo actions too.
const BOARD_ACTIONS = [...FACTORY_ACTIONS, ...FEED_ACTIONS] as const;

export async function loadFactoryBoard(): Promise<{ cards: FactoryJobCard[]; today: string; potLeft: number; payments: PoolPayment[] }> {
  const now = today();
  const orders = (await repo.listOrders({ status: 'all', includeCompleted: true })).filter(isFactoryJob);
  const [rosters, history, rawLedger] = await Promise.all([
    repo.rostersForOrders(orders),
    repo.historyByActions(orders.map((o) => o.id), BOARD_ACTIONS),
    // For the pot of payments only: pool.ts reads the payments and each old order's date and cost — nothing else.
    repo.getFinanceLedger(),
  ]);
  const pool = poolStateOf(orders, history, rawLedger);
  const cards = orders.map((o) => jobCardOf(o, rosters[o.id] ?? [], history, pool.shares.get(o.id) ?? 0));
  return { cards: sortCards(cards, now), today: now, potLeft: pool.left, payments: livePayments(pool.payments) };
}

export async function loadFactoryJob(id: string) {
  const bundle = await repo.getOrder(id);
  // Not a job the factory may see (a draft, a design in progress, deleted,
  // or no such order): exactly the same answer for all of them.
  if (!bundle || !isFactoryJob(bundle.order)) return null;
  const [history, pool] = await Promise.all([repo.historyByActions([id], [...BOARD_ACTIONS, ...NOTE_ACTIONS]), loadPool()]);
  return {
    id,
    view: factoryViewOf(bundle.order, bundle.roster, bundle.assets),
    card: jobCardOf(bundle.order, bundle.roster, history, pool.shares.get(id) ?? 0),
    notes: pageNotesOf(history).filter((n) => n.from === 'factory').map(noteForSheet),
    photos: (() => {
      const state = finalPhotosOf(history);
      return { state, progress: photoProgressOf(bundle.order, bundle.assets, state), shipBlocked: shipBlockedReason(state) };
    })(),
    today: today(),
  };
}
