// popup.js — Bookmark Genius UI

'use strict';

// ─── DOM refs ──────────────────────────────────────────────────────────────────
const searchInput  = document.getElementById('searchInput');
const clearBtn     = document.getElementById('clearBtn');
const resultsPane  = document.getElementById('resultsPane');
const counterVal   = document.getElementById('counterVal');
const syncBtn      = document.getElementById('syncBtn');
const enrichBtn    = document.getElementById('enrichBtn');
const toastEl      = document.getElementById('toast');

// ─── State ──────────────────────────────────────────────────────────────────────
let results      = [];
let focusedIdx   = -1;
let activeTab    = 'search';
let searchTimer  = null;
let searchStart  = 0;

// ─── Messaging ──────────────────────────────────────────────────────────────────
function msg(type, data = {}) {
  return new Promise(res => chrome.runtime.sendMessage({ type, ...data }, r => res(r || {})));
}

// ─── Toast ──────────────────────────────────────────────────────────────────────
let toastTimer;
function showToast(html, ms = 2200) {
  toastEl.innerHTML = html;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
}

// ─── Text helpers ────────────────────────────────────────────────────────────────
function esc(s) {
  return (s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function highlight(text, query, cls = '') {
  if (!query || !text) return esc(text || '');
  const safe = esc(text);
  const terms = [...new Set(
    query.toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(t => t.length > 1)
  )];
  if (!terms.length) return safe;
  const rx = new RegExp(`(${terms.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  const cssClass = cls ? `class="${cls}"` : '';
  return safe.replace(rx, `<mark ${cssClass}>$1</mark>`);
}

function domain(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); }
  catch { return url.slice(0, 30); }
}

function relTime(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  const m = Math.floor(diff / 60000);
  const h = Math.floor(diff / 3600000);
  const d = Math.floor(diff / 86400000);
  if (m < 2)   return 'just now';
  if (m < 60)  return `${m}m ago`;
  if (h < 24)  return `${h}h ago`;
  if (d === 1) return 'yesterday';
  if (d < 7)   return `${d}d ago`;
  if (d < 30)  return `${Math.floor(d/7)}w ago`;
  if (d < 365) return `${Math.floor(d/30)}mo ago`;
  return `${Math.floor(d/365)}y ago`;
}

// Find the best snippet around query terms in body text
function getBestSnippet(entry, query) {
  const candidates = [
    entry.description,
    entry.ogDescription,
    ...(entry.h1s || []),
    ...(entry.h2s || []),
    entry.bodySnippet,
    entry.fullText,
  ].filter(Boolean);

  if (!query) return (candidates[0] || '').slice(0, 140);

  const terms = query.toLowerCase().split(/\s+/).filter(t => t.length > 1);

  // Find the field with the highest density of query terms
  let best = '';
  let bestScore = 0;

  for (const text of candidates) {
    const lower = text.toLowerCase();
    let score = 0;
    for (const t of terms) {
      const idx = lower.indexOf(t);
      if (idx !== -1) {
        score += 10;
        // Find best window
        const start = Math.max(0, idx - 50);
        const win   = text.slice(start, Math.min(text.length, start + 160));
        if (score > bestScore) {
          bestScore = score;
          best = (start > 0 ? '…' : '') + win + (start + 160 < text.length ? '…' : '');
        }
      }
    }
  }

  return best || (candidates[0] || '').slice(0, 140);
}

// ─── SVG Icons ──────────────────────────────────────────────────────────────────
const ICONS = {
  link: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71"/></svg>`,
  open: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`,
  newtab: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="9" y1="21" x2="9" y2="9"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>`,
  folder: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/></svg>`,
  clock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
  book: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 014 4v14a3 3 0 00-3-3H2z"/><path d="M22 3h-6a4 4 0 00-4 4v14a3 3 0 013-3h7z"/></svg>`,
  zap: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
  search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
  bookmark: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 012-2h10a2 2 0 012 2z"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
};

// ─── Render card ──────────────────────────────────────────────────────────────────
function renderCard(entry, idx, query = '') {
  const d        = domain(entry.url);
  const title    = entry.ogTitle || entry.title || d;
  const snippet  = getBestSnippet(entry, query);
  const date     = relTime(entry.dateAdded);
  const isEnrich = Boolean(entry.fullText);
  const favUrl   = entry.favicon || `https://www.google.com/s2/favicons?domain=${d}&sz=32`;

  const card = document.createElement('div');
  card.className = 'card';
  card.setAttribute('role', 'option');
  card.dataset.idx = idx;
  card.dataset.url = entry.url;

  card.innerHTML = `
    <div class="fav-wrap">
      <img src="${esc(favUrl)}" alt=""
           onerror="this.style.display='none';this.nextElementSibling.style.display='block'"/>
      <span class="fav-fallback" style="display:none">${ICONS.bookmark}</span>
    </div>

    <div class="card-body">
      <div class="card-title">${highlight(title, query)}</div>
      <div class="card-domain">
        ${ICONS.link}
        <span>${esc(d)}</span>
        ${isEnrich ? '<span class="enriched-dot" title="Content indexed"></span>' : ''}
      </div>
      ${snippet ? `<div class="card-snippet">${highlight(snippet, query)}</div>` : ''}
      <div class="card-pills">
        ${entry.folder ? `<span class="pill folder">${ICONS.folder}${esc(entry.folder)}</span>` : ''}
        ${date ? `<span class="pill time">${ICONS.clock}${date}</span>` : ''}
        ${entry.readingTime > 1 ? `<span class="pill read">${ICONS.book}${entry.readingTime} min</span>` : ''}
        ${entry.visitCount > 0 ? `<span class="pill visits">${ICONS.zap}${entry.visitCount}×</span>` : ''}
      </div>
    </div>

    <div class="card-actions">
      <button class="act-btn primary" data-action="open"   title="Open">          ${ICONS.open}</button>
      <button class="act-btn"         data-action="newtab" title="New tab">       ${ICONS.newtab}</button>
      <button class="act-btn copy-btn"data-action="copy"   title="Copy URL">      ${ICONS.copy}</button>
    </div>
  `;

  // Click handler
  card.addEventListener('click', e => {
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (action === 'open')   { openUrl(entry.url, false); return; }
    if (action === 'newtab') { openUrl(entry.url, true);  return; }
    if (action === 'copy')   { copyUrl(entry.url);        return; }
    openUrl(entry.url, false);
  });

  card.addEventListener('mouseenter', () => setFocus(idx, false));

  return card;
}

// ─── Focus management ─────────────────────────────────────────────────────────
function setFocus(idx, scroll = true) {
  document.querySelectorAll('.card').forEach(c => c.classList.remove('focused'));
  const card = document.querySelector(`.card[data-idx="${idx}"]`);
  if (!card) return;
  card.classList.add('focused');
  focusedIdx = idx;
  if (scroll) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// ─── Navigation ───────────────────────────────────────────────────────────────
function openUrl(url, newTab) {
  if (newTab) {
    chrome.tabs.create({ url });
  } else {
    chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
      chrome.tabs.update(tab.id, { url });
    });
  }
  window.close();
}

function copyUrl(url) {
  navigator.clipboard.writeText(url).then(() => {
    showToast(`${ICONS.check} URL copied`);
  });
}

// ─── Render helpers ───────────────────────────────────────────────────────────
function showLoader() {
  resultsPane.innerHTML = `
    <div class="state-view">
      <div class="spinner-ring"></div>
      <div class="state-title">Searching…</div>
    </div>`;
}

function showWelcome() {
  resultsPane.innerHTML = `
    <div class="state-view">
      <div class="state-icon">${ICONS.search}</div>
      <div class="state-title">Start typing to search</div>
      <div class="state-sub">
        Search across titles, descriptions, page content, headings, and keywords —
        even if you only remember what the page was about.
      </div>
    </div>`;
}

function showEmpty(query) {
  resultsPane.innerHTML = `
    <div class="state-view">
      <div class="state-icon">${ICONS.search}</div>
      <div class="state-title">No results for "${esc(query)}"</div>
      <div class="state-sub">
        Try different keywords. Visit the page and click <strong>⚡</strong> to index its content for better results.
      </div>
    </div>`;
}

function showNoVisits() {
  resultsPane.innerHTML = `
    <div class="state-view">
      <div class="state-icon">${ICONS.zap}</div>
      <div class="state-title">No visit data yet</div>
      <div class="state-sub">Open your bookmarked pages and they'll be ranked here by visit frequency.</div>
    </div>`;
}

function renderList(entries, query = '', label = null) {
  resultsPane.innerHTML = '';
  results   = entries;
  focusedIdx = -1;

  if (!entries.length) {
    if (query) showEmpty(query);
    else showWelcome();
    return;
  }

  if (query) {
    const elapsed = Date.now() - searchStart;
    const meta = document.createElement('div');
    meta.className = 'result-meta';
    meta.innerHTML = `
      <span class="result-count"><strong>${entries.length}</strong> results</span>
      <span class="result-time">${elapsed}ms</span>`;
    resultsPane.appendChild(meta);
  }

  if (label) {
    const hdr = document.createElement('div');
    hdr.className = 'section-hdr';
    hdr.innerHTML = `<span>${esc(label)}</span>`;
    resultsPane.appendChild(hdr);
  }

  entries.forEach((e, i) => {
    resultsPane.appendChild(renderCard(e, i, query));
  });
}

// ─── Search ───────────────────────────────────────────────────────────────────
async function doSearch(query) {
  if (!query.trim()) { showWelcome(); return; }
  showLoader();
  searchStart = Date.now();
  const { success, results: res } = await msg('SEARCH', { query, limit: 25 });
  if (success) renderList(res, query);
}

searchInput.addEventListener('input', () => {
  const q = searchInput.value;
  clearBtn.classList.toggle('visible', q.length > 0);
  clearTimeout(searchTimer);
  if (!q.trim()) { showWelcome(); return; }
  searchTimer = setTimeout(() => doSearch(q), 150);
});

clearBtn.addEventListener('click', () => {
  searchInput.value = '';
  clearBtn.classList.remove('visible');
  showWelcome();
  searchInput.focus();
});

// ─── Tabs ──────────────────────────────────────────────────────────────────────
async function switchTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));

  if (tab === 'search') {
    showWelcome();
    searchInput.focus();
    return;
  }

  showLoader();

  if (tab === 'recent') {
    const { success, results: res } = await msg('GET_RECENT');
    if (success) renderList(res, '', 'Recently Added');
    else showWelcome();
  } else if (tab === 'frequent') {
    const { success, results: res } = await msg('GET_FREQUENT');
    if (success && res?.length) renderList(res, '', 'Most Visited');
    else showNoVisits();
  }
}

