let stopRequested = false;
let runToken = 0;

const SELECTORS = {
  feed: 'div[role="feed"]',
  resultsLinks: 'a[href*="/maps/place/"]',
  detailHeading: "h1",
  detailButtons: 'button[data-item-id], a[data-item-id]',
  addressButton: 'button[data-item-id*="address"], button[aria-label*="Address"], div[aria-label*="Address"] button',
  websiteButton: 'a[data-item-id="authority"], a[aria-label*="Website"]',
  phoneButton: 'button[data-item-id*="phone"], button[aria-label*="Phone"]',
  categoryButton: 'button[jsaction*="pane.rating.category"], button[aria-label*="category"]'
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function textFromNode(node) {
  return node?.innerText?.trim() || node?.textContent?.trim() || "";
}

function getPlaceIdFromUrl(url) {
  const match = url.match(/!1s(0x[^!]+)!/);
  if (match) {
    return match[1];
  }

  return new URL(url, location.href).pathname;
}

function dedupeBy(items, keyFn) {
  const seen = new Set();
  return items.filter((item) => {
    const key = keyFn(item);
    if (!key || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function getFeed() {
  return document.querySelector(SELECTORS.feed);
}

function collectListingAnchors() {
  const feed = getFeed();
  const scope = feed ?? document;
  const links = [...scope.querySelectorAll(SELECTORS.resultsLinks)]
    .map((anchor) => ({
      name: anchor.getAttribute("aria-label") || textFromNode(anchor),
      url: anchor.href,
      placeId: getPlaceIdFromUrl(anchor.href),
      element: anchor
    }))
    .filter((item) => item.url.includes("/maps/place/"));

  return dedupeBy(links, (item) => item.placeId);
}

async function scrollResultsUntil(targetCount) {
  const feed = getFeed();
  if (!feed) {
    throw new Error("Could not find the Google Maps results feed.");
  }

  let stalePasses = 0;
  let lastCount = 0;

  while (!stopRequested) {
    const listings = collectListingAnchors();
    if (listings.length >= targetCount) {
      return listings.slice(0, targetCount);
    }

    feed.scrollTop = feed.scrollHeight;
    await sleep(1600);

    const nextCount = collectListingAnchors().length;
    if (nextCount === lastCount) {
      stalePasses += 1;
    } else {
      stalePasses = 0;
      lastCount = nextCount;
    }

    if (stalePasses >= 4) {
      return collectListingAnchors();
    }
  }

  return collectListingAnchors();
}

async function openListing(anchor) {
  anchor.element.scrollIntoView({ behavior: "smooth", block: "center" });
  await sleep(400);
  anchor.element.click();
  await sleep(2200);
}

function findLabeledValue(matchers) {
  const buttons = [...document.querySelectorAll(SELECTORS.detailButtons)];

  for (const node of buttons) {
    const itemId = node.getAttribute("data-item-id") || "";
    const aria = node.getAttribute("aria-label") || "";
    const text = textFromNode(node);
    const haystack = `${itemId} ${aria} ${text}`.toLowerCase();

    if (matchers.some((matcher) => haystack.includes(matcher))) {
      return {
        text,
        href: node.href || "",
        itemId
      };
    }
  }

  return null;
}

function extractDetailData(url) {
  const heading = document.querySelector(SELECTORS.detailHeading);
  const address = findLabeledValue(["address"]);
  const website = findLabeledValue(["authority", "website"]);
  const phone = findLabeledValue(["phone", "tel"]);
  const categoryNode = document.querySelector(SELECTORS.categoryButton);
  const category = textFromNode(categoryNode);

  const reviewText = document.body.innerText;
  const ratingMatch = reviewText.match(/([0-5]\.\d)\s*\(\s*([\d,]+)\s*\)/);

  return {
    name: textFromNode(heading),
    category,
    rating: ratingMatch?.[1] || "",
    reviews: ratingMatch?.[2] || "",
    address: address?.text || "",
    phone: phone?.text || "",
    website: website?.href || "",
    url
  };
}

async function crawlWebsiteIfPresent(url, options) {
  if (!url) {
    return { emails: [], phones: [], founders: [], crawledPages: [] };
  }

  return chrome.runtime.sendMessage({
    type: "CRAWL_WEBSITE",
    url,
    options
  });
}

async function reportProgress(payload) {
  await chrome.runtime.sendMessage({
    type: "SCRAPE_PROGRESS",
    ...payload
  });
}

async function reportCompletion(status, log) {
  await chrome.runtime.sendMessage({
    type: "SCRAPE_COMPLETE",
    status,
    log
  });
}

async function runScraper(options) {
  stopRequested = false;
  const currentRun = ++runToken;
  const maxListings = Math.max(1, Number(options.maxListings ?? 50));

  await reportProgress({
    status: "Scrolling results",
    log: `Collecting up to ${maxListings} listings from the current Google Maps results page.`
  });

  let listings = [];

  try {
    listings = await scrollResultsUntil(maxListings);
  } catch (error) {
    await reportCompletion("Failed", error.message);
    return;
  }

  await reportProgress({
    status: "Processing listings",
    log: `Captured ${listings.length} listing links. Opening detail panes now.`
  });

  for (let index = 0; index < listings.length; index += 1) {
    if (stopRequested || currentRun !== runToken) {
      break;
    }

    const listing = listings[index];

    try {
      await openListing(listing);
      const detail = extractDetailData(listing.url);
      const crawlResult = await crawlWebsiteIfPresent(detail.website, options.crawl ?? {});

      await reportProgress({
        status: `Processed ${index + 1}/${listings.length}`,
        log: `Processed ${detail.name || listing.name || listing.placeId}`,
        result: {
          placeId: listing.placeId,
          ...detail,
          emails: crawlResult.emails ?? [],
          websitePhones: crawlResult.phones ?? [],
          founderName: (crawlResult.founders ?? [])[0] ?? "",
          founderNames: crawlResult.founders ?? [],
          crawledPages: crawlResult.crawledPages ?? []
        }
      });
    } catch (error) {
      await reportProgress({
        status: `Processed ${index + 1}/${listings.length}`,
        log: `Failed to process a listing: ${error.message}`,
        result: {
          placeId: listing.placeId,
          name: listing.name,
          url: listing.url,
          emails: [],
          websitePhones: [],
          founderName: "",
          founderNames: [],
          error: error.message
        }
      });
    }
  }

  const status = stopRequested ? "Stopped" : "Completed";
  await reportCompletion(status, stopRequested ? "Extraction stopped by user." : "Extraction finished.");
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === "RUN_MAPS_SCRAPER") {
    void runScraper(message.options ?? {});
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "STOP_MAPS_SCRAPER") {
    stopRequested = true;
    sendResponse({ ok: true });
    return true;
  }

  return false;
});
