// Room allocation. Pure function: no DB, easy to test.
function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const shuffle = (arr, rnd) => { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };

// teams: [{tid,name,college,size,rid}] rooms: [{rid,name,capacity,teamSize:'any'|3|4}]
// opts: {seed, reassign, ownCollege, mode:'mix'|'together'}
export function allocate(teams, rooms, opts = {}) {
  const rnd = mulberry32(Number.isFinite(opts.seed) ? opts.seed : Date.now() % 100000);
  const own = String(opts.ownCollege || '').trim().toLowerCase();
  const isOwn = (t) => !!own && String(t.college || '').toLowerCase().includes(own);
  const pool = teams.filter((t) => opts.reassign || !t.rid);
  const poolIds = new Set(pool.map((t) => t.tid));
  const used = new Map(rooms.map((r) => [r.rid, 0]));
  for (const t of teams) if (t.rid && !poolIds.has(t.tid) && used.has(t.rid)) used.set(t.rid, used.get(t.rid) + t.size);

  shuffle(pool, rnd);
  if (opts.mode === 'together') pool.sort((a, b) => Number(isOwn(b)) - Number(isOwn(a)));
  pool.sort((a, b) => b.size - a.size); // pack big teams first (stable sort keeps the shuffle inside each size)
  if (opts.mode === 'together') pool.sort((a, b) => b.size - a.size || Number(isOwn(b)) - Number(isOwn(a)));

  const fits = (r, t) => (r.teamSize === 'any' || Number(r.teamSize) === t.size) && r.capacity - used.get(r.rid) >= t.size;
  const assignments = [];
  const unassigned = [];
  for (const t of pool) {
    const cands = rooms.filter((r) => fits(r, t));
    if (!cands.length) {
      const anyRule = rooms.some((r) => r.teamSize === 'any' || Number(r.teamSize) === t.size);
      unassigned.push({ tid: t.tid, name: t.name, size: t.size, reason: anyRule ? 'rooms for this team size are full' : `no room accepts teams of ${t.size}` });
      continue;
    }
    let pick;
    if (opts.mode === 'together') pick = cands[0];
    else { // mix: least-filled room first, random tie-break
      const ratio = (r) => used.get(r.rid) / r.capacity + rnd() * 0.001;
      pick = cands.reduce((a, b) => (ratio(b) < ratio(a) ? b : a));
    }
    used.set(pick.rid, used.get(pick.rid) + t.size);
    assignments.push({ tid: t.tid, rid: pick.rid });
  }
  const summary = rooms.map((r) => ({ rid: r.rid, name: r.name, capacity: r.capacity, used: used.get(r.rid) }));
  return { assignments, unassigned, summary };
}