document.querySelectorAll('.tab').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// ─── Keyboard ─────────────────────────────────────────────────────────────────
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (searchInput.value) {
      searchInput.value = '';
      clearBtn.classList.remove('visible');
      showWelcome();
    } else {
      window.close();
    }
    return;
  }

  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (focusedIdx < results.length - 1) {
      setFocus(focusedIdx + 1);
    }
    return;
  }

  if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (focusedIdx > 0) {
      setFocus(focusedIdx - 1);
    } else {
      focusedIdx = -1;
      document.querySelectorAll('.card').forEach(c => c.classList.remove('focused'));
      searchInput.focus();
    }
    return;
  }

  if (e.key === 'Enter') {
    if (focusedIdx >= 0 && results[focusedIdx]) {
      openUrl(results[focusedIdx].url, e.metaKey || e.ctrlKey);
    }
    return;
  }

  // Tab switching shortcuts
  if (e.key === '1' && e.altKey) { switchTab('search');   e.preventDefault(); return; }
  if (e.key === '2' && e.altKey) { switchTab('recent');   e.preventDefault(); return; }
  if (e.key === '3' && e.altKey) { switchTab('frequent'); e.preventDefault(); return; }
});

// ─── Sync / Enrich buttons ─────────────────────────────────────────────────────
syncBtn.addEventListener('click', async () => {
  syncBtn.classList.add('loading');
  syncBtn.disabled = true;
  const { success, count } = await msg('REBUILD_INDEX');
  syncBtn.classList.remove('loading');
  syncBtn.disabled = false;
  if (success) {
    counterVal.textContent = count;
    showToast(`${ICONS.check} Indexed ${count} bookmarks`);
  }
});

enrichBtn.addEventListener('click', async () => {
  enrichBtn.style.opacity = '0.5';
  const { success, enriched } = await msg('ENRICH_CURRENT_TAB');
  enrichBtn.style.opacity = '1';
  if (enriched) showToast(`${ICONS.check} Page content indexed`);
  else if (success) showToast(`${ICONS.bookmark} Not a bookmarked page`);
  else showToast(`⚠ Could not index this page`);
});

// ─── Init ─────────────────────────────────────────────────────────────────────
(async function init() {
  const { success, total } = await msg('GET_STATS');
  if (success) counterVal.textContent = total;
  showWelcome();
  searchInput.focus();
})();
