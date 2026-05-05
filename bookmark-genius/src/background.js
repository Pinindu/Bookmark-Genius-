// background.js — BM25 search engine + smart bookmark indexer

'use strict';

const STORAGE_KEY = 'bgIndex_v3';

// ─── Stop words (for better precision) ──────────────────────────────────────
const STOP_WORDS = new Set([
  'a','an','and','are','as','at','be','been','by','do','for','from',
  'has','have','he','in','is','it','its','of','on','or','that','the',
  'this','to','was','were','will','with','you','your','we','our','their',
  'but','not','what','which','who','how','when','where','all','can','had',
  'her','him','his','my','no','so','up','if','about','into','than','then',
  'they','them','there','these','those','also','just','like','more','over',
  'only','some','such','other','after','before','each','few','between',
  'through','during','without','within','along','following','across',
  'behind','beyond','plus','except','until','would','could','should',
  'may','might','shall','must','get','got','let','way','new','one','two',
  'use','used','using','make','made','makes','take','made','give','given',
  'go','goes','going','gone','come','came','see','seen','look','looking',
  'say','said','says','know','known','think','thought','want','wanted',
  'need','needs','needed','find','found','found','help','helps','helped',
]);

// ─── BM25 Parameters ─────────────────────────────────────────────────────────
const BM25_K1 = 1.5;  // term frequency saturation
const BM25_B  = 0.75; // length normalization

// ─── Index Structure ──────────────────────────────────────────────────────────
// index.entries[id] = { id, url, title, ..., tokens: {term: freq}, docLen }
// index.idf[term]   = idf score (computed at query time from entry count)
// index.avgDocLen   = average document length

async function getIndex() {
  const r = await chrome.storage.local.get(STORAGE_KEY);
  return r[STORAGE_KEY] || { entries: {}, avgDocLen: 0, totalDocs: 0, lastSync: 0 };
}

async function saveIndex(idx) {
  await chrome.storage.local.set({ [STORAGE_KEY]: idx });
}

