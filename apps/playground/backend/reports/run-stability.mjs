import { chromium } from 'playwright';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
const browser=await chromium.launch({headless:true,channel:'chrome'});const out={started:new Date().toISOString(),wasmSoak:[],recovery:{}};
const page=await browser.newPage(); await page.goto('http://127.0.0.1:18082/?tech=wasm');await page.selectOption('#source','pattern');await page.click('#btnPlay');
for(let i=0;i<6;i++){await page.waitForTimeout(10000);const s=await page.locator('#stats').innerText();const png=await page.locator('#player').screenshot();const sample={sec:(i+1)*10,stats:s,hash:createHash('sha256').update(png).digest('hex')};out.wasmSoak.push(sample);fs.writeFileSync('reports/stability.json',JSON.stringify(out,null,2));console.log('soak',sample.sec,s.replaceAll('\n',' | '));}
out.wasmLog=await page.locator('#log').innerText();await page.close();
const p=await browser.newPage();await p.goto('http://127.0.0.1:18082/');await p.selectOption('#source','pattern');await p.fill('#disconnectAfter','3');await p.click('#btnPlay');await p.waitForTimeout(15000);out.recovery.stats=await p.locator('#stats').innerText();out.recovery.log=await p.locator('#log').innerText();console.log('recovery',out.recovery.stats.replaceAll('\n',' | '));out.finished=new Date().toISOString();fs.writeFileSync('reports/stability.json',JSON.stringify(out,null,2));await browser.close();
