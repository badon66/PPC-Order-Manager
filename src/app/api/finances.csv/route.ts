import { requireRole } from '@/lib/auth';
import { loadFinances } from '@/lib/finance-load';
import { financeCsv, inYear, sortRows } from '@/lib/finance';

export const dynamic = 'force-dynamic';

/** The Finances list as a spreadsheet. Admin only (the proxy guards it; this checks again). */
export async function GET(req: Request) {
  await requireRole('staff');
  const year = new URL(req.url).searchParams.get('year') ?? 'all';
  const { rows } = await loadFinances();
  const safeYear = /^\d{4}$/.test(year) ? year : 'all';
  return new Response(financeCsv(sortRows(inYear(rows, safeYear), 'oldest')), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="powerplay-finances-${safeYear}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}
