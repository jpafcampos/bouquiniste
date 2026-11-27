// db.js — banco local (IndexedDB via Dexie) e operações da biblioteca
import { workKey, titleKey, authorKey } from './sources.js';

const Dexie = window.Dexie;
export const db = new Dexie('estante');

db.version(1).stores({
  works: '++id, &key, olWork, status, updatedAt',
  editions: '&isbn, workId, wanted',
  copies: '++id, isbn, workId',
  loans: '++id, workId, copyId, isbn',
});

// status de leitura da obra: '' | 'quero_ler' | 'lendo' | 'lido' | 'abandonado'
export const STATUS = {
  '': 'Sem status', quero_ler: 'Quero ler', lendo: 'Lendo', lido: 'Lido', abandonado: 'Abandonado',
};

const now = () => new Date().toISOString();

// Encontra (ou cria) a obra para um grupo/edição vinda das buscas
export async function ensureWork({ title, authors, olWork, cover }) {
  const author = (authors && authors[0]) || '';
  const key = workKey(title, author);
  let w = null;
  if (olWork) w = await db.works.where('olWork').equals(olWork).first();
  if (!w) w = await db.works.where('key').equals(key).first();
  if (w) {
    const patch = {};
    if (!w.olWork && olWork) patch.olWork = olWork;
    if (!w.cover && cover) patch.cover = cover;
    if (Object.keys(patch).length) { patch.updatedAt = now(); await db.works.update(w.id, patch); Object.assign(w, patch); }
    return w;
  }
  const rec = {
    key, title, authors: authors || [], olWork: olWork || null, cover: cover || null,
    status: '', startedAt: null, finishedAt: null, rating: 0, notes: '',
    wantOwn: false, createdAt: now(), updatedAt: now(),
  };
  rec.id = await db.works.add(rec);
  return rec;
}

export async function ensureEdition(ed, workId) {
  const ex = await db.editions.get(ed.isbn);
  if (ex) {
    const patch = {};
    for (const k of ['title', 'subtitle', 'publisher', 'year', 'pages', 'cover', 'translator']) {
      if ((ex[k] == null || ex[k] === '') && ed[k]) patch[k] = ed[k];
    }
    if (Object.keys(patch).length) await db.editions.update(ed.isbn, patch);
    return { ...ex, ...patch };
  }
  const rec = {
    isbn: ed.isbn, workId, title: ed.title || '', subtitle: ed.subtitle || '', authors: ed.authors || [],
    publisher: ed.publisher || '', year: ed.year || null, pages: ed.pages || null, cover: ed.cover || null,
    translator: ed.translator || '', source: ed.source || '', wanted: 0, createdAt: now(),
  };
  await db.editions.add(rec);
  return rec;
}

export async function touchWork(id) { await db.works.update(id, { updatedAt: now() }); }

export async function setStatus(workId, status) {
  const w = await db.works.get(workId);
  const patch = { status, updatedAt: now() };
  if (status === 'lendo' && !w.startedAt) patch.startedAt = now().slice(0, 10);
  if (status === 'lido' && !w.finishedAt) patch.finishedAt = now().slice(0, 10);
  await db.works.update(workId, patch);
}

export async function addCopy(isbn, workId) {
  await db.copies.add({ isbn, workId, location: '', notes: '', addedAt: now() });
  // se tinha "quero ter" nesta edição, já não precisa
  await db.editions.update(isbn, { wanted: 0 });
  await touchWork(workId);
}

export async function removeCopy(isbn) {
  const c = await db.copies.where('isbn').equals(isbn).last();
  if (!c) return;
  const active = await db.loans.where('copyId').equals(c.id).filter(l => !l.backAt).count();
  if (active) throw new Error('Este exemplar está emprestado. Marque a devolução antes.');
  await db.copies.delete(c.id);
  await touchWork(c.workId);
}

export async function setWanted(isbn, wanted) {
  await db.editions.update(isbn, { wanted: wanted ? 1 : 0 });
  const e = await db.editions.get(isbn);
  if (e) await touchWork(e.workId);
}

