const EMAIL_REGEX = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const HREF_REGEX = /href\s*=\s*["']([^"'#]+)["']/gi;
const PHONE_REGEX = /(?:\+?\d[\d\s().-]{7,}\d)/g;
const SCRIPT_JSON_LD_REGEX = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
const FOUNDER_LINE_REGEX =
  /(?:founder|co-founder|cofounder|owner|ceo|chief executive officer|president|principal)\s*[:\-]\s*([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,3})/g;
const NAME_BEFORE_TITLE_REGEX =
  /\b([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){1,3})\s*,\s*(?:founder|co-founder|cofounder|owner|ceo|chief executive officer|president|principal)\b/g;
const INVALID_FOUNDER_TOKENS = new Set([
  "home",
  "contact",
  "about",
  "team",
  "services",
  "privacy policy",
  "terms",
  "support",
  "learn more"
]);
const DEFAULT_STATE = {
  running: false,
  stopRequested: false,
  status: "Idle",
  logs: [],
  results: [],
  updatedAt: null,
  activeTabId: null
};

let scraperState = { ...DEFAULT_STATE };

async function syncState(patch = {}) {
  scraperState = {
    ...scraperState,
    ...patch,
    updatedAt: new Date().toISOString()
  };
  await chrome.storage.local.set({ scraperState });
}

async function log(message) {
  const logs = [...scraperState.logs, `[${new Date().toLocaleTimeString()}] ${message}`].slice(-200);
  await syncState({ logs });
}

function normalizeEmail(value) {
  return value.replace(/^mailto:/i, "").trim().replace(/[),.;]+$/, "").toLowerCase();
}

function extractEmails(text) {
  return [...new Set((text.match(EMAIL_REGEX) ?? []).map(normalizeEmail))];
}

function extractPhones(text) {
  return [...new Set((text.match(PHONE_REGEX) ?? []).map((value) => value.trim()))];
}

function normalizeUrl(rawUrl, baseUrl) {
  try {
    const parsed = new URL(rawUrl, baseUrl);

    if (!["http:", "https:"].includes(parsed.protocol)) {
      return null;
    }

    parsed.hash = "";
    return parsed.toString();
  } catch (_error) {
    return null;
  }
}

function normalizePersonName(value) {
  const cleaned = value
    .replace(/\s+/g, " ")
    .replace(/[|/\\]+/g, " ")
    .trim()
    .replace(/[),.;:]+$/, "");

  if (!cleaned) {
    return "";
  }

  const normalized = cleaned
    .split(" ")
    .map((word) => (word.length <= 3 ? word : word[0].toUpperCase() + word.slice(1).toLowerCase()))
    .join(" ");

  const lower = normalized.toLowerCase();
  if (INVALID_FOUNDER_TOKENS.has(lower)) {
    return "";
  }

  return normalized;
}

function addFounder(founders, value) {
  const normalized = normalizePersonName(value);
  if (!normalized) {
    return;
  }

  const words = normalized.split(/\s+/);
  if (words.length < 2 || words.length > 5) {
    return;
  }

  founders.add(normalized);
}

function collectFoundersFromJsonValue(value, founders) {
  if (!value) {
    return;
  }

  if (typeof value === "string") {
    addFounder(founders, value);
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item) => collectFoundersFromJsonValue(item, founders));
    return;
  }

  if (typeof value === "object") {
    if (typeof value.name === "string") {
      addFounder(founders, value.name);
    }

    for (const nestedValue of Object.values(value)) {
      collectFoundersFromJsonValue(nestedValue, founders);
    }
  }
}

function extractFounderNames(text) {
  const founders = new Set();
  const limitedText = text.slice(0, 250000);

  for (const scriptMatch of limitedText.matchAll(SCRIPT_JSON_LD_REGEX)) {
    try {
      const parsed = JSON.parse(scriptMatch[1].trim());
      const collectFromNode = (node) => {
        if (!node || typeof node !== "object") {
          return;
        }

        if (node.founder) {
          collectFoundersFromJsonValue(node.founder, founders);
        }

        if (node.employee || node.member || node.organizer) {
          const people = [node.employee, node.member, node.organizer];
          for (const personNode of people) {
            if (personNode && typeof personNode === "object") {
              const title = String(personNode.jobTitle || "").toLowerCase();
              if (/(founder|owner|ceo|president|principal)/.test(title)) {
                collectFoundersFromJsonValue(personNode, founders);
              }
            }
          }
        }
      };

      if (Array.isArray(parsed)) {
        parsed.forEach(collectFromNode);
      } else {
        collectFromNode(parsed);
      }
    } catch (_error) {
      // Ignore malformed JSON-LD blocks.
    }
  }

  for (const match of limitedText.matchAll(FOUNDER_LINE_REGEX)) {
    addFounder(founders, match[1]);
  }

  for (const match of limitedText.matchAll(NAME_BEFORE_TITLE_REGEX)) {
    addFounder(founders, match[1]);
  }

  return [...founders];
}

function scoreLink(url) {
  const text = url.toLowerCase();
  const signals = ["contact", "about", "team", "staff", "legal", "imprint", "support"];
  return signals.reduce((total, signal) => total + (text.includes(signal) ? 1 : 0), 0);
}

