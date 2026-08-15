import { chromium } from "playwright";
import fs from "fs";
import { createObjectCsvWriter } from "csv-writer";

const OUTPUT_CSV = "plumber_leads_germany.csv";
const CONCURRENT_MAPS_WORKERS = 6;
const MAPS_DELAY_MS = 500;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Setup CSV Writer in append mode if file exists (or overwrite, but loadExisting first)
const csvWriter = createObjectCsvWriter({
  path: OUTPUT_CSV,
  header: [
    { id: "name", title: "Business Name" },
    { id: "phone", title: "Phone Number" },
    { id: "email", title: "Email Address" },
    { id: "website", title: "Website" },
    { id: "address", title: "Full Address" },
    { id: "zipCode", title: "ZIP Code" },
    { id: "rating", title: "Google Rating" },
    { id: "reviewCount", title: "Review Count" },
    { id: "category", title: "Business Category" },
    { id: "mapsUrl", title: "Google Maps URL" },
    { id: "socialMedia", title: "Social Media Profiles" },
    { id: "leadScore", title: "Lead Score" },
    { id: "leadScoreReason", title: "Lead Score Reason" },
  ]
});

// Robust CSV parser
function parseCSV(text) {
  const lines = [];
  let row = [""];
  let inQuotes = false;
  
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const nextChar = text[i+1];
    
    if (char === '"') {
      if (inQuotes && nextChar === '"') {
        row[row.length - 1] += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      row.push("");
    } else if ((char === '\r' || char === '\n') && !inQuotes) {
      if (char === '\r' && nextChar === '\n') {
        i++;
      }
      lines.push(row);
      row = [""];
    } else {
      row[row.length - 1] += char;
    }
  }
  if (row.length > 1 || row[0] !== "") {
    lines.push(row);
  }
  return lines;
}

function loadExistingLeads() {
  if (!fs.existsSync(OUTPUT_CSV)) return [];
  try {
    const content = fs.readFileSync(OUTPUT_CSV, "utf-8");
    const rows = parseCSV(content);
    if (rows.length <= 1) return [];
    
    const leads = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (r.length < 10) continue;
      leads.push({
        name: r[0],
        phone: r[1],
        email: r[2],
        website: r[3],
        address: r[4],
        zipCode: r[5],
        rating: r[6],
        reviewCount: r[7],
        category: r[8],
        mapsUrl: r[9],
        socialMedia: r[10],
        leadScore: parseInt(r[11]) || 0,
        leadScoreReason: r[12]
      });
    }
    return leads;
  } catch (err) {
    console.error("Error loading existing leads:", err.message);
    return [];
  }
}

function parseGermanMobile(phone) {
  if (!phone) return null;
  let temp = phone.replace(/(?:\+49|0049)\s*\(0\)/g, "+49");
  let cleaned = temp.replace(/[^\d+]/g, "");
  
  if (cleaned.startsWith("0049")) {
    cleaned = "+" + cleaned.slice(2);
  }
  if (cleaned.startsWith("0") && !cleaned.startsWith("00")) {
    cleaned = "+49" + cleaned.slice(1);
  }
  if (cleaned.startsWith("49") && !cleaned.startsWith("+")) {
    cleaned = "+" + cleaned;
  }
  
  const mobileRegex = /^\+491(5|6|7)\d+$/;
  if (mobileRegex.test(cleaned)) {
    return cleaned;
  }
  return null;
}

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

