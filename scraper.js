import { chromium } from "playwright";
import axios from "axios";
import * as cheerio from "cheerio";
import https from "https";
import fs from "fs";
import { createObjectCsvWriter } from "csv-writer";
import XLSX from "xlsx";

// Configuration
const OUTPUT_CSV = "leads_22xxx.csv";
const OUTPUT_EXCEL = "leads_22xxx.xlsx";

const CONCURRENT_MAPS_WORKERS = 10;     // 10 parallel browser context workers for details scraping
const CONCURRENT_WEBSITE_REQUESTS = 20; // 20 parallel website crawl requests
const MAPS_DELAY_MS = 600;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Setup CSV Writer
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
 * Saves leads list to Excel (.xlsx) file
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

// 22xxx ZIP region locations (Hamburg districts and suburbs)
const towns = [
  "Hamburg Eimsbüttel", "Hamburg Altona", "Hamburg Wandsbek", "Hamburg Nord", "Hamburg Mitte",
  "Hamburg Winterhude", "Hamburg Barmbek", "Hamburg Eppendorf", "Hamburg Rahlstedt", "Hamburg Bramfeld",
  "Hamburg Niendorf", "Hamburg Poppenbüttel", "Hamburg Schnelsen", "Hamburg Volksdorf", "Hamburg Billstedt",
  "Norderstedt", "Ahrensburg", "Wedel", "Schenefeld", "Ammersbek", "Barsbüttel", "Tangstedt",
  "Großhansdorf", "Bargteheide", "Trittau", "Oststeinbek"
];

// Plumbers and closely related home services
const categories = [
  "Klempner",
  "Sanitär",
  "Heizungsbau",
  "Rohrreinigung",
  "Badsanierung",
  "Gas Wasser",
  "SHK"
];

/**
 * Parses and verifies a German mobile number.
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

/**
 * Loads existing leads from the CSV file to allow resuming execution.
 */
function loadExistingLeads() {
  if (!fs.existsSync(OUTPUT_CSV)) return [];
  
  try {
    const content = fs.readFileSync(OUTPUT_CSV, "utf-8");
    // Simple line splitter and quotes parser
    const lines = content.split("\n").filter(l => l.trim() !== "");
    if (lines.length <= 1) return [];
    
    const leads = [];
    // Skip header (line 0)
    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].split(",");
      if (parts.length < 10) continue;
      
      // Basic split parsing (assumes CSV has exact structure)
      leads.push({
        name: parts[0] || "",
        phone: parts[1] || "",
        email: parts[2] || "",
        website: parts[3] || "",
        address: parts[4] || "",
        zipCode: parts[5] || "",
        city: parts[6] || "",
        rating: parts[7] || "",
        reviewCount: parts[8] || "",
        category: parts[9] || "",
        mapsUrl: parts[10] || "",
        socialMedia: parts[11] || ""
      });
    }
    return leads;
  } catch (err) {
    console.error("Error loading existing CSV:", err.message);
    return [];
  }
}

/**
 * Scrapes place details in parallel using concurrent workers.
 */
async function scrapeDetailsInParallel(browser, items) {
  const results = [];
  const queue = [...items];
  const workerCount = Math.min(CONCURRENT_MAPS_WORKERS, queue.length);
  if (workerCount === 0) return results;

  const workerPromises = Array.from({ length: workerCount }).map(async (_, workerId) => {
    const workerContext = await browser.newContext({
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      locale: "en-US",
      timezoneId: "Europe/Berlin"
    });
    await setupResourceBlocking(workerContext);
    const workerPage = await workerContext.newPage();
    
    while (queue.length > 0) {
      const item = queue.shift();
      if (!item) break;
      
      const cleanUrl = item.href.split("?")[0];
      const lead = {
        name: item.name,
        mapsUrl: cleanUrl,
        rating: item.rating || "",
        reviewCount: item.reviewCount || "",
        category: item.category || "Plumber",
        phone: "",
        website: "",
        address: ""
      };
      
      try {
        await workerPage.goto(`${lead.mapsUrl}?hl=en`, { waitUntil: "domcontentloaded", timeout: 15000 });
        await workerPage.waitForSelector('h1', { timeout: 6000 }).catch(() => null);
        
        // Address Selector
        const addressEl = workerPage.locator('button[data-item-id="address"], a[data-item-id="address"], button[aria-label^="Address:"], button[aria-label^="Adresse:"]');
        if (await addressEl.count() > 0) {
          const rawAddr = await addressEl.first().getAttribute("aria-label");
          lead.address = rawAddr ? rawAddr.replace(/^(Address|Adresse):\s*/i, "").trim() : "";
        }
        
        // Phone Selector
        const phoneEl = workerPage.locator('button[data-item-id^="phone:tel:"], a[data-item-id^="phone:tel:"], button[aria-label^="Phone:"], button[aria-label^="Telefon:"]');
        if (await phoneEl.count() > 0) {
          const rawPhone = await phoneEl.first().getAttribute("aria-label");
          lead.phone = rawPhone ? rawPhone.replace(/^(Phone|Telefon|Call phone number):\s*/i, "").trim() : "";
          if (!lead.phone) {
            const dataId = await phoneEl.first().getAttribute("data-item-id");
            lead.phone = dataId ? dataId.replace(/^phone:tel:/i, "").trim() : "";
          }
        }
        
        // Website Selector
        const websiteEl = workerPage.locator('a[data-item-id="authority"], a[aria-label^="Website:"], a[aria-label^="Webseite:"]');
        if (await websiteEl.count() > 0) {
          const rawWeb = await websiteEl.first().getAttribute("href");
          if (rawWeb) {
            lead.website = rawWeb.startsWith("http") ? rawWeb : `http://${rawWeb}`;
          }
        }

        // Fallback rating extraction
        if (!lead.rating) {
          const ratingSpan = workerPage.locator('div.F7nice span[aria-hidden="true"]');
          if (await ratingSpan.count() > 0) {
            lead.rating = (await ratingSpan.first().textContent() || "").trim().replace(",", ".");
          }
        }
        
        results.push(lead);
        await delay(MAPS_DELAY_MS);
        
      } catch (err) {
        // Skip on error
      }
    }
    await workerContext.close();
  });
  
  await Promise.all(workerPromises);
  return results;
}

