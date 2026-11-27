// app.js — interface da Estante
import * as S from './sources.js';
import * as D from './db.js';

const APP_VERSION = '0.1.1';
const view = document.getElementById('view');
const sheet = document.getElementById('sheet');
const toastEl = document.getElementById('toast');

// ---------- utilidades ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtIsbn = (i) => i || '';
const initial = (t) => esc((t || '?').trim().charAt(0).toUpperCase());
const fmtDate = (d) => d ? d.split('-').reverse().join('/') : '';

function cover(url, title, cls = '') {
  return url
    ? `<img class="cover ${cls}" src="${esc(url)}" loading="lazy" alt="" data-initial="${initial(title)}">`
    : `<div class="cover ${cls}">${initial(title)}</div>`;
}
// capa quebrada → vira a inicial do título
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img.tagName === 'IMG' && img.classList.contains('cover')) {
    const d = document.createElement('div');
    d.className = img.className;
    d.textContent = img.dataset.initial || '?';
    img.replaceWith(d);
  }
}, true);
// algumas capas do Google/OL vêm como imagem 1x1 "sem capa"
document.addEventListener('load', (e) => {
  const img = e.target;
  if (img.tagName === 'IMG' && img.classList.contains('cover') && img.naturalWidth < 5) img.dispatchEvent(new Event('error'));
}, true);

function settings() { try { return JSON.parse(localStorage.getItem('estante.settings') || '{}'); } catch { return {}; } }
function saveSettings(patch) { localStorage.setItem('estante.settings', JSON.stringify({ ...settings(), ...patch })); }

let toastTimer = null;
function toast(msg, opts = {}) {
  clearTimeout(toastTimer);
  toastEl.innerHTML = `<span>${esc(msg)}</span>${opts.action ? `<button>${esc(opts.action)}</button>` : ''}`;
  toastEl.hidden = false;
  if (opts.action) toastEl.querySelector('button').onclick = () => { toastEl.hidden = true; opts.onAction(); };
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, opts.ms || (opts.action ? 6000 : 2600));
}

// ---------- estado ----------
const state = {
  tab: 'estante',
  lib: null,
  shelf: { filter: 'todos', sort: 'titulo', q: '' },
  author: { query: '', onlyBR: true, loading: false, status: '', result: null, marks: new Map(), expanded: new Set() },
  scan: { stream: null, detector: null, timer: null, busy: false, last: { code: '', t: 0 }, current: null, history: [], notFound: null, lookingUp: false },
  sheetWorkId: null,
};

async function refresh() { state.lib = await D.loadLibrary(); updateTopbar(); }
function updateTopbar() {
  const n = state.lib ? state.lib.works.length : 0;
  document.getElementById('topbar-sub').textContent = n ? `${n} ${n === 1 ? 'obra' : 'obras'}` : '';
}

