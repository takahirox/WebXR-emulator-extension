import assert from 'node:assert/strict';
import type {Page} from 'playwright';
import type {attachTarget} from './cdp-target';
import {eventually, type launchFirefox} from './firefox-driver';
import {activate} from './firefox-contract';
import type {SmokeWindow} from './browser-types';

type Target = Awaited<ReturnType<typeof attachTarget>>;
type Firefox = Awaited<ReturnType<typeof launchFirefox>>;
type Key = 'Tab' | 'ArrowRight' | '1' | 'g' | 'm';
interface Panel {
  read(script: string): Promise<any>;
  resize(width?: number, height?: number): Promise<void>;
  click(selector: string): Promise<void>;
  exit(): Promise<void>;
  key(selector: string, key: Key): Promise<void>;
  navigate(url: string): Promise<void>;
  url: string;
  start(): Promise<void>;
  state(): Promise<{frames: number; viewerPosition: number[]; ended: boolean}>;
}

// Size the extension frame itself. Resizing the inspected tab does not change the dock.
export async function chromiumPanel(page: Page, panel: Target, tools: Target, frameId: string) {
  const {backendNodeId} = await tools.command<{backendNodeId: number}>('DOM.getFrameOwner', {frameId});
  const {object} = await tools.command<{object: {objectId: string}}>('DOM.resolveNode', {backendNodeId});
  const read = async (script: string) => {
    const reply = await panel.command<{result: {value: unknown}; exceptionDetails?: unknown}>('Runtime.evaluate',
      {expression: '(()=>{' + script + '})()', returnByValue: true, awaitPromise: true});
    assert(!reply.exceptionDetails, JSON.stringify(reply.exceptionDetails));
    return reply.result.value;
  };
  return exercisePanel({
    read, url: page.url(), navigate: async url => { await page.goto(url); },
    async resize(width, height) {
      await tools.command('Runtime.callFunctionOn', {objectId: object.objectId,
        functionDeclaration: `function(w,h) {
          if (!w) { this.style.cssText=this.savedStyle; return; }
          this.savedStyle ??= this.style.cssText;
          this.style.cssText += ';flex:none!important;position:fixed!important;inset:0 auto auto 0!important;width:'+w+'px!important;height:'+h+'px!important';
        }`, arguments: [{value: width}, {value: height}]});
    },
    async click(selector) {
      const p = await panel.evaluate(async selector => {
        const node = document.querySelector(selector)!;
        node.scrollIntoView({block:'center'});
        await new Promise(requestAnimationFrame);
        const r = node.getBoundingClientRect();
        return {x:r.left+r.width/2, y:r.top+r.height/2};
      }, selector);
      const {model} = await tools.command<{model:{content:number[]}}>('DOM.getBoxModel', {backendNodeId});
      for (const type of ['mousePressed', 'mouseReleased']) await tools.command('Input.dispatchMouseEvent',
        {type, x:p.x + model.content[0], y:p.y + model.content[1], button:'left', clickCount:1});
    },
    async exit() {
      await panel.evaluate(() => document.querySelector<HTMLButtonElement>('#exitButton')!.focus());
      for (const type of ['keyDown','keyUp']) await tools.command('Input.dispatchKeyEvent',
        {type, key:'Enter', windowsVirtualKeyCode:13, text:type === 'keyDown' ? '\r' : ''});
    },
    async key(selector, key) {
      await panel.evaluate(s => document.querySelector<HTMLElement>(s)!.focus(), selector);
      const code = {ArrowRight:39, Tab:9, '1':49, g:71, m:77}[key];
      for (const type of ['keyDown','keyUp']) await tools.command('Input.dispatchKeyEvent',
        {type,key,windowsVirtualKeyCode:code, text:type === 'keyUp' ? '' : key.length === 1 ? key : ''});
    },
    async start() { await page.evaluate(() => (window as unknown as SmokeWindow).smoke.start('immersive-ar')); },
    state: () => page.evaluate(() => (window as unknown as SmokeWindow).smoke.state),
  });
}

export async function firefoxPanel(browser: Firefox) {
  const owner = `const t=Services.wm.getMostRecentWindow('navigator:browser').webxrTestToolbox;
    const tool=t.getAdditionalTools().find(item=>item.label==='WebXR');
    const b=t.doc.getElementById('toolbox-panel-iframe-'+tool.id).contentDocument.querySelector('browser');`;
  const input = (selector: string, key?: Key) => browser.chrome<void>(owner + `
    t.win.focus(); b.focus();
    const actor=b.browsingContext.currentWindowGlobal.getActor('MarionetteCommands');
    const node=await actor.findElement('css selector',arguments[0],{});
    const capabilities={toJSON:()=>({'moz:webdriverClick':true})};
    if (arguments[1]) await actor.sendKeysToElement(node,arguments[1],capabilities);
    else await actor.clickElement(node,capabilities);`, [selector,
      key && {Tab:'\uE004', ArrowRight:'\uE014', '1':'1', g:'g', m:'m'}[key]]);
  return exercisePanel({
    read: script => browser.panel(script),
    url: await browser.request<string>('GET','/url'), navigate: browser.navigate,
    async resize(width, height) {
      await browser.chrome(owner + `
        if (!arguments[0]) { b.style.cssText=b.savedStyle; return; }
        b.savedStyle ??= b.style.cssText;
        b.style.cssText += ';flex:none!important;position:fixed!important;width:'+arguments[0]+'px!important;height:'+arguments[1]+'px!important';`, [width,height]);
    },
    click: input, key: input, exit: () => input('#exitButton'),
    async start() { await activate(browser, "return window.smoke.start('immersive-ar')"); },
    state: () => browser.evaluate('return window.smoke.state'),
  });
}

