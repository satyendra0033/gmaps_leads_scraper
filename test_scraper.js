import { chromium } from "playwright";
import axios from "axios";
import * as cheerio from "cheerio";
import { createObjectCsvWriter } from "csv-writer";
import { calculateLeadScore } from "./lead_scorer.js";

// Configuration for dry-run
const OUTPUT_FILE = "test_leads.csv";
const TARGET_COUNT = 5;
const CONCURRENT_WEBSITE_REQUESTS = 2;
const MAPS_DELAY_MS = 1000;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const csvWriter = createObjectCsvWriter({
  path: OUTPUT_FILE,
  header: [
    { id: "name", title: "Business Name" },
    { id: "phone", title: "Phone Number" },
    { id: "email", title: "Email Address" },
    { id: "website", title: "Website" },
    { id: "address", title: "Full Address" },
    { id: "rating", title: "Google Rating" },
    { id: "reviewCount", title: "Review Count" },
    { id: "category", title: "Business Category" },
    { id: "mapsUrl", title: "Google Maps URL" },
    { id: "socialMedia", title: "Social Media Profiles" },
    { id: "leadScore", title: "Lead Score" },
    { id: "leadScoreReason", title: "Lead Score Reason" },
  ]
});

let collectedLeads = [];
const collectedUrls = new Set();
const testCities = ["Kiel"];

