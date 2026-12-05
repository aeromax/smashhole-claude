import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const browser = await chromium.launch({ args: ['--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport:{width:1100,height:660} });
  const errors = [];
  page.on('console', m=>{ if(m.type()==='error' && !m.text().includes('status of 404')) errors.push(m.text()); });
  page.on('pageerror', error=>errors.push(error.message));
  for (const [map, views] of Object.entries({
    'dead-mall': [
      ['mall-atrium',[3,2.7,-12],[6,4,-31],72],
      ['mall-wing',[71,3.3,-4.2],[81,5.2,-10],77],
      ['mall-upper-deck',[7,8.35,-22],[11,9.6,-31],76],
    ],
    'quarry-pit': [
      ['quarry-cliffs',[23,3.4,3],[59,12,-24],71],
      ['quarry-crusher',[66,7.5,10],[78,7.9,8],67],
      ['quarry-overview',[16,12,35],[-9,4,-18],73],
    ],
  })) {
    await page.goto('http://localhost:5173/asset-review.html?map='+map);
    await page.waitForFunction(()=>window.mapLoaded?.(),{timeout:20000});
    for (const [name,...params] of views) {
      const info = await page.evaluate(view=>window.review(...view),params);
      assert(info.count > 0 && info.count < 60, 'Map mesh batches out of budget');
      assert(info.normal > 4, 'Expected decoded surface normal maps');
      if (map === 'dead-mall') assert.equal(info.sign,1,'Expected the in-game storefront atlas batch');
      await page.screenshot({path:'.map-art-workbench/previews/'+name+'.jpg',quality:91});
      console.log(name,JSON.stringify(info));
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
