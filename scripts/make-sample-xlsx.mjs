// Makes sample-unstop.xlsx with fake data (300 teams, mix of 3 and 4 members) to test the import and load.
// Run: npm run sample
import XLSX from 'xlsx';
const colleges = ['Global Academy of Technology', 'BMS College of Engineering', 'RV College of Engineering', 'PES University', 'Christ University', 'MS Ramaiah', 'Dayananda Sagar', 'Sir MVIT'];
const rows = [];
for (let t = 1; t <= 300; t++) {
  const size = t % 2 ? 3 : 4, college = colleges[t % colleges.length];
  for (let m = 0; m < size; m++) rows.push({
    'Candidate Name': `Student ${t}-${m + 1}`, 'Email ID': `student${t}_${m + 1}@example.com`, 'Mobile Number': `98${String(10000000 + t * 10 + m).slice(-8)}`,
    'College Name': college, 'Team Name': `Team ${t}`, 'Team Role': m === 0 ? 'Leader' : 'Member', 'Year of Study': 1 + (t % 4), 'Registered On': '2026-11-20',
  });
}
const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Registrations');
XLSX.writeFile(wb, 'sample-unstop.xlsx');
console.log(`Wrote sample-unstop.xlsx: ${rows.length} participants in 300 teams. Use it for a dry run only.`);
