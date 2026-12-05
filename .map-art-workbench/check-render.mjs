import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const views = [
  ['records-and-arcade',[2,2.8,-15],[0,4.3,-30.8],66],
  ['pizza-and-pretzels',[23,2.8,14],[22,5.2,30.8],70],
  ['west-concourse',[-25,3,-1],[-35.8,4.9,-5],72],
  ['fashion-upper-deck',[8,8.3,-17],[8,10.4,-30.8],69],
  ['novelty-and-shoes',[75,3,4],[76,6.3,-9.8],68],
  ['department-store',[98,4,-1],[116,8.5,0],59],
];

const browser = await chromium.launch({ args: ['--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport:{width:1100,height:660} });
  const errors = [];
  page.on('console', message => {
    if (message.type()==='error' && !message.text().includes('status of 404')) errors.push(message.text());
  });
  page.on('pageerror', error=>errors.push(error.message));
  await page.goto('http://localhost:5173/asset-review.html?map=dead-mall');
  await page.waitForFunction(()=>window.mapLoaded?.(),undefined,{timeout:30000});
  for (const [name,...params] of views) {
    const info = await page.evaluate(view=>window.review(...view),params);
    assert(info.count > 0 && info.count < 60, 'Map mesh batches out of budget');
    assert(info.normal > 4, 'Expected decoded surface normal maps');
    assert.equal(info.sign,1,'Expected one combined storefront face batch');
    assert.equal(info.signTriangles,90,'Expected 40 tenant signs plus five wayfinding signs');
    assert.equal(info.alpha,.40,'Expected the cut-out sign silhouettes');
    assert.deepEqual(info.texture,[4096,1024]);
    assert(info.emitted,'Expected decoded emission atlas');
    await page.screenshot({path:'.map-art-workbench/previews/'+name+'.jpg',quality:92});
    console.log(name, JSON.stringify(info));
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
