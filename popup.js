const maxListingsInput = document.getElementById("maxListings");
const maxDepthInput = document.getElementById("maxDepth");
const maxPagesInput = document.getElementById("maxPages");
const sameHostOnlyInput = document.getElementById("sameHostOnly");
const startButton = document.getElementById("startButton");
const stopButton = document.getElementById("stopButton");
const exportButton = document.getElementById("exportButton");
const clearButton = document.getElementById("clearButton");
const statusText = document.getElementById("statusText");
const listingCount = document.getElementById("listingCount");
const emailCount = document.getElementById("emailCount");
const updatedAt = document.getElementById("updatedAt");
const logOutput = document.getElementById("logOutput");

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function renderState(state) {
  const scraperState = state?.scraperState ?? {};
  const results = scraperState.results ?? [];
  const listingsWithEmails = results.filter((item) => (item.emails ?? []).length > 0).length;
  const logs = scraperState.logs ?? [];

  statusText.textContent = scraperState.status ?? "Idle";
  listingCount.textContent = String(results.length);
  emailCount.textContent = String(listingsWithEmails);
  updatedAt.textContent = scraperState.updatedAt
    ? new Date(scraperState.updatedAt).toLocaleTimeString()
    : "Never";
  logOutput.textContent = logs.join("\n") || "No activity yet.";
}

async function refreshState() {
  const state = await chrome.storage.local.get("scraperState");
  renderState(state);
}

function appendLogPreview(message) {
  const current = logOutput.textContent === "No activity yet." ? "" : logOutput.textContent;
  logOutput.textContent = [current, message].filter(Boolean).join("\n");
}

async function sendStart() {
  const tab = await getActiveTab();

  if (!tab?.id || !tab.url?.startsWith("https://www.google.com/maps/")) {
    appendLogPreview("Open a Google Maps results page in the active tab first.");
    return;
  }

  const options = {
    maxListings: Number(maxListingsInput.value),
    crawl: {
      maxDepth: Number(maxDepthInput.value),
      maxPages: Number(maxPagesInput.value),
      sameHostOnly: sameHostOnlyInput.checked
    }
  };

  await chrome.runtime.sendMessage({
    type: "START_SCRAPE",
    tabId: tab.id,
    options
  });

  await refreshState();
}

async function sendStop() {
  await chrome.runtime.sendMessage({ type: "STOP_SCRAPE" });
  await refreshState();
}

async function exportCsv() {
  await chrome.runtime.sendMessage({ type: "EXPORT_CSV" });
  await refreshState();
}

async function clearResults() {
  await chrome.runtime.sendMessage({ type: "CLEAR_RESULTS" });
  await refreshState();
}

startButton.addEventListener("click", sendStart);
stopButton.addEventListener("click", sendStop);
exportButton.addEventListener("click", exportCsv);
clearButton.addEventListener("click", clearResults);

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.scraperState) {
    renderState({ scraperState: changes.scraperState.newValue });
  }
});

refreshState();
