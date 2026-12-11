import { repo } from '@/lib/data';
import { MONEY_ACTIONS } from './money';
import { poolStateOf, type PoolState } from './pool';
import { isFactoryJob } from './steps';

/** The pot as it stands, read from the store. SERVER ONLY. Three reads, whatever the number of jobs. */
export async function loadPool(): Promise<PoolState> {
  const [all, rawLedger] = await Promise.all([repo.listOrders({ status: 'all', includeCompleted: true }), repo.getFinanceLedger()]);
  const orders = all.filter(isFactoryJob);
  const history = orders.length ? await repo.historyByActions(orders.map((o) => o.id), MONEY_ACTIONS) : [];
  return poolStateOf(orders, history, rawLedger);
}
