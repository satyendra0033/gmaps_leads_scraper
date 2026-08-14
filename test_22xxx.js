import { chromium } from "playwright";
import axios from "axios";
import * as cheerio from "cheerio";
import https from "https";
import fs from "fs";
import { createObjectCsvWriter } from "csv-writer";
import XLSX from "xlsx";

// Configuration for dry-run
const OUTPUT_CSV = "test_leads_22xxx.csv";
const OUTPUT_EXCEL = "test_leads_22xxx.xlsx";
const TARGET_COUNT = 5;
const CONCURRENT_WEBSITE_REQUESTS = 2;
const MAPS_DELAY_MS = 1000;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const csvWriter = createObjectCsvWriter({
  path: OUTPUT_CSV,
  header: [
    { id: "name", title: "Business Name" },
    { id: "phone", title: "Mobile Phone Number" },
    { id: "email", title: "Email Address" },
    { id: "website", title: "Website URL" },
    { id: "address", title: "Full Address" },
    { id: "zipCode", title: "ZIP Code" },
    { id: "city", title: "City" },
    { id: "rating", title: "Google Rating" },
    { id: "reviewCount", title: "Review Count" },
    { id: "category", title: "Business Category" },
    { id: "mapsUrl", title: "Google Maps URL" },
    { id: "socialMedia", title: "Social Media Profiles" }
  ]
});

/**
 * Saves leads to Excel format (.xlsx)
 */
function saveToExcel(leads, filePath) {
  const excelData = leads.map(lead => ({
    "Business Name": lead.name,
    "Mobile Phone Number": lead.phone,
    "Email Address": lead.email || "",
    "Website URL": lead.website,
    "Full Address": lead.address,
    "ZIP Code": lead.zipCode,
    "City": lead.city || "",
    "Google Rating": lead.rating || "",
    "Review Count": lead.reviewCount || "",
    "Business Category": lead.category,
    "Google Maps URL": lead.mapsUrl,
    "Social Media Profiles": lead.socialMedia || ""
  }));

  const worksheet = XLSX.utils.json_to_sheet(excelData);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "22xxx Leads");
  XLSX.writeFile(workbook, filePath);
  console.log(`Successfully wrote Excel file to: ${filePath}`);
}

/**
 * Intercepts requests to block heavy and irrelevant resources.
 */
async function setupResourceBlocking(context) {
  await context.route('**/*', (route) => {
    const type = route.request().resourceType();
    const url = route.request().url();
    if (
      ['image', 'media', 'font'].includes(type) ||
      url.includes('google-analytics') ||
      url.includes('doubleclick') ||
      url.includes('google.com/pagead') ||
      url.includes('analytics') ||
      url.includes('/log?')
    ) {
      route.abort();
    } else {
      route.continue();
    }
  });
}

/**
 * Robustly parses and verifies a German mobile number.
 */
function parseGermanMobile(phone) {
  if (!phone) return null;
  let temp = phone.replace(/(?:\+49|0049)\s*\(0\)/g, "+49");
  let cleaned = temp.replace(/[^\d+]/g, "");
  
  if (cleaned.startsWith("0049")) {
    cleaned = "+" + cleaned.slice(2);
  }
  
  if (cleaned.startsWith("+49")) {
    const rest = cleaned.slice(3);
    if (/^1[567]\d+/.test(rest)) {
      return "0" + rest;
    }
    return null;
  }
  
  if (cleaned.startsWith("49")) {
    const rest = cleaned.slice(2);
    if (/^1[567]\d+/.test(rest)) {
      return "0" + rest;
    }
    return null;
  }
  
  if (cleaned.startsWith("0")) {
    if (/^01[567]\d+/.test(cleaned)) {
      return cleaned;
    }
    return null;
  }
  
  if (/^1[567]\d{7,}/.test(cleaned)) {
    return "0" + cleaned;
  }
  
  return null;
}

/**
 * Extracts a 5-digit ZIP code and City from address.
 */
