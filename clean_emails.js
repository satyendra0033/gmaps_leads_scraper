import fs from "fs";
import { createObjectCsvWriter } from "csv-writer";

const FILE_PATH = "plumber_leads_germany.csv";

// Setup CSV Writer
const csvWriter = createObjectCsvWriter({
  path: FILE_PATH,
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
 * Standard ROT13 Decrypter
 */
function rot13(str) {
  return str.replace(/[a-zA-Z]/g, (c) => {
    return String.fromCharCode(
      c.charCodeAt(0) + (c.toLowerCase() < 'n' ? 13 : -13)
    );
  });
}

/**
 * Cleans leading digits, email, tel, mailto prefixes from emails.
 */
function cleanEmailPrefix(email) {
  let cleaned = email.trim();
  
  // 1. Remove leading digits of length 3 or more (e.g., phone numbers or zip codes)
  cleaned = cleaned.replace(/^\d{3,}/, '');
  
  // 2. Remove leading noise prefixes
  cleaned = cleaned.replace(/^(email|e-mail|mailto|tel|phone|fax)\:?/i, '');
  
  // 3. Remove any non-alphanumeric leading characters
  cleaned = cleaned.replace(/^[^a-z0-9]+/i, '');
  
  return cleaned;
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

async function main() {
  console.log("Reading CSV to clean emails...");
  if (!fs.existsSync(FILE_PATH)) {
    console.error("CSV file not found!");
    return;
  }

  const content = fs.readFileSync(FILE_PATH, "utf-8");
  const rows = parseCSV(content);
  console.log(`Parsed ${rows.length - 1} rows.`);

  const cleanedLeads = [];
  let rot13Count = 0;
  let trimmedCount = 0;
  let prefixCount = 0;

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (row.length < 12) continue;

    let email = (row[2] || "").trim();
    if (email) {
      const original = email;

      // 1. ROT13 Obfuscation Detection
      const lowerEmail = email.toLowerCase();
      if (lowerEmail.endsWith(".qr") || lowerEmail.endsWith(".pbz") || lowerEmail.endsWith(".arg")) {
        const decoded = rot13(email);
        email = decoded;
        rot13Count++;
      }

      // 2. Strict TLD Match to drop trailing run-on text
      const tldRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.(de|com|net|org|eu|info|berlin|biz|co|gmbh|hamburg|koeln|ruhr|website|bayern)/i;
      const cleanMatch = email.match(tldRegex);
      if (cleanMatch) {
        email = cleanMatch[0];
        if (email !== original && !original.toLowerCase().endsWith(".qr")) {
          trimmedCount++;
        }
      }

      // 3. Prefix Cleanups (remove leading numbers, mailto, etc.)
      const beforePrefixClean = email;
      email = cleanEmailPrefix(email);
      if (email !== beforePrefixClean) {
        prefixCount++;
      }

      if (email !== original) {
        console.log(`  -> Cleaned Email: ${original} -> ${email}`);
      }
    }

    cleanedLeads.push({
      name: row[0],
      phone: row[1],
      email: email,
      website: row[3],
      address: row[4],
      zipCode: row[5],
      rating: row[6],
      reviewCount: row[7],
      category: row[8],
      mapsUrl: row[9],
      socialMedia: row[10],
      leadScore: parseInt(row[11]) || 0,
      leadScoreReason: row[12]
    });
  }

  console.log(`Decoded ${rot13Count} ROT13 emails.`);
  console.log(`Trimmed ${trimmedCount} TLD suffix issues.`);
  console.log(`Cleaned ${prefixCount} email prefix issues.`);

  // Sort again by score descending
  cleanedLeads.sort((a, b) => b.leadScore - a.leadScore);

  console.log("Writing cleaned leads back to CSV...");
  await csvWriter.writeRecords(cleanedLeads);
  console.log("Success! CSV file cleaned and rewritten.");
}

main();
