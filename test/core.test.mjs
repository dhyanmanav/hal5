import test from 'node:test';
import assert from 'node:assert/strict';
import { codeAt, verifyCode, makePayload, parsePayload, STEP_SECONDS } from '../public/js/totp.js';
import { guessMapping, rowsToPeople } from '../public/js/mapper.js';
import { allocate } from '../netlify/lib/alloc.mjs';
import { hashPassword, verifyPassword } from '../netlify/lib/password.mjs';

const SECRET = 'a1'.repeat(20);

test('passwords: salted hashes verify only the original password and reject malformed hashes', async () => {
  const hash = await hashPassword('a long test password');
  assert.match(hash, /^scrypt\$/);
  assert.ok(await verifyPassword('a long test password', hash));
  assert.ok(!(await verifyPassword('a different password', hash)));
  assert.ok(!(await verifyPassword('a long test password', 'broken')));
  assert.notEqual(await hashPassword('a long test password'), hash);
});

test('totp: code is stable inside a window and changes in the next', async () => {
  const t = 1_800_000_000_000 - (1_800_000_000_000 % (STEP_SECONDS * 1000));
  const a = await codeAt(SECRET, t + 1000), b = await codeAt(SECRET, t + 29000), c = await codeAt(SECRET, t + 31000);
  assert.equal(a, b); assert.notEqual(a, c); assert.match(a, /^\d{8}$/);
});
test('totp: verify accepts +-1 window, rejects older and wrong secret', async () => {
  const now = 1_800_000_015_000;
  const prev = await codeAt(SECRET, now - 30_000), old = await codeAt(SECRET, now - 95_000);
  assert.ok(await verifyCode(SECRET, await codeAt(SECRET, now), now));
  assert.ok(await verifyCode(SECRET, prev, now));
  assert.ok(!(await verifyCode(SECRET, old, now)));
  assert.ok(!(await verifyCode('b2'.repeat(20), await codeAt(SECRET, now), now)));
  assert.ok(!(await verifyCode(SECRET, '123', now)));
});
test('payload round trip', () => {
  assert.deepEqual(parsePayload(makePayload('ABC123XY', '12345678')), { pid: 'ABC123XY', code: '12345678' });
  assert.equal(parsePayload('hello'), null);
  assert.equal(parsePayload('HK1.abc.1234'), null);
});

test('mapper: guesses Unstop-like headers and builds teams with one leader each', () => {
  const rows = [
    { 'Candidate Name': 'Asha', 'Email ID': 'ASHA@x.com', 'Mobile Number': '99999', 'College Name': 'GAT', 'Team Name': 'Alpha', 'Team Role': 'Leader', 'Year': '3' },
    { 'Candidate Name': 'Ravi', 'Email ID': 'ravi@x.com', 'Mobile Number': '98888', 'College Name': 'GAT', 'Team Name': 'Alpha', 'Team Role': 'Member', 'Year': '3' },
    { 'Candidate Name': 'Mei', 'Email ID': 'mei@y.com', 'Mobile Number': '97777', 'College Name': 'BMS', 'Team Name': 'Beta', 'Team Role': '', 'Year': '2' },
    { 'Candidate Name': 'Dup', 'Email ID': 'ravi@x.com', 'Team Name': 'Beta' },
    { 'Candidate Name': 'NoMail', 'Email ID': 'nope', 'Team Name': 'Beta' },
  ];
  const m = guessMapping(Object.keys(rows[0]));
  assert.equal(m.name, 'Candidate Name'); assert.equal(m.email, 'Email ID'); assert.equal(m.team, 'Team Name'); assert.equal(m.role, 'Team Role');
  const r = rowsToPeople(rows, m);
  assert.equal(r.people.length, 3); assert.equal(r.invalid.length, 2); assert.equal(r.teamCount, 2);
  assert.equal(r.people.find((p) => p.email === 'asha@x.com').role, 'leader');
  assert.equal(r.people.find((p) => p.email === 'ravi@x.com').role, 'member');
  assert.equal(r.people.find((p) => p.email === 'mei@y.com').role, 'leader'); // first row fallback
  assert.equal(r.people[0].extra.Year, '3');
});

function fakeTeams(n3, n4, ownEvery = 4) {
  const t = []; let i = 0;
  for (let k = 0; k < n3; k++, i++) t.push({ tid: 'T' + i, name: 'T' + i, size: 3, college: i % ownEvery === 0 ? 'Global Academy of Technology' : 'Other ' + i });
  for (let k = 0; k < n4; k++, i++) t.push({ tid: 'T' + i, name: 'T' + i, size: 4, college: i % ownEvery === 0 ? 'Global Academy of Technology' : 'Other ' + i });
  return t;
}
test('allocate: respects size rules and capacity, never splits a team', () => {
  const teams = fakeTeams(150, 150);
  const rooms = [];
  for (let i = 0; i < 6; i++) rooms.push({ rid: 'R3' + i, name: '3-' + i, capacity: 80, teamSize: 3 });
  for (let i = 0; i < 8; i++) rooms.push({ rid: 'R4' + i, name: '4-' + i, capacity: 80, teamSize: 4 });
  const res = allocate(teams, rooms, { seed: 7, mode: 'mix' });
  assert.equal(res.unassigned.length, 0); assert.equal(res.assignments.length, 300);
  const byRoom = new Map(rooms.map((r) => [r.rid, r]));
  const load = new Map();
  for (const a of res.assignments) {
    const t = teams.find((x) => x.tid === a.tid), r = byRoom.get(a.rid);
    assert.equal(Number(r.teamSize), t.size);
    load.set(a.rid, (load.get(a.rid) || 0) + t.size);
  }
  for (const [rid, n] of load) assert.ok(n <= byRoom.get(rid).capacity);
});
test('allocate: reports teams that cannot be placed and is repeatable with a seed', () => {
  const teams = fakeTeams(10, 10);
  const rooms = [{ rid: 'A', name: 'A', capacity: 30, teamSize: 3 }];
  const r1 = allocate(teams, rooms, { seed: 3 }), r2 = allocate(teams, rooms, { seed: 3 });
  assert.equal(r1.assignments.length, 10); assert.equal(r1.unassigned.length, 10);
  assert.match(r1.unassigned[0].reason, /no room accepts teams of 4/);
  assert.deepEqual(r1.assignments, r2.assignments);
});
test('allocate: "together" fills first rooms with own-college teams; keeps existing when not reassigning', () => {
  const teams = fakeTeams(12, 0, 3);
  const rooms = [{ rid: 'A', name: 'A', capacity: 12, teamSize: 'any' }, { rid: 'B', name: 'B', capacity: 24, teamSize: 'any' }];
  const res = allocate(teams, rooms, { seed: 1, mode: 'together', ownCollege: 'global academy' });
  const inA = res.assignments.filter((a) => a.rid === 'A').map((a) => teams.find((t) => t.tid === a.tid));
  assert.equal(inA.length, 4); assert.ok(inA.every((t) => /Global/.test(t.college)));
  const pre = teams.map((t, i) => (i === 0 ? { ...t, rid: 'B' } : t));
  const res2 = allocate(pre, rooms, { seed: 1 });
  assert.ok(!res2.assignments.find((a) => a.tid === 'T0'));
});