export async function lend({ workId, isbn, copyId, person, direction }) {
  await db.loans.add({ workId, isbn: isbn || null, copyId: copyId || null, person, direction, outAt: now().slice(0, 10), backAt: null });
  await touchWork(workId);
}

export async function returnLoan(id) {
  const l = await db.loans.get(id);
  await db.loans.update(id, { backAt: now().slice(0, 10) });
  if (l) await touchWork(l.workId);
}

export async function deleteWork(id) {
  await db.transaction('rw', db.works, db.editions, db.copies, db.loans, async () => {
    await db.copies.where('workId').equals(id).delete();
    await db.loans.where('workId').equals(id).delete();
    await db.editions.where('workId').equals(id).delete();
    await db.works.delete(id);
  });
}

// Carrega tudo em memória e calcula o estado de cada obra
export async function loadLibrary() {
  const [works, editions, copies, loans] = await Promise.all([
    db.works.toArray(), db.editions.toArray(), db.copies.toArray(), db.loans.toArray(),
  ]);
  const byWork = new Map(works.map(w => [w.id, { ...w, editions: [], copies: [], loans: [] }]));
  for (const e of editions) byWork.get(e.workId)?.editions.push(e);
  for (const c of copies) byWork.get(c.workId)?.copies.push(c);
  for (const l of loans) byWork.get(l.workId)?.loans.push(l);
  const list = [...byWork.values()].map(w => ({
    ...w,
    owned: w.copies.length > 0,
    wantOwnAny: w.wantOwn || w.editions.some(e => e.wanted),
    activeLoans: w.loans.filter(l => !l.backAt),
  }));
  const ownedIsbns = new Map();
  for (const c of copies) ownedIsbns.set(c.isbn, (ownedIsbns.get(c.isbn) || 0) + 1);
  const editionMap = new Map(editions.map(e => [e.isbn, e]));
  return { works: list, byId: new Map(list.map(w => [w.id, w])), ownedIsbns, editionMap };
}

// ---------- backup ----------

export async function exportAll() {
  const [works, editions, copies, loans] = await Promise.all([
    db.works.toArray(), db.editions.toArray(), db.copies.toArray(), db.loans.toArray(),
  ]);
  return { app: 'estante', version: 1, exportedAt: now(), works, editions, copies, loans };
}

export async function importAll(data) {
  if (!data || data.app !== 'estante') throw new Error('Arquivo não é um backup da Estante.');
  await db.transaction('rw', db.works, db.editions, db.copies, db.loans, async () => {
    await Promise.all([db.works.clear(), db.editions.clear(), db.copies.clear(), db.loans.clear()]);
    await db.works.bulkAdd(data.works || []);
    await db.editions.bulkAdd(data.editions || []);
    await db.copies.bulkAdd(data.copies || []);
    await db.loans.bulkAdd(data.loans || []);
  });
}

export function toCsv(lib) {
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const rows = [['titulo', 'autor', 'status', 'lido_em', 'nota', 'isbn', 'editora', 'ano', 'tradutor', 'exemplares', 'quero_ter', 'emprestado_para']];
  for (const w of lib.works) {
    const eds = w.editions.length ? w.editions : [{}];
    for (const e of eds) {
      const n = e.isbn ? (lib.ownedIsbns.get(e.isbn) || 0) : 0;
      const loan = w.activeLoans.find(l => !e.isbn || l.isbn === e.isbn);
      rows.push([w.title, (w.authors || []).join(' & '), STATUS[w.status || ''], w.finishedAt || '', w.rating || '',
        e.isbn || '', e.publisher || '', e.year || '', e.translator || '', n, e.wanted ? 'sim' : '',
        loan ? `${loan.direction === 'peguei' ? 'peguei de ' : ''}${loan.person}` : '']);
    }
  }
  return '﻿' + rows.map(r => r.map(esc).join(';')).join('\n');
}

export { titleKey, authorKey };