/**
 * Main Scraper Execution
 */
async function main() {
  console.log("Starting Google Maps ZIP 22xxx Plumbers Scraper...");
  
  const browser = await chromium.launch({
    headless: true,
    args: [
      "--ignore-gpu-blocklist",
      "--use-gl=angle",
      "--use-gl=angle=swiftshader",
      "--no-sandbox"
    ]
  });
  
  let searchContext = await browser.newContext({
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    viewport: { width: 1280, height: 800 },
    locale: "en-US",
    timezoneId: "Europe/Berlin"
  });
  
  await setupResourceBlocking(searchContext);
  let page = await searchContext.newPage();

  const collectedLeads = loadExistingLeads();
  const collectedUrls = new Set(collectedLeads.map(l => l.mapsUrl));
  const collectedPhones = new Set(collectedLeads.map(l => l.phone));
  console.log(`Loaded ${collectedLeads.length} existing leads from CSV.`);

  let queryCount = 0;

  try {
    for (const category of categories) {
      for (const town of towns) {
        // Refresh browser context to bypass rate limits
        if (queryCount % 15 === 0 && queryCount > 0) {
          console.log("Refreshing search context to prevent rate limits...");
          await page.close();
          await searchContext.close();
          
          searchContext = await browser.newContext({
            userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            viewport: { width: 1280, height: 800 },
            locale: "en-US",
            timezoneId: "Europe/Berlin"
          });
          await setupResourceBlocking(searchContext);
          page = await searchContext.newPage();
        }

        queryCount++;
        const searchQuery = `${category} ${town}`;
        console.log(`\nSearching: ${searchQuery} (Current qualified leads: ${collectedLeads.length})`);
        const searchUrl = `https://www.google.com/maps/search/${encodeURIComponent(searchQuery)}?hl=en`;
        
        try {
          await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 25000 });
          
          // Accept Google Consent
          try {
            const consentButton = page.locator('form[action*="consent.google.com"] button, button[aria-label*="Alle akzeptieren"], button[aria-label*="Accept all"]');
            if (await consentButton.count() > 0) {
              await consentButton.first().click();
              await page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 10000 });
            }
          } catch (e) {}

          await page.waitForSelector('div[role="feed"]', { timeout: 8000 }).catch(() => null);
          const feedLocator = page.locator('div[role="feed"]');
          if (await feedLocator.count() === 0) continue;

          // Scroll feed a few times
          let previousCount = 0;
          let scrollAttempts = 0;
          
          while (scrollAttempts < 4) {
            const cardLinks = await page.locator('a[href*="/maps/place/"]').evaluateAll(links => links.map(a => a.href));
            if (cardLinks.length === previousCount && scrollAttempts > 1) break;
            previousCount = cardLinks.length;
            
            await page.evaluate((el) => { if (el) el.scrollTop = el.scrollHeight; }, await feedLocator.elementHandle());
            await page.waitForTimeout(1000);
            scrollAttempts++;
          }

          // Discovered listings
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
                const textContent = parent.textContent || "";
                
                // Exclude landlines shown on the card (starts with 04, +494, 00494 in region 4)
                const phoneRegex = /(?:\+49|0049|0)\s*(?:[1-9]\d+)/g;
                const phoneMatches = textContent.match(phoneRegex);
                let isLandline = false;
                if (phoneMatches) {
                  for (let match of phoneMatches) {
                    const cleanPhone = match.replace(/[\s\-\(\)]/g, "");
                    if (cleanPhone.startsWith("+494") || cleanPhone.startsWith("00494") || cleanPhone.startsWith("04") || cleanPhone.startsWith("040")) {
                      isLandline = true;
                      break;
                    }
                  }
                }
                if (isLandline) return; // Skip card details fetch if it contains landline
              }

              if (href && name) {
                results.push({ name, href, rating, reviewCount, category: "Plumber" });
              }
            });
            return results;
          });

          const newListings = listings.filter(item => {
            const cleanUrl = item.href.split("?")[0];
            return !collectedUrls.has(cleanUrl);
          });

          if (newListings.length === 0) continue;

          console.log(`Scraping details for ${newListings.length} new listings...`);
          const detailedLeads = await scrapeDetailsInParallel(browser, newListings);
          
          for (const lead of detailedLeads) {
            // Address / ZIP Code Validation
            const { zipCode, city } = extractZipAndCity(lead.address);
            if (!zipCode || !zipCode.startsWith("22")) {
              continue;
            }
            lead.zipCode = zipCode;
            lead.city = city;

            // Mobile phone filter
            const mobilePhone = parseGermanMobile(lead.phone);
            if (!mobilePhone) continue;
            lead.phone = mobilePhone;

            // Deduplicate phone numbers
            if (collectedPhones.has(mobilePhone)) continue;

            // Website filter (Must exist)
            if (!lead.website) continue;

            // Crawl website and check if active
            const enrichedLead = await scrapeWebsiteDetails(lead);
            if (!enrichedLead.isActive) {
              continue; // Exclude broken or parked websites
            }

            collectedUrls.add(lead.mapsUrl);
            collectedPhones.add(mobilePhone);
            collectedLeads.push(enrichedLead);

            console.log(`[+] Qualified Lead #${collectedLeads.length}: ${lead.name} (ZIP: ${zipCode}, Mobile: ${mobilePhone})`);
          }

        } catch (err) {
          console.error(`Error searching query "${searchQuery}":`, err.message);
        }
      }
    }

    console.log(`\nLead collection completed. Total qualified leads: ${collectedLeads.length}`);
    
    if (collectedLeads.length > 0) {
      // Sort by ZIP code ascending, then Business Name ascending
      collectedLeads.sort((a, b) => {
        const zipDiff = a.zipCode.localeCompare(b.zipCode);
        if (zipDiff !== 0) return zipDiff;
        return a.name.localeCompare(b.name);
      });

      // Write outputs
      console.log(`\nWriting CSV results to ${OUTPUT_CSV}...`);
      await csvWriter.writeRecords(collectedLeads);

      console.log(`Writing Excel results to ${OUTPUT_EXCEL}...`);
      saveToExcel(collectedLeads, OUTPUT_EXCEL);
    } else {
      console.log("No qualified leads found.");
    }

  } catch (err) {
    console.error("Critical error in scraper:", err);
  } finally {
    await browser.close();
    console.log("Execution finished.");
  }
}