async function scrapeDetailsInParallel(browser, items) {
  const results = [];
  const queue = [...items];
  const workerCount = Math.min(CONCURRENT_MAPS_WORKERS, queue.length);
  if (workerCount === 0) return results;

  const workerPromises = Array.from({ length: workerCount }).map(async (_, workerId) => {
    const workerContext = await browser.newContext({
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
      locale: "de-DE",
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
        address: "",
        isClosed: false
      };
      
      try {
        await workerPage.goto(`${lead.mapsUrl}?hl=en`, { waitUntil: "domcontentloaded", timeout: 15000 });
        await workerPage.waitForSelector('h1', { timeout: 6000 }).catch(() => null);
        
        // Check if Closed
        lead.isClosed = await workerPage.evaluate(() => {
          const text = document.body.innerText || "";
          return text.includes("Dauerhaft geschlossen") || 
                 text.includes("Permanently closed") || 
                 text.includes("Vorübergehend geschlossen") || 
                 text.includes("Temporarily closed");
        });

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

const activeZips = [
  "25335", "25336", "25337", "25348", "25355", "25358", "25361", "25364", "25365", "25373", 
  "25377", "25421", "25436", "25451", "25462", "25469", "25474", "25479", "25482", "25485", 
  "25486", "25488", "25492", "25494", "25495", "25497", "25499", "25524", "25541", "25548", 
  "25551", "25554", "25557", "25560", "25563", "25566", "25569", "25573", "25578", "25582", 
  "25594", "25596", "25597", "25599", "25693", "25704", "25709", "25712", "25715", "25724", 
  "25725", "25727", "25746", "25761", "25764", "25767", "25770", "25774", "25779", "25782", 
  "25785", "25795", "25797", "25799", "25801", "25813", "25821", "25826", "25832", "25836", 
  "25840", "25842", "25856", "25866", "25870", "25872", "25873", "25881", "25884", "25899", 
  "25920", "25926", "25938", "25980", "25992", "25996", "25997"
];

const categories = [
  "Hausmeisterservice",
  "Gebäudereinigung",
  "Entrümpelung",
  "Gartenpflege",
  "Elektriker",
  "Maler",
  "Handwerker"
];

async function main() {
  const isTest = process.argv.includes("--test");
  const targetLeadsCount = isTest ? 10 : 1500; // Aim higher than 1000 raw leads to ensure enough pass validator
  
  console.log(`Starting Google Maps 25xxx ZIP Mobile Scraper (Target: ${targetLeadsCount} leads)...`);
  if (isTest) console.log("TEST MODE ACTIVE");

  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"]
  });
  
  let searchContext = await browser.newContext({
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
    viewport: { width: 1280, height: 800 },
    locale: "de-DE",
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
    outerLoop:
    for (const category of categories) {
      for (const zip of activeZips) {
        if (collectedLeads.length >= targetLeadsCount) {
          console.log(`Target lead count of ${targetLeadsCount} reached.`);
          break outerLoop;
        }

        // Context recycling to prevent rate limits
        if (queryCount % 20 === 0 && queryCount > 0) {
          console.log("Refreshing search context to prevent rate limits...");
          await page.close();
          await searchContext.close();
          searchContext = await browser.newContext({
            userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
            viewport: { width: 1280, height: 800 },
            locale: "de-DE",
            timezoneId: "Europe/Berlin"
          });
          await setupResourceBlocking(searchContext);
          page = await searchContext.newPage();
        }

        queryCount++;
        const searchQuery = `${category} ${zip} Germany`;
        console.log(`\nSearching: ${searchQuery} (Current valid leads: ${collectedLeads.length}/${targetLeadsCount})`);
        const searchUrl = `https://www.google.com/maps/search/${encodeURIComponent(searchQuery)}`;
        
        try {
          await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 25000 });
          
          // Consent Screen Bypass
          try {
            const consentButton = page.locator('form[action*="consent.google.com"] button, button[aria-label*="Alle akzeptieren"], button[aria-label*="Accept all"]');
            if (await consentButton.count() > 0) {
              await consentButton.first().click();
              await page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 8000 });
            }
          } catch (e) {}

          await page.waitForSelector('div[role="feed"]', { timeout: 8000 }).catch(() => null);
          const feedLocator = page.locator('div[role="feed"]');
          if (await feedLocator.count() === 0) {
            console.log("No results container found.");
            continue;
          }

          // Scroll feed a few times
          let previousCount = 0;
          let scrollAttempts = 0;
          while (scrollAttempts < 3) {
            const cardLinks = await page.locator('a[href*="/maps/place/"]').evaluateAll(links => links.map(a => a.href));
            if (cardLinks.length === previousCount && scrollAttempts > 1) break;
            previousCount = cardLinks.length;
            await page.evaluate((el) => { if (el) el.scrollTop = el.scrollHeight; }, await feedLocator.elementHandle());
            await page.waitForTimeout(1000);
            scrollAttempts++;
          }

          // Evaluate cards
          const listings = await page.evaluate(() => {
            const cards = document.querySelectorAll('a[href*="/maps/place/"]');
            const results = [];
            cards.forEach(card => {
              const href = card.href;
              const name = card.getAttribute("aria-label") || "";
              const parent = card.closest('div.Nv2PK') || card.parentElement;
              
              if (parent) {
                const textContent = parent.textContent || "";
                
                // Card-level pre-filtering (exclude obvious landlines shown in Northern Germany starting with 04)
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
                if (isLandline) return; // Discard landline immediately
              }
              
              if (href && name) {
                results.push({ name, href, category: "Plumber" });
              }
            });
            return results;
          });

          const newListings = listings.filter(item => {
            const cleanUrl = item.href.split("?")[0];
            return !collectedUrls.has(cleanUrl);
          });

          if (newListings.length === 0) {
            console.log("No new listings found in this search.");
            continue;
          }

          console.log(`Scraping details for ${newListings.length} new listings...`);
          const detailedLeads = await scrapeDetailsInParallel(browser, newListings);
          
          for (const lead of detailedLeads) {
            if (lead.isClosed) continue; // Skip closed businesses
            
            const { zipCode, city } = extractZipAndCity(lead.address);
            if (!zipCode || !zipCode.startsWith("25")) continue; // 25xxx only

            const mobilePhone = parseGermanMobile(lead.phone);
            if (!mobilePhone) continue; // Mobile only

            if (collectedPhones.has(mobilePhone)) continue; // Deduplicate phone

            lead.zipCode = zipCode;
            lead.phone = mobilePhone;
            lead.email = "";
            lead.socialMedia = "";
            lead.leadScore = 0;
            lead.leadScoreReason = "";

            collectedUrls.add(lead.mapsUrl);
            collectedPhones.add(mobilePhone);
            collectedLeads.push(lead);

            console.log(`[+] Added Lead #${collectedLeads.length}: ${lead.name} (Mobile: ${mobilePhone}, ZIP: ${zipCode})`);
          }

        } catch (searchErr) {
          console.error(`Error searching query "${searchQuery}":`, searchErr.message);
        }
      }
    }
  } finally {
    await page.close().catch(() => null);
    await searchContext.close().catch(() => null);
    await browser.close().catch(() => null);
  }

  console.log(`\nScraping completed. Total valid mobile leads collected: ${collectedLeads.length}`);
  
  if (collectedLeads.length > 0) {
    // Sort again
    collectedLeads.sort((a, b) => b.leadScore - a.leadScore);
    await csvWriter.writeRecords(collectedLeads);
    console.log("Successfully exported results!");
  }
}

main();