// ---------- navegação ----------
document.getElementById('tabbar').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (b) go(b.dataset.tab);
});
function go(tab) {
  if (state.tab === 'escanear' && tab !== 'escanear') stopCamera();
  state.tab = tab;
  document.querySelectorAll('#tabbar button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  window.scrollTo(0, 0);
  render();
}
function render() {
  ({ estante: renderShelf, autor: renderAuthor, escanear: renderScan, mais: renderMore })[state.tab]();
}

// ================= ESTANTE =================
const FILTERS = [
  ['todos', 'Todos', () => true],
  ['tenho', 'Tenho', w => w.owned],
  ['lendo', 'Lendo', w => w.status === 'lendo'],
  ['lido', 'Lidos', w => w.status === 'lido'],
  ['quero_ler', 'Quero ler', w => w.status === 'quero_ler'],
  ['quero_ter', 'Quero ter', w => w.wantOwnAny && !w.owned],
  ['emprestados', 'Emprestados', w => w.activeLoans.length > 0],
  ['abandonado', 'Abandonados', w => w.status === 'abandonado'],
];

function badges(w) {
  const b = [];
  if (w.owned) b.push(`<span class="badge own">Tenho${w.copies.length > 1 ? ' ×' + w.copies.length : ''}</span>`);
  if (w.status && w.status !== 'quero_ler') b.push(`<span class="badge read">${esc(D.STATUS[w.status])}</span>`);
  if (w.status === 'quero_ler') b.push(`<span class="badge want">Quero ler</span>`);
  if (w.wantOwnAny && !w.owned) b.push(`<span class="badge want">Quero ter</span>`);
  for (const l of w.activeLoans) b.push(`<span class="badge loan">${l.direction === 'peguei' ? 'De ' : 'Com '}${esc(l.person)}</span>`);
  if (w.rating) b.push(`<span class="badge">${'★'.repeat(w.rating)}</span>`);
  return b.join('');
}

function renderShelf() {
  const lib = state.lib;
  if (!lib.works.length) {
    view.innerHTML = `<div class="empty"><div class="big">Sua estante está vazia</div>
      <p>Comece buscando um autor e marcando as edições que você tem, ou escaneie o código de barras dos livros.</p>
      <div class="stack" style="max-width:320px;margin:1rem auto">
        <button class="btn" data-go="autor">Buscar por autor</button>
        <button class="btn ghost" data-go="escanear">Escanear livros</button>
        <button class="btn ghost" data-go="mais">Importar backup</button>
      </div></div>`;
    view.querySelectorAll('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go));
    return;
  }
  const counts = Object.fromEntries(FILTERS.map(([k, , f]) => [k, lib.works.filter(f).length]));
  view.innerHTML = `
    <div class="field"><input type="search" id="shelf-q" placeholder="Buscar na estante (título, autor, editora, ISBN)" value="${esc(state.shelf.q)}"></div>
    <div class="chips">${FILTERS.filter(([k]) => k === 'todos' || counts[k]).map(([k, label]) =>
      `<button class="chip ${state.shelf.filter === k ? 'on' : ''}" data-filter="${k}">${label}<span class="n">${counts[k]}</span></button>`).join('')}</div>
    <div class="toolbar"><span class="muted small" id="shelf-count"></span><span style="flex:1"></span>
      <select id="shelf-sort">
        <option value="titulo">Título</option><option value="autor">Autor</option>
        <option value="recentes">Mexidos recentemente</option><option value="lidos">Data de leitura</option>
      </select></div>
    <div class="list" id="shelf-list"></div>`;
  view.querySelector('#shelf-sort').value = state.shelf.sort;
  view.querySelector('#shelf-q').oninput = (e) => { state.shelf.q = e.target.value; renderShelfList(); };
  view.querySelector('#shelf-sort').onchange = (e) => { state.shelf.sort = e.target.value; renderShelfList(); };
  view.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => {
    state.shelf.filter = b.dataset.filter;
    view.querySelectorAll('[data-filter]').forEach(x => x.classList.toggle('on', x === b));
    renderShelfList();
  });
  renderShelfList();
}

function renderShelfList() {
  const f = FILTERS.find(x => x[0] === state.shelf.filter)[2];
  const q = S.normText(state.shelf.q);
  let list = state.lib.works.filter(f);
  if (q) list = list.filter(w => S.normText([w.title, ...(w.authors || []), ...w.editions.map(e => `${e.publisher} ${e.isbn} ${e.translator}`)].join(' ')).includes(q));
  const byAuthor = (w) => S.authorKey((w.authors || [])[0] || '') + ' ' + S.titleKey(w.title);
  const sorters = {
    titulo: (a, b) => S.titleKey(a.title).localeCompare(S.titleKey(b.title), 'pt-BR'),
    autor: (a, b) => byAuthor(a).localeCompare(byAuthor(b), 'pt-BR'),
    recentes: (a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''),
    lidos: (a, b) => (b.finishedAt || '').localeCompare(a.finishedAt || ''),
  };
  list.sort(sorters[state.shelf.sort]);
  view.querySelector('#shelf-count').textContent = `${list.length} ${list.length === 1 ? 'obra' : 'obras'}`;
  const el = view.querySelector('#shelf-list');
  el.innerHTML = list.length ? list.map(w => `
    <div class="row" data-open="${w.id}">
      ${cover(w.cover || (w.editions.find(e => e.cover) || {}).cover, w.title)}
      <div class="meta"><div class="t">${esc(w.title)}</div><div class="a">${esc((w.authors || []).join(', '))}</div>
      <div class="badges">${badges(w)}</div></div>
    </div>`).join('') : `<div class="empty">Nada por aqui.</div>`;
  el.querySelectorAll('[data-open]').forEach(r => r.onclick = () => openWork(+r.dataset.open));
}

// ================= DETALHE DA OBRA =================
async function openWork(id) {
  state.sheetWorkId = id;
  sheet.hidden = false;
  document.body.style.overflow = 'hidden';
  history.pushState({ sheet: id }, '');
  renderSheet();
}
function closeSheet(fromPop = false) {
  if (sheet.hidden) return;
  sheet.hidden = true;
  document.body.style.overflow = '';
  state.sheetWorkId = null;
  if (!fromPop && history.state && history.state.sheet) history.back();
  render();
}
window.addEventListener('popstate', () => closeSheet(true));

function renderSheet() {
  const w = state.lib.byId.get(state.sheetWorkId);
  if (!w) { closeSheet(); return; }
  const scroll = sheet.scrollTop;
  const ownedEds = w.editions.filter(e => (state.lib.ownedIsbns.get(e.isbn) || 0) > 0);
  const loansActive = w.activeLoans;
  const loansPast = w.loans.filter(l => l.backAt);
  sheet.innerHTML = `
    <div class="bar"><button data-a="close">← Voltar</button></div>
    <div class="content">
      <div class="detail-head">
        ${cover(w.cover || (w.editions.find(e => e.cover) || {}).cover, w.title, 'lg')}
        <div><div class="t">${esc(w.title)}</div><div class="muted">${esc((w.authors || []).join(', '))}</div>
        <div class="badges">${badges(w)}</div></div>
      </div>

      <h3>Leitura</h3>
      <div class="seg">${Object.entries(D.STATUS).map(([k, l]) => `<button data-a="status" data-v="${k}" class="${(w.status || '') === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="stars">${[1, 2, 3, 4, 5].map(n => `<button data-a="rate" data-v="${n}" class="${w.rating >= n ? 'on' : ''}" aria-label="${n} estrelas">★</button>`).join('')}</div>
      <div class="dates">
        <div><label>Comecei em</label><input type="date" data-f="startedAt" value="${esc(w.startedAt || '')}"></div>
        <div><label>Terminei em</label><input type="date" data-f="finishedAt" value="${esc(w.finishedAt || '')}"></div>
      </div>

      <h3>Edições</h3>
      ${w.editions.map(e => {
        const n = state.lib.ownedIsbns.get(e.isbn) || 0;
        return `<div class="panel">
          <div class="line" style="align-items:flex-start">
            ${cover(e.cover, e.title, 'sm')}
            <div style="flex:1;min-width:0" class="small">
              <div><b>${esc(e.publisher || 'Editora desconhecida')}</b>${e.year ? ' · ' + e.year : ''}${e.pages ? ' · ' + e.pages + ' p.' : ''}</div>
              ${e.title && S.titleKey(e.title) !== S.titleKey(w.title) ? `<div>${esc(e.title)}</div>` : ''}
              <div class="muted">ISBN ${fmtIsbn(e.isbn)}</div>
            </div>
          </div>
          <input class="inline-input" type="text" placeholder="Tradutor(a)" data-tr="${e.isbn}" value="${esc(e.translator || '')}">
          <div class="line" style="margin-top:.5rem">
            <div class="counter"><span class="small muted">Exemplares</span>
              <button data-a="dec" data-isbn="${e.isbn}">−</button><b>${n}</b><button data-a="inc" data-isbn="${e.isbn}">+</button></div>
            <button class="tg want ${e.wanted ? 'on' : ''}" data-a="want" data-isbn="${e.isbn}">Quero ter</button>
          </div>
        </div>`;
      }).join('') || `<p class="muted small">Nenhuma edição cadastrada para esta obra.</p>`}
      <div class="field"><input type="text" inputmode="numeric" id="add-isbn" placeholder="Adicionar edição por ISBN"><button class="btn ghost" data-a="add-isbn">Adicionar</button></div>
      ${!w.editions.length ? `<button class="tg want ${w.wantOwn ? 'on' : ''}" data-a="want-work">Quero ter (qualquer edição)</button>` : ''}

      <h3>Empréstimos</h3>
      ${loansActive.map(l => `<div class="panel"><div class="line">
          <div class="small">${l.direction === 'peguei' ? 'Peguei emprestado de' : 'Emprestei para'} <b>${esc(l.person)}</b><br>
          <span class="muted">desde ${fmtDate(l.outAt)}${l.isbn ? ' · ' + esc((state.lib.editionMap.get(l.isbn) || {}).publisher || '') : ''}</span></div>
          <button class="btn ghost" data-a="return" data-id="${l.id}">Devolvido</button></div></div>`).join('')}
      <div class="panel">
        <div class="stack">
          <select id="loan-dir">
            ${ownedEds.length ? '<option value="emprestei">Emprestei para…</option>' : ''}
            <option value="peguei">Peguei emprestado de…</option>
          </select>
          ${ownedEds.length > 1 ? `<select id="loan-ed">${ownedEds.map(e => `<option value="${e.isbn}">${esc(e.publisher || e.isbn)}${e.year ? ' (' + e.year + ')' : ''}</option>`).join('')}</select>` : ''}
          <input type="text" id="loan-person" placeholder="Nome da pessoa">
          <button class="btn" data-a="lend">Registrar empréstimo</button>
        </div>
      </div>
      ${loansPast.length ? `<p class="small muted">Histórico: ${loansPast.map(l => `${l.direction === 'peguei' ? 'de' : 'para'} ${esc(l.person)} (${fmtDate(l.outAt)} – ${fmtDate(l.backAt)})`).join('; ')}</p>` : ''}

      <h3>Notas</h3>
      <textarea data-f="notes" placeholder="Impressões, citações, onde está na estante…">${esc(w.notes || '')}</textarea>

      <h3>Dados da obra</h3>
      <div class="stack">
        <input type="text" data-f="title" value="${esc(w.title)}" placeholder="Título">
        <input type="text" data-f="authors" value="${esc((w.authors || []).join(', '))}" placeholder="Autor(es), separados por vírgula">
        <button class="btn danger" data-a="delete">Remover da estante</button>
      </div>
    </div>`;
  sheet.scrollTop = scroll;
}

sheet.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-a]');
  if (!b) return;
  const id = state.sheetWorkId;
  const a = b.dataset.a;
  try {
    if (a === 'close') return closeSheet();
    if (a === 'status') await D.setStatus(id, b.dataset.v);
    if (a === 'rate') { const w = state.lib.byId.get(id); const v = +b.dataset.v; await D.db.works.update(id, { rating: w.rating === v ? 0 : v }); }
    if (a === 'inc') await D.addCopy(b.dataset.isbn, id);
    if (a === 'dec') await D.removeCopy(b.dataset.isbn);
    if (a === 'want') { const e2 = state.lib.editionMap.get(b.dataset.isbn); await D.setWanted(b.dataset.isbn, !e2.wanted); }
    if (a === 'want-work') { const w = state.lib.byId.get(id); await D.db.works.update(id, { wantOwn: !w.wantOwn }); }
    if (a === 'return') await D.returnLoan(+b.dataset.id);
    if (a === 'lend') {
      const person = sheet.querySelector('#loan-person').value.trim();
      if (!person) return toast('Digite o nome da pessoa.');
      const direction = sheet.querySelector('#loan-dir').value;
      let isbn = null, copyId = null;
      if (direction === 'emprestei') {
        const sel = sheet.querySelector('#loan-ed');
        const w = state.lib.byId.get(id);
        isbn = sel ? sel.value : w.copies[0].isbn;
        const lent = new Set(w.activeLoans.map(l => l.copyId));
        const c = w.copies.find(c => c.isbn === isbn && !lent.has(c.id));
        if (!c) return toast('Todos os exemplares desta edição já estão emprestados.');
        copyId = c.id;
      }
      await D.lend({ workId: id, isbn, copyId, person, direction });
    }
    if (a === 'add-isbn') {
      const isbn = S.toIsbn13(sheet.querySelector('#add-isbn').value);
      if (!isbn) return toast('ISBN inválido.');
      if (state.lib.editionMap.has(isbn)) return toast('Essa edição já está cadastrada.');
      b.disabled = true; b.textContent = 'Buscando…';
      const ed = await S.lookupIsbn(isbn, { apiKey: settings().gbKey || '' }).catch(() => null);
      await D.ensureEdition(ed || { isbn, title: state.lib.byId.get(id).title }, id);
      if (!ed) toast('ISBN não encontrado nas bases; edição criada só com o número.');
    }
    if (a === 'delete') {
      if (!confirm('Remover esta obra, suas edições, exemplares e empréstimos?')) return;
      await D.deleteWork(id); await refresh(); return closeSheet();
    }
    await refresh();
    renderSheet();
  } catch (err) { toast(err.message || String(err)); }
});

sheet.addEventListener('change', async (e) => {
  const el = e.target;
  const id = state.sheetWorkId;
  if (el.dataset.tr) { await D.db.editions.update(el.dataset.tr, { translator: el.value.trim() }); await refresh(); return; }
  const f = el.dataset.f;
  if (!f) return;
  let v = el.value;
  if (f === 'authors') v = v.split(',').map(s => s.trim()).filter(Boolean);
  if (f === 'title' && !v.trim()) return;
  await D.db.works.update(id, { [f]: v || (f === 'authors' ? [] : null), updatedAt: new Date().toISOString() });
  await refresh();
  if (f === 'title' || f === 'authors') renderSheet();
});

// ================= BUSCA POR AUTOR =================
function existingWorkFor(g) {
  const lib = state.lib;
  return lib.works.find(w => (g.olWork && w.olWork === g.olWork)) || lib.works.find(w => w.key === g.key) || null;
}
function initialMark(key) {
  const [kind, id, what] = key.split(':');
  const lib = state.lib;
  if (kind === 'e') {
    if (what === 'own') return (lib.ownedIsbns.get(id) || 0) > 0;
    if (what === 'want') return !!(lib.editionMap.get(id) || {}).wanted;
  } else {
    const w = existingWorkFor(state.author.result.groups[+id]);
    if (what === 'read') return !!w && w.status === 'lido';
    if (what === 'wantread') return !!w && w.status === 'quero_ler';
  }
  return false;
}
const markVal = (key) => state.author.marks.has(key) ? state.author.marks.get(key) : initialMark(key);
function changedKeys() { return [...state.author.marks.keys()].filter(k => state.author.marks.get(k) !== initialMark(k)); }

function renderAuthor() {
  const A = state.author;
  view.innerHTML = `
    <h2>Adicionar por autor</h2>
    <form class="field" id="author-form">
      <input type="search" id="author-q" placeholder="Ex.: Clarice Lispector" value="${esc(A.query)}" autocomplete="off">
      <button class="btn" type="submit" ${A.loading ? 'disabled' : ''}>Buscar</button>
    </form>
    <label class="check"><input type="checkbox" id="only-br" ${A.onlyBR ? 'checked' : ''}> Só edições brasileiras (ISBN 978-85 / 978-65)</label>
    <div class="status-line" id="author-status">${A.loading ? '<span class="spinner"></span>' : ''}${esc(A.status)}</div>
    <div id="author-results"></div>
    <div class="savebar" id="savebar" hidden><button class="btn" id="save-marks">Salvar</button></div>`;
  view.querySelector('#author-form').onsubmit = (e) => { e.preventDefault(); runAuthorSearch(view.querySelector('#author-q').value.trim()); };
  view.querySelector('#only-br').onchange = (e) => { A.onlyBR = e.target.checked; if (A.query) runAuthorSearch(A.query); };
  view.querySelector('#save-marks').onclick = saveMarks;
  renderAuthorResults();
}

function edRow(ed, gi) {
  const own = markVal(`e:${ed.isbn}:own`), want = markVal(`e:${ed.isbn}:want`);
  return `<div class="ed">
    ${cover(ed.cover, ed.title, 'sm')}
    <div class="info">
      <div class="pub">${esc(ed.publisher || 'Editora desconhecida')}${ed.year ? ' · ' + ed.year : ''}</div>
      ${S.titleKey(ed.title) !== S.titleKey(state.author.result.groups[gi].title) ? `<div>${esc(ed.title)}</div>` : ''}
      ${ed.translator ? `<div class="muted">Trad. ${esc(ed.translator)}</div>` : ''}
      <div class="isbn">${fmtIsbn(ed.isbn)}${ed.pages ? ' · ' + ed.pages + ' p.' : ''}</div>
    </div>
    <div class="toggles">
      <button class="tg own ${own ? 'on' : ''}" data-m="e:${ed.isbn}:own">Tenho</button>
      <button class="tg want ${want ? 'on' : ''}" data-m="e:${ed.isbn}:want">Quero ter</button>
    </div></div>`;
}

function renderAuthorResults() {
  const A = state.author;
  const el = view.querySelector('#author-results');
  if (!el) return;
  if (!A.result) {
    el.innerHTML = A.loading ? '' : `<div class="empty"><p>Digite o nome de um autor para ver as edições disponíveis e marcar as que você tem, quer ter ou já leu.</p></div>`;
    updateSavebar(); return;
  }
  const { groups, errors, stats } = A.result;
  el.innerHTML = (errors.length ? `<div class="notice warn">${errors.map(esc).join('<br>')}</div>` : '') +
    (groups.length ? `<p class="small muted">${groups.length} obras · ${stats.kept} edições${A.onlyBR ? ' brasileiras' : ''}</p>` : '') +
    (groups.map((g, gi) => {
      const ex = existingWorkFor(g);
      const show = A.expanded.has(gi) ? g.editions : g.editions.slice(0, 4);
      return `<div class="wcard">
        <div class="head">
          <div><div class="t">${esc(g.title)}</div>
            <div class="small muted">${g.editions.length} ${g.editions.length === 1 ? 'edição' : 'edições'}${ex ? ' · já na estante' : ''}</div></div>
          <div class="toggles">
            <button class="tg read ${markVal(`w:${gi}:read`) ? 'on' : ''}" data-m="w:${gi}:read">Li</button>
            <button class="tg wantread ${markVal(`w:${gi}:wantread`) ? 'on' : ''}" data-m="w:${gi}:wantread">Quero ler</button>
          </div>
        </div>
        <div class="eds">${show.map(ed => edRow(ed, gi)).join('')}</div>
        ${g.editions.length > 4 && !A.expanded.has(gi) ? `<button class="more" data-more="${gi}">ver mais ${g.editions.length - 4} edições</button>` : ''}
      </div>`;
    }).join('') || `<div class="empty"><div class="big">Nenhuma edição encontrada</div>
      <p>${A.onlyBR ? 'Tente desmarcar o filtro de edições brasileiras, ou ' : ''}confira a grafia do nome (ex.: “Dostoiévski”, “Dostoievski”).</p></div>`);
  el.querySelectorAll('[data-m]').forEach(b => b.onclick = () => toggleMark(b.dataset.m));
  el.querySelectorAll('[data-more]').forEach(b => b.onclick = () => { A.expanded.add(+b.dataset.more); renderAuthorResults(); });
  updateSavebar();
}

function toggleMark(key) {
  const A = state.author;
  const v = !markVal(key);
  A.marks.set(key, v);
  const [kind, id, what] = key.split(':');
  // exclusões mútuas
  const other = kind === 'w'
    ? { read: `w:${id}:wantread`, wantread: `w:${id}:read` }[what]
    : (what === 'own' ? `e:${id}:want` : `e:${id}:own`);
  if (v && other && markVal(other)) A.marks.set(other, false);
  for (const k of [key, other]) {
    if (!k) continue;
    view.querySelectorAll(`[data-m="${k}"]`).forEach(b => b.classList.toggle('on', markVal(k)));
  }
  updateSavebar();
}

function updateSavebar() {
  const bar = view.querySelector('#savebar');
  if (!bar) return;
  const n = changedKeys().length;
  bar.hidden = n === 0;
  bar.querySelector('button').textContent = `Salvar ${n} ${n === 1 ? 'marcação' : 'marcações'}`;
}

async function runAuthorSearch(q) {
  const A = state.author;
  if (!q) return;
  if (changedKeys().length && !confirm('Há marcações não salvas. Descartar e fazer nova busca?')) return;
  Object.assign(A, { query: q, loading: true, status: 'Buscando…', result: null, marks: new Map(), expanded: new Set() });
  renderAuthor();
  try {
    A.result = await S.searchByAuthor(q, {
      apiKey: settings().gbKey || '', onlyBrazil: A.onlyBR,
      onStatus: (m) => { A.status = m; const s = view.querySelector('#author-status'); if (s && state.tab === 'autor') s.innerHTML = `<span class="spinner"></span>${esc(m)}`; },
    });
    A.status = '';
  } catch (e) {
    A.status = 'Erro na busca: ' + e.message;
  }
  A.loading = false;
  if (state.tab === 'autor') renderAuthor();
}

async function saveMarks() {
  const A = state.author;
  const btn = view.querySelector('#save-marks');
  btn.disabled = true; btn.textContent = 'Salvando…';
  const problems = [];
  try {
    for (const [gi, g] of A.result.groups.entries()) {
      let work = null;
      const getWork = async () => work || (work = existingWorkFor(g) || await D.ensureWork({ title: g.title, authors: g.authors, olWork: g.olWork, cover: g.cover }));
      for (const ed of g.editions) {
        const ko = `e:${ed.isbn}:own`, kw = `e:${ed.isbn}:want`;
        const ownCh = A.marks.has(ko) && A.marks.get(ko) !== initialMark(ko);
        const wantCh = A.marks.has(kw) && A.marks.get(kw) !== initialMark(kw);
        if (!ownCh && !wantCh) continue;
        const existing = state.lib.editionMap.get(ed.isbn);
        const wid = existing ? existing.workId : (await getWork()).id;
        await D.ensureEdition(ed, wid);
        if (ownCh) {
          if (A.marks.get(ko)) await D.addCopy(ed.isbn, wid);
          else { try { await D.removeCopy(ed.isbn); } catch (e) { problems.push(e.message); } }
        }
        if (wantCh) await D.setWanted(ed.isbn, A.marks.get(kw));
      }
      const kr = `w:${gi}:read`, kq = `w:${gi}:wantread`;
      const rCh = A.marks.has(kr) && A.marks.get(kr) !== initialMark(kr);
      const qCh = A.marks.has(kq) && A.marks.get(kq) !== initialMark(kq);
      if (rCh || qCh) {
        const w = await getWork();
        const cur = (state.lib.byId.get(w.id) || w).status || '';
        let st = markVal(kr) ? 'lido' : markVal(kq) ? 'quero_ler' : (['lido', 'quero_ler'].includes(cur) ? '' : cur);
        await D.setStatus(w.id, st);
      }
    }
    await refresh();
    A.marks = new Map();
    toast(problems.length ? problems[0] : 'Salvo na estante.');
  } catch (e) {
    toast('Erro ao salvar: ' + e.message);
  }
  renderAuthorResults();
}

// ================= ESCANEAR =================
function renderScan() {
  const hasDetector = 'BarcodeDetector' in window;
  const auto = !!settings().autoOwn;
  view.innerHTML = `
    <h2>Escanear ISBN</h2>
    ${hasDetector ? '' : `<div class="notice">Este navegador não tem leitor de código de barras nativo. No Android, use o Chrome. Você ainda pode digitar o ISBN abaixo.</div>`}
    <div id="scanbox"></div>
    <label class="check"><input type="checkbox" id="auto-own" ${auto ? 'checked' : ''}> Modo estante: cada livro escaneado entra direto como “Tenho”</label>
    <form class="field" id="isbn-form">
      <input type="text" id="isbn-input" inputmode="numeric" placeholder="ou digite o ISBN (10 ou 13 dígitos)" autocomplete="off">
      <button class="btn ghost" type="submit">Buscar</button>
    </form>
    <div id="scan-result"></div>
    <div id="scan-history" class="history"></div>`;
  view.querySelector('#auto-own').onchange = (e) => saveSettings({ autoOwn: e.target.checked });
  view.querySelector('#isbn-form').onsubmit = (e) => { e.preventDefault(); const v = view.querySelector('#isbn-input').value; view.querySelector('#isbn-input').value = ''; handleIsbn(v, false); };
  renderScanBox();
  renderScanResult();
  renderScanHistory();
}

function renderScanBox() {
  const box = view.querySelector('#scanbox');
  if (!box) return;
  const sc = state.scan;
  if (sc.stream) {
    box.className = 'scanbox';
    box.innerHTML = `<video playsinline muted></video><div class="reticle"></div><div class="hint">Centralize o código de barras · toque para parar</div>`;
    const v = box.querySelector('video');
    v.srcObject = sc.stream; v.play().catch(() => {});
    box.onclick = stopCamera;
  } else {
    box.className = 'scanbox off';
    box.innerHTML = `<button class="btn" ${'BarcodeDetector' in window ? '' : 'disabled'}>Abrir câmera</button>`;
    box.onclick = null;
    box.querySelector('button').onclick = startCamera;
  }
}

async function startCamera() {
  const sc = state.scan;
  try {
    const formats = await BarcodeDetector.getSupportedFormats();
    if (!formats.includes('ean_13')) { toast('O leitor deste aparelho não suporta EAN-13.'); return; }
    sc.detector = new BarcodeDetector({ formats: ['ean_13'] });
    sc.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  } catch (e) {
    toast(e.name === 'NotAllowedError' ? 'Permissão da câmera negada.' : 'Não foi possível abrir a câmera: ' + e.message);
    return;
  }
  renderScanBox();
  sc.timer = setInterval(async () => {
    if (sc.busy) return;
    const v = view.querySelector('#scanbox video');
    if (!v || v.readyState < 2) return;
    sc.busy = true;
    try {
      const codes = await sc.detector.detect(v);
      const c = codes.map(x => x.rawValue).find(x => /^97[89]\d{10}$/.test(x));
      if (c && !(c === sc.last.code && Date.now() - sc.last.t < 4000)) {
        sc.last = { code: c, t: Date.now() };
        navigator.vibrate && navigator.vibrate(60);
        await handleIsbn(c, true);
      }
    } catch (e) { /* frame ruim, ignora */ }
    sc.busy = false;
  }, 250);
}

function stopCamera() {
  const sc = state.scan;
  clearInterval(sc.timer); sc.timer = null;
  if (sc.stream) sc.stream.getTracks().forEach(t => t.stop());
  sc.stream = null;
  renderScanBox();
}

async function handleIsbn(raw, fromCamera) {
  const sc = state.scan;
  const isbn = S.toIsbn13(raw);
  if (!isbn) { toast('ISBN inválido.'); return; }
  sc.notFound = null;
  const auto = fromCamera && !!settings().autoOwn;
  let ed = state.lib.editionMap.get(isbn);
  if (ed) {
    sc.current = { isbn, workId: ed.workId, ed };
    if (auto) {
      const n = state.lib.ownedIsbns.get(isbn) || 0;
      if (n) toast(`Já está na estante (${n} ${n === 1 ? 'exemplar' : 'exemplares'}).`);
      else { await D.addCopy(isbn, ed.workId); await refresh(); toast('Marcado como Tenho: ' + ed.title); }
    }
    pushHistory(isbn);
    renderScanResult();
    return;
  }
  sc.lookingUp = true; sc.current = null; renderScanResult();
  const found = await S.lookupIsbn(isbn, { apiKey: settings().gbKey || '' }).catch(() => null);
  sc.lookingUp = false;
  if (!found || !found.title) {
    sc.notFound = { isbn, partial: found };
    renderScanResult();
    return;
  }
  sc.current = { isbn, workId: null, ed: found };
  if (auto) {
    const w = await D.ensureWork({ title: found.title, authors: found.authors, olWork: found.olWork, cover: found.cover });
    await D.ensureEdition(found, w.id);
    await D.addCopy(isbn, w.id);
    await refresh();
    sc.current.workId = w.id;
    toast('Adicionado: ' + found.title, { action: 'Desfazer', onAction: () => undoScanAdd(isbn, w.id) });
  }
  pushHistory(isbn, found);
  renderScanResult();
}

async function undoScanAdd(isbn, workId) {
  try { await D.removeCopy(isbn); } catch (e) { /* ok */ }
  await refresh();
  const w = state.lib.byId.get(workId);
  if (w && !w.copies.length && !w.status && !w.wantOwnAny && !w.loans.length && w.editions.length <= 1) await D.deleteWork(workId);
  await refresh();
  state.scan.history = state.scan.history.filter(h => h.isbn !== isbn);
  if (state.scan.current && state.scan.current.isbn === isbn) state.scan.current = null;
  if (state.tab === 'escanear') { renderScanResult(); renderScanHistory(); }
}

function pushHistory(isbn, ed) {
  const sc = state.scan;
  sc.history = [{ isbn, ed: ed || state.lib.editionMap.get(isbn) }, ...sc.history.filter(h => h.isbn !== isbn)].slice(0, 50);
  renderScanHistory();
}

function scanFlags(cur) {
  const lib = state.lib;
  const e = lib.editionMap.get(cur.isbn);
  const w = e ? lib.byId.get(e.workId) : null;
  return {
    own: (lib.ownedIsbns.get(cur.isbn) || 0) > 0,
    want: !!(e && e.wanted),
    read: !!(w && w.status === 'lido'),
    wantread: !!(w && w.status === 'quero_ler'),
    work: w,
  };
}

function renderScanResult() {
  const el = view.querySelector('#scan-result');
  if (!el) return;
  const sc = state.scan;
  if (sc.lookingUp) { el.innerHTML = `<div class="status-line"><span class="spinner"></span>Buscando ISBN…</div>`; return; }
  if (sc.notFound) {
    const p = sc.notFound.partial || {};
    el.innerHTML = `<div class="panel"><b>ISBN ${fmtIsbn(sc.notFound.isbn)} não encontrado.</b>
      <p class="small muted">Cadastre manualmente:</p>
      <div class="stack">
        <input type="text" id="nf-title" placeholder="Título" value="${esc(p.title || '')}">
        <input type="text" id="nf-author" placeholder="Autor" value="${esc((p.authors || []).join(', '))}">
        <input type="text" id="nf-pub" placeholder="Editora" value="${esc(p.publisher || '')}">
        <input type="number" id="nf-year" placeholder="Ano" value="${esc(p.year || '')}">
        <div class="field" style="margin:0"><button class="btn" data-nf="own">Salvar como Tenho</button><button class="btn ghost" data-nf="want">Quero ter</button></div>
      </div></div>`;
    el.querySelectorAll('[data-nf]').forEach(b => b.onclick = () => saveManual(b.dataset.nf));
    return;
  }
  if (!sc.current) { el.innerHTML = ''; return; }
  const cur = sc.current;
  const ed = state.lib.editionMap.get(cur.isbn) || cur.ed;
  const f = scanFlags(cur);
  el.innerHTML = `<div class="result">
    ${cover(ed.cover, ed.title, 'lg')}
    <div class="meta">
      <div class="t">${esc(ed.title)}</div>
      <div class="muted small">${esc((ed.authors || (f.work && f.work.authors) || []).join(', '))}</div>
      <div class="small">${esc(ed.publisher || '')}${ed.year ? ' · ' + ed.year : ''}</div>
      <div class="small muted">ISBN ${fmtIsbn(cur.isbn)}${S.isBrazilianIsbn(cur.isbn) ? '' : ' · edição não brasileira'}</div>
      <div class="toggles" style="margin-top:.6rem">
        <button class="tg own ${f.own ? 'on' : ''}" data-s="own">Tenho</button>
        <button class="tg want ${f.want ? 'on' : ''}" data-s="want">Quero ter</button>
        <button class="tg read ${f.read ? 'on' : ''}" data-s="read">Li</button>
        <button class="tg wantread ${f.wantread ? 'on' : ''}" data-s="wantread">Quero ler</button>
      </div>
      ${f.work ? `<button class="more" data-s="open">Abrir na estante →</button>` : ''}
    </div></div>`;
  el.querySelectorAll('[data-s]').forEach(b => b.onclick = () => scanAction(b.dataset.s));
}

async function scanAction(what) {
  const cur = state.scan.current;
  let f = scanFlags(cur);
  if (what === 'open') { if (f.work) openWork(f.work.id); return; }
  try {
    let workId = f.work ? f.work.id : null;
    if (!workId) {
      const ed = cur.ed;
      const w = await D.ensureWork({ title: ed.title, authors: ed.authors, olWork: ed.olWork, cover: ed.cover });
      await D.ensureEdition(ed, w.id);
      workId = w.id;
    }
    if (what === 'own') f.own ? await D.removeCopy(cur.isbn) : await D.addCopy(cur.isbn, workId);
    if (what === 'want') await D.setWanted(cur.isbn, !f.want);
    if (what === 'read') await D.setStatus(workId, f.read ? '' : 'lido');
    if (what === 'wantread') await D.setStatus(workId, f.wantread ? '' : 'quero_ler');
    await refresh();
    pushHistory(cur.isbn);
    renderScanResult();
  } catch (e) { toast(e.message); }
}

async function saveManual(kind) {
  const sc = state.scan;
  const title = view.querySelector('#nf-title').value.trim();
  const author = view.querySelector('#nf-author').value.trim();
  if (!title) { toast('Informe ao menos o título.'); return; }
  const authors = author ? author.split(',').map(s => s.trim()).filter(Boolean) : [];
  const ed = {
    isbn: sc.notFound.isbn, title, authors, publisher: view.querySelector('#nf-pub').value.trim(),
    year: parseInt(view.querySelector('#nf-year').value, 10) || null, source: 'manual',
  };
  const w = await D.ensureWork({ title, authors });
  await D.ensureEdition(ed, w.id);
  if (kind === 'own') await D.addCopy(ed.isbn, w.id); else await D.setWanted(ed.isbn, true);
  await refresh();
  sc.notFound = null;
  sc.current = { isbn: ed.isbn, workId: w.id, ed };
  pushHistory(ed.isbn);
  renderScanResult();
  toast('Salvo: ' + title);
}

function renderScanHistory() {
  const el = view.querySelector('#scan-history');
  if (!el) return;
  const h = state.scan.history;
  el.innerHTML = h.length ? `<h3>Nesta sessão (${h.length})</h3><div class="list">${h.map(x => {
    const ed = state.lib.editionMap.get(x.isbn) || x.ed || { title: x.isbn };
    const f = scanFlags({ isbn: x.isbn });
    const tags = [f.own && '<span class="badge own">Tenho</span>', f.want && '<span class="badge want">Quero ter</span>',
      f.read && '<span class="badge read">Lido</span>', f.wantread && '<span class="badge want">Quero ler</span>'].filter(Boolean).join('');
    return `<div class="row" data-h="${x.isbn}">${cover(ed.cover, ed.title, 'sm')}<div class="meta"><div class="t">${esc(ed.title)}</div>
      <div class="a">${esc(ed.publisher || '')}</div><div class="badges">${tags || '<span class="badge">não salvo</span>'}</div></div></div>`;
  }).join('')}</div>` : '';
  el.querySelectorAll('[data-h]').forEach(r => r.onclick = () => {
    const x = h.find(y => y.isbn === r.dataset.h);
    state.scan.current = { isbn: x.isbn, ed: state.lib.editionMap.get(x.isbn) || x.ed };
    state.scan.notFound = null;
    renderScanResult();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
}

// ================= MAIS =================
async function renderMore() {
  const lib = state.lib;
  const s = settings();
  const year = new Date().getFullYear();
  const readThisYear = lib.works.filter(w => w.status === 'lido' && (w.finishedAt || '').startsWith(String(year))).length;
  const copies = lib.works.reduce((n, w) => n + w.copies.length, 0);
  const daysSince = s.lastBackup ? Math.floor((Date.now() - new Date(s.lastBackup)) / 864e5) : null;
  let persisted = null, usage = '';
  try {
    persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null;
    if (navigator.storage && navigator.storage.estimate) { const est = await navigator.storage.estimate(); usage = (est.usage / 1048576).toFixed(1) + ' MB usados'; }
  } catch (e) { /* ignora */ }
  if (state.tab !== 'mais') return;
  view.innerHTML = `
    <h2>Resumo</h2>
    <div class="stats">
      <div class="stat"><div class="n">${lib.works.length}</div><div class="l">obras</div></div>
      <div class="stat"><div class="n">${copies}</div><div class="l">exemplares</div></div>
      <div class="stat"><div class="n">${readThisYear}</div><div class="l">lidos em ${year}</div></div>
    </div>

    <h2>Backup</h2>
    ${lib.works.length && (daysSince === null || daysSince > 30) ? `<div class="notice warn">${daysSince === null ? 'Você ainda não fez nenhum backup.' : `Último backup há ${daysSince} dias.`} Seus dados existem só neste celular.</div>` : ''}
    ${daysSince !== null && daysSince <= 30 ? `<p class="small muted">Último backup: ${daysSince === 0 ? 'hoje' : `há ${daysSince} dia(s)`}.</p>` : ''}
    <div class="stack">
      <button class="btn" id="exp-json">Salvar backup (.json)</button>
      <button class="btn ghost" id="exp-csv">Exportar planilha (.csv)</button>
      <button class="btn ghost" id="imp-json">Restaurar backup…</button>
      <input type="file" id="imp-file" accept="application/json,.json" hidden>
    </div>
    <p class="small muted">Salve o arquivo no Google Drive ou em outro lugar fora do celular. Restaurar substitui tudo o que está no app.</p>

    <h2>Fontes de dados</h2>
    <label class="small muted" for="gb-key">Chave da API do Google Books (opcional, aumenta o limite de buscas)</label>
    <div class="field"><input type="password" id="gb-key" value="${esc(s.gbKey || '')}" placeholder="AIza…"><button class="btn ghost" id="save-key">Salvar</button></div>

    <h2>Armazenamento</h2>
    <p class="small">${persisted === true ? 'Armazenamento persistente ativado: o Android não apagará seus dados por falta de espaço.' : persisted === false ? 'Armazenamento persistente não ativado.' : 'Não foi possível verificar o armazenamento.'} ${esc(usage)}</p>
    ${persisted === false ? '<button class="btn ghost" id="persist">Pedir armazenamento persistente</button>' : ''}
    <p class="small muted">Dica: instale o app (menu ⋮ do Chrome → “Instalar app”) — apps instalados recebem armazenamento persistente com mais facilidade.</p>

    <p class="small muted" style="margin-top:2rem">Estante v${APP_VERSION} · dados guardados apenas neste aparelho · busca: Google Books, Open Library, BrasilAPI (CBL)</p>`;

  view.querySelector('#exp-json').onclick = exportJson;
  view.querySelector('#exp-csv').onclick = () => {
    download(new Blob([D.toCsv(state.lib)], { type: 'text/csv;charset=utf-8' }), `estante-${today()}.csv`);
  };
  view.querySelector('#imp-json').onclick = () => view.querySelector('#imp-file').click();
  view.querySelector('#imp-file').onchange = importJson;
  view.querySelector('#save-key').onclick = () => { saveSettings({ gbKey: view.querySelector('#gb-key').value.trim() }); toast('Chave salva.'); };
  const p = view.querySelector('#persist');
  if (p) p.onclick = async () => { const ok = await navigator.storage.persist(); toast(ok ? 'Ativado.' : 'O navegador recusou. Instale o app e tente de novo.'); renderMore(); };
}

const today = () => new Date().toISOString().slice(0, 10);
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function exportJson() {
  const data = await D.exportAll();
  const name = `estante-backup-${today()}.json`;
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const file = new File([blob], name, { type: 'application/json' });
  let shared = false;
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: 'Backup da Estante' }); shared = true; }
  } catch (e) { if (e.name === 'AbortError') return; }
  if (!shared) download(blob, name);
  saveSettings({ lastBackup: new Date().toISOString() });
  toast('Backup gerado.');
  renderMore();
}

async function importJson(e) {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    const n = (data.works || []).length;
    if (!confirm(`Restaurar backup com ${n} obras? Isso substitui tudo o que está no app agora.`)) return;
    await D.importAll(data);
    await refresh();
    toast(`Backup restaurado: ${n} obras.`);
    renderMore();
  } catch (err) { toast('Não foi possível restaurar: ' + err.message); }
}

// ================= início =================
(async function init() {
  await refresh();
  render();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  try { if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch (e) { /* ok */ }
})();
