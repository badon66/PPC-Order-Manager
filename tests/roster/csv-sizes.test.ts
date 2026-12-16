import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JERSEY_SIZES, PANT_SHELL_SIZES, SOCK_SIZES, sizeLabel, storedSize } from '@/lib/constants';
import { csvToRoster, rosterToCsv } from '@/lib/csv';
import { blankRosterEntry } from '@/lib/order-utils';

test('no size is ever shown with "Senior" — only youth says which', () => {
  for (const s of [...JERSEY_SIZES, ...SOCK_SIZES, ...PANT_SHELL_SIZES]) assert.equal(/senior/i.test(sizeLabel(s)), false, s);
  assert.deepEqual([sizeLabel('Senior Large'), sizeLabel('Youth S/M'), sizeLabel('Senior Goalie')], ['Large', 'Youth S/M', 'Goalie']);
  // The old age-group sock size has nothing after the word: it reads Adult.
  assert.deepEqual([sizeLabel('Senior'), sizeLabel(' senior '), sizeLabel('Youth')], ['Adult', 'Adult', 'Youth']);
});

test('what is read or typed goes back to the stored size', () => {
  assert.equal(storedSize('Large', JERSEY_SIZES), 'Senior Large');
  assert.equal(storedSize('xl', JERSEY_SIZES), 'Senior XL');
  assert.equal(storedSize('Senior Large', JERSEY_SIZES), 'Senior Large');
  assert.equal(storedSize('Youth S/M', JERSEY_SIZES), 'Youth S/M');
  assert.equal(storedSize('Goalie', PANT_SHELL_SIZES), 'Senior Goalie');
  assert.equal(storedSize('Large', SOCK_SIZES), 'Large');
  // Not one of ours: left exactly as typed, never guessed.
  assert.equal(storedSize('Huge', JERSEY_SIZES), 'Huge');
  assert.equal(storedSize('', JERSEY_SIZES), '');
});

test('the roster CSV says "Large", and importing it back stores "Senior Large"', () => {
  const a = Object.assign(blankRosterEntry('o1', 0), { playerNameAsPrinted: 'SMITH', number: '9', jerseySize: 'Senior Large', sockSize: 'Large', pantShellSize: 'Senior XL' });
  const b = Object.assign(blankRosterEntry('o1', 1), { playerNameAsPrinted: 'KIDD', number: '4', jerseySize: 'Youth L/XL' });
  const csv = rosterToCsv([a, b]);
  assert.equal(/senior/i.test(csv), false);
  assert.match(csv, /SMITH,9,No,,Large,Large,XL/);
  const back = csvToRoster(csv, 'o1').entries;
  assert.deepEqual(back.map((e) => [e.jerseySize, e.sockSize, e.pantShellSize]), [['Senior Large', 'Large', 'Senior XL'], ['Youth L/XL', '', '']]);
});