function extractZipAndCity(address) {
  if (!address) return { zipCode: "", city: "" };
  const match = address.match(/\b(\d{5})\s+([^,]+)/);
  if (match) {
    return {
      zipCode: match[1],
      city: match[2].trim()
    };
  }
  const zipOnly = address.match(/\b(\d{5})\b/);
  return {
    zipCode: zipOnly ? zipOnly[1] : "",
    city: ""
  };
}

async function main() {
  console.log("Starting DRY-RUN Google Maps Lead Scraper (ZIP 22xxx Norderstedt)...");
  
  const browser = await chromium.launch({
    headless: true,
    args: ["--disable-gpu", "--no-sandbox"]
  });
  
  const context = await browser.newContext({
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    viewport: { width: 1280, height: 800 },
    locale: "en-US",
    timezoneId: "Europe/Berlin"
  });
  
  await setupResourceBlocking(context);
  const page = await context.newPage();
  
  const rawListings = [];
  const collectedUrls = new Set();
  const collectedLeads = [];

  try {
    console.log("\n--- PHASE 1: DISCOVERING LISTINGS ---");
    const searchQuery = "Klempner Norderstedt";
    const searchUrl = `https://www.google.com/maps/search/${encodeURIComponent(searchQuery)}?hl=en`;
    
    await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
    
    // Accept consent if visible
    try {
      const consentButton = page.locator('form[action*="consent.google.com"] button, button[aria-label*="Alle akzeptieren"], button[aria-label*="Accept all"]');
      if (await consentButton.count() > 0) {
        console.log("Accepting Google Consent...");
        await consentButton.first().click();
        await page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 10000 });
      }
    } catch (e) {}

    await page.waitForSelector('div[role="feed"]', { timeout: 15000 }).catch(() => null);
    const feedLocator = page.locator('div[role="feed"]');
    if (await feedLocator.count() === 0) {
      console.log("No results container found.");
      return;
    }

    // Scroll feed a couple of times
    for (let s = 0; s < 2; s++) {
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
        
        if (parent) {
          const ratingEl = parent.querySelector('span[role="img"][aria-label*="star"], span[role="img"][aria-label*="Sterne"], span[role="img"][aria-label*="stars"]');
          if (ratingEl) {
            const label = ratingEl.getAttribute("aria-label") || "";
            const ratingMatch = label.match(/^([1-5][.,]\d)/);
            if (ratingMatch) rating = ratingMatch[1].replace(",", ".");
            const reviewMatch = label.match(/(\d+)\s+(?:Reviews|Rezensionen|Bewertungen)/i);
            if (reviewMatch) reviewCount = reviewMatch[1];
          }
        }
        if (href && name) {
          results.push({ name, href, rating, reviewCount, category: "Plumber" });
        }
      });
      return results;
    });

    console.log(`Discovered ${listings.length} raw listings in Norderstedt.`);
    
    // Select unique listings to scrape details
    for (const item of listings) {
      const cleanUrl = item.href.split("?")[0];
      if (!collectedUrls.has(cleanUrl)) {
        collectedUrls.add(cleanUrl);
        rawListings.push({ ...item, href: cleanUrl });
      }
    }

    console.log("\n--- PHASE 2: SCRAPING PLACE DETAILS & FILTERING ---");
    // Visually scrape details sequentially for dry run
    for (let i = 0; i < rawListings.length; i++) {
      if (collectedLeads.length >= TARGET_COUNT) break;
      const item = rawListings[i];
      console.log(`[${i+1}/${rawListings.length}] Scrape details: ${item.name}`);

      try {
        await page.goto(`${item.href}?hl=en`, { waitUntil: "domcontentloaded", timeout: 15000 });
        await page.waitForSelector('h1', { timeout: 5000 }).catch(() => null);

        let address = "";
        const addressEl = page.locator('button[data-item-id="address"], a[data-item-id="address"], button[aria-label^="Address:"], button[aria-label^="Adresse:"]');
        if (await addressEl.count() > 0) {
          const raw = await addressEl.first().getAttribute("aria-label");
          address = raw ? raw.replace(/^(Address|Adresse):\s*/i, "").trim() : "";
        }

        // Validate ZIP code starts with 22
        const { zipCode, city } = extractZipAndCity(address);
        if (!zipCode || !zipCode.startsWith("22")) {
          console.log(`  -> Filtered out: ZIP Code is ${zipCode || "missing"} (not starting with 22)`);
          continue;
        }

        let rawPhone = "";
        const phoneEl = page.locator('button[data-item-id^="phone:tel:"], a[data-item-id^="phone:tel:"], button[aria-label^="Phone:"], button[aria-label^="Telefon:"]');
        if (await phoneEl.count() > 0) {
          const raw = await phoneEl.first().getAttribute("aria-label");
          rawPhone = raw ? raw.replace(/^(Phone|Telefon|Call phone number):\s*/i, "").trim() : "";
          if (!rawPhone) {
            const dataId = await phoneEl.first().getAttribute("data-item-id");
            rawPhone = dataId ? dataId.replace(/^phone:tel:/i, "").trim() : "";
          }
        }

        // Validate Phone is mobile
        const mobile = parseGermanMobile(rawPhone);
        if (!mobile) {
          console.log(`  -> Filtered out: Phone ${rawPhone || "missing"} is not a German mobile number.`);
          continue;
        }

        let website = "";
        const websiteEl = page.locator('a[data-item-id="authority"], a[aria-label^="Website:"], a[aria-label^="Webseite:"]');
        if (await websiteEl.count() > 0) {
          const raw = await websiteEl.first().getAttribute("href");
          if (raw) {
            website = raw.startsWith("http") ? raw : `http://${raw}`;
          }
        }

        // Validate website is present
        if (!website) {
          console.log("  -> Filtered out: Missing website URL.");
          continue;
        }

        console.log(`  -> ZIP/City: ${zipCode} ${city}`);
        console.log(`  -> Mobile: ${mobile}`);
        console.log(`  -> Website: ${website}`);

        const lead = {
          name: item.name,
          phone: mobile,
          website: website,
          address: address,
          zipCode: zipCode,
          city: city,
          rating: item.rating || "",
          reviewCount: item.reviewCount || "",
          category: item.category,
          mapsUrl: item.href,
          email: "",
          socialMedia: ""
        };

        // Crawl website details & verify it is active
        console.log(`  -> Crawling website to check if active...`);
        const enriched = await scrapeWebsiteDetails(lead);
        if (!enriched.isActive) {
          console.log(`  -> Filtered out: Website is inactive or connection failed.`);
          continue;
        }

        collectedLeads.push(enriched);
        console.log(`[+] Added Lead #${collectedLeads.length}: ${lead.name}`);

      } catch (err) {
        console.log(`  -> Failed scraping details: ${err.message}`);
      }
    }

    console.log(`\nCollected ${collectedLeads.length} qualified leads.`);
    if (collectedLeads.length === 0) {
      console.log("No leads qualified the filters.");
      return;
    }

    // Sort by zip code and business name
    collectedLeads.sort((a, b) => {
      const zipDiff = a.zipCode.localeCompare(b.zipCode);
      if (zipDiff !== 0) return zipDiff;
      return a.name.localeCompare(b.name);
    });

    // Save outputs
    console.log(`Writing CSV output to ${OUTPUT_CSV}...`);
    await csvWriter.writeRecords(collectedLeads);
    
    console.log(`Writing Excel output to ${OUTPUT_EXCEL}...`);
    saveToExcel(collectedLeads, OUTPUT_EXCEL);

    console.log("Dry-run verification completed successfully.");

  } catch (err) {
    console.error("Critical error:", err.message);
  } finally {
    await browser.close();
  }
}

