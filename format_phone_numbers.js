import fs from "fs";
import { createObjectCsvWriter } from "csv-writer";
import XLSX from "xlsx";

const FILE_CSV = "leads_22xxx.csv";
const FILE_EXCEL = "leads_22xxx.xlsx";

// Setup CSV Writer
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
    { id: "socialMedia", title: "Social Media Profiles" }
  ]
});

/**
 * Saves leads to Excel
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
 * Robust CSV parser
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

async function main() {
  console.log(`Reading CSV from ${FILE_CSV}...`);
  if (!fs.existsSync(FILE_CSV)) {
    console.error("CSV file not found!");
    return;
  }

  const content = fs.readFileSync(FILE_CSV, "utf-8");
  const rows = parseCSV(content);
  console.log(`Parsed ${rows.length - 1} rows.`);

  const updatedLeads = [];
  let updatedCount = 0;

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (row.length < 10) continue;

    let phone = (row[1] || "").trim();
    if (phone) {
      const original = phone;
      // If it starts with '0' and not '+49' or '0049'
      if (phone.startsWith("0") && !phone.startsWith("00")) {
        phone = "+49" + phone.slice(1);
        updatedCount++;
        console.log(`  -> Formatted Phone: ${original} -> ${phone}`);
      }
    }

    updatedLeads.push({
      name: row[0] || "",
      phone: phone,
      email: row[2] || "",
      website: row[3] || "",
      address: row[4] || "",
      zipCode: row[5] || "",
      city: row[6] || "",
      rating: row[7] || "",
      reviewCount: row[8] || "",
      category: row[9] || "",
      mapsUrl: row[10] || "",
      socialMedia: row[11] || ""
    });
  }

  console.log(`\nReformatted ${updatedCount} phone numbers.`);

  // Write CSV
  console.log(`Writing updated CSV to ${FILE_CSV}...`);
  await csvWriter.writeRecords(updatedLeads);

  // Write Excel
  console.log(`Writing updated Excel to ${FILE_EXCEL}...`);
  saveToExcel(updatedLeads, FILE_EXCEL);

  console.log("Formatting complete!");
}

main();
