import test from 'node:test';
import assert from 'node:assert/strict';
import { pesoWords, numberWords, statementModel, stageRemaining } from '../js/payments-calc.js';

test('amount in words', () => {
  assert.equal(pesoWords(5750050), 'Fifty-seven thousand five hundred pesos and 50/100 only');
  assert.equal(pesoWords(100), 'One peso and 00/100 only');
  assert.equal(pesoWords(5), 'Zero pesos and 05/100 only');
  assert.equal(pesoWords(0), 'Zero pesos and 00/100 only');
  assert.equal(pesoWords(1000000 * 100), 'One million pesos and 00/100 only');
  assert.equal(pesoWords(123456789 * 100 + 99), 'One hundred twenty-three million four hundred fifty-six thousand seven hundred eighty-nine pesos and 99/100 only');
  assert.equal(pesoWords(1100000), 'Eleven thousand pesos and 00/100 only');
  assert.equal(pesoWords(200000 * 100), 'Two hundred thousand pesos and 00/100 only');
  assert.equal(numberWords(1000), 'one thousand');
});

const stages = [{ id: 'a', name: 'Down payment', amount: 5000000, pct: 50 }, { id: 'b', name: 'Delivery', amount: 2500000, pct: 25 }, { id: 'c', name: 'Turnover', amount: 2500000, pct: 25 }];
const rc = (n, date, amt, extra = {}) => ({ number: n, date, amountCents: amt, status: 'active', ...extra });

test('statement: ledger, running balance, schedule status', () => {
  const m = statementModel({ contract: 10000000, stages, receipts: [rc('AR-2', '2026-02-01', 1000000), rc('AR-1', '2026-01-01', 5000000)] });
  assert.equal(m.paidTotal, 6000000); assert.equal(m.balance, 4000000);
  assert.deepEqual(m.entries.map((e) => e.balance), [10000000, 5000000, 4000000]);
  assert.deepEqual(m.schedule.map((s) => s.status), ['Paid', 'Partial', 'Unpaid']);
  assert.equal(m.schedule[1].remaining, 1500000);
  assert.equal(m.dueNow, 4000000);
});

test('statement: void receipts are ignored; extras and credits count', () => {
  const m = statementModel({ contract: 10000000, stages, receipts: [rc('AR-1', '2026-01-01', 5000000), rc('AR-2', '2026-01-02', 9999999, { status: 'void' })],
    statement: { extras: [{ date: '2026-01-05', description: 'Extra camera', amount: 300000 }, { date: '2026-01-06', description: 'Goodwill', amount: -100000 }, { amount: 0 }] } });
  assert.equal(m.paidTotal, 5000000); assert.equal(m.extrasTotal, 200000); assert.equal(m.balance, 5200000);
  assert.equal(m.entries.length, 4);
});

test('statement: billing a stage asks only for what is due up to it', () => {
  const r = [rc('AR-1', '2026-01-01', 5000000)];
  assert.equal(statementModel({ contract: 10000000, stages, receipts: r, billingStageId: 'b' }).dueNow, 2500000);
  assert.equal(statementModel({ contract: 10000000, stages, receipts: r, billingStageId: 'a' }).dueNow, 0);
  assert.equal(statementModel({ contract: 10000000, stages, receipts: r, billingStageId: 'c' }).dueNow, 5000000);
  assert.equal(statementModel({ contract: 10000000, stages, receipts: r, billingStageId: 'b', statement: { extras: [{ amount: 100000 }] } }).dueNow, 2600000);
});

test('statement: overpayment is shown, not hidden', () => {
  const m = statementModel({ contract: 1000, stages: [], receipts: [rc('AR-1', '2026-01-01', 1500)] });
  assert.equal(m.balance, -500); assert.equal(m.overpaid, 500); assert.equal(m.dueNow, 0);
});

test('stageRemaining pre-fills the unpaid part of a stage', () => {
  assert.equal(stageRemaining({ stages, receipts: [rc('AR-1', '2026-01-01', 6000000)] }, 'b'), 1500000);
  assert.equal(stageRemaining({ stages, receipts: [] }, 'a'), 5000000);
});
