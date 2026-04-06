# Maps Lead Extractor

Chrome-compatible Manifest V3 extension that:

1. Runs on an open Google Maps search results page.
2. Scrolls the results feed to load more businesses.
3. Opens each listing and extracts visible business data.
4. Crawls the listing website for emails, phone numbers, and likely founder names.
5. Exports the collected dataset as CSV.

## What It Extracts

- Business name
- Category
- Rating
- Review count
- Address
- Google Maps phone
- Website
- Founder name (best match)
- Founder names discovered on the website crawl
- Emails discovered on the website crawl
- Phone numbers discovered on the website crawl
- Google Maps listing URL

## Files

- `manifest.json`: Extension manifest and permissions.
- `popup.html`, `popup.css`, `popup.js`: Control panel UI.
- `content.js`: Google Maps automation and listing extraction.
- `background.js`: Job state, website crawling, and CSV export.

## Install

1. Open `chrome://extensions`.
2. Enable `Developer mode`.
3. Click `Load unpacked`.
4. Select this folder: `/home/guri/Scrapper`

## Use

1. Open a Google Maps search results page, for example a search like `restaurants in Austin`.
2. Open the extension popup.
3. Set:
   - `Listings to capture`
   - `Website crawl depth`
   - `Pages per website`
4. Click `Start`.
5. Wait for the status to move to `Completed`.
6. Click `Export CSV`.

## Notes

- Google Maps markup changes often. The content script uses fallback selectors, but it may need selector updates over time.
- Website crawling is intentionally shallow. Default depth `1` and pages `6` are enough for most `contact` and `about` pages.
- The extension only crawls `http` and `https` pages.
- Some sites block automated fetches or render email content client-side. Those cases will not be fully captured by plain fetch crawling.
- Respect site terms and applicable laws before bulk extraction.

## Development

No build step is required. Edit the files and click `Reload` on the extension card in `chrome://extensions`.
