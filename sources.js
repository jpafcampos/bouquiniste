// sources.js — busca e normalização de dados de livros (Google Books, Open Library, BrasilAPI)
// Funções puras no topo (testáveis), funções de rede embaixo.

// ---------- utilidades puras ----------

export function stripAccents(s) {
  return (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
}

export function normText(s) {
  return stripAccents(s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// Chave de título: tira subtítulo, artigos iniciais e pontuação
export function titleKey(title) {
  let t = (title || '').split(/\s[:\-–—]\s|:\s|\(|\[/)[0];
  t = normText(t);
  t = t.replace(/^(o|a|os|as|um|uma|the|el|la|le|les|der|die|das)\s+/, '');
  return t;
}

// Sobrenome normalizado do autor ("Fiódor Dostoiévski" -> "dostoievski")
export function authorKey(name) {
  const parts = normText(name).split(' ').filter(p => p && !['de', 'da', 'do', 'dos', 'das', 'e', 'jr', 'junior', 'filho', 'neto'].includes(p));
  return parts.length ? parts[parts.length - 1] : '';
}

export function workKey(title, author) {
  return titleKey(title) + '|' + authorKey(author);
}

export function cleanIsbn(s) {
  return (s || '').toString().toUpperCase().replace(/[^0-9X]/g, '');
}

export function isbn10to13(isbn10) {
  const core = '978' + isbn10.slice(0, 9);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += parseInt(core[i], 10) * (i % 2 ? 3 : 1);
  return core + ((10 - (sum % 10)) % 10);
}

export function validIsbn13(isbn) {
  if (!/^97[89]\d{10}$/.test(isbn)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += parseInt(isbn[i], 10) * (i % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === parseInt(isbn[12], 10);
}

export function toIsbn13(s) {
  const c = cleanIsbn(s);
  if (c.length === 13) return validIsbn13(c) ? c : null;
  if (c.length === 10) return isbn10to13(c);
  return null;
}

// Edição brasileira: grupo de registro 85 ou 65 (978-85-..., 978-65-...)
export function isBrazilianIsbn(isbn13) {
  return !!isbn13 && (isbn13.startsWith('97885') || isbn13.startsWith('97865'));
}

export function yearOf(s) {
  const m = (s || '').toString().match(/\b(1[5-9]\d\d|20\d\d)\b/);
  return m ? parseInt(m[1], 10) : null;
}

function httpsify(url) {
  return url ? url.replace(/^http:\/\//, 'https://') : null;
}

// O autor buscado aparece entre os autores do resultado?
export function authorMatches(query, authors) {
  const q = normText(query).split(' ').filter(p => p.length > 2);
  if (!q.length) return true;
  const last = q[q.length - 1];
  return (authors || []).some(a => normText(a).split(' ').includes(last));
}

// ---------- normalizadores ----------

export function fromGoogleVolume(item) {
  const v = item.volumeInfo || {};
  const ids = v.industryIdentifiers || [];
  const i13 = ids.find(x => x.type === 'ISBN_13');
  const i10 = ids.find(x => x.type === 'ISBN_10');
  const isbn = toIsbn13(i13 ? i13.identifier : i10 ? i10.identifier : '');
  if (!isbn) return null;
  return {
    isbn,
    title: v.title || '',
    subtitle: v.subtitle || '',
    authors: v.authors || [],
    publisher: v.publisher || '',
    year: yearOf(v.publishedDate),
    pages: v.pageCount || null,
    cover: httpsify(v.imageLinks && (v.imageLinks.thumbnail || v.imageLinks.smallThumbnail)),
    translator: '',
    lang: v.language || '',
    source: 'google',
  };
}

function translatorFrom(entry) {
  const pool = [].concat(entry.contributions || [], entry.contributors ? entry.contributors.map(c => `${c.name} (${c.role || ''})`) : []);
  for (const c of pool) {
    if (/tradu|transl|trad\./i.test(c)) return c.replace(/\s*\(.*?\)\s*/g, '').replace(/^(tradu[cç][aã]o( de)?|trad\.)\s*/i, '').trim();
  }
  const by = entry.by_statement || '';
  const m = by.match(/tradu[cç][aã]o(?: de)?\s+([^;.\]]+)/i);
  return m ? m[1].trim() : '';
}

export function fromOpenLibraryEdition(entry, workKeyOl, authorNames) {
  const raw = (entry.isbn_13 && entry.isbn_13[0]) || (entry.isbn_10 && entry.isbn_10[0]) || '';
  const isbn = toIsbn13(raw);
  if (!isbn) return null;
  const coverId = entry.covers && entry.covers.find(c => c > 0);
  return {
    isbn,
    title: entry.title || '',
    subtitle: entry.subtitle || '',
    authors: authorNames || [],
    publisher: (entry.publishers && entry.publishers[0]) || '',
    year: yearOf(entry.publish_date),
    pages: entry.number_of_pages || null,
    cover: coverId ? `https://covers.openlibrary.org/b/id/${coverId}-M.jpg` : null,
    translator: translatorFrom(entry),
    lang: (entry.languages || []).map(l => (l.key || '').split('/').pop()).join(','),
    olWork: workKeyOl || null,
    source: 'openlibrary',
  };
}

export function fromBrasilApi(b) {
  const isbn = toIsbn13(b.isbn);
  if (!isbn) return null;
  return {
    isbn,
    title: b.title || '',
    subtitle: b.subtitle || '',
    authors: b.authors || [],
    publisher: b.publisher || '',
    year: b.year || null,
    pages: b.page_count || null,
    cover: httpsify(b.cover_url),
    translator: '',
    lang: '',
    source: 'brasilapi:' + (b.provider || ''),
  };
}

// Junta duas versões da mesma edição, preenchendo campos vazios
export function mergeEdition(a, b) {
  const out = { ...a };
  for (const k of Object.keys(b)) {
    const empty = out[k] == null || out[k] === '' || (Array.isArray(out[k]) && !out[k].length);
    if (empty && b[k] != null && b[k] !== '') out[k] = b[k];
  }
  if (a.source !== b.source && !String(out.source).includes(b.source)) out.source = a.source + '+' + b.source;
  return out;
}

function mostCommon(arr) {
  const c = new Map();
  for (const x of arr) if (x) c.set(x, (c.get(x) || 0) + 1);
  let best = null, n = 0;
  for (const [k, v] of c) if (v > n) { best = k; n = v; }
  return best;
}

// Agrupa edições em obras. Edições da Open Library trazem olWork; as demais casam por título.
export function groupEditions(editions, authorName) {
  const byIsbn = new Map();
  for (const e of editions) {
    if (!e) continue;
    byIsbn.set(e.isbn, byIsbn.has(e.isbn) ? mergeEdition(byIsbn.get(e.isbn), e) : e);
  }
  const groups = new Map();      // id -> {olWork, editions[]}
  const byTitle = new Map();     // titleKey -> group id
  const all = [...byIsbn.values()];
  // primeiro as que têm obra OL (âncoras)
  all.sort((x, y) => (y.olWork ? 1 : 0) - (x.olWork ? 1 : 0));
  for (const e of all) {
    const tk = titleKey(e.title);
    let gid = null;
    if (e.olWork && groups.has('ol:' + e.olWork)) gid = 'ol:' + e.olWork;
    else if (byTitle.has(tk)) gid = byTitle.get(tk);
    else {
      gid = e.olWork ? 'ol:' + e.olWork : 't:' + tk;
      groups.set(gid, { id: gid, olWork: e.olWork || null, editions: [] });
    }
    groups.get(gid).editions.push(e);
    if (tk && !byTitle.has(tk)) byTitle.set(tk, gid);
  }
  const out = [];
  for (const g of groups.values()) {
    const title = mostCommon(g.editions.map(e => e.title)) || g.editions[0].title;
    const author = authorName || mostCommon(g.editions.flatMap(e => e.authors)) || '';
    g.editions.sort((a, b) => (b.year || 0) - (a.year || 0));
    out.push({
      ...g,
      title,
      authors: [author].filter(Boolean),
      key: workKey(title, author),
      cover: (g.editions.find(e => e.cover) || {}).cover || null,
    });
  }
  out.sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'));
  return out;
}

// ---------- rede ----------

async function getJson(url, { timeout = 12000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' } });
    if (!r.ok) { const err = new Error('HTTP ' + r.status); err.status = r.status; throw err; }
    return await r.json();
  } finally { clearTimeout(t); }
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  async function worker() {
    while (i < items.length) { const k = i++; try { out[k] = await fn(items[k], k); } catch (e) { out[k] = null; } }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

export async function googleByAuthor(author, { apiKey = '', maxPages = 5 } = {}) {
  const res = [];
  for (let p = 0; p < maxPages; p++) {
    const params = new URLSearchParams({
      q: `inauthor:"${author}"`, langRestrict: 'pt', printType: 'books', country: 'BR',
      maxResults: '40', startIndex: String(p * 40), orderBy: 'relevance',
    });
    if (apiKey) params.set('key', apiKey);
    const data = await getJson('https://www.googleapis.com/books/v1/volumes?' + params);
    const items = data.items || [];
    for (const it of items) {
      const e = fromGoogleVolume(it);
      if (e && authorMatches(author, e.authors)) res.push(e);
    }
    if (items.length < 40) break;
  }
  return res;
}

export async function openLibraryByAuthor(author, { maxWorks = 60, onProgress } = {}) {
  const fields = 'key,title,author_name,first_publish_year,edition_count';
  let data = await getJson(`https://openlibrary.org/search.json?q=${encodeURIComponent(`author:"${author}" language:por`)}&fields=${fields}&limit=${maxWorks}`);
  if (!data.docs || !data.docs.length) {
    data = await getJson(`https://openlibrary.org/search.json?author=${encodeURIComponent(author)}&fields=${fields}&limit=${maxWorks}&sort=editions`);
  }
  const works = (data.docs || []).filter(d => authorMatches(author, d.author_name));
  let done = 0;
  const lists = await pool(works, 6, async (w) => {
    const ed = await getJson(`https://openlibrary.org${w.key}/editions.json?limit=300`);
    onProgress && onProgress(++done, works.length);
    const wk = w.key.split('/').pop();
    return (ed.entries || []).map(en => fromOpenLibraryEdition(en, wk, w.author_name ? [w.author_name[0]] : []));
  });
  return lists.flat().filter(Boolean);
}

// Busca por autor nas duas fontes; devolve obras agrupadas
export async function searchByAuthor(author, { apiKey = '', onlyBrazil = true, onStatus } = {}) {
  const status = (m) => onStatus && onStatus(m);
  const errors = [];
  status('Buscando no Google Books e na Open Library…');
  const [g, o] = await Promise.all([
    googleByAuthor(author, { apiKey }).catch(e => { errors.push('Google Books: ' + e.message); return []; }),
    openLibraryByAuthor(author, { onProgress: (d, n) => status(`Open Library: edições de ${d}/${n} obras…`) })
      .catch(e => { errors.push('Open Library: ' + e.message); return []; }),
  ]);
  let eds = g.concat(o);
  const total = eds.length;
  if (onlyBrazil) eds = eds.filter(e => isBrazilianIsbn(e.isbn));
  const groups = groupEditions(eds, author);
  return { groups, errors, stats: { google: g.length, openlibrary: o.length, total, kept: eds.length } };
}

// Busca por ISBN: BrasilAPI (agrega CBL etc.) → Google Books → Open Library
export async function lookupIsbn(isbnRaw, { apiKey = '' } = {}) {
  const isbn = toIsbn13(isbnRaw);
  if (!isbn) throw new Error('ISBN inválido');
  let ed = null;
  try { ed = fromBrasilApi(await getJson(`https://brasilapi.com.br/api/isbn/v1/${isbn}`, { timeout: 15000 })); } catch (e) { /* segue */ }
  if (!ed || !ed.cover || !ed.title) {
    try {
      const params = new URLSearchParams({ q: 'isbn:' + isbn, country: 'BR' });
      if (apiKey) params.set('key', apiKey);
      const data = await getJson('https://www.googleapis.com/books/v1/volumes?' + params);
      const g = data.items && fromGoogleVolume(data.items[0]);
      if (g) ed = ed ? mergeEdition(ed, { ...g, isbn }) : { ...g, isbn };
    } catch (e) { /* segue */ }
  }
  try {
    const data = await getJson(`https://openlibrary.org/search.json?isbn=${isbn}&fields=key,title,author_name,cover_i`);
    const d = data.docs && data.docs[0];
    if (d) {
      const ol = {
        isbn, title: d.title || '', authors: d.author_name || [], olWork: d.key.split('/').pop(),
        cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : null, source: 'openlibrary',
      };
      ed = ed ? mergeEdition(ed, ol) : { subtitle: '', publisher: '', year: null, pages: null, translator: '', lang: '', ...ol };
      ed.olWork = ol.olWork;
    }
  } catch (e) { /* segue */ }
  if (ed && !ed.cover) ed.cover = `https://covers.openlibrary.org/b/isbn/${isbn}-M.jpg?default=false`;
  return ed;
}
