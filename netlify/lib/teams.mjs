import { newTid, randomCode } from './util.mjs';

// Recomputes teams from participants while preserving internal metadata and room assignments.
export async function rebuildTeams(db) {
  const groups = await db.collection('participants').aggregate([
    { $sort: { role: 1 } }, // 'leader' sorts before 'member'
    { $group: { _id: '$tkey', name: { $first: '$teamName' }, size: { $sum: 1 }, leaderPid: { $first: '$pid' }, leaderRole: { $first: '$role' }, college: { $first: '$college' } } },
  ]).toArray();
  const now = new Date();
  if (groups.length) {
    await db.collection('teams').bulkWrite(groups.map((g) => ({
      updateOne: {
        filter: { tkey: g._id },
        update: {
          $set: { name: g.name, size: g.size, leaderPid: g.leaderPid, college: g.college, updatedAt: now },
          $setOnInsert: { tid: newTid(), inviteCode: randomCode(8), rid: null, createdAt: now },
        },
        upsert: true,
      },
    })), { ordered: false });
    const noLeader = groups.filter((g) => g.leaderRole !== 'leader').map((g) => g.leaderPid);
    if (noLeader.length) await db.collection('participants').updateMany({ pid: { $in: noLeader } }, { $set: { role: 'leader' } });
  }
  await db.collection('teams').deleteMany({ tkey: { $nin: groups.map((g) => g._id) } });
  return groups.length;
}
