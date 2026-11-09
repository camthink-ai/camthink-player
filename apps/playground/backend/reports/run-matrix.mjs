import { chromium } from 'playwright';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
const browser = await chromium.launch({ channel:'chrome', headless:true, args:['--autoplay-policy=no-user-gesture-required'] });
const result = {started:new Date().toISOString(), browser:browser.version(), node:process.version, cases:[]};
const hash = b=>createHash('sha256').update(b).digest('hex');
for (const tech of ['auto','webcodecs','mse','wasm']) for (const codec of ['h264','h265']) for (const adapter of ['annexb','avcc','neoruntime','ne301']) {
 const page=await browser.newPage({viewport:{width:1280,height:900}}); const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const row={tech,codec,adapter};
 try {
  await page.goto(`http://127.0.0.1:18082/${tech==='auto'?'':`?tech=${tech}`}`); await page.selectOption('#source','pattern'); await page.selectOption('#codec',codec); await page.selectOption('#adapter',adapter);await page.click('#btnPlay');
  await page.waitForTimeout(3000);const a=await page.locator('#player').screenshot(); await page.waitForTimeout(1200);const b=await page.locator('#player').screenshot();
  row.stats=await page.locator('#stats').innerText();row.log=await page.locator('#log').innerText();row.screenChanged=hash(a)!==hash(b);row.pageErrors=errors;
 }catch(e){row.exception=String(e)}
 result.cases.push(row);fs.writeFileSync('reports/browser-matrix.json',JSON.stringify(result,null,2));
 console.log(JSON.stringify({tech,codec,adapter,stats:row.stats?.replaceAll('\n',' | '),screenChanged:row.screenChanged,error:row.exception}));
 await page.close();
}
result.finished=new Date().toISOString();fs.writeFileSync('reports/browser-matrix.json',JSON.stringify(result,null,2));await browser.close();
