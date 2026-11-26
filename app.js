{
const IA = 'https://archive.org';
const WM = 'https://commons.wikimedia.org/w/api.php';
const PAGE = 36;

const CATS = [
  {id:'elokuvat', name:'Elokuvat', src:'ia', col:'feature_films', sub:'Pitkiä elokuvia Internet Archiven kokoelmasta, suosituimmat ensin.'},
  {id:'sarjat', name:'TV-sarjat', src:'ia', col:'classic_tv', sub:'Klassisia tv-sarjoja ja jaksoja. Monessa kohteessa on useita jaksoja soittolistana.'},
  {id:'animaatiot', name:'Animaatiot', src:'ia', col:'animationandcartoons', sub:'Piirrettyjä ja animaatioita.'},
  {id:'noir', name:'Film noir', src:'ia', col:'Film_Noir', sub:'Mustavalkoisia rikoselokuvia 1940- ja 1950-luvuilta.'},
  {id:'kauhu', name:'Kauhu ja scifi', src:'ia', col:'SciFi_Horror', sub:'Vanhoja kauhu- ja tieteiselokuvia.'},
  {id:'commons', name:'Wikimedia', src:'wm', sub:'Pitkiä vapaita videoita Wikimedia Commonsista: elokuvia, dokumentteja ja arkistofilmejä.'},
  {id:'suosikit', name:'Suosikit', src:'fav', sub:'Tallentamasi kohteet. Ne säilyvät tässä laitteessa ja selaimessa.'},
  {id:'linkit', name:'Muut palvelut', src:'links'}
];
const IA_COLS = CATS.filter(c => c.src === 'ia').map(c => c.col);

const $ = s => document.querySelector(s);
const grid = $('#grid'), statusEl = $('#status'), moreBtn = $('#more');
let state = {cat:null, page:0, q:'', wmOffset:0, done:false, busy:false, token:0};
const items = new Map();

// Same film can exist under several ids (re-uploads, or both archives), so match on title + year too.
const norm = it => String(it.title || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\(\s*\d{4}\s*\)|\b(19|20)\d\d\b/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + '|' + (it.year || '');
const same = (a, b) => a.key === b.key || norm(a) === norm(b);
const dedupe = list => list.filter((it, i) => it && it.key && list.findIndex(x => x && same(x, it)) === i);
const store = {
  get(){
    let v = [];
    try { v = JSON.parse(localStorage.getItem('vv-fav') || '[]'); } catch {}
    if (!Array.isArray(v)) v = [];
    const d = dedupe(v);
    if (d.length !== v.length) this.set(d); // cleans duplicates saved by earlier versions
    return d;
  },
  set(v){ try { localStorage.setItem('vv-fav', JSON.stringify(dedupe(v))); } catch {} }
};
const isFav = it => store.get().some(f => same(f, it));

const plain = html => {
  if (!html) return '';
  const d = new DOMParser().parseFromString(String(Array.isArray(html) ? html[0] : html), 'text/html');
  return (d.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
};
const terms = q => q.replace(/[^\p{L}\p{N}\s'-]/gu, ' ').trim().split(/\s+/).filter(Boolean);

// ---------- sources ----------
async function iaSearch({cols, q, page}) {
  let query = `mediatype:movies AND collection:(${cols.join(' OR ')})`;
  const t = terms(q);
  if (t.length) query += ` AND (${t.map(w => `(title:(${w}) OR subject:(${w}) OR description:(${w}))`).join(' AND ')})`;
  const p = new URLSearchParams({q: query, rows: PAGE, page: page + 1, output: 'json'});
  ['identifier','title','year','description','creator'].forEach(f => p.append('fl[]', f));
  if (!t.length) p.append('sort[]', 'downloads desc');
  const r = await fetch(`${IA}/advancedsearch.php?${p}`);
  if (!r.ok) throw new Error('Internet Archive ei vastannut');
  const j = await r.json();
  const docs = j.response?.docs || [];
  return {
    list: docs.map(d => ({
      key: 'ia:' + d.identifier, src: 'ia', id: d.identifier,
      title: plain(d.title) || d.identifier, year: d.year ? String(d.year).slice(0, 4) : '',
      thumb: `${IA}/services/img/${encodeURIComponent(d.identifier)}`,
      desc: plain(d.description).slice(0, 1200), by: plain(d.creator)
    })),
    done: (page + 1) * PAGE >= (j.response?.numFound || 0)
  };
}

async function wmSearch({q, offset}) {
  const t = terms(q);
  const p = new URLSearchParams({
    action:'query', format:'json', origin:'*', generator:'search', gsrnamespace:'6',
    gsrsearch: `filetype:video filesize:>80000 ${t.length ? t.join(' ') : 'film'}`,
    gsrlimit: PAGE, gsroffset: offset, prop:'imageinfo',
    iiprop:'url|mime|extmetadata', iiurlwidth:'400',
    iiextmetadatafilter:'ObjectName|ImageDescription|DateTimeOriginal|LicenseShortName|Artist'
  });
  const r = await fetch(`${WM}?${p}`);
  if (!r.ok) throw new Error('Wikimedia Commons ei vastannut');
  const j = await r.json();
  const pages = Object.values(j.query?.pages || {}).sort((a, b) => a.index - b.index);
  return {
    list: pages.filter(pg => pg.imageinfo?.[0]?.url).map(pg => {
      const ii = pg.imageinfo[0], m = ii.extmetadata || {};
      const title = plain(m.ObjectName?.value) || pg.title.replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ');
      const year = (plain(m.DateTimeOriginal?.value).match(/\b(1[89]|20)\d\d\b/) || [''])[0];
      return {
        key: 'wm:' + pg.pageid, src: 'wm', id: pg.title, title, year,
        thumb: ii.thumburl || '', url: ii.url,
        desc: plain(m.ImageDescription?.value).slice(0, 1200),
        by: [plain(m.Artist?.value), plain(m.LicenseShortName?.value)].filter(Boolean).join(' · ')
      };
    }),
    next: j.continue?.gsroffset, done: !j.continue
  };
}

// ---------- rendering ----------
function card(it) {
  items.set(it.key, it);
  const b = document.createElement('button');
  b.className = 'card'; b.type = 'button'; b.dataset.key = it.key;
  const ph = document.createElement('span'); ph.className = 'poster';
  if (it.thumb) {
    const img = document.createElement('img');
    img.loading = 'lazy'; img.alt = ''; img.src = it.thumb;
    img.onerror = () => img.remove();
    ph.append(img);
  }
  const t = document.createElement('span'); t.className = 't'; t.textContent = it.title;
  const y = document.createElement('span'); y.className = 'y';
  y.textContent = [it.year, it.src === 'ia' ? 'Internet Archive' : 'Wikimedia'].filter(Boolean).join(' · ');
  b.append(ph, t, y);
  return b;
}
const addCards = list => grid.append(...list.map(card));

async function load() {
  const c = state.cat, tok = state.token;
  if (state.busy || state.done) return;
  state.busy = true; moreBtn.hidden = true; statusEl.textContent = 'Ladataan…';
  try {
    let list = [];
    if (c.id === 'haku') {
      const [a, w] = await Promise.allSettled([
        iaSearch({cols: IA_COLS, q: state.q, page: state.page}),
        state.wmDone ? Promise.resolve({list: [], done: true}) : wmSearch({q: state.q, offset: state.wmOffset})
      ]);
      if (a.status === 'fulfilled') list.push(...a.value.list);
      if (w.status === 'fulfilled') { list.push(...w.value.list); state.wmOffset = w.value.next || 0; state.wmDone = w.value.done; }
      if (a.status === 'rejected' && w.status === 'rejected') throw a.reason;
      state.done = (a.status !== 'fulfilled' || a.value.done) && state.wmDone;
    } else if (c.src === 'ia') {
      const r = await iaSearch({cols: [c.col], q: '', page: state.page});
      list = r.list; state.done = r.done;
    } else if (c.src === 'wm') {
      const r = await wmSearch({q: '', offset: state.wmOffset});
      list = r.list; state.wmOffset = r.next || 0; state.done = r.done;
    }
    if (tok !== state.token) return;
    state.page++;
    addCards(list);
    statusEl.textContent = grid.children.length ? '' : 'Ei tuloksia. Kokeile toista hakusanaa, esimerkiksi englanniksi.';
    moreBtn.hidden = state.done;
  } catch (e) {
    if (tok !== state.token) return;
    statusEl.textContent = 'Lataus epäonnistui. Tarkista nettiyhteys ja yritä uudelleen.';
    moreBtn.hidden = false;
  } finally {
    if (tok === state.token) state.busy = false;
  }
}

function show(catId) {
  const c = catId === 'haku' ? {id:'haku', name:`Haku: ${state.q}`, sub:'Tulokset Internet Archivesta ja Wikimedia Commonsista. Englanninkieliset hakusanat löytävät eniten.'}
          : (CATS.find(x => x.id === catId) || CATS[0]);
  state = {...state, cat: c, page: 0, wmOffset: 0, wmDone: false, done: false, busy: false, token: state.token + 1};
  document.querySelectorAll('#tabs a').forEach(a => {
    if (a.dataset.id === c.id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  const links = c.src === 'links';
  $('#view').hidden = links; $('#linkit').hidden = !links;
  if (links) return;
  $('#heading').textContent = c.name; $('#sub').textContent = c.sub || '';
  grid.replaceChildren(); statusEl.textContent = ''; moreBtn.hidden = true;
  if (c.src === 'fav') {
    const f = store.get();
    addCards(f); state.done = true;
    statusEl.textContent = f.length ? '' : 'Ei vielä suosikkeja. Avaa elokuva ja paina Suosikiksi.';
    return;
  }
  load();
}

// ---------- player ----------
const dlg = $('#player'), stage = $('#stage'), favBtn = $('#fav');
let current = null;
function setFavBtn() {
  const on = isFav(current);
  favBtn.textContent = on ? 'Suosikeissa' : 'Suosikiksi';
  favBtn.setAttribute('aria-pressed', on);
}
function open(it) {
  current = it;
  $('#ptitle').textContent = it.title;
  $('#pmeta').textContent = [it.year, it.by, it.src === 'ia' ? 'Lähde: Internet Archive' : 'Lähde: Wikimedia Commons'].filter(Boolean).join(' · ');
  $('#pdesc').textContent = it.desc || '';
  stage.replaceChildren();
  if (it.src === 'ia') {
    const f = document.createElement('iframe');
    f.src = `${IA}/embed/${encodeURIComponent(it.id)}`;
    f.allow = 'fullscreen; autoplay; picture-in-picture';
    f.allowFullscreen = true; f.title = it.title;
    stage.append(f);
  } else {
    const v = document.createElement('video');
    v.controls = true; v.playsInline = true; v.preload = 'metadata';
    v.src = it.url; if (it.thumb) v.poster = it.thumb;
    v.onerror = () => { $('#pmeta').textContent += ' · Video ei toistu tässä selaimessa. Kokeile Chromea tai Firefoxia.'; };
    stage.append(v);
  }
  setFavBtn();
  dlg.showModal();
}
function closePlayer() { stage.replaceChildren(); if (dlg.open) dlg.close(); }

grid.addEventListener('click', e => {
  const b = e.target.closest('.card'); if (!b) return;
  const it = items.get(b.dataset.key); if (it) open(it);
});
$('#close').addEventListener('click', closePlayer);
dlg.addEventListener('close', () => stage.replaceChildren());
favBtn.addEventListener('click', () => {
  let f = store.get();
  if (f.some(x => same(x, current))) f = f.filter(x => !same(x, current));
  else f.unshift(current);
  store.set(f); setFavBtn();
  if (state.cat?.src === 'fav') show('suosikit');
});
moreBtn.addEventListener('click', load);

// ---------- navigation ----------
$('#tabs').innerHTML = CATS.map(c => `<a href="#${c.id}" data-id="${c.id}">${c.name}</a>`).join('');
$('#search').addEventListener('submit', e => {
  e.preventDefault();
  const q = $('#q').value.trim(); if (!terms(q).length) return;
  state.q = q;
  if (location.hash === '#haku') show('haku'); else location.hash = 'haku';
});
const route = () => {
  const h = location.hash.slice(1);
  if (h === 'haku' && !state.q) { location.hash = 'elokuvat'; return; }
  show(h || 'elokuvat');
};
window.addEventListener('hashchange', route);
route();

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
