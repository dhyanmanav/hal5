// Turns an Unstop-style spreadsheet (array of row objects) into participant records.
// Pure functions: used in the admin page (preview) and the server (re-validation).
export const FIELDS = ['name', 'email', 'phone', 'college', 'team', 'role'];

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const SYN = {
  name: ['name', 'fullname', 'candidatename', 'participantname', 'studentname', 'membername', 'candidatefullname'],
  email: ['email', 'emailid', 'emailaddress', 'mail', 'candidateemail', 'participantemail'],
  phone: ['phone', 'mobile', 'mobilenumber', 'phonenumber', 'contact', 'contactnumber', 'whatsapp', 'mobileno'],
  college: ['college', 'collegename', 'institute', 'institution', 'organisation', 'organization', 'university', 'organisationname', 'instituteorganisation'],
  team: ['teamname', 'team', 'team name', 'teamid'],
  role: ['role', 'teamrole', 'designation', 'position', 'teamleader', 'isleader', 'leader', 'type'],
};

export function guessMapping(headers) {
  const map = {};
  const normed = headers.map((h) => [h, norm(h)]);
  for (const f of FIELDS) {
    const syns = SYN[f].map(norm);
    // exact match first, then "contains" match
    let hit = normed.find(([, n]) => syns.includes(n)) || normed.find(([, n]) => syns.some((s) => s.length > 3 && n.includes(s)));
    map[f] = hit ? hit[0] : '';
  }
  return map;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const clean = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
export const normEmail = (v) => clean(v, 200).toLowerCase();
export const teamKey = (name) => norm(name);

function isLeaderValue(v) {
  const s = String(v ?? '').toLowerCase();
  return /lead|captain|owner|^yes$|^true$|^1$/.test(s.trim()) && !/member/.test(s);
}

// rows: [{header: value}], mapping: {name:'Header',...}. Returns {people, invalid}.
export function rowsToPeople(rows, mapping) {
  const people = [];
  const invalid = [];
  const seen = new Set();
  rows.forEach((row, i) => {
    const line = i + 2; // spreadsheet row number (header is row 1)
    const email = normEmail(row[mapping.email]);
    const name = clean(row[mapping.name], 120);
    if (!EMAIL_RE.test(email)) return invalid.push({ line, reason: 'missing or invalid email', name });
    if (!name) return invalid.push({ line, reason: 'missing name', email });
    if (seen.has(email)) return invalid.push({ line, reason: 'duplicate email in file', email });
    seen.add(email);
    const used = new Set(FIELDS.map((f) => mapping[f]).filter(Boolean));
    const extra = {};
    for (const [k, v] of Object.entries(row)) {
      if (used.has(k)) continue;
      const key = clean(k, 60).replace(/[.$]/g, '_');
      if (key && v !== '' && v != null) extra[key] = clean(v, 300);
    }
    const teamName = clean(row[mapping.team], 120) || name; // no team column => solo team
    people.push({
      name, email,
      phone: clean(row[mapping.phone], 40),
      college: clean(row[mapping.college], 160),
      teamName,
      roleRaw: mapping.role ? clean(row[mapping.role], 60) : '',
      leaderFlag: mapping.role ? isLeaderValue(row[mapping.role]) : false,
      extra,
    });
  });
  // exactly one leader per team: explicit flag wins, else first row of the team
  const byTeam = new Map();
  for (const p of people) {
    const k = teamKey(p.teamName);
    if (!byTeam.has(k)) byTeam.set(k, []);
    byTeam.get(k).push(p);
  }
  const warnings = [];
  for (const [k, members] of byTeam) {
    const leaders = members.filter((m) => m.leaderFlag);
    const leader = leaders[0] || members[0];
    if (leaders.length > 1) warnings.push(`Team "${members[0].teamName}" has ${leaders.length} leaders marked; kept ${leader.email}`);
    members.forEach((m) => { m.role = m === leader ? 'leader' : 'member'; m.tkey = k; });
  }
  return { people, invalid, warnings, teamCount: byTeam.size };
}
