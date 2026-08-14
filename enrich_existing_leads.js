import fs from "fs";
import axios from "axios";
import * as cheerio from "cheerio";
import https from "https";
import { createObjectCsvWriter } from "csv-writer";
import { calculateLeadScore } from "./lead_scorer.js";

const INPUT_FILE = "plumber_leads_germany.csv";
const OUTPUT_FILE = "plumber_leads_germany.csv"; // Overwrite the same file
const CONCURRENT_WEBSITE_REQUESTS = 25;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Setup CSV Writer
const csvWriter = createObjectCsvWriter({
  path: OUTPUT_FILE,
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

/**
 * Robust CSV parser that handles newlines and commas inside quotes correctly.
 */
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

/**
 * Main execution
 */
async function main() {
  console.log(`Reading existing leads from ${INPUT_FILE}...`);
  if (!fs.existsSync(INPUT_FILE)) {
    console.error("Input file does not exist!");
    return;
  }

  const content = fs.readFileSync(INPUT_FILE, "utf-8");
  const rows = parseCSV(content);
  console.log(`Parsed ${rows.length - 1} rows from CSV.`);

  const leads = [];
  // Skip header (row 0)
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (row.length < 12) continue;
    
    leads.push({
      name: row[0] || "",
      phone: row[1] || "",
      email: "", 
      website: row[3] || "",
      address: row[4] || "",
      zipCode: row[5] || "",
      rating: row[6] || "",
      reviewCount: row[7] || "",
      category: row[8] || "",
      mapsUrl: row[9] || "",
      socialMedia: "",
      
      // Default website properties for scorer
      sslStatus: row[3] ? (row[3].startsWith("https") ? "valid" : "missing") : "n/a",
      mobileResponsive: "yes",
      hasContactForm: "no",
      weakSEO: "no",
      outdatedWebsite: "no",
      hasSocialMedia: "no"
    });
  }

  const leadsWithWebsites = leads.filter(l => l.website);
  const leadsWithoutWebsites = leads.filter(l => !l.website);
  
  console.log(`Enriching ${leadsWithWebsites.length} websites (crawling homepages + contact/legal subpages)...`);
  const enrichedLeads = [];

  for (let i = 0; i < leadsWithWebsites.length; i += CONCURRENT_WEBSITE_REQUESTS) {
    const chunk = leadsWithWebsites.slice(i, i + CONCURRENT_WEBSITE_REQUESTS);
    const promises = chunk.map(lead => scrapeWebsiteDetails(lead));
    const results = await Promise.all(promises);
    enrichedLeads.push(...results);
    console.log(`Enriched ${enrichedLeads.length}/${leadsWithWebsites.length} websites...`);
  }

  const finalLeads = [
    ...enrichedLeads,
    ...leadsWithoutWebsites.map(lead => ({
      ...lead,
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

  console.log("Recalculating Lead Scores and sorting...");
  const scoredLeads = finalLeads.map(lead => {
    const scoring = calculateLeadScore(lead);
    return {
      ...lead,
      leadScore: scoring.score,
      leadScoreReason: scoring.reason
    };
  });

  scoredLeads.sort((a, b) => b.leadScore - a.leadScore);

  console.log(`Overwriting ${OUTPUT_FILE} with enriched leads...`);
  await csvWriter.writeRecords(scoredLeads);
  console.log("Success! Email addresses and social profiles successfully enriched!");
}

/**
 * Scrapes website details using SSL bypass agent and crawling Impressum/Kontakt
 */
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
        } catch (e) {
          // ignore invalid URLs
        }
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
      } catch (err) {
        // Log subpage fetch error but continue with homepage data
      }
    }

    // Now reload combined HTML into cheerio for forms and social links check
    $ = cheerio.load(combinedHtml);

    // 1. Email Extraction & Cleanups
    const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,10}/g;
    let emailsFound = combinedText.match(emailRegex) || [];
    
    $('a[href^="mailto:"]').each((_, el) => {
      const mailto = $(el).attr("href");
      const cleanMail = mailto.replace(/^mailto:/i, "").trim().split("?")[0];
      if (cleanMail) emailsFound.push(cleanMail);
    });

    emailsFound = emailsFound.map(e => {
      // Clean using strict email matching to drop trailing words
      const match = e.toLowerCase().trim().match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,6}/);
      return match ? match[0] : null;
    })
    .filter(e => {
      if (!e) return false;
      const isCommonAsset = e.endsWith(".png") || e.endsWith(".jpg") || e.endsWith(".gif") || e.endsWith(".svg") || e.endsWith(".webp");
      const isDevAsset = e.startsWith("bootstrap") || e.startsWith("jquery") || e.startsWith("npm");
      return !isCommonAsset && !isDevAsset;
    });

    const uniqueEmails = [...new Set(emailsFound)];
    result.email = uniqueEmails.length > 0 ? uniqueEmails[0] : "";

    // 2. Contact form check
    const forms = $("form");
    let hasForm = false;
    forms.each((_, formEl) => {
      const text = $(formEl).text().toLowerCase();
      if (text.includes("name") || text.includes("email") || text.includes("nachricht") || text.includes("kontakt") || text.includes("telefon") || text.includes("message")) {
        hasForm = true;
      }
    });

    let hasContactLink = false;
    $('a').each((_, aEl) => {
      const href = ($(aEl).attr("href") || "").toLowerCase();
      const text = $(aEl).text().toLowerCase();
      if (
        href.includes("kontakt") || href.includes("contact") ||
        href.includes("anfrage") || href.includes("termin") ||
        href.includes("buchung") || href.includes("booking") ||
        text.includes("kontakt") || text.includes("contact") ||
        text.includes("termin") || text.includes("online buchen")
      ) {
        hasContactLink = true;
      }
    });

    result.hasContactForm = (hasForm || hasContactLink) ? "yes" : "no";

    // 3. Social Media Links
    const socialLinks = [];
    const socialPatterns = [
      { name: "Facebook", match: /facebook\.com/i },
      { name: "Instagram", match: /instagram\.com/i },
      { name: "LinkedIn", match: /linkedin\.com/i },
      { name: "YouTube", match: /youtube\.com/i },
      { name: "Xing", match: /xing\.com/i },
      { name: "Twitter", match: /twitter\.com|x\.com/i }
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

    // 4. Mobile responsiveness
    const viewport = $('meta[name="viewport"]');
    result.mobileResponsive = viewport.length > 0 ? "yes" : "no";

    // 5. Weak SEO
    const title = $("title").text() || "";
    const description = $('meta[name="description"]').attr("content") || "";
    const h1 = $("h1");
    if (!title.trim() || !description.trim() || h1.length === 0) {
      result.weakSEO = "yes";
    }

    // 6. Outdated Website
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
    result.socialMedia = "";
  }

  return result;
}

main();