/**
 * Scrapes website details and verifies if it is active.
 */
async function scrapeWebsiteDetails(lead) {
  const result = {
    ...lead,
    isActive: true,
    email: "",
    socialMedia: ""
  };

  try {
    const agent = new https.Agent({ rejectUnauthorized: false });
    const response = await axios.get(lead.website, {
      httpsAgent: agent,
      timeout: 8000,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
      },
      maxRedirects: 2
    });

    const html = response.data;
    let $ = cheerio.load(html);

    // Impressum/Kontakt search
    let subUrl = "";
    $("a").each((_, el) => {
      const href = ($(el).attr("href") || "").trim();
      const text = $(el).text().toLowerCase();
      const hrefLower = href.toLowerCase();
      if (
        hrefLower.includes("impressum") || hrefLower.includes("kontakt") || 
        hrefLower.includes("contact") || hrefLower.includes("imprint") ||
        text.includes("impressum") || text.includes("kontakt") || 
        text.includes("contact") || text.includes("imprint") || text.includes("legal")
      ) {
        try {
          subUrl = href.startsWith("http") ? href : new URL(href, lead.website).href;
        } catch (e) {}
      }
    });

    let combinedHtml = html;
    let combinedText = $("body").text() || "";

    if (subUrl && subUrl !== lead.website) {
      try {
        const subResponse = await axios.get(subUrl, {
          httpsAgent: agent,
          timeout: 6000,
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
          },
          maxRedirects: 2
        });
        const subHtml = subResponse.data;
        const $sub = cheerio.load(subHtml);
        combinedHtml += " " + subHtml;
        combinedText += " " + ($sub("body").text() || "");
      } catch (err) {}
    }

    $ = cheerio.load(combinedHtml);

    // Email extraction
    const rot13 = (str) => str.replace(/[a-zA-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + (c.toLowerCase() < 'n' ? 13 : -13)));
    const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,10}/g;
    let emailsFound = combinedText.match(emailRegex) || [];
    
    $('a[href^="mailto:"]').each((_, el) => {
      const mailto = $(el).attr("href");
      const cleanMail = mailto.replace(/^mailto:/i, "").trim().split("?")[0];
      if (cleanMail) emailsFound.push(cleanMail);
    });

    emailsFound = emailsFound.map(e => {
      let em = e.toLowerCase().trim();
      if (em.endsWith(".qr") || em.endsWith(".pbz") || em.endsWith(".arg")) {
        em = rot13(em);
      }
      const match = em.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.(de|com|net|org|eu|info|berlin|biz|co|gmbh|hamburg|koeln|ruhr|website|bayern)/i);
      if (match) {
        let cleaned = match[0];
        cleaned = cleaned.replace(/^\d{3,}/, '');
        cleaned = cleaned.replace(/^(email|e-mail|mailto|tel|phone|fax)\:?/i, '');
        cleaned = cleaned.replace(/^[^a-z0-9]+/i, '');
        return cleaned;
      }
      return null;
    })
    .filter(e => {
      if (!e) return false;
      const isCommonAsset = e.endsWith(".png") || e.endsWith(".jpg") || e.endsWith(".gif") || e.endsWith(".svg") || e.endsWith(".webp");
      return !isCommonAsset;
    });

    const uniqueEmails = [...new Set(emailsFound)];
    result.email = uniqueEmails.length > 0 ? uniqueEmails[0] : "";

    // Social Media Profiles
    const socialLinks = [];
    const socialPatterns = [
      { name: "Facebook", match: /facebook\.com/i },
      { name: "Instagram", match: /instagram\.com/i },
      { name: "LinkedIn", match: /linkedin\.com/i },
      { name: "YouTube", match: /youtube\.com/i }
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
    result.socialMedia = uniqueSocial.join(", ");

  } catch (err) {
    // If connection timed out or host not found, set active to false
    if (err.code === 'ENOTFOUND' || err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT' || err.code === 'ECONNRESET' || err.message.includes('timeout')) {
      result.isActive = false;
    }
  }

  return result;
}

main();