// ─── Tokenizer ────────────────────────────────────────────────────────────────
function tokenize(text, includeNgrams = false) {
  if (!text) return [];
  const tokens = text.toLowerCase()
    .replace(/[''`]/g, '')
    .replace(/[^a-z0-9\s\-]/g, ' ')
    .split(/[\s\-]+/)
    .filter(t => t.length > 1 && !STOP_WORDS.has(t));

  if (!includeNgrams) return tokens;

  // Add bigrams for better phrase matching
  const bigrams = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    bigrams.push(`${tokens[i]}_${tokens[i+1]}`);
  }
  return [...tokens, ...bigrams];
}

// Weighted tokenization: title tokens get multiplied, body tokens appear once
function buildDocTokens(entry) {
  const tf = {};

  function addTokens(text, weight) {
    const tokens = tokenize(text, weight > 1); // ngrams only for weighted fields
    for (const t of tokens) {
      tf[t] = (tf[t] || 0) + weight;
    }
  }

  // Priority weights
  addTokens(entry.title, 8);
  addTokens(entry.ogTitle, 6);
  addTokens(entry.h1s?.join(' '), 5);
  addTokens(entry.h2s?.join(' '), 3);
  addTokens(entry.h3s?.join(' '), 2);
  addTokens(entry.description, 4);
  addTokens(entry.ogDescription, 3);
  addTokens(entry.keywords, 4);
  addTokens(entry.author, 2);
  addTokens(entry.fullText || entry.bodySnippet, 1);
  addTokens(entry.folder, 3);
  addTokens(entry.structuredData?.join(' '), 2);

  // URL path tokens
  try {
    const u = new URL(entry.url);
    const pathTokens = u.pathname.split(/[\/\-_\.]+/).filter(t => t.length > 2);
    for (const t of pathTokens) addTokens(t, 3);
    addTokens(u.hostname.replace(/^www\./, ''), 4);
  } catch (_) {}

  return tf;
}

function docLength(tf) {
  return Object.values(tf).reduce((a, b) => a + b, 0);
}

// ─── BM25 Scoring ─────────────────────────────────────────────────────────────
function bm25Score(tf, docLen, avgDocLen, idf) {
  let score = 0;
  for (const [term, termIdf] of Object.entries(idf)) {
    const termFreq = tf[term] || 0;
    if (termFreq === 0) continue;
    const numerator = termFreq * (BM25_K1 + 1);
    const denominator = termFreq + BM25_K1 * (1 - BM25_B + BM25_B * (docLen / avgDocLen));
    score += termIdf * (numerator / denominator);
  }
  return score;
}

// Compute IDF for query terms across all documents
function computeIDF(queryTerms, entries) {
  const N = Object.keys(entries).length;
  if (N === 0) return {};
  const idf = {};
  for (const term of queryTerms) {
    let df = 0;
    for (const e of Object.values(entries)) {
      if (e.tokens && e.tokens[term] !== undefined) df++;
    }
    // BM25 IDF formula with smoothing
    idf[term] = Math.log((N - df + 0.5) / (df + 0.5) + 1);
  }
  return idf;
}

// ─── Search ───────────────────────────────────────────────────────────────────
async function search(query, limit = 20) {
  if (!query.trim()) return [];

  const idx = await getIndex();
  const entries = idx.entries;
  const N = Object.keys(entries).length;
  if (N === 0) return [];

  const rawTokens = tokenize(query, true);
  if (!rawTokens.length) return [];

  // Also include the raw query as a phrase signal
  const queryPhrase = query.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').trim();
  const queryWords  = queryPhrase.split(/\s+/).filter(w => w.length > 1);

  const avgDocLen = idx.avgDocLen || 100;
  const idf = computeIDF(rawTokens, entries);

  const results = [];

  for (const entry of Object.values(entries)) {
    if (!entry.tokens) continue;

    let score = bm25Score(entry.tokens, entry.docLen || 1, avgDocLen, idf);
    if (score <= 0) continue;

    // ── Bonus signals ──

    // Exact phrase in title/description (high value)
    const titleLower = (entry.title || '').toLowerCase();
    const descLower  = (entry.description || entry.ogDescription || '').toLowerCase();
    const bodyLower  = (entry.fullText || entry.bodySnippet || '').toLowerCase();
    const urlLower   = (entry.url || '').toLowerCase();

    if (queryPhrase.length > 2) {
      if (titleLower.includes(queryPhrase)) score += 20;
      if (descLower.includes(queryPhrase))  score += 10;
      if (bodyLower.includes(queryPhrase))  score += 5;
      if (urlLower.includes(queryPhrase))   score += 8;
    }

    // All query words present in title
    const allInTitle = queryWords.every(w => titleLower.includes(w));
    if (allInTitle) score += 15;

    // Title starts with query
    if (titleLower.startsWith(queryPhrase)) score += 12;

    // Recency signal
    const daysSince = (Date.now() - (entry.dateAdded || 0)) / 86400000;
    if (daysSince < 3)   score *= 1.15;
    else if (daysSince < 14) score *= 1.08;
    else if (daysSince < 60) score *= 1.03;

    // Visit frequency signal
    const visits = entry.visitCount || 0;
    score += Math.log1p(visits) * 2;

    // Enriched content bonus
    if (entry.fullText && entry.fullText.length > 200) score *= 1.05;

    // Coverage: how many query terms are present
    const coverage = rawTokens.filter(t => entry.tokens[t]).length / rawTokens.length;
    score *= (0.5 + 0.5 * coverage);

    results.push({ ...entry, _score: score });
  }

  return results
    .sort((a, b) => b._score - a._score)
    .slice(0, limit);
}

// ─── Index a bookmark entry ───────────────────────────────────────────────────
function buildEntry(bm) {
  return {
    id: bm.id,
    url: bm.url || '',
    title: bm.title || '',
    dateAdded: bm.dateAdded || Date.now(),
    folder: '',
    description: '', ogTitle: '', ogDescription: '', ogImage: '',
    h1s: [], h2s: [], h3s: [], keywords: '', author: '',
    fullText: '', bodySnippet: '', structuredData: [],
    favicon: '',
    readingTime: 0,
    visitCount: 0,
    lastVisited: 0,
    tokens: {},
    docLen: 0,
    indexedAt: Date.now(),
  };
}

function reindex(entry) {
  entry.tokens = buildDocTokens(entry);
  entry.docLen = docLength(entry.tokens);
}

function recomputeAvg(idx) {
  const entries = Object.values(idx.entries);
  if (!entries.length) { idx.avgDocLen = 0; return; }
  idx.avgDocLen = entries.reduce((s, e) => s + (e.docLen || 0), 0) / entries.length;
  idx.totalDocs = entries.length;
}

// ─── Build full index ─────────────────────────────────────────────────────────
async function buildFullIndex() {
  const tree = await chrome.bookmarks.getTree();
  const all = [];

  function walk(nodes, folderName = '') {
    for (const n of nodes) {
      if (n.url) all.push({ ...n, folderName });
      if (n.children) walk(n.children, n.title || folderName);
    }
  }
  walk(tree);

  const idx = await getIndex();

  // Remove stale
  const liveIds = new Set(all.map(b => b.id));
  for (const id of Object.keys(idx.entries)) {
    if (!liveIds.has(id)) delete idx.entries[id];
  }

  // Add new
  for (const bm of all) {
    if (!bm.url || !bm.url.startsWith('http')) continue;
    if (!idx.entries[bm.id]) {
      const entry = buildEntry(bm);
      entry.folder = bm.folderName || '';
      reindex(entry);
      idx.entries[bm.id] = entry;
    } else {
      // Ensure folder is updated
      idx.entries[bm.id].folder = bm.folderName || idx.entries[bm.id].folder;
    }
  }

  recomputeAvg(idx);
  idx.lastSync = Date.now();
  await saveIndex(idx);
  return idx;
}

// ─── Enrich with extracted content ───────────────────────────────────────────
async function enrich(bookmarkId, data) {
  const idx = await getIndex();
  const entry = idx.entries[bookmarkId];
  if (!entry) return;

  Object.assign(entry, {
    description:     data.description     || entry.description,
    ogTitle:         data.ogTitle         || entry.ogTitle,
    ogDescription:   data.ogDescription   || entry.ogDescription,
    ogImage:         data.ogImage         || entry.ogImage,
    h1s:             data.h1s?.length     ? data.h1s : entry.h1s,
    h2s:             data.h2s?.length     ? data.h2s : entry.h2s,
    h3s:             data.h3s?.length     ? data.h3s : entry.h3s,
    keywords:        data.keywords        || entry.keywords,
    author:          data.author          || entry.author,
    fullText:        data.fullText        || entry.fullText,
    bodySnippet:     data.bodySnippet     || entry.bodySnippet,
    structuredData:  data.structuredData?.length ? data.structuredData : entry.structuredData,
    favicon:         data.favicon         || entry.favicon,
    readingTime:     data.readingTime     || entry.readingTime,
    indexedAt:       Date.now(),
  });
  if (!entry.title && data.title) entry.title = data.title;

  reindex(entry);
  recomputeAvg(idx);
  await saveIndex(idx);
}

// ─── Bookmark event listeners ─────────────────────────────────────────────────
chrome.bookmarks.onCreated.addListener(async (id, bm) => {
  if (!bm.url?.startsWith('http')) return;
  const idx = await getIndex();
  const entry = buildEntry(bm);

  // Get folder
  try {
    if (bm.parentId) {
      const [parent] = await chrome.bookmarks.get(bm.parentId);
      entry.folder = parent.title || '';
    }
  } catch (_) {}

  reindex(entry);
  idx.entries[id] = entry;
  recomputeAvg(idx);
  await saveIndex(idx);

  // Enrich from active tab after 2s
  setTimeout(async () => {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.url === bm.url) {
        const res = await chrome.tabs.sendMessage(tab.id, { type: 'EXTRACT_PAGE_DATA' });
        if (res?.success) await enrich(id, res.data);
      }
    } catch (_) {}
  }, 2000);
});

chrome.bookmarks.onRemoved.addListener(async (id) => {
  const idx = await getIndex();
  if (idx.entries[id]) {
    delete idx.entries[id];
    recomputeAvg(idx);
    await saveIndex(idx);
  }
});

chrome.bookmarks.onChanged.addListener(async (id, info) => {
  const idx = await getIndex();
  if (!idx.entries[id]) return;
  if (info.title) idx.entries[id].title = info.title;
  if (info.url)   idx.entries[id].url   = info.url;
  reindex(idx.entries[id]);
  recomputeAvg(idx);
  await saveIndex(idx);
});

// Tab visit tracking + passive enrichment
chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (info.status !== 'complete' || !tab.url?.startsWith('http')) return;

  const idx = await getIndex();
  const entry = Object.values(idx.entries).find(e => e.url === tab.url);
  if (!entry) return;

  entry.visitCount = (entry.visitCount || 0) + 1;
  entry.lastVisited = Date.now();

  if (!entry.fullText) {
    setTimeout(async () => {
      try {
        const res = await chrome.tabs.sendMessage(tabId, { type: 'EXTRACT_PAGE_DATA' });
        if (res?.success) await enrich(entry.id, res.data);
      } catch (_) {}
    }, 1500);
  } else {
    reindex(entry);
    recomputeAvg(idx);
    await saveIndex(idx);
  }
});

// ─── Message handler ──────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  switch (msg.type) {
    case 'SEARCH':
      search(msg.query, msg.limit || 20)
        .then(r => sendResponse({ success: true, results: r }))
        .catch(e => sendResponse({ success: false, error: e.message }));
      return true;

    case 'GET_STATS':
      getIndex().then(idx => {
        const entries = Object.values(idx.entries);
        sendResponse({
          success: true,
          total: entries.length,
          enriched: entries.filter(e => e.fullText).length,
          lastSync: idx.lastSync,
        });
      });
      return true;

    case 'REBUILD_INDEX':
      buildFullIndex()
        .then(idx => sendResponse({ success: true, count: Object.keys(idx.entries).length }))
        .catch(e => sendResponse({ success: false, error: e.message }));
      return true;

    case 'GET_RECENT':
      getIndex().then(idx => {
        const r = Object.values(idx.entries)
          .filter(e => e.url)
          .sort((a, b) => (b.dateAdded || 0) - (a.dateAdded || 0))
          .slice(0, 10);
        sendResponse({ success: true, results: r });
      });
      return true;

    case 'GET_FREQUENT':
      getIndex().then(idx => {
        const r = Object.values(idx.entries)
          .filter(e => e.visitCount > 0)
          .sort((a, b) => (b.visitCount || 0) - (a.visitCount || 0))
          .slice(0, 10);
        sendResponse({ success: true, results: r });
      });
      return true;

    case 'ENRICH_CURRENT_TAB':
      chrome.tabs.query({ active: true, currentWindow: true }, async ([tab]) => {
        if (!tab) return sendResponse({ success: false });
        try {
          const res = await chrome.tabs.sendMessage(tab.id, { type: 'EXTRACT_PAGE_DATA' });
          if (!res?.success) return sendResponse({ success: false });
          const bms = await chrome.bookmarks.search({ url: tab.url });
          if (!bms.length) return sendResponse({ success: true, enriched: false });
          await enrich(bms[0].id, res.data);
          sendResponse({ success: true, enriched: true });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      });
      return true;
  }
});

// ─── Init ─────────────────────────────────────────────────────────────────────
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === 'install' || reason === 'update') {
    await buildFullIndex();
  }
});