/**
 * Scrapes website details and checks if the website is active.
 */
async function scrapeWebsiteDetails(lead) {
  const result = {
    ...lead,
    isActive: true,
    email: "",
    socialMedia: ""
  };

  const targetUrl = lead.website;

  try {
    const agent = new https.Agent({ rejectUnauthorized: false });
    const response = await axios.get(targetUrl, {
      httpsAgent: agent,
      timeout: 8000,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept-Language": "de-DE,de;q=0.9,en;q=0.8"
      },
      maxRedirects: 2
    });

    const html = response.data;
    let $ = cheerio.load(html);

    // Look for subpage links (Impressum, Kontakt, Imprint, Contact, Datenschutz)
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
          subUrl = href.startsWith("http") ? href : new URL(href, targetUrl).href;
        } catch (e) {}
      }
    });

    let combinedHtml = html;
    let combinedText = $("body").text() || "";

    // Fetch the subpage if found
    if (subUrl && subUrl !== targetUrl) {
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

    // Now reload combined HTML into cheerio
    $ = cheerio.load(combinedHtml);

    // ROT13 Decrypter
    const rot13 = (str) => str.replace(/[a-zA-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + (c.toLowerCase() < 'n' ? 13 : -13)));

    // 1. Email Extraction & Cleanups
    const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,10}/g;
    let emailsFound = combinedText.match(emailRegex) || [];
    
    $('a[href^="mailto:"]').each((_, el) => {
      const mailto = $(el).attr("href");
      const cleanMail = mailto.replace(/^mailto:/i, "").trim().split("?")[0];
      if (cleanMail) emailsFound.push(cleanMail);
    });

    emailsFound = emailsFound.map(e => {
      let em = e.toLowerCase().trim();
      // Decode ROT13 if obfuscated
      if (em.endsWith(".qr") || em.endsWith(".pbz") || em.endsWith(".arg")) {
        em = rot13(em);
      }
      // Strict TLD match
      const match = em.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.(de|com|net|org|eu|info|berlin|biz|co|gmbh|hamburg|koeln|ruhr|website|bayern)/i);
      if (match) {
        let cleaned = match[0];
        // Clean leading phone numbers/noise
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

    // 2. Social Media Links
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
    if (err.code === 'ENOTFOUND' || err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT' || err.code === 'ECONNRESET' || err.message.includes('timeout')) {
      result.isActive = false;
    }
  }

  return result;
}

main();
