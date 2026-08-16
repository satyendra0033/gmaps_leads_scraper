import { chromium } from "playwright";
import fs from "fs";
const OUTPUT_CSV = "raw_leads_20_23.csv";
const CONCURRENT_MAPS_WORKERS = 6;
const MAPS_DELAY_MS = 500;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function escapeCSV(val) {
  if (val === null || val === undefined) return "";
  const str = String(val);
  if (str.includes(",") || str.includes('"') || str.includes("\n") || str.includes("\r")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function saveLeadsToCSV(leads) {
  const header = [
    "Business Name", "Mobile Phone Number", "Email Address", "Website URL", "Full Address",
    "ZIP Code", "City", "Google Rating", "Review Count", "Business Category", "Google Maps URL",
    "Social Media Profiles", "Lead Score", "Lead Reason", "Validation Status", "Validation Notes"
  ];
  const rows = [header];
  for (const lead of leads) {
    rows.push([
      lead.name, lead.phone, lead.email || "", lead.website || "", lead.address,
      lead.zipCode, lead.city || "", lead.rating || "", lead.reviewCount || "", lead.category,
      lead.mapsUrl, lead.socialMedia || "", lead.leadScore || 0, lead.leadScoreReason || "",
      lead.validationStatus || "", lead.validationNotes || ""
    ]);
  }
  const csvContent = rows.map(row => row.map(escapeCSV).join(",")).join("\n");
  fs.writeFileSync(OUTPUT_CSV, csvContent, "utf-8");
}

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
      if (r.length < 11) continue;
      leads.push({
        name: r[0],
        phone: r[1],
        email: r[2],
        website: r[3],
        address: r[4],
        zipCode: r[5],
        city: r[6],
        rating: r[7],
        reviewCount: r[8],
        category: r[9],
        mapsUrl: r[10],
        socialMedia: r[11],
        leadScore: parseInt(r[12]) || 0,
        leadScoreReason: r[13],
        validationStatus: r[14],
        validationNotes: r[15]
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

// 100 highly active and populated ZIP codes in 20xxx, 21xxx, 22xxx, and 23xxx
const activeZips = [
  // 20xxx (Hamburg Central)
  "20095", "20097", "20099", "20144", "20146", "20148", "20149", "20249", "20251", "20253", "20255", "20257", "20259", "20354", "20355", "20357", "20359", "20457", "20535", "20537", "20539",
  // 21xxx (Harburg, Lüneburg, Stade, Stade Land)
  "21029", "21031", "21033", "21035", "21073", "21075", "21077", "21079", "21107", "21109", "21129", "21147", "21149", "21220", "21224", "21244", "21335", "21337", "21339", "21465", "21502", "21614", "21629", "21680", "21682",
  // 22xxx (Eimsbüttel, Altona, Nord, Wandsbek, Wedel, Norderstedt, Ahrensburg)
  "22041", "22043", "22047", "22049", "22081", "22083", "22085", "22089", "22111", "22113", "22115", "22119", "22143", "22147", "22149", "22175", "22177", "22179", "22297", "22301", "22303", "22305", "22307", "22335", "22337", "22393", "22397", "22415", "22417", "22419", "22453", "22457", "22459", "22523", "22525", "22529", "22547", "22549", "22587", "22589", "22605", "22607", "22761", "22763", "22765", "22767", "22769", "22844", "22846", "22848", "22850", "22869", "22880", "22926", "22941",
  // 23xxx (Lübeck, Bad Schwartau, Eutin, Neustadt, Bad Oldesloe)
  "23552", "23554", "23556", "23558", "23560", "23562", "23564", "23566", "23568", "23569", "23570", "23611", "23701", "23730", "23843"
];

const categories = [
  "Klempner",
  "Sanitär",
  "Heizungsbau",
  "Rohrreinigung",
  "Badsanierung",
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
  const targetLeadsCount = isTest ? 10 : 1500; // Scraping 1500 raw leads guarantees exceeding 1007 PASS leads

  console.log(`Starting Google Maps 20xxx-23xxx ZIP Mobile Scraper (Target: ${targetLeadsCount} leads)...`);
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
  console.log(`Loaded ${collectedLeads.length} existing leads from raw CSV.`);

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
                
                // Exclude obvious landlines shown in Northern Germany starting with 04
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
            if (!zipCode) continue;
            
            // Check if ZIP starts with 20, 21, 22, 23
            const zipPrefix = zipCode.slice(0, 2);
            if (!["20", "21", "22", "23"].includes(zipPrefix)) continue;

            const mobilePhone = parseGermanMobile(lead.phone);
            if (!mobilePhone) continue; // Mobile only

            if (collectedPhones.has(mobilePhone)) continue; // Deduplicate phone

            const newRecord = {
              name: lead.name,
              phone: mobilePhone,
              email: "",
              website: lead.website || "",
              address: lead.address || "",
              zipCode: zipCode,
              city: city || "",
              rating: lead.rating || "",
              reviewCount: lead.reviewCount || "",
              category: category,
              mapsUrl: lead.mapsUrl,
              socialMedia: "",
              leadScore: 0,
              leadScoreReason: "",
              validationStatus: "",
              validationNotes: ""
            };

            collectedUrls.add(lead.mapsUrl);
            collectedPhones.add(mobilePhone);
            collectedLeads.push(newRecord);

            console.log(`[+] Added Lead #${collectedLeads.length}: ${newRecord.name} (Mobile: ${mobilePhone}, ZIP: ${zipCode})`);
          }

          // Write backup after every query search
          if (collectedLeads.length > 0) {
            saveLeadsToCSV(collectedLeads);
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

  console.log(`\nScraping completed. Total valid mobile leads collected in memory: ${collectedLeads.length}`);
  
  if (collectedLeads.length > 0) {
    collectedLeads.sort((a, b) => b.leadScore - a.leadScore);
    saveLeadsToCSV(collectedLeads);
    console.log(`Successfully exported raw results to: ${OUTPUT_CSV}`);
  }
}

main();
