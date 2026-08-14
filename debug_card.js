import { chromium } from "playwright";

async function main() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    viewport: { width: 1280, height: 800 },
    locale: "en-US"
  });
  const page = await context.newPage();
  
  const url = "https://www.google.com/search?q=Klempner+Kiel&tbm=lcl&hl=en";
  console.log(`Navigating to: ${url}`);
  
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  
  const title = await page.title();
  const currentUrl = page.url();
  const bodyText = await page.evaluate(() => document.body.textContent.substring(0, 1000));
  
  console.log(`Title: ${title}`);
  console.log(`URL: ${currentUrl}`);
  console.log(`Body text snippet:\n${bodyText}`);
  
  await browser.close();
}

main();
