import axios from "axios";
import * as cheerio from "cheerio";
import https from "https";

async function main() {
  const agent = new https.Agent({ rejectUnauthorized: false });
  const url = "http://www.a-bock-sanitaer.de/";
  
  try {
    const res = await axios.get(url, { httpsAgent: agent, timeout: 5000 });
    const $ = cheerio.load(res.data);
    
    let subUrl = "";
    $("a").each((_, el) => {
      const href = $(el).attr("href") || "";
      const text = $(el).text().toLowerCase();
      if (
        href.includes("impressum") || href.includes("kontakt") ||
        text.includes("impressum") || text.includes("kontakt")
      ) {
        subUrl = href.startsWith("http") ? href : new URL(href, url).href;
      }
    });
    
    console.log("Subpage Link Found:", subUrl);
    
    let allText = $("body").text();
    
    if (subUrl) {
      const res2 = await axios.get(subUrl, { httpsAgent: agent, timeout: 5000 });
      const $2 = cheerio.load(res2.data);
      allText += " " + $2("body").text();
    }
    
    const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,10}/g;
    const emails = allText.match(emailRegex) || [];
    console.log("Extracted Emails:", [...new Set(emails)]);
    
  } catch (err) {
    console.error("Error:", err.message);
  }
}

main();
