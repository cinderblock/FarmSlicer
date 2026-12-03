// Set PLAYWRIGHT_CORE and CHROMIUM_PATH when using a shared browser installation.
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const output = process.env.UI_ARTIFACTS || path.resolve('artifacts');
fs.mkdirSync(output, {recursive:true});
(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH, args:['--no-sandbox','--enable-unsafe-swiftshader']});
  for (const [width,height] of [[1440,900],[390,844]]) {
    const page = await browser.newPage({viewport:{width,height}});
    page.on('pageerror', e => console.log('pageerror',e.message));
    await page.route('**/api/**', async route => {
      const p = new URL(route.request().url()).pathname;
      let body = [];
      if (p === '/api/auth/status') body={setup_required:false,authenticated:true,auth_disabled:false,user:{id:'test',username:'Test',role:'owner',caps:[],kind:'full'},join_groups:[],remote:false};
      else if (p === '/api/me') body={chargeable:[]};
      else if (p === '/api/status') body={server_active_jobs:0};
      else if (p === '/api/printer-access/mine') body={};
      else if (p === '/api/notifications') body={};
      await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});
    });
    await page.goto('http://127.0.0.1:5181/slice', {waitUntil:'domcontentloaded'});
    await page.getByRole('tab',{name:'Prepare'}).waitFor({timeout:60000});
    const dialog = page.getByRole('dialog',{name:"What's new"});
    if (await dialog.isVisible()) await dialog.getByRole('button',{name:'Got it'}).click();
    const points = [[0,0,0],[35,0,0],[35,35,0],[0,35,0],[0,0,35],[35,0,35],[35,35,35],[0,35,35]];
    const faces = [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]];
    const stl = `solid example\n${faces.map(f => `facet normal 0 0 0\nouter loop\n${f.map(i => `vertex ${points[i].join(' ')}`).join('\n')}\nendloop\nendfacet`).join('\n')}\nendsolid example\n`;

    await page.locator('.model-viewer input[type=file]').setInputFiles({name:'example.stl',mimeType:'model/stl',buffer:Buffer.from(stl)});
    await page.getByText('example.stl').first().waitFor({timeout:30000});
    const before = await page.locator('.model-viewer').boundingBox();
    const sidebar = page.getByRole('complementary', {name:'Objects and model settings'});
    assert.ok(await sidebar.isVisible());
    assert.equal(await page.locator('.model-viewer .object-panel').count(), 0);
    const modelSettings = page.locator('.object-settings-section').first();
    assert.equal(await modelSettings.locator('.object-settings-group').count(), 6);
    const search = modelSettings.getByRole('searchbox');
    await search.fill('Ironing');
    assert.equal(await modelSettings.locator('.object-settings-group').count(), 1);
    const ironing = modelSettings.getByLabel('Ironing', {exact:true});
    await ironing.selectOption('all solid layer');
    assert.equal(await ironing.inputValue(), 'all solid layer');
    assert.match(await modelSettings.textContent(), /1 override/);
    await page.screenshot({path:path.join(output,`farmslicer-model-settings-${width}.png`)});
    if (width === 1440) {
      await page.locator('.object-add').filter({has:page.getByLabel('What to add')}).getByRole('button',{name:'Add',exact:true}).click();
      await page.getByRole('button',{name:/Modifier 1/}).click();
      const modifier = page.locator('section[aria-label^="Settings for modifier"]');
      await modifier.getByRole('searchbox').fill('Ironing');
      assert.equal(await modifier.getByLabel('Ironing',{exact:true}).inputValue(), 'all solid layer');
      await modifier.getByLabel('Ironing',{exact:true}).selectOption('top');
      assert.equal(await modelSettings.getByLabel('Ironing',{exact:true}).inputValue(), 'all solid layer');
      assert.equal(await modifier.getByLabel('Ironing',{exact:true}).inputValue(), 'top');
    }
    await modelSettings.getByRole('button',{name:/Remove Ironing override/}).click();
    assert.equal(await modelSettings.getByRole('button',{name:/Remove Ironing override/}).count(), 0);
    await modelSettings.getByLabel('Overrides only').check();
    assert.match(await modelSettings.textContent(), /No matching settings/);
    await modelSettings.getByLabel('Overrides only').uncheck();
    await search.fill('');
    const after = await page.locator('.model-viewer').boundingBox();
    console.log(JSON.stringify({width,height,before,after,docWidth:await page.evaluate(()=>document.documentElement.scrollWidth)}));
    assert.ok(after.width > 0);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({path:path.join(output,`farmslicer-expanded-${width}.png`)});
    assert.ok(await page.locator('.object-list .object-name').count() > 0);
    if (width === 1440) {
      const files = Array.from({length: 12}, (_, i) => ({name:`part-${i}.stl`, mimeType:'model/stl', buffer:Buffer.from(stl)}));
      await page.locator('.model-viewer input[type=file]').setInputFiles(files);
      await page.waitForFunction(() => document.querySelectorAll('.object-list li').length >= 12, null, {timeout:60000});
      const list = page.locator('.object-list');
      const metrics = await list.evaluate(el => ({height:el.clientHeight, content:el.scrollHeight}));
      assert.ok(metrics.height <= 145 && metrics.content > metrics.height, JSON.stringify(metrics));
      const beforeSettings = await modelSettings.boundingBox();
      await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
      const afterSettings = await modelSettings.boundingBox();
      assert.equal(afterSettings.y, beforeSettings.y);
      await page.screenshot({path:path.join(output, 'farmslicer-many-objects.png')});
    }
    await page.close();
  }
  await browser.close();
})().catch(e=>{ console.error(e); process.exit(1); });
