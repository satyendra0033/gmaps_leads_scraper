import fs from "fs";
import axios from "axios";
import * as cheerio from "cheerio";
import https from "https";
import { createObjectCsvWriter } from "csv-writer";
import XLSX from "xlsx";
import { calculateLeadScore } from "./lead_scorer.js";

const FILE_RAW = "raw_leads_20_23.csv";
const FILE_CSV = "leads_20_23.csv";
const FILE_EXCEL = "leads_20_23.xlsx";
const CONCURRENT_WEBSITE_REQUESTS = 30;

// Setup CSV Writer for PASS export (Unified 16-column format)
const csvWriter = createObjectCsvWriter({
  path: FILE_CSV,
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
    { id: "socialMedia", title: "Social Media Profiles" },
    { id: "leadScore", title: "Lead Score" },
    { id: "leadScoreReason", title: "Lead Reason" },
    { id: "validationStatus", title: "Validation Status" },
    { id: "validationNotes", title: "Validation Notes" }
  ]
});

function saveToExcel(leads, filePath) {
  const excelData = leads.map(lead => ({
    "Business Name": lead.name,
    "Mobile Phone Number": lead.phone,
    "Email Address": lead.email || "",
    "Website URL": lead.website || "",
    "Full Address": lead.address,
    "ZIP Code": lead.zipCode,
    "City": lead.city || "",
    "Google Rating": lead.rating || "",
    "Review Count": lead.reviewCount || "",
    "Business Category": lead.category,
    "Google Maps URL": lead.mapsUrl,
    "Social Media Profiles": lead.socialMedia || "",
    "Lead Score": lead.leadScore,
    "Lead Reason": lead.leadScoreReason,
    "Validation Status": lead.validationStatus,
    "Validation Notes": lead.validationNotes
  }));

  const worksheet = XLSX.utils.json_to_sheet(excelData);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Validated Leads");
  XLSX.writeFile(workbook, filePath);
  console.log(`Successfully wrote Excel file to: ${filePath}`);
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

// Convert German mobile numbers to international format with space separations (+49 1XX XXXXXXXX)
function formatGermanMobileSpaces(phone) {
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
  
  const mobileRegex = /^\+491(5|6|7)\d{7,11}$/;
  if (mobileRegex.test(cleaned)) {
    const digits = cleaned.slice(3); // Digits starting with 1
    let prefix = "";
    let rest = "";
    
    // Group common 4-digit prefixes or standard 3-digit prefixes
    if (digits.startsWith("1511") || digits.startsWith("1512") || digits.startsWith("1514") || digits.startsWith("1515") || digits.startsWith("1516") || digits.startsWith("1517") || digits.startsWith("1520") || digits.startsWith("1521") || digits.startsWith("1522") || digits.startsWith("1523") || digits.startsWith("1525") || digits.startsWith("1573") || digits.startsWith("1575") || digits.startsWith("1577") || digits.startsWith("1578") || digits.startsWith("1590")) {
      prefix = digits.slice(0, 4);
      rest = digits.slice(4);
    } else {
      prefix = digits.slice(0, 3);
      rest = digits.slice(3);
    }
    return `+49 ${prefix} ${rest}`;
  }
  return null;
}

const directoryDomains = [
  "facebook.com", "instagram.com", "linkedin.com", "twitter.com", "x.com", "youtube.com", "xing.com",
  "gelbeseiten.de", "dastelefonbuch.de", "dasoertliche.de", "11880.com", "goyellow.de", "cylex.de",
  "branchenbuch", "klicktel.de", "meinestadt.de", "werliefertwas.de", "wlw.de", "hotfrog.de",
  "yellowmap.de", "yelp.de", "foursquare.com", "tripadvisor.de", "booking.com", "blauarbeit.de",
  "myhammer.de", "fliesenleger.io", "sanitaerfinden.com", "handwerker.de", "bundestelefonbuch.de",
  "localbook.de", "das-oertliche.de", "prontopro.de", "web2.cylex", "teleauskunft.de", "firmeneintrag.de"
];

function isDirectoryOrSocial(url) {
  if (!url) return false;
  const lowerUrl = url.toLowerCase();
  return directoryDomains.some(domain => lowerUrl.includes(domain));
}

async function validateAndEnrichLead(lead) {
  const result = {
    ...lead,
    email: lead.email || "",
    socialMedia: lead.socialMedia || "",
    validationStatus: "PASS",
    validationNotes: "",
    sslStatus: "n/a",
    mobileResponsive: "n/a",
    hasContactForm: "n/a",
    weakSEO: "n/a",
    outdatedWebsite: "n/a",
    hasSocialMedia: "n/a"
  };

  const notes = [];

  if (lead.isClosed) {
    result.validationStatus = "REJECT";
    result.validationNotes = "Permanently or temporarily closed on Google Maps.";
    return result;
  }

  // Format and Validate Mobile Phone with Spaces
  const formattedMobile = formatGermanMobileSpaces(lead.phone);
  if (!formattedMobile) {
    result.validationStatus = "REJECT";
    result.validationNotes = `Invalid German mobile phone number: "${lead.phone}".`;
    return result;
  }
  result.phone = formattedMobile;

  // Verify ZIP Prefix is valid 20, 21, 22, 23
  if (result.zipCode) {
    const zipPrefix = result.zipCode.slice(0, 2);
    if (!["20", "21", "22", "23"].includes(zipPrefix)) {
      result.validationStatus = "REJECT";
      result.validationNotes = `Invalid ZIP code range: "${result.zipCode}" (must start with 20, 21, 22, 23).`;
      return result;
    }
  }

  // Clean social directories
  if (isDirectoryOrSocial(lead.website)) {
    notes.push(`Cleaned directory link: "${lead.website}" converted to empty website.`);
    result.website = "";
  }

  // Crawl website if listed
  if (result.website) {
    const targetUrl = result.website;
    result.sslStatus = targetUrl.startsWith("https://") ? "valid" : "missing";
    result.mobileResponsive = "yes";
    result.hasContactForm = "no";
    result.weakSEO = "no";
    result.outdatedWebsite = "no";
    result.hasSocialMedia = "no";

    try {
      const agent = new https.Agent({ rejectUnauthorized: false });
      const response = await axios.get(targetUrl, {
        httpsAgent: agent,
        timeout: 8000,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
          "Accept-Language": "de-DE,de;q=0.9,en;q=0.8"
        },
        maxRedirects: 2
      });

      const html = response.data;
      let $ = cheerio.load(html);
      const textContent = $("body").text() || "";
      const textLower = textContent.toLowerCase();

      // Check Parked or Inactive Domain
      const parkedKeywords = [
        "domain is for sale", "sedo", "expired", "parked domain", "buy this domain",
        "hier entsteht", "under construction", "baustelle", "in kürze online",
        "coming soon", "schau bald wieder vorbei", "domain geparkt", "webserver einrichten"
      ];
      const isParked = parkedKeywords.some(kw => textLower.includes(kw));

      if (isParked) {
        notes.push("Website is parked, inactive, or under construction. Treated as no website.");
        result.website = "";
      } else {
        notes.push("Website loaded successfully.");

        // Impressum / Kontakt page lookups
        let subUrl = "";
        $("a").each((_, el) => {
          const href = ($(el).attr("href") || "").trim();
          const linkText = $(el).text().toLowerCase();
          const hrefLower = href.toLowerCase();
          if (
            hrefLower.includes("impressum") || hrefLower.includes("kontakt") || 
            hrefLower.includes("contact") || hrefLower.includes("imprint") ||
            linkText.includes("impressum") || linkText.includes("kontakt") || 
            linkText.includes("contact") || linkText.includes("imprint") || linkText.includes("legal")
          ) {
            try {
              subUrl = href.startsWith("http") ? href : new URL(href, targetUrl).href;
            } catch (e) {}
          }
        });

        let combinedText = textContent;
        let combinedHtml = html;

        if (subUrl && subUrl !== targetUrl) {
          try {
            const subResponse = await axios.get(subUrl, {
              httpsAgent: agent,
              timeout: 5000,
              headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
              maxRedirects: 2
            });
            const subHtml = subResponse.data;
            const $sub = cheerio.load(subHtml);
            combinedHtml += " " + subHtml;
            combinedText += " " + ($sub("body").text() || "");
          } catch (e) {}
        }

        $ = cheerio.load(combinedHtml);

        // Extract Email
        const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,10}/g;
        let emailsFound = combinedText.match(emailRegex) || [];
        $('a[href^="mailto:"]').each((_, el) => {
          const mailto = $(el).attr("href");
          const cleanMail = mailto.replace(/^mailto:/i, "").trim().split("?")[0];
          if (cleanMail) emailsFound.push(cleanMail);
        });

        emailsFound = emailsFound.map(e => {
          const m = e.toLowerCase().trim().match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,6}/);
          return m ? m[0] : null;
        }).filter(e => {
          if (!e) return false;
          return !e.endsWith(".png") && !e.endsWith(".jpg") && !e.endsWith(".svg") && !e.startsWith("bootstrap") && !e.startsWith("jquery");
        });

        const uniqueEmails = [...new Set(emailsFound)];
        if (uniqueEmails.length > 0) {
          result.email = uniqueEmails[0];
        }

        // Contact Form Check
        let hasForm = false;
        $("form").each((_, formEl) => {
          const text = $(formEl).text().toLowerCase();
          if (text.includes("name") || text.includes("email") || text.includes("nachricht") || text.includes("nachrichten") || text.includes("kontakt")) {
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

        // Social Media profiles
        const socialLinks = [];
        const socialPatterns = [
          { name: "Facebook", match: /facebook\.com/i },
          { name: "Instagram", match: /instagram\.com/i },
          { name: "LinkedIn", match: /linkedin\.com/i },
          { name: "X", match: /twitter\.com|x\.com/i }
        ];

        $("a").each((_, aEl) => {
          const href = $(aEl).attr("href") || "";
          for (const pattern of socialPatterns) {
            if (pattern.match.test(href)) socialLinks.push(href);
          }
        });
        const uniqueSocials = [...new Set(socialLinks)];
        result.hasSocialMedia = uniqueSocials.length > 0 ? "yes" : "no";
        result.socialMedia = uniqueSocials.join(", ");

        // Viewport Tag Responsive Check
        const viewport = $('meta[name="viewport"]');
        result.mobileResponsive = viewport.length > 0 ? "yes" : "no";

        // SEO tag presence checks
        const title = $("title").text() || "";
        const desc = $('meta[name="description"]').attr("content") || "";
        const h1 = $("h1");
        if (!title.trim() || !desc.trim() || h1.length === 0) {
          result.weakSEO = "yes";
        }

        // Outdated copyright checks
        const cpMatch = combinedText.match(/(?:©|copyright)\s*(?:\d{4}-)?(20\d{2})/i);
        if (cpMatch) {
          const cpYear = parseInt(cpMatch[1]);
          if (cpYear < 2025) result.outdatedWebsite = "yes";
        }

        // Website Data Consistency Warnings
        const nameWords = result.name.toLowerCase().split(/\s+/).filter(w => w.length > 3 && !["gmbh", "gbr", "co.", "und", "der", "die", "das", "meisterbetrieb"].includes(w));
        const nameConsistent = nameWords.some(w => combinedText.toLowerCase().includes(w));
        if (!nameConsistent && nameWords.length > 0) {
          notes.push("Consistency Warning: Name words not found on website.");
        }

        if (result.zipCode && !combinedText.includes(result.zipCode)) {
          notes.push(`Consistency Warning: ZIP code ${result.zipCode} not found on website.`);
        }

        const rawDigits = result.phone.replace(/[^\d]/g, "");
        const phoneSuffix = rawDigits.slice(-6);
        const websiteDigits = combinedText.replace(/[^\d]/g, "");
        if (!websiteDigits.includes(phoneSuffix)) {
          notes.push("Consistency Warning: Phone number not found on website.");
        }
      }

    } catch (netErr) {
      notes.push(`Website failed to load (timeout or DNS error: ${netErr.message}). Treated as no website.`);
      result.website = "";
    }
  } else {
    notes.push("No website listed.");
  }

  // Scoring Logic Calibrations
  const scoreResult = calculateLeadScore(result);
  result.leadScore = scoreResult.score;
  result.leadScoreReason = scoreResult.reason;

  result.validationNotes = notes.join(" | ");
  return result;
}

