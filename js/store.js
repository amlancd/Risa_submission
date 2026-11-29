// Workspace persistence. Everything lives in the visitor's browser (IndexedDB): the original
// dataset is loaded from data/seed.json on first visit and every later change is saved locally.
import { seedToDb, DEFAULT_SETTINGS, SOURCE_TABLES } from './engine.js';

const DB_NAME = 'campusfest-growth-center';
const STORE = 'kv';
const KEYS = [...SOURCE_TABLES, 'tasks', 'settings', 'chat', 'meta'];
let idb = null;
export let storageAvailable = true;

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function tx(mode, fn) {
  return new Promise((resolve, reject) => {
    const t = idb.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(out?.result);
    t.onerror = () => reject(t.error);
  });
}
const get = (key) => tx('readonly', (s) => s.get(key));
const put = (key, value) => tx('readwrite', (s) => s.put(value, key));

// Simulated starter tasks so the board is not empty on first visit. Labelled "sample" in the UI.
function sampleTasks() {
  return [
    { task_id: 'TASK-0001', title: 'Audit why 60 confirmed ambassador registrants were denied or left pending at the gate', description: 'Check-ins show 30 denied and 30 pending people, all sourced from Campus Ambassadors, with no verified admission.', campaign_id: 'C01', owner_id: 'T03', due_date: '2025-04-25', status: 'todo', priority: 'high', source: 'sample', created_at: '2025-04-20T10:00:00' },
    { task_id: 'TASK-0002', title: 'Write the post-registration reminder ladder (T-7, T-3, T-1, event morning)', description: 'No reminder to registered people appears in the 2025 interaction log.', campaign_id: null, owner_id: 'T06', due_date: '2025-05-02', status: 'todo', priority: 'high', source: 'sample', created_at: '2025-04-20T10:00:00' },
    { task_id: 'TASK-0003', title: 'Renegotiate creator deals to pay per verified registration', description: '', campaign_id: 'C03', owner_id: 'T05', due_date: '2025-05-09', status: 'doing', priority: 'medium', source: 'sample', created_at: '2025-04-20T10:00:00' },
    { task_id: 'TASK-0004', title: 'Build a group-organiser registration flow for college clubs', description: 'College Partnerships has the lowest landing-session to form-start rate.', campaign_id: 'C04', owner_id: 'T03', due_date: '2025-05-16', status: 'todo', priority: 'medium', source: 'sample', created_at: '2025-04-20T10:00:00' },
  ];
}

async function seed() {
  const res = await fetch('data/seed.json');
  if (!res.ok) throw new Error(`Could not load data/seed.json (${res.status})`);
  const db = seedToDb(await res.json());
  db.campaigns.forEach((c) => { c.status = 'active'; c.budget_inr = null; });
  db.tasks = sampleTasks();
  return db;
}

export async function loadWorkspace() {
  try { idb = await open(); } catch (e) { storageAvailable = false; }
  let meta = storageAvailable ? await get('meta') : null;
  if (!meta) {
    const db = await seed();
    const ws = { db, settings: structuredClone(DEFAULT_SETTINGS), chat: null, meta: { dataset: 'Original CampusFest 2025 dataset', loaded_at: new Date().toISOString(), modified: false } };
    await saveAll(ws);
    return ws;
  }
  const db = {};
  for (const k of [...SOURCE_TABLES, 'tasks']) db[k] = await get(k);
  const settings = { ...structuredClone(DEFAULT_SETTINGS), ...(await get('settings')) };
  settings.rules = { ...DEFAULT_SETTINGS.rules, ...settings.rules };
  return { db, settings, chat: await get('chat'), meta };
}

export async function saveAll(ws) {
  if (!storageAvailable) return;
  for (const k of [...SOURCE_TABLES, 'tasks']) await put(k, ws.db[k]);
  await put('settings', ws.settings);
  await put('chat', ws.chat ?? null);
  await put('meta', ws.meta);
}
export async function saveTables(ws, names) {
  if (!storageAvailable) return;
  ws.meta.modified = true;
  for (const k of names) await put(k, ws.db[k]);
  await put('meta', ws.meta);
}
export async function saveSettings(ws) { if (storageAvailable) await put('settings', ws.settings); }
export async function saveChat(ws) { if (storageAvailable) await put('chat', ws.chat ?? null); }

export async function resetWorkspace() {
  if (storageAvailable) await tx('readwrite', (s) => s.clear());
  return loadWorkspace();
}

export function exportWorkspace(ws) {
  return JSON.stringify({ format: 'campusfest-growth-center/1', exported_at: new Date().toISOString(), meta: ws.meta, settings: ws.settings, db: ws.db });
}
export async function importWorkspace(ws, text) {
  const data = JSON.parse(text);
  if (data.format !== 'campusfest-growth-center/1' || !data.db) throw new Error('This file is not a Growth Center workspace export.');
  for (const k of SOURCE_TABLES) if (data.db[k] == null) throw new Error(`Workspace file is missing the "${k}" table.`);
  ws.db = data.db; ws.db.tasks = data.db.tasks || [];
  ws.settings = { ...structuredClone(DEFAULT_SETTINGS), ...data.settings };
  ws.meta = { ...data.meta, loaded_at: new Date().toISOString() };
  await saveAll(ws);
}
// Replace the source tables with a freshly parsed dataset; tasks and settings are kept.
export async function replaceDataset(ws, tables, label) {
  const keepCampaignFields = new Map(ws.db.campaigns.map((c) => [c.campaign_id, { status: c.status, budget_inr: c.budget_inr }]));
  for (const k of SOURCE_TABLES) ws.db[k] = tables[k];
  ws.db.campaigns.forEach((c) => Object.assign(c, { status: 'active', budget_inr: null }, keepCampaignFields.get(c.campaign_id)));
  ws.meta = { dataset: label, loaded_at: new Date().toISOString(), modified: true };
  await saveAll(ws);
}