function extractLinks(html, baseUrl, sameHostOnly) {
  const base = new URL(baseUrl);
  const candidates = [];

  for (const match of html.matchAll(HREF_REGEX)) {
    const normalized = normalizeUrl(match[1], baseUrl);
    if (!normalized) {
      continue;
    }

    const url = new URL(normalized);

    if (sameHostOnly && url.host !== base.host) {
      continue;
    }

    candidates.push(normalized);
  }

  return [...new Set(candidates)]
    .sort((left, right) => scoreLink(right) - scoreLink(left))
    .slice(0, 25);
}

async function fetchText(url) {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  return response.text();
}

async function crawlWebsite(startUrl, options) {
  const sameHostOnly = options.sameHostOnly !== false;
  const maxDepth = Math.max(0, Number(options.maxDepth ?? 1));
  const maxPages = Math.max(1, Number(options.maxPages ?? 6));
  const queue = [{ url: startUrl, depth: 0 }];
  const visited = new Set();
  const emails = new Set();
  const phones = new Set();
  const founders = new Set();

  while (queue.length && visited.size < maxPages) {
    if (scraperState.stopRequested) {
      break;
    }

    const current = queue.shift();
    if (!current || visited.has(current.url)) {
      continue;
    }

    visited.add(current.url);

    try {
      const html = await fetchText(current.url);
      extractEmails(html).forEach((email) => emails.add(email));
      extractPhones(html).forEach((phone) => phones.add(phone));
      extractFounderNames(html).forEach((name) => founders.add(name));

      if (current.depth >= maxDepth) {
        continue;
      }

      for (const nextUrl of extractLinks(html, current.url, sameHostOnly)) {
        if (!visited.has(nextUrl) && queue.length + visited.size < maxPages * 3) {
          queue.push({ url: nextUrl, depth: current.depth + 1 });
        }
      }
    } catch (error) {
      await log(`Crawl failed for ${current.url}: ${error.message}`);
    }
  }

  return {
    emails: [...emails],
    phones: [...phones],
    founders: [...founders],
    crawledPages: [...visited]
  };
}

function toCsvValue(value) {
  const text = String(value ?? "");
  const escaped = text.replace(/"/g, "\"\"");
  return `"${escaped}"`;
}

function createCsv(rows) {
  const header = [
    "name",
    "category",
    "rating",
    "reviews",
    "address",
    "phone",
    "website",
    "founder_name",
    "founder_names",
    "emails",
    "website_phones",
    "google_maps_url"
  ];

  const lines = [header.map(toCsvValue).join(",")];

  for (const row of rows) {
    lines.push(
      [
        row.name,
        row.category,
        row.rating,
        row.reviews,
        row.address,
        row.phone,
        row.website,
        row.founderName ?? "",
        (row.founderNames ?? []).join("; "),
        (row.emails ?? []).join("; "),
        (row.websitePhones ?? []).join("; "),
        row.url
      ]
        .map(toCsvValue)
        .join(",")
    );
  }

  return lines.join("\n");
}

async function exportCsv() {
  if (!scraperState.results.length) {
    await log("Nothing to export.");
    return;
  }

  const csv = createCsv(scraperState.results);
  const filename = `maps-leads-${Date.now()}.csv`;
  const dataUrl = `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`;

  await chrome.downloads.download({
    url: dataUrl,
    filename,
    saveAs: true
  });

  await log(`CSV export started: ${filename}`);
}

async function handleStart(tabId, options) {
  await syncState({
    ...DEFAULT_STATE,
    running: true,
    status: "Starting",
    activeTabId: tabId
  });
  await log("Starting Google Maps extraction.");

  try {
    await chrome.tabs.sendMessage(tabId, {
      type: "RUN_MAPS_SCRAPER",
      options
    });
  } catch (error) {
    await syncState({
      running: false,
      status: "Failed"
    });
    await log(`Failed to reach content script: ${error.message}`);
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  void (async () => {
    if (message.type === "START_SCRAPE") {
      await handleStart(message.tabId, message.options);
      sendResponse({ ok: true });
      return;
    }

    if (message.type === "STOP_SCRAPE") {
      await syncState({
        stopRequested: true,
        running: false,
        status: "Stopping"
      });

      if (scraperState.activeTabId) {
        try {
          await chrome.tabs.sendMessage(scraperState.activeTabId, { type: "STOP_MAPS_SCRAPER" });
        } catch (_error) {
          // Ignore tab messaging errors when the content script is already gone.
        }
      }

      await log("Stop requested.");
      sendResponse({ ok: true });
      return;
    }

    if (message.type === "CLEAR_RESULTS") {
      await syncState({ ...DEFAULT_STATE });
      sendResponse({ ok: true });
      return;
    }

    if (message.type === "EXPORT_CSV") {
      await exportCsv();
      sendResponse({ ok: true });
      return;
    }

    if (message.type === "SCRAPE_PROGRESS") {
      const nextResults = message.result
        ? [...scraperState.results.filter((item) => item.placeId !== message.result.placeId), message.result]
        : scraperState.results;

      await syncState({
        status: message.status ?? scraperState.status,
        results: nextResults
      });

      if (message.log) {
        await log(message.log);
      }

      sendResponse({ ok: true });
      return;
    }

    if (message.type === "CRAWL_WEBSITE") {
      const crawlResult = await crawlWebsite(message.url, message.options ?? {});
      sendResponse(crawlResult);
      return;
    }

    if (message.type === "SCRAPE_COMPLETE") {
      await syncState({
        running: false,
        status: message.status ?? "Completed",
        stopRequested: false
      });

      if (message.log) {
        await log(message.log);
      }

      sendResponse({ ok: true });
      return;
    }
  })();

  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  void syncState({ ...DEFAULT_STATE });
});