async function main() {
  const isTest = process.argv.includes("--test");
  console.log("Starting Lead Validation Pipeline for 20xxx-23xxx leads...");
  
  if (!fs.existsSync(FILE_RAW)) {
    console.error("No raw leads CSV file found to validate! Please run scraper_20_23.js first.");
    return;
  }

  const content = fs.readFileSync(FILE_RAW, "utf-8");
  const rows = parseCSV(content);
  console.log(`Parsed ${rows.length - 1} records from raw CSV.`);

  const rawLeads = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (r.length < 11) continue;
    rawLeads.push({
      name: r[0] || "",
      phone: r[1] || "",
      email: r[2] || "",
      website: r[3] || "",
      address: r[4] || "",
      zipCode: r[5] || "",
      city: r[6] || "",
      rating: r[7] || "",
      reviewCount: r[8] || "",
      category: r[9] || "",
      mapsUrl: r[10] || "",
      socialMedia: r[11] || "",
      leadScore: 0,
      leadScoreReason: "",
      isClosed: false
    });
  }

  // Deduplicate unique places URLs and phones
  const uniqueUrls = new Set();
  const uniquePhones = new Set();
  const dedupedRawLeads = [];
  for (const lead of rawLeads) {
    const cleanUrl = lead.mapsUrl.split("?")[0];
    const rawDigits = lead.phone.replace(/[^\d]/g, "");
    const cleanPhone = rawDigits.slice(-8); // compare trailing digits

    if (!uniqueUrls.has(cleanUrl) && !uniquePhones.has(cleanPhone)) {
      uniqueUrls.add(cleanUrl);
      uniquePhones.add(cleanPhone);
      dedupedRawLeads.push(lead);
    }
  }
  console.log(`Deduplicated raw database from ${rawLeads.length} to ${dedupedRawLeads.length} unique listings.`);

  const leadsToProcess = isTest ? dedupedRawLeads.slice(0, 10) : dedupedRawLeads;
  console.log(`Processing website enrichment and validation checks for ${leadsToProcess.length} leads...`);

  const processedLeads = [];
  for (let i = 0; i < leadsToProcess.length; i += CONCURRENT_WEBSITE_REQUESTS) {
    const chunk = leadsToProcess.slice(i, i + CONCURRENT_WEBSITE_REQUESTS);
    const promises = chunk.map(lead => validateAndEnrichLead(lead));
    const results = await Promise.all(promises);
    processedLeads.push(...results);
    console.log(`Processed ${processedLeads.length}/${leadsToProcess.length} leads...`);
  }

  // Separate PASS and REJECT leads
  const passLeads = processedLeads.filter(l => l.validationStatus === "PASS");
  const rejectLeads = processedLeads.filter(l => l.validationStatus === "REJECT");

  // Sort PASS leads descending by score
  passLeads.sort((a, b) => b.leadScore - a.leadScore);

  console.log(`\n--- VALIDATION SUMMARY ---`);
  console.log(`Total Leads Discovered: ${dedupedRawLeads.length}`);
  console.log(`Total Validated (PASS): ${passLeads.length}`);
  console.log(`Total Rejected (REJECT): ${rejectLeads.length}`);

  // Rejection reasons breakdown
  const rejections = {};
  for (const lead of rejectLeads) {
    rejections[lead.validationNotes] = (rejections[lead.validationNotes] || 0) + 1;
  }
  console.log("\nTop Rejection Reasons:");
  Object.entries(rejections)
    .sort((a, b) => b[1] - a[1])
    .forEach(([reason, count]) => {
      console.log(` - ${reason}: ${count} leads`);
    });

  if (!isTest) {
    // Write PASS to CSV
    console.log(`\nWriting final PASS leads to ${FILE_CSV}...`);
    await csvWriter.writeRecords(passLeads);
    
    // Write PASS to Excel
    console.log(`Writing final PASS leads to ${FILE_EXCEL}...`);
    saveToExcel(passLeads, FILE_EXCEL);

    console.log("\nValidation pipeline execution complete! Database is clean, verified, and production-ready.");
  } else {
    console.log("\nTEST RUN COMPLETE. No files overwritten.");
  }
}

if (process.argv[1].endsWith("validate_leads_20_23.js")) {
  main();
}
