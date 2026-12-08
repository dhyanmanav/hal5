import { MongoClient } from 'mongodb';
import { HttpError } from './util.mjs';

let client = null;
let ready = null;

const DEFAULT_TYPES = [
  { key: 'entry', label: 'Entry check-in', requires: '', active: true, order: 1 },
  { key: 'dinner', label: 'Dinner', requires: 'entry', active: true, order: 2 },
  { key: 'snacks', label: 'Midnight snacks', requires: 'entry', active: true, order: 3 },
  { key: 'breakfast', label: 'Breakfast', requires: 'entry', active: true, order: 4 },
  { key: 'swag', label: 'Swag kit', requires: 'entry', active: true, order: 5 },
];
export const DEFAULT_SETTINGS = {
  _id: 'main', eventName: 'Hack a League 5.0', tagline: '24-hour hackathon', clubName: 'IT Virtuoso', department: 'Department of Computer Science and Engineering', venue: '', startsAt: '',
  contactPhone: '', whatsappLink: '', helpEmail: '', wifi: '', amenities: 'Water and restrooms: ground floor\nHelp desk: main entrance',
  schedule: '', ownCollege: '',
};

async function ensureIndexes(db) {
  const c = (n) => db.collection(n);
  await Promise.all([
    c('participants').createIndex({ pid: 1 }, { unique: true }),
    c('participants').createIndex({ email: 1 }, { unique: true }),
    c('participants').createIndex({ googleSub: 1 }, { unique: true, sparse: true }),
    c('participants').createIndex({ tkey: 1 }),
    c('teams').createIndex({ tkey: 1 }, { unique: true }),
    c('teams').createIndex({ tid: 1 }, { unique: true }),
    c('teams').createIndex({ inviteCode: 1 }, { unique: true }),
    c('rooms').createIndex({ rid: 1 }, { unique: true }),
    c('scans').createIndex({ pid: 1, type: 1 }, { unique: true }), // makes double-scans impossible
    c('scans').createIndex({ at: -1 }),
    c('scan_types').createIndex({ key: 1 }, { unique: true }),
    c('staff').createIndex({ email: 1 }, { unique: true }),
    c('otps').createIndex({ exp: 1 }, { expireAfterSeconds: 0 }),
    c('rate').createIndex({ exp: 1 }, { expireAfterSeconds: 0 }),
    c('mail_jobs').createIndex({ status: 1, createdAt: 1 }),
    c('mail_jobs').createIndex({ sentAt: 1 }),
    c('announcements').createIndex({ createdAt: -1 }),
    c('help_requests').createIndex({ createdAt: -1 }),
    c('audit').createIndex({ at: -1 }),
  ]);
  if ((await c('scan_types').estimatedDocumentCount()) === 0) {
    await c('scan_types').insertMany(DEFAULT_TYPES, { ordered: false }).catch(() => {});
  }
  const { _id: _ignored, ...settingsDefaults } = DEFAULT_SETTINGS;
  await c('settings').updateOne({ _id: 'main' }, { $setOnInsert: settingsDefaults }, { upsert: true });
}

async function init() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new HttpError(503, 'Database is not configured (MONGODB_URI missing).');
  client = new MongoClient(uri, {
    maxPoolSize: 3, minPoolSize: 0, maxIdleTimeMS: 60_000,
    serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000, socketTimeoutMS: 9000, retryWrites: true,
  });
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'hackpass');
  await ensureIndexes(db);
  return db;
}

// One cached connection per warm function container; retried automatically after a failure.
export function getDb() {
  if (!ready) ready = init().catch((e) => { ready = null; try { client?.close(); } catch {} client = null; throw e; });
  return ready;
}
export const col = async (name) => (await getDb()).collection(name);