async function main() {
  console.log("Starting DRY-RUN Google Maps Lead Scraper (Target: 5 leads from Kiel)...");
  
  const browser = await chromium.launch({
    headless: true,
    args: ["--disable-gpu", "--no-sandbox"]
  });
  
  const context = await browser.newContext({
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    viewport: { width: 1280, height: 800 },
    locale: "de-DE",
    timezoneId: "Europe/Berlin"
  });
  
  const page = await context.newPage();

  try {
    console.log("\n--- PHASE 1: DISCOVERING LISTINGS ---");
    for (const city of testCities) {
      if (collectedLeads.length >= TARGET_COUNT) break;

      console.log(`Searching for Plumbers in ${city}...`);
      const searchQuery = `Klempner ${city}`;
      const searchUrl = `https://www.google.com/maps/search/${encodeURIComponent(searchQuery)}`;
      
      await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
      
      // Accept consent if visible
      try {
        const consentButton = page.locator('form[action*="consent.google.com"] button, button[aria-label*="Alle akzeptieren"], button[aria-label*="Accept all"]');
        if (await consentButton.count() > 0) {
          console.log("Accepting Google Consent...");
          await consentButton.first().click();
          await page.waitForNavigation({ waitUntil: "networkidle", timeout: 10000 });
        }
      } catch (e) {}

      await page.waitForSelector('div[role="feed"]', { timeout: 15000 }).catch(() => null);
      
      const feedLocator = page.locator('div[role="feed"]');
      if (await feedLocator.count() === 0) {
        console.log(`No results found or page failed to load for ${city}.`);
        continue;
      }

      // Scroll a bit
      for (let s = 0; s < 3; s++) {
        await page.evaluate((el) => {
          if (el) el.scrollTop = el.scrollHeight;
        }, await feedLocator.elementHandle());
        await page.waitForTimeout(1500);
      }

      const listings = await page.evaluate(() => {
        const cards = document.querySelectorAll('a[href*="/maps/place/"]');
        const results = [];
        cards.forEach(card => {
          const href = card.href;
          const name = card.getAttribute("aria-label") || "";
          
          const parent = card.closest('div.Nv2PK') || card.parentElement;
          let rating = "";
          let reviewCount = "";
          let category = "Plumber";
          
          if (parent) {
            const textContent = parent.textContent || "";
            if (textContent.includes("Installateur")) {
              category = "Sanitärinstallateur";
            } else if (textContent.includes("Klempner")) {
              category = "Klempner";
            } else if (textContent.includes("Heizung")) {
              category = "Heizungsbau";
            }

            const ratingEl = parent.querySelector('span[role="img"][aria-label*="star"], span[role="img"][aria-label*="Sterne"], span[role="img"][aria-label*="stars"]');
            if (ratingEl) {
              const label = ratingEl.getAttribute("aria-label") || "";
              const ratingMatch = label.match(/^([1-5][.,]\d)/);
              if (ratingMatch) {
                rating = ratingMatch[1].replace(",", ".");
              }
              const reviewMatch = label.match(/(\d+)\s+(?:Reviews|Rezensionen|Bewertungen|Review|Rezension)/i);
              if (reviewMatch) {
                reviewCount = reviewMatch[1];
              }
            } else {
              // Fallback to text matching or classes
              const ratingSpan = parent.querySelector('span.MW4etd');
              const reviewSpan = parent.querySelector('span.UY7F9');
              if (ratingSpan) rating = ratingSpan.textContent.trim().replace(",", ".");
              if (reviewSpan) reviewCount = reviewSpan.textContent.trim().replace(/[()]/g, "");
            }
          }
          
          if (href && name) {
            results.push({ name, href, rating, reviewCount, category });
          }
        });
        return results;
      });

      console.log(`Found ${listings.length} listings in ${city}.`);
      
      for (const item of listings) {
        if (collectedLeads.length >= TARGET_COUNT) break;
        const cleanUrl = item.href.split("?")[0];
        if (!collectedUrls.has(cleanUrl)) {
          collectedUrls.add(cleanUrl);
          collectedLeads.push({
            name: item.name,
            mapsUrl: cleanUrl,
            rating: item.rating || "",
            reviewCount: item.reviewCount || "",
            category: item.category,
            phone: "",
            website: "",
            address: ""
          });
        }
      }
    }

    console.log(`Total listings collected: ${collectedLeads.length}`);
    if (collectedLeads.length === 0) {
      console.log("No listings found. Exiting.");
      return;
    }

    // Details Phase
    console.log("\n--- PHASE 2: EXTRACTING DETAILS ---");
    for (let j = 0; j < collectedLeads.length; j++) {
      const lead = collectedLeads[j];
      console.log(`[${j + 1}/${collectedLeads.length}] Visiting: ${lead.name}`);
      try {
        await page.goto(lead.mapsUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.waitForSelector('button[data-item-id="address"], h1', { timeout: 10000 }).catch(() => null);
        
        const addressEl = page.locator('button[data-item-id="address"], a[data-item-id="address"]');
        if (await addressEl.count() > 0) {
          const rawAddr = await addressEl.first().getAttribute("aria-label");
          lead.address = rawAddr ? rawAddr.replace(/^Adresse:\s*/i, "").trim() : "";
        }
        
        const phoneEl = page.locator('button[data-item-id^="phone:tel:"], a[data-item-id^="phone:tel:"]');
        if (await phoneEl.count() > 0) {
          const rawPhone = await phoneEl.first().getAttribute("data-item-id");
          lead.phone = rawPhone ? rawPhone.replace(/^phone:tel:/i, "").trim() : "";
        } else {
          const phoneLabelEl = page.locator('button[aria-label^="Telefon:"], a[aria-label^="Telefon:"]');
          if (await phoneLabelEl.count() > 0) {
            const rawPhone = await phoneLabelEl.first().getAttribute("aria-label");
            lead.phone = rawPhone ? rawPhone.replace(/^Telefon:\s*/i, "").trim() : "";
          }
        }
        
        const websiteEl = page.locator('a[data-item-id="authority"]');
        if (await websiteEl.count() > 0) {
          const rawWeb = await websiteEl.first().getAttribute("href");
          if (rawWeb) {
            lead.website = rawWeb.startsWith("http") ? rawWeb : `http://${rawWeb}`;
          }
        }

        console.log(`  -> Address: ${lead.address || "N/A"}`);
        console.log(`  -> Phone: ${lead.phone || "N/A"}`);
        console.log(`  -> Website: ${lead.website || "N/A"}`);
        await delay(MAPS_DELAY_MS);
      } catch (err) {
        console.error(`  -> Failed to scrape details for ${lead.name}:`, err.message);
      }
    }

    // Website Enrichment
    console.log("\n--- PHASE 3: SCRAPING WEBSITES ---");
    const enrichedLeads = [];
    const leadsWithWebsites = collectedLeads.filter(l => l.website);
    const leadsWithoutWebsites = collectedLeads.filter(l => !l.website);

    for (let i = 0; i < leadsWithWebsites.length; i += CONCURRENT_WEBSITE_REQUESTS) {
      const chunk = leadsWithWebsites.slice(i, i + CONCURRENT_WEBSITE_REQUESTS);
      const promises = chunk.map(lead => scrapeWebsiteDetails(lead));
      const results = await Promise.all(promises);
      enrichedLeads.push(...results);
    }

    const finalLeads = [
      ...enrichedLeads,
      ...leadsWithoutWebsites.map(l => ({
        ...l,
        email: "",
        sslStatus: "n/a",
        mobileResponsive: "n/a",
        hasContactForm: "n/a",
        weakSEO: "n/a",
        outdatedWebsite: "n/a",
        hasSocialMedia: "n/a",
        socialMedia: ""
      }))
    ];

    // Scoring & Sorting
    console.log("\n--- PHASE 4: SCORING AND SORTING ---");
    const scoredLeads = finalLeads.map(l => {
      const scoring = calculateLeadScore(l);
      return {
        ...l,
        leadScore: scoring.score,
        leadScoreReason: scoring.reason
      };
    });

    scoredLeads.sort((a, b) => b.leadScore - a.leadScore);

    // Export
    console.log(`\n--- PHASE 5: EXPORTING RESULTS TO ${OUTPUT_FILE} ---`);
    await csvWriter.writeRecords(scoredLeads);
    console.log("Dry-run success! Output saved to test_leads.csv");

  } catch (err) {
    console.error("Critical error in test scraper:", err);
  } finally {
    await browser.close();
  }
}

// Reuse same website scraping helper
async function scrapeWebsiteDetails(lead) {
  const result = {
    ...lead,
    email: "",
    sslStatus: "valid",
    mobileResponsive: "yes",
    hasContactForm: "no",
    weakSEO: "no",
    outdatedWebsite: "no",
    hasSocialMedia: "no",
    socialMedia: ""
  };
  const targetUrl = lead.website;
  if (!targetUrl.startsWith("https://")) {
    result.sslStatus = "missing";
  }
  try {
    const response = await axios.get(targetUrl, {
      timeout: 5000,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      },
      maxRedirects: 2
    });
    const html = response.data;
    const $ = cheerio.load(html);

    // Email
    const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,10}/g;
    const bodyText = $("body").text() || "";
    let emailsFound = bodyText.match(emailRegex) || [];
    $('a[href^="mailto:"]').each((_, el) => {
      const mailto = $(el).attr("href");
      const cleanMail = mailto.replace(/^mailto:/i, "").trim().split("?")[0];
      if (cleanMail) emailsFound.push(cleanMail);
    });
    emailsFound = emailsFound.map(e => e.toLowerCase().trim())
      .filter(e => {
        const isCommonAsset = e.endsWith(".png") || e.endsWith(".jpg") || e.endsWith(".gif") || e.endsWith(".svg") || e.endsWith(".webp");
        return !isCommonAsset;
      });
    const uniqueEmails = [...new Set(emailsFound)];
    result.email = uniqueEmails.length > 0 ? uniqueEmails[0] : "";

    // Forms
    let hasForm = false;
    $("form").each((_, formEl) => {
      const text = $(formEl).text().toLowerCase();
      if (text.includes("name") || text.includes("email") || text.includes("nachricht") || text.includes("kontakt")) {
        hasForm = true;
      }
    });
    let hasContactLink = false;
    $('a').each((_, aEl) => {
      const href = ($(aEl).attr("href") || "").toLowerCase();
      const text = $(aEl).text().toLowerCase();
      if (href.includes("kontakt") || href.includes("contact") || text.includes("kontakt") || text.includes("contact")) {
        hasContactLink = true;
      }
    });
    result.hasContactForm = (hasForm || hasContactLink) ? "yes" : "no";

    // Socials
    const socialLinks = [];
    const socialPatterns = [
      { name: "Facebook", match: /facebook\.com/i },
      { name: "Instagram", match: /instagram\.com/i },
      { name: "LinkedIn", match: /linkedin\.com/i }
    ];
    $("a").each((_, aEl) => {
      const href = $(aEl).attr("href") || "";
      for (const pattern of socialPatterns) {
        if (pattern.match.test(href)) {
          socialLinks.push(href);
        }
      }
    });
    const uniqueSocial = [...new Set(socialLinks)];
    result.hasSocialMedia = uniqueSocial.length > 0 ? "yes" : "no";
    result.socialMedia = uniqueSocial.join(", ");

    // Responsiveness
    const viewport = $('meta[name="viewport"]');
    result.mobileResponsive = viewport.length > 0 ? "yes" : "no";

    // SEO
    const title = $("title").text() || "";
    const description = $('meta[name="description"]').attr("content") || "";
    const h1 = $("h1");
    if (!title.trim() || !description.trim() || h1.length === 0) {
      result.weakSEO = "yes";
    }

    // Outdated website copyright
    const copyrightRegex = /(?:©|copyright)\s*(?:\d{4}-)?(20\d{2})/i;
    const footerText = $("footer").text() || $("body").text() || "";
    const cpMatch = footerText.match(copyrightRegex);
    if (cpMatch) {
      const cpYear = parseInt(cpMatch[1]);
      if (cpYear < 2025) {
        result.outdatedWebsite = "yes";
      }
    }

  } catch (err) {
    result.email = "";
    result.sslStatus = targetUrl.startsWith("https://") ? "unknown" : "missing";
    result.mobileResponsive = "unknown";
    result.hasContactForm = "no";
    result.weakSEO = "yes";
    result.outdatedWebsite = "yes";
    result.hasSocialMedia = "no";
  }
  return result;
}

main();
