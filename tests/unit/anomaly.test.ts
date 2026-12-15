import { describe, expect, it } from 'vitest';
import { budgetStatus, detectAnomalies, median, normalizePayee, type SpendTxn } from '../../src/shared/anomaly';

let id = 0;
const tx = (date: string, amount: number, description: string, category = 'Utilities'): SpendTxn => ({
  id: ++id, date, amountMinor: -amount, description, category,
});

describe('anomaly detection', () => {
  const history = [
    tx('2026-05-08', 12000, 'City Power & Light'),
    tx('2026-06-08', 13000, 'City Power & Light'),
    tx('2026-07-08', 12500, 'City Power & Light'),
    tx('2026-08-08', 11800, 'City Power & Light'),
    tx('2026-09-08', 12200, 'City Power & Light'),
  ];

  it('flags an amount far outside a payee history (modified z-score)', () => {
    const big = tx('2026-11-08', 48000, 'City Power & Light');
    const normal = tx('2026-10-08', 12900, 'City Power & Light');
    const out = detectAnomalies([...history, normal, big], '2026-10-01');
    expect(out.map((a) => [a.kind, a.txnId])).toEqual([['unusual_amount', big.id]]);
    expect(out[0].score).toBeCloseTo(80.49, 1);
  });

  it('needs at least four earlier charges before judging a payee', () => {
    const out = detectAnomalies([tx('2026-01-01', 100, 'Rare Shop', 'Shopping'), tx('2026-11-01', 90000, 'Rare Shop', 'Shopping')], '2026-10-01');
    expect(out).toHaveLength(0);
  });

  it('flags likely duplicate charges within two days', () => {
    const a = tx('2026-11-03', 4599, 'Corner Bistro #12', 'Dining');
    const b = tx('2026-11-04', 4599, 'CORNER BISTRO #13', 'Dining');
    const c = tx('2026-11-09', 4599, 'Corner Bistro', 'Dining');
    const out = detectAnomalies([a, b, c], '2026-11-01');
    expect(out.filter((x) => x.kind === 'possible_duplicate').map((x) => x.txnId)).toEqual([b.id]);
  });

  it('flags a large first charge from a new payee using the category distribution', () => {
    const cat = Array.from({ length: 12 }, (_, i) => tx(`2026-0${(i % 9) + 1}-15`, 2000 + i * 100, `Shop ${String.fromCharCode(65 + i)}`, 'Shopping'));
    const out = detectAnomalies([...cat, tx('2026-11-20', 25000, 'Brand New Store', 'Shopping')], '2026-11-01');
    expect(out.map((a) => a.kind)).toEqual(['new_payee_large']);
  });

  it('normalizes payee names and computes medians', () => {
    expect(normalizePayee('CORNER BISTRO #4411')).toBe('corner bistro');
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
});

describe('budget pace', () => {
  it('projects month-end spending on a straight line', () => {
    expect(budgetStatus(30000, 60000, 10, 30)).toEqual({ projectedMinor: 90000, state: 'at_risk', usedFraction: 0.5 });
    expect(budgetStatus(10000, 60000, 10, 30).state).toBe('ok');
    expect(budgetStatus(70000, 60000, 20, 30).state).toBe('over');
  });
});
