import { repo } from '@/lib/data';
import { jobCardOf } from '@/lib/factory/board';
import { FEED_ACTIONS } from '@/lib/factory/changes';
import { FACTORY_ACTIONS, isFactoryJob } from '@/lib/factory/steps';
import { healLedger, rowOfLedger, rowOfOrder, type FinanceLedger, type FinanceRow } from '@/lib/finance';
import { oldKey, poolStateOf, type PoolState } from '@/lib/factory/pool';
import type { AppSettings } from '@/lib/types';

/**
 * Everything the Finances tab shows. SERVER ONLY, ADMIN PAGES ONLY — this
 * joins customer prices to factory costs. Nothing under src/app/factory,
 * /share or /roster may import it (tests/finance/finance.test.ts checks).
 *
 * Which orders: the same ones the factory has (`isFactoryJob` — sent to the
 * factory, in production, or anything after, completed included), plus the
 * old orders typed in by hand. Archived old orders are left out of the rows
 * and handed back separately.
 */
export async function loadFinances(): Promise<{ rows: FinanceRow[]; ledger: FinanceLedger; settings: AppSettings; pool: PoolState }> {
  const [all, settings, rawLedger] = await Promise.all([
    repo.listOrders({ status: 'all', includeCompleted: true }),
    repo.getSettings(),
    repo.getFinanceLedger(),
  ]);
  const orders = all.filter(isFactoryJob);
  const [rosters, history] = await Promise.all([
    repo.rostersForOrders(orders),
    repo.historyByActions(orders.map((o) => o.id), [...FACTORY_ACTIONS, ...FEED_ACTIONS]),
  ]);
  const ledger = healLedger(rawLedger);
  // Every payment to the factory is one pot, laid against all of these oldest first.
  const pool = poolStateOf(orders, history, rawLedger);
  const rows = [
    ...orders.map((o) => rowOfOrder(o, jobCardOf(o, rosters[o.id] ?? [], history, pool.shares.get(o.id) ?? 0).money, settings.usdToCad, settings.factoryRates, pool.marks.get(o.id) ?? null, settings.salePrices)),
    ...ledger.orders.filter((l) => !l.archivedAt).map((l) => rowOfLedger(l, settings.usdToCad, pool.shares.get(oldKey(l.id)) ?? 0, pool.marks.get(oldKey(l.id)) ?? null)),
  ];
  return { rows, ledger, settings, pool };
}
