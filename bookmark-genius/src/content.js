// content.js — Deep page content extractor

(function () {
  'use strict';

  function extractPageData() {
    const data = {
      title: document.title || '',
      description: '',
      keywords: '',
      ogTitle: '',
      ogDescription: '',
      ogImage: '',
      twitterTitle: '',
      twitterDescription: '',
      h1s: [],
      h2s: [],
      h3s: [],
      bodySnippet: '',
      fullText: '',
      author: '',
      publishDate: '',
      favicon: '',
      lang: document.documentElement.lang || '',
      readingTime: 0,
      pageType: 'article',
      canonicalUrl: '',
      structuredData: [],
    };

    // Favicon — try multiple sources
    const faviconSelectors = [
      'link[rel="icon"][sizes="32x32"]',
      'link[rel="icon"][sizes="16x16"]',
      'link[rel="shortcut icon"]',
      'link[rel="icon"]',
      'link[rel="apple-touch-icon"]',
    ];
    for (const sel of faviconSelectors) {
      const el = document.querySelector(sel);
      if (el?.href) { data.favicon = el.href; break; }
    }
    if (!data.favicon) data.favicon = `${location.origin}/favicon.ico`;

    // Canonical URL
    const canonical = document.querySelector('link[rel="canonical"]');
    if (canonical) data.canonicalUrl = canonical.href;

    // Meta tags — comprehensive sweep
    for (const meta of document.querySelectorAll('meta')) {
      const name = (meta.name || '').toLowerCase().trim();
      const prop = (meta.getAttribute('property') || '').toLowerCase().trim();
      const content = (meta.content || '').trim();
      if (!content) continue;

      if (name === 'description') data.description = content;
      else if (name === 'keywords') data.keywords = content;
      else if (name === 'author') data.author = content;
      else if (name === 'article:author') data.author = data.author || content;
      else if (name === 'article:published_time') data.publishDate = content;
      else if (name === 'twitter:title') data.twitterTitle = content;
      else if (name === 'twitter:description') data.twitterDescription = content;
      else if (prop === 'og:title') data.ogTitle = content;
      else if (prop === 'og:description') data.ogDescription = content;
      else if (prop === 'og:image') data.ogImage = content;
      else if (prop === 'og:type') data.pageType = content;
      else if (prop === 'article:published_time') data.publishDate = data.publishDate || content;
    }

    // Structured data (JSON-LD)
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const json = JSON.parse(script.textContent);
        const obj = Array.isArray(json) ? json[0] : json;
        if (obj?.name) data.structuredData.push(obj.name);
        if (obj?.headline) data.structuredData.push(obj.headline);
        if (obj?.description) data.structuredData.push(obj.description);
        if (obj?.author?.name) data.author = data.author || obj.author.name;
        if (obj?.datePublished) data.publishDate = data.publishDate || obj.datePublished;
      } catch (_) {}
    }

    // Headings
    data.h1s = [...document.querySelectorAll('h1')].map(h => h.textContent.trim()).filter(Boolean).slice(0, 3);
    data.h2s = [...document.querySelectorAll('h2')].map(h => h.textContent.trim()).filter(Boolean).slice(0, 6);
    data.h3s = [...document.querySelectorAll('h3')].map(h => h.textContent.trim()).filter(Boolean).slice(0, 8);

    // Body text — smart extraction
    const contentSelectors = [
      'article', 'main', '[role="main"]', '.post-content', '.article-body',
      '.entry-content', '.content', '#content', '.prose', '.markdown-body'
    ];

    let contentEl = null;
    for (const sel of contentSelectors) {
      contentEl = document.querySelector(sel);
      if (contentEl) break;
    }
    if (!contentEl) contentEl = document.body;

    const clone = contentEl.cloneNode(true);
    for (const tag of clone.querySelectorAll(
      'script,style,nav,footer,header,aside,form,iframe,noscript,.ad,.ads,.advertisement,[aria-hidden="true"]'
    )) tag.remove();

    const rawText = (clone.innerText || clone.textContent || '').replace(/\s+/g, ' ').trim();
    data.fullText = rawText.slice(0, 5000); // store more for better search
    data.bodySnippet = rawText.slice(0, 500);

    const wordCount = rawText.split(/\s+/).length;
    data.readingTime = Math.max(1, Math.ceil(wordCount / 200));

    return data;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'EXTRACT_PAGE_DATA') {
      try {
        sendResponse({ success: true, data: extractPageData() });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
    }
    return true;
  });
})();