async function exercisePanel(panel: Panel) {
  console.log('Checking real WebXR panel input, dock sizes and session recovery');
  const wait = (expr: string) => eventually(() => panel.read('return ' + expr), Boolean, expr, 6000);
  const idle = () => wait(`['exitButton','poseX','applyPose','resetSelected','inspect','sceneView','rightSelectButton']
    .every(id=>document.getElementById(id).matches(':disabled')) && !document.querySelector('#deviceSelect').disabled`);
  await idle();
  await wait("document.querySelector('#questModeLabel').getClientRects().length && !document.querySelector('#handheld').getClientRects().length");
  await panel.key('#deviceSelect', 'g');
  await wait("document.querySelector('#handheld').getClientRects().length && !document.querySelector('#questModeLabel').getClientRects().length");
  await panel.start();
  await wait("document.querySelector('#sessionStatus').textContent.includes('immersive-ar · Device · Touch') && document.querySelector('#hall').textContent.includes('ready')");
  await panel.click('#moveTool');
  await wait("document.querySelector('#sessionStatus').textContent.includes('Move device')");
  await panel.key('#deviceView', 'ArrowRight');
  await wait("document.querySelector('#sessionStatus').textContent.includes('Scene')");
  await panel.click('[value=rotate]');
  await wait("document.querySelector('#sessionStatus').textContent.includes('rotate')");
  await panel.click('#deviceView');
  await wait("document.querySelector('#moveTool').checked && !document.querySelector('#deviceTools').hidden");
  await panel.read("document.querySelector('#poseX').select()");
  await panel.key('#poseX', '1');
  await wait("document.querySelector('#poseX').valueAsNumber===1");
  await panel.click('#applyPose');
  const moved = await eventually(panel.state, s => s.viewerPosition[0] === 1, 'edited live pose', 6000);
  await panel.read('location.reload()');
  await wait("document.querySelector('#moveTool')?.checked && document.querySelector('#poseX').valueAsNumber===1");
  await panel.click('#resetSelected');
  await eventually(panel.state, s => !s.ended && s.frames > moved.frames && s.viewerPosition[0] === 0, 'reset live pose', 6000);
  await panel.read("for (const item of document.querySelectorAll('details')) item.open=true");
  await wait("document.querySelector('#inspector').open && document.querySelector('#features').textContent.includes('hit-test')");
  await wait("document.querySelector('#livePoses').textContent.includes('Observer') && document.querySelector('#inputInfo').textContent.includes('screen')");
  const sizes = [[320,720],[900,260]];
  for (const [width,height] of sizes) {
    await panel.resize(width,height);
    await wait(`innerWidth===${width} && innerHeight===${height}`);
    await wait("document.querySelector('#rightSelectButton').matches(':disabled') && document.querySelector('[value=rotate]').matches(':disabled')");
    await panel.key('#poseX','Tab');
    await wait("document.activeElement.id==='poseY' && document.activeElement.matches(':focus-visible')");
    const result = await panel.read(`
      const visible = el => el.getClientRects().length && getComputedStyle(el).visibility==='visible';
      const controls=[...document.querySelectorAll('button,select,input,summary')].filter(visible);
      const bad=controls.filter(el=>{
        el.focus();
        el.scrollIntoView({block:'center'});
        const r=el.getBoundingClientRect(), style=getComputedStyle(el);
        const labels=el.matches('input,select') ? [...el.labels] : [el];
        const named = labels.some(label => visible(label) && [...label.childNodes].some(
          child => child.nodeType === Node.TEXT_NODE && child.textContent.trim()));
        return document.activeElement!==el || el.tabIndex<0 || el.matches(':disabled') || !named ||
          style.outlineStyle==='none' || parseFloat(style.outlineWidth)<1 ||
          r.top<0 || r.bottom>innerHeight || r.left<0 || r.right>document.documentElement.clientWidth;
      }).map(el=>el.id||el.value||el.tagName);
      return {bad, overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth,
        columns:getComputedStyle(document.querySelector('main')).gridTemplateColumns.split(' ').length,
        scrolled:scrollY>0, count:controls.length};`);
    assert.deepEqual(result.bad, [], JSON.stringify(result));
    assert(!result.overflow && result.scrolled && result.count >= 20, JSON.stringify(result));
    assert.equal(result.columns === 1, width === 320);
  }
  await panel.resize();
  await panel.exit();
  await eventually(panel.state, s => s.ended, 'panel ends XR session', 6000);
  await idle();
  await panel.key('#deviceSelect','m');
  await wait("document.querySelector('#questModeLabel').getClientRects().length && document.querySelector('#rightSelectButton').matches(':disabled')");
  await panel.navigate('about:blank');
  await wait("document.querySelector('#sessionStatus').textContent==='Disconnected'");
  for (const [width,height] of sizes) {
    await panel.resize(width,height);
    await wait(`innerWidth===${width} && innerHeight===${height}`);
    await idle();
    await wait("document.documentElement.scrollWidth<=document.documentElement.clientWidth");
  }
  await panel.resize();
  await panel.navigate(panel.url);
  await wait("document.querySelector('#sessionStatus').textContent==='No immersive session'");
  console.log('Real panel contract passed');
}
