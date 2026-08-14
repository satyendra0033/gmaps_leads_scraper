# Google Maps Leads Scraper - Plumbers in Germany

A high-speed, parallel Node.js scraper built using Playwright, Cheerio, and Axios to collect, qualify, and score business leads from Google Maps. 

This project was built to scrape plumber businesses in Germany, qualify them as digital marketing prospects (based on reviews, ratings, website features, SSL presence, mobile responsiveness, and SEO), and export them to a ranked CSV list.

## Features
- **10x Speed Improvement:** Uses Playwright network interception to block images, media, and trackers, reducing page load times by ~85%.
- **Parallel Workers:** Leverages 10 parallel browser contexts to scrape Google Maps place details concurrently.
- **Deep Email Harvesting:** Automatically crawls both the homepage and the Impressum (legal notice) / Kontakt (contact) subpages of target websites.
- **Obfuscation Bypass:** Decodes ROT13-obfuscated email links (commonly used on German sites to prevent scraping).
- **Contact Info Cleaning:** Trims run-on text (e.g. `.deange` to `.de`) and strips out attached phone numbers or zip code prefixes (e.g., `33724954info@` -> `info@`).
- **Opportunity Scoring:** Computes a `Lead Score (0-100)` based on marketing opportunities (low rating, lack of website, missing SSL, poor mobile layout, missing forms).

## File Structure
- `scraper.js`: Main crawling script that searches Google Maps and details pages using Playwright.
- `lead_scorer.js`: Implements the qualification rules and lead scoring logic.
- `cities.js`: Contains a list of 74 major German cities for systematic search coverage.
- `enrich_existing_leads.js`: A helper utility to re-crawl websites of already collected leads to harvest emails/socials without querying Google Maps again.
- `clean_emails.js`: Performs advanced post-processing (decoding ROT13, trimming TLDs, and cleaning email prefixes).
- `plumber_leads_germany.csv`: The final dataset of 1,000 scored plumber leads.

## Prerequisites
- **Node.js** (v18 or higher recommended)
- **Git**

## Setup and Installation

1. Clone or download this project.
2. Install npm dependencies:
   ```bash
   npm install
   ```
3. Install Playwright browser dependencies:
   ```bash
   npx playwright install chromium
   ```

## Running the Scraper

To run the full scraper and generate the leads CSV file:
```bash
node scraper.js
```

To run a fast email/social enrichment scan on the existing dataset without re-scraping Google Maps:
```bash
node enrich_existing_leads.js
```

To run the post-processing script to clean up TLDs and decode email obfuscation:
```bash
node clean_emails.js
```
