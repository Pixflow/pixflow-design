import assert from 'node:assert/strict';
import test from 'node:test';
import { auditPixflowEditableCssControls, compilePixflowStageBHtmlBaseline, preparePixflowEditableHtmlEvidenceSource } from '../bricks-handoff-cli.mjs';

function compile(sourceHtml: string, overrides: Record<string, unknown> = {}) {
  return compilePixflowStageBHtmlBaseline({ sourceHtml, plan: {
    sourceId: 'editable-source-control-regression',
    sourceContract: 'editable-html-empty-document',
    conversionPolicy: { sourceContract: 'editable-html-empty-document', generationScope: 'full_page' },
    bricksVersion: '2.5',
    ...overrides,
  } });
}

test('explicit image loading stays in the native image control, leaving unspecified defaults alone', () => {
  const result = compile(`<section>
    <img src="a.jpg" loading="lazy"><img src="b.jpg" loading="EAGER">
    <img src="c.jpg"><img src="d.jpg" loading="unknown">
  </section>`);
  const images = result.content.filter((node: any) => node.name === 'image');
  assert.deepEqual(images.map((node: any) => node.settings.loading), ['lazy', 'eager', undefined, undefined]);
  for (const node of images) assert.ok(!node.settings._attributes?.some((attr: any) => attr.name === 'loading'));
});

test('static asset resolution keeps authored image and source data hooks without replacing a saved URL', () => {
  const result = compile(`<!doctype html><section>
    <div id="cdn" data-r="team/collection" data-t="v1" data-p="art" hidden></div>
    <script>window.__A = function (path) { return path; };</script>
    <picture><source data-c-srcset="files/small|webp"><img id="cover" data-c="files/large|jpg" alt="Cover"></picture>
    <script>document.querySelectorAll('[data-c]').forEach(function(e){e.src=__A(e.dataset.c)});</script>
  </section>`, { sourceEvidence: { renderedSnapshot: { captureMode: 'script-disabled-import' } } });
  const img = result.content.find((n: any) => n.settings?._cssId === 'cover');
  assert.ok(img.settings._attributes.some((a: any) => a.name === 'data-c' && a.value === 'files/large|jpg'));
  assert.match(img.settings.image.url, /files\/large\.jpg$/);
  assert.ok(result.content.some((n: any) => n.settings?._attributes?.some((a: any) =>
    a.name === 'data-c-srcset' && a.value === 'files/small|webp')));
  assert.doesNotMatch(JSON.stringify(result.pageSettings), /querySelectorAll\('\[data-c\]'\)/);
});

test('empty inline decorations and script slots in segmented text survive as editable custom tags', () => {
  const page = compile(`<section><nav><span class="status"><i></i>Now<b class="track"></b></span></nav>
    <span><span class="dot"></span><span class="dot"></span></span><h1><i></i><span>Hello</span></h1>
    <script>const current = document.querySelector('nav .track'); current.textContent = 'Song';</script>
    <style>.dot { width: 4px; height: 4px; }</style></section>`,
    { sourceEvidence: { renderedSnapshot: { captureMode: 'script-disabled-import' } } });
  const empty = page.content.filter((n: any) => n.settings.customTag && !n.children.length && !n.settings.text);
  assert.deepEqual(empty.map((n: any) => [n.name, n.settings.customTag]), [
    ['div','i'], ['div','b'], ['div','span'], ['div','span'], ['div','i'],
  ]);
  assert.equal(empty[1].settings._cssClasses, 'track');
  assert.ok(!page.globalClasses.some((c: any) => c.name === 'track'));
});

test('a native section padding reset yields to authored component and utility layers', () => {
  const result = compile(`<!doctype html><style>
    @layer base, components, utilities;
    @layer base { * { padding: 0; } }
    @layer components { [data-card-band] { padding: 3rem var(--gutter); } }
    @layer utilities { @media (max-width: 500px) { .compact { padding-inline: 1rem; } } }
    :root { --gutter: 2rem; }
    </style><main><section data-card-band class="compact"><div>Card strip</div></section></main>`);
  const selector = ':where(#brx-content.pixflow-generated-page) :where(.brxe-section) { padding: 0; }';
  const reset = result.themeStylePayload.settings.css.stylesheet;
  assert.ok(reset.includes(`@layer bricks { ${selector} }`));
  assert.equal(reset.split('\n').includes(selector), false);
  assert.match(result.pageSettings.customCss, /@layer components\s*\{[^}]*padding: 3rem var\(--gutter\)/);
  assert.match(result.pageSettings.customCss, /@layer utilities\s*\{[^}]*padding-inline: 1rem/);
});

test('responsive class padding keeps an unconditional, more specific descendant variant', () => {
  const result = compile(`<!doctype html><style>
    .banner-body {padding:1rem;}
    .banner.compact .banner-body {padding:1.5rem;}
    @media print, screen and (min-width:769px) {.banner-body {padding:3rem;}}
    </style><main><section class="banner compact"><div class="banner-body">Compact</div></section>
    <section class="banner"><div class="banner-body">Default</div></section></main>`);
  const body = result.globalClasses.find(item => item.name === 'banner-body');
  assert.match(body?.settings._cssCustom ?? '', /:not\(:where\(\.banner\.compact \.banner-body\)\)\s*\{\s*padding: 3rem !important/);
});

test('keeps literal imported emoji as editable text without a WordPress image substitution', () => {
  const result = compile(`<!doctype html><main><h1>Fresh ideas 🔱</h1>
    <p>Plans <em>☀️</em></p><p>Plain text</p><img src="./sun.png" alt="☀️"></main>`);
  const heading = result.content.find(element => element.name === 'heading');
  assert.match(heading?.settings.text ?? '', /🔱/u);
  assert.match(heading?.settings._cssClasses ?? '', /\bwp-exclude-emoji\b/);
  const text = result.content.filter(element => element.name === 'text-basic');
  const styles = text.filter(element => element.settings._cssClasses?.includes('wp-exclude-emoji'));
  assert.equal(styles.length, 1);
  assert.match(styles[0]?.settings.text ?? '', /☀️/u);
  assert.ok(!result.content.find(element => element.name === 'image')?.settings._cssClasses?.includes('wp-exclude-emoji'));
});

test('full document imports keep custom properties from classes carried by the source html element', () => {
  const result = compile(`<!doctype html><html class="source-fonts"><head><style>
    .source-fonts { --source-face: Arial, sans-serif; }
    @media (max-width:500px) { html.source-fonts { --source-gap: 12px; } }
    </style></head><body><main><h1>Source typography</h1></main></body></html>`);
  assert.match(result.pageSettings.customCss, /:root\s*\{[^}]*--source-face:\s*Arial,\s*sans-serif/);
  assert.match(result.pageSettings.customCss, /@media\s*\(max-width:\s*500px\)\s*\{\s*:root\s*\{[^}]*--source-gap:\s*12px/);
});

test('native typography resolves a variable at the start of an authored font stack', () => {
  const result = compile(`<!doctype html><style>
    :root { --source-face: Arial, "Arial Fallback"; }
    .source-title { font-family: var(--source-face), sans-serif; }
    </style><main><h1 class="source-title">Source typography</h1></main>`);
  const title = result.globalClasses.find(item => item.name === 'source-title');
  assert.equal(title?.settings._typography?.['font-family'], 'Arial');
});

test('a colour used in the background shorthand keeps its scoped theme variable in the native control', () => {
  const result = compile(`<!doctype html><style>
    :root { --surface: #fff; } .dim { --surface: #151515; }
    .tile { background: var(--surface); }
    </style><main><div class="dim"><div class="tile">Evening</div></div><div class="tile">Daylight</div></main>`);
  const tile = result.globalClasses.find(item => item.name === 'tile');
  assert.equal(tile?.settings._background?.color?.raw, 'var(--surface)');
  assert.match(result.pageSettings.customCss, /\.dim\s*\{[^}]*--surface:\s*#151515/);
});

test('a frozen script-disabled import keeps its non-scripted media branch', () => {
  const html = `<!doctype html><style>
    .preview-card { padding: 24px; } @media (scripting: enabled) {.preview-card { padding: 0; }}
    @media (scripting: none) {.preview-card { margin: 16px; }}
    </style><main><div class="preview-card"><h1>Static preview</h1></div></main>`;
  const evidence = { renderedSnapshot: { captureMode: 'script-disabled-import' } };
  const result = compile(html, { sourceEvidence: evidence });
  const tile = result.globalClasses.find(item => item.name === 'preview-card');
  assert.match(tile?.settings._margin?.top ?? '', /\b16px\b/);
  assert.doesNotMatch(JSON.stringify(tile?.settings), /scripting/);
  const dynamic = compile(`${html}<script>document.title = 'Retained motion';</script>`, { sourceEvidence: evidence });
  assert.match(JSON.stringify(dynamic.globalClasses), /scripting: enabled/);
});

test('a saved browser page resolves lazy image candidates and preserves empty image slots', () => {
  const result = compile(`<!doctype html><main><div>
    <img alt="Source photograph" width="320" height="240" data-srcset="https://example.test/crop=1,2/photo.jpg 320w, https://example.test/large.jpg 640w">
    <img alt="Remote ad image" data-widget-image>
    </div></main>`, { sourceEvidence: { renderedSnapshot: { captureMode: 'script-disabled-import' } } });
  const images = result.content.filter(element => element.name === 'image');
  assert.equal(images.length, 1);
  assert.equal(images[0].settings.image.url, 'https://example.test/crop=1,2/photo.jpg');
  assert.equal(images[0].settings.altText, 'Source photograph');
  const slot = result.content.find(element => element.name === 'div' && element.settings.customTag === 'img');
  assert.ok(slot?.settings._attributes.some(attr => attr.name === 'alt' && attr.value === 'Remote ad image'));
});

test('a frozen search widget keeps editable fields without carrying over its destination', () => {
  const result = compile(`<!doctype html><main><form role="search" action="https://example.test/search">
    <label for="query">Search</label><input id="query" name="q" type="search"><button type="submit">Find</button>
    </form></main>`, { sourceEvidence: { renderedSnapshot: { captureMode: 'script-disabled-import' } } });
  const form = result.content.find(element => element.name === 'form');
  assert.equal(form?.settings.fields[0]?.sourceId, 'query');
  assert.ok(!JSON.stringify(form?.settings).includes('example.test'));
});

test('a normal responsive display rule keeps lower priority than an authored visibility state', () => {
  const result = compile(`<!doctype html><style>
    .drawer:not(.open) {display:none;}
    @media (min-width:768px) {.desktop-panel {display:block;}}
  </style><main><div class="drawer desktop-panel"><h1>Search</h1></div></main>`);
  const panel = result.globalClasses.find(item => item.name === 'desktop-panel');
  assert.doesNotMatch(panel?.settings._cssCustom ?? '', /display:\s*block/);
  assert.match(result.pageSettings.customCss, /:where\(#brx-content\) \.desktop-panel \{ display: block; \}/);
  assert.doesNotMatch(result.pageSettings.customCss, /\{ #brx-content \.desktop-panel \{ display: block;/);
});

test('editable dividers retain their authored element and allow block spacing controls', () => {
  const result = compile(`<!doctype html><style>.section-divider {height:2rem; background:#eef;}</style>
    <main><section><h1>First</h1><div class="section-divider"></div>
    <span class="empty-separator"></span><h2>Second</h2></section></main>`);
  assert.ok(!result.content.some(element => element.name === 'divider'));
  const divider = result.globalClasses.find(item => item.name === 'section-divider');
  assert.equal(divider?.settings._height, '2rem');
  assert.ok(result.content.some(element => element.settings?._cssGlobalClasses?.includes(divider?.id)));
});

test('the native form keeps the authored heading and image that precede its fields', () => {
  const result = compile(`<!doctype html><main><section><form>
    <img alt="Company logo" src="./pixflow-import/1.svg" width="60" height="50">
    <h1>Sign in to continue</h1><div><label for="login">Email</label><input id="login" type="email"></div>
    <button type="submit">Sign in</button><p>Example account</p>
    </form></section></main>`);
  const form = result.content.find(element => element.name === 'form');
  assert.ok(form);
  const heading = result.content.find(element => element.settings?.text === 'Sign in to continue');
  const logo = result.content.find(element => element.name === 'image' && element.settings?.altText === 'Company logo');
  assert.ok(heading && logo);
  assert.equal(heading.parent, form.parent);
  assert.equal(logo.parent, form.parent);
  assert.ok(result.content.indexOf(logo) < result.content.indexOf(heading));
  assert.ok(result.content.indexOf(heading) < result.content.indexOf(form));
});

test('editable fields retain input-before-label wrappers and native fields', () => {
  const result = compile(`<!doctype html><style>
    .floating > input:placeholder-shown ~ label {opacity:.65;}
  </style><main><section><form><h1>Account</h1>
    <div class="floating"><input id="account" type="email" placeholder="Email"><label for="account">Email</label></div>
    <button type="submit">Continue</button><p>Account help</p>
  </form></section></main>`);
  const form = result.content.find(element => element.name === 'form');
  assert.equal(form?.settings.fields[0]?.type, 'email');
  const children = form?.settings.pixflowHtmlGroupedLayout?.nodes.find(node => node.tag === 'div')?.children;
  assert.deepEqual(children?.filter(node => typeof node !== 'string').map(node => node.part), ['field', 'label']);
  assert.ok(result.content.some(element => element.name === 'heading' && element.settings.text === 'Account'));
  assert.match(result.pageSettings.customCss, /input:placeholder-shown ~ label/);
});

test('a grouped form keeps a styled label from affecting unstyled labels', () => {
  const result = compile(`<!doctype html><style>
    .floating label {color:#606060;}
  </style><main><form><div class="floating"><input id="name"><label for="name">Name</label></div>
    <input type="checkbox" id="updates"><label for="updates">Updates</label>
    <button type="submit">Continue</button></form></main>`);
  const form = result.content.find(element => element.name === 'form');
  assert.ok(form?.settings.pixflowHtmlGroupedLayout);
  assert.equal(form?.settings.labelTypography?.color, undefined);
  assert.match(result.pageSettings.customCss, /color: #606060;/);
});

test('native fields retain their authored row even when a form has no submit', () => {
  const result = compile(`<!doctype html><main><form><div class="row">
    <div><input id="name" placeholder="Name"></div><div><input id="email" type="email" placeholder="Email"></div>
  </div></form></main>`);
  const form = result.content.find(element => element.name === 'form');
  const row = form?.settings.pixflowHtmlGroupedLayout?.nodes.find(node => node.tag === 'div');
  assert.equal(row?.attrs['data-pixflow-form-class'], 'row');
  assert.equal(row?.children.filter(node => typeof node !== 'string').length, 2);
  assert.equal(form?.settings.pixflowHtmlHideGeneratedSubmit, true);
});

test('authored form reset controls stay in their action rows', () => {
  const result = compile(`<!doctype html><style>.actions > ::before {content: ''}</style>
    <main><form><div><input name="name" value="Default"></div>
    <ul class="actions"><li><input type="submit" value="Send"></li><li><input type="reset" value="Clear"></li></ul>
  </form></main>`);
  const form = result.content.find(element => element.name === 'form');
  const actions = form?.settings.pixflowHtmlGroupedLayout?.nodes.find(node => node.tag === 'ul');
  assert.equal(actions?.children[0]?.children[0]?.part, 'submit');
  assert.deepEqual(actions?.children[1]?.children[0]?.attrs, { type: 'reset', value: 'Clear' });
  assert.deepEqual(form?.settings.actions, []);
});

test('standalone action inputs use editable buttons and add no fake field', () => {
  const result = compile(`<!doctype html><main><ul class="actions"><li><input type="submit" value="Send"></li></ul></main>`);
  const action = result.content.find(element => element.settings.pixflowHtmlInputButtonType === 'submit');
  assert.equal(action?.name, 'button');
  assert.equal(action?.settings.text, 'Send');
  assert.equal(action?.settings.tag, 'button');
  assert.ok(!result.content.some(element => element.name === 'form'));
});

test('a standalone native field stays inside its authored flex item after HTML parsing', () => {
  const result = compile(`<!doctype html><main><div class="row"><p class="grow"><input placeholder="Email"></p><p><a href="#">Go</a></p></div></main>`);
  const field = result.content.find(element => element.name === 'form');
  const parent = result.content.find(element => element.id === field?.parent);
  assert.equal(parent?.name, 'div');
  assert.equal(parent?.settings.tag, 'div');
});

test('height-capped intrinsic images keep their automatic width after WordPress adds dimensions', () => {
  const result = compile(`<!doctype html><style>nav .logo img{max-height:28px;}</style>
    <main><nav><a class="logo" href="#"><img src="logo.png" alt="Logo"><img width="120" src="other.png" alt="Other"></a></nav></main>`);
  const images = result.content.filter(element => element.name === 'image');
  assert.equal(images.find(element => element.settings.altText === 'Logo')?.settings._width, 'auto');
  assert.notEqual(images.find(element => element.settings.altText === 'Other')?.settings._width, 'auto');
});

test('fluid single dimensions stay editable unless a scoped override changes the side count', () => {
  const result = compile(`<!doctype html><style>
    :root {--pad:clamp(1rem, 3vw, 4rem); --other:calc(1rem + 2vw)}
    .inner { display:grid; padding: 0 var(--pad); margin:var(--other) }
    @media (max-width:700px){.outer {--other:2rem 1rem}}
  </style><main><section class="outer"><div class="inner">Text</div></section></main>`);
  const inner = result.globalClasses.find(item => item.name === 'inner');
  assert.equal(inner.settings._padding?.left, 'var(--pad)');
  assert.equal(inner.settings._padding?.right, 'var(--pad)');
  assert.equal(inner.settings._margin, undefined);
  const css = [inner.settings._cssCustom, result.pageSettings.customCss].join('\n');
  assert.doesNotMatch(css, /padding:\s*0 var\(--pad\)/);
  assert.match(css, /margin:\s*var\(--other\)/);
});

test('an inheritable box shorthand variable stays a shorthand across breakpoints', () => {
  const result = compile(`<!doctype html><style>
    .band {--insets:2rem 1rem; --gap:1rem 2rem;}
    .copy {padding:var(--insets); margin:var(--gap);}
    @media (min-width:768px) {.band {--insets:3rem 2rem;}}
  </style><main><section class="band"><div class="copy">Copy</div></section></main>`);
  const copy = result.globalClasses.find(item => item.name === 'copy');
  assert.equal(copy?.settings._padding, undefined);
  assert.equal(copy?.settings._margin, undefined);
  const css = [copy?.settings._cssCustom, result.pageSettings.customCss].join('\n');
  assert.match(css, /padding: var\(--insets\);/);
  assert.match(css, /margin: var\(--gap\);/);
});

test('forms with an authored link action keep the link and the field layout', () => {
  const result = compile(`<!doctype html><main><section><h1>Contact</h1><form action="https://example.test/contact#" method="post">
    <div class="fields"><label for="person">Name</label><input id="person" name="person"></div>
    <ul><li><a class="submit" href="https://example.test/contact">Send enquiry</a></li></ul>
  </form></section></main>`);
  const form = result.content.find(element => element.name === 'form');
  assert.deepEqual(form?.settings.actions, []);
  assert.equal(form?.settings.pixflowHtmlHideGeneratedSubmit, true);
  const nodes = form?.settings.pixflowHtmlGroupedLayout?.nodes;
  const fields = nodes?.find(node => node.tag === 'div');
  assert.deepEqual(fields?.children.filter(node => typeof node !== 'string').map(node => node.part), ['label', 'field']);
  const link = nodes?.find(node => node.tag === 'ul')?.children.find(node => node.tag === 'li')?.children[0];
  assert.equal(link?.tag, 'a');
  assert.equal(link?.attrs.href, 'https://example.test/contact');
});

test('a choice value does not select an unchecked native form option', () => {
  const result = compile(`<main><section><form>
    <label for="remember">Remember me</label><input type="checkbox" id="remember" value="remember-me">
    <label for="updates">Updates</label><input type="checkbox" id="updates" value="send-updates" checked>
    <button type="submit">Continue</button>
  </form></section></main>`);
  const form = result.content.find(element => element.name === 'form');
  const remember = form?.settings.fields.find(field => field.sourceId === 'remember');
  const updates = form?.settings.fields.find(field => field.sourceId === 'updates');
  assert.equal(remember?.options, 'remember-me:Remember me');
  assert.equal(remember?.value, undefined);
  assert.equal(updates?.value, 'send-updates');
});

test('an authored full-height document keeps a viewport containing block in Bricks', () => {
  const html = (height: string) => `<!doctype html><style>${height} body {display:flex;align-items:center;}</style>
    <main><div><h1>Centered form</h1></div></main>`;
  const sheet = (height: string) => compile(html(height)).themeStylePayload.settings.css.stylesheet;
  assert.match(sheet('html,body{height:100%}'), /#brx-content\.pixflow-generated-page \{ height: 100vh; flex: none; \}/);
  assert.doesNotMatch(sheet('body{height:100%}'), /height: 100vh/);
  assert.doesNotMatch(sheet('html,body{height:100%} @media (max-width:480px){body{height:auto}}'), /height: 100vh/);
});

test('a shared authored height utility gives both document roots the viewport height', () => {
  const result = compile(`<!doctype html><html class="full"><style>.full {height:100% !important;}
    body {display:flex;flex-direction:column;}</style><body class="full"><header>Header</header>
    <main><div><h1>Short page</h1></div></main><footer>Footer</footer></body></html>`);
  assert.match(result.themeStylePayload.settings.css.stylesheet, /height: 100vh !important; flex: none;/);
});

test('a retained main wrapper keeps native direct-child selectors', () => {
  const result = compile(`<!doctype html><style>main > .content {padding:60px 15px 0;}
    @media (max-width:600px){main > .content {padding-inline:10px;}}</style>
    <body><header>Header</header><main class="fixed"><div class="content"><h1>Title</h1></div></main></body>`);
  assert.ok(result.content.some(element => element.settings._attributes?.some(attribute => attribute.name === 'data-pixflow-source-main')));
  const css = [result.pageSettings.customCss, ...result.globalClasses.map(item => item.settings._cssCustom)].join('\n');
  assert.match(css, /\[data-pixflow-source-main\][^{}]* > [^{}]+\{[^{}]*padding: 60px 15px 0;/);
  assert.match(css, /\[data-pixflow-source-main\][^{}]* > [^{}]+\{[^{}]*padding-inline: 10px/);
});

test('an authored inline layer position beats ordinary id rules at every width', () => {
  const result = compile(`<!doctype html><style>
    #panel {background-image:url(a.png),url(b.png);background-position:left top,left top;}
    @media (max-width:900px){#panel {background-position:left top,center center;background-size:auto,cover;}}
    @media (max-width:400px){#panel {background-position:right bottom !important;}}
  </style><main><section id="panel" style="background-position:left 0px"><h1>Panel</h1></section></main>`);
  const panel = result.content.find(element => element.settings._cssId === 'panel');
  assert.equal(panel?.settings._background?.positionX, 'left');
  assert.equal(panel?.settings._background?.positionY, '0px');
  const css = [panel.settings._cssCustom, result.pageSettings.customCss].join('\n');
  assert.doesNotMatch(css, /background-position:\s*left top,/);
  assert.match(css, /background-size:\s*auto,\s*cover/);
  assert.match(css, /background-position:\s*right bottom !important/);
});

test('the source preview uses the conversion node identities and omits authored navigation metadata', () => {
  const input = `<!doctype html><html><head><meta http-equiv="refresh" content="0; url=/unrelated"><base href="/other/">
    <style>.lead {font-size:clamp(1rem,3vw,2rem);}</style></head><body><main><h1 class="lead">Title</h1></main></body></html>`;
  const { sourceHtml, previewHtml } = preparePixflowEditableHtmlEvidenceSource(input);
  const identities = (html: string) => [...html.matchAll(/data-pf-source-id="([^"]+)"/g)].map(entry => entry[1]);
  assert.deepEqual(identities(previewHtml), ['pf-source-00001', 'pf-source-00002']);
  assert.equal(sourceHtml, input);
  const compiled = compile(sourceHtml);
  const convertedIds = compiled.structureReport.provenance.map(item => item.sourceNodeId).filter(Boolean);
  assert.deepEqual(convertedIds, identities(previewHtml).slice(1)); // Bricks flattens the outer main.
  assert.doesNotMatch(previewHtml, /<meta|<base/i);
  assert.match(sourceHtml, /<meta http-equiv="refresh"/);
  assert.match(previewHtml, /clamp\(1rem,3vw,2rem\)/);
});

test('script-disabled import evidence preserves the authored responsive document cascade', () => {
  const html = '<!doctype html><style>body { margin: 0; font-size: clamp(1rem, 4vw, 2rem); }</style><main><p>Read</p></main>';
  const baseline = compile(html);
  const observed = compile(html, { sourceEvidence: { renderedSnapshot: {
    available: true,
    captureMode: 'script-disabled-import',
    viewports: [{ id: 'desktop', documentStyles: { html: { 'font-size': '16px' }, body: { 'font-size': '32px', 'margin-top': '0px' } } }],
    nodesBySourceId: {},
  } } });
  assert.deepEqual(observed.themeStylePayload, baseline.themeStylePayload);
  assert.deepEqual(observed.pageSettings, baseline.pageSettings);
});

test('editable forms without visible labels use the unchecked native label control', () => {
  const result = compile(`<main><section><form><input aria-label="Email address" type="email" name="email"><button>Join</button></form>
    <form><label for="name">Name</label><input id="name" name="name"><button>Send</button></form></section></main>`);
  const forms = result.content.filter(item => item.name === 'form');
  assert.equal(forms.length, 2);
  assert.equal(forms[0].settings.fields[0].label, 'Email address');
  assert.equal(Object.hasOwn(forms[0].settings, 'showLabels'), false);
  assert.equal(forms[1].settings.showLabels, true);
  assert.ok(result.globalClasses.every(item => item.name !== 'pixflow-form-hidden-labels'));
});

test('quirks word-reveal headings retain their authored responsive line boxes', () => {
  const source = `<html><head><style>
    .source-title { font-size: 2rem; line-height: 1.05; }
    .word-reveal { display: inline-block; transition: opacity .3s; }
    .accent { font-style: italic; }
    @media (min-width: 640px) { .source-title { line-height: 3rem; } }
    </style></head><body><main>
    <h2 class="source-title" data-reveal-words>Set it<br><em class="accent">in motion.</em></h2>
    </main><script>
    document.querySelectorAll('[data-reveal-words]').forEach(heading => {
      const word = document.createElement('span');
      word.className = 'word-reveal';
      heading.appendChild(word);
    });
    </script></body></html>`;
  const result = compile(source);
  const heading = result.content.find(item => item.settings.customTag === 'h2');
  assert.equal(heading?.name, 'div');
  const pieces = heading.children.map(id => result.content.find(n => n.id === id));
  assert.deepEqual(pieces.map(n => n.settings.text || n.settings.html), ['Set it', '<br>', 'in motion.']);
  assert.equal(pieces[2].settings.customTag, 'em');
  assert.ok(pieces[2].settings._cssGlobalClasses.includes(result.globalClasses.find(c => c.name === 'accent').id));
  assert.equal(heading?.settings._cssId, undefined);
  assert.equal(heading?.settings._cssCustom, undefined);
  const css = result.pageSettings.customCss;
  assert.match(css, /h2\.source-title\[data-reveal-words\]:has\(> span\.word-reveal\)[^\n]+line-height: 0 !important;/);
  assert.match(css, /span\.word-reveal[^\n]+line-height: 1\.05;/);
  assert.match(css, /@media \(min-width: ?640px\) \{[^\n]+line-height: 3rem;/);
  const standards = compile('<!doctype html>' + source);
  assert.doesNotMatch(standards.pageSettings.customCss ?? '', /line-height: 0(?: !important)?;/);
});

test('an authored checkbox skin styles the actual native field and preserves its checked state', () => {
  const result = compile(`<style>
    .agreement { display:flex; align-items:flex-start; gap:16px; cursor:pointer }
    .visually-hidden { position:absolute; width:1px; height:1px; padding:0 }
    .box-wrap { margin-top:2px }
    .box { width:20px; height:20px; border:1px solid #695d48 }
    .consent:checked ~ .box { background-color:#8a6a38; border-color:#8a6a38 }
    .agreement:hover .box { border-color:#8a6a38 }
    .copy { font-size:14px; line-height:1.625; color:#f4f1ea }
    </style><main><section><form>
    <input type="text" name="customer" placeholder="Name">
    <label class="agreement"><span class="box-wrap"><input type="checkbox" name="consent" value="yes" class="consent visually-hidden" required>
    <span class="box"></span></span><span class="copy">I agree</span></label>
    <button type="button">Continue</button></form></section></main>`);
  const form = result.content.find(item => item.name === 'form');
  assert.equal(form?.settings.fields[1].type, 'checkbox');
  assert.equal(form?.settings.fields[1].required, true);
  assert.equal(form?.settings.fields[1].options, 'yes:I agree');
  const css = result.pageSettings.customCss || '';
  assert.match(css, /\.form-group:nth-child\(2\) \.options-wrapper > li > input\[type="checkbox"\] \{[^}]*appearance: none;[^}]*padding: 0 !important;[^}]*width: 20px;[^}]*height: 20px;[^}]*min-height: 0;/);
  assert.match(css, /input\[type="checkbox"\]:checked \{[^}]*background-color: #8a6a38 !important;/);
  assert.match(css, /li:hover > input\[type="checkbox"\] \{[^}]*border-color: #8a6a38;/);
  assert.match(css, /input\[type="checkbox"\] \+ label \{[^}]*font-size: 14px;/);
  assert.doesNotMatch(css, /\binput[^{}]*\{[^}]*height: 1px;/);
});

test('editable native forms keep visible sibling labels and common field controls', () => {
  const result = compile(`<style>
    .entry { border: 1px solid #345678; padding: 12px 16px; font-size: 14px; background: #f5f5f5; }
    .multiline { resize: none; }
  </style><main><section><form>
    <div><label>First name</label><input class="entry" name="first_name"></div>
    <div><label>Message</label><textarea class="entry multiline" name="message"></textarea></div>
    <button>Send</button>
  </form></section></main>`);
  const form = result.content.find(item => item.name === 'form');
  assert.ok(form);
  assert.equal(form.settings.showLabels, true);
  assert.deepEqual(form.settings.fields.map(field => field.label), ['First name', 'Message']);
  assert.equal(form.settings.fieldPadding.top, '12px');
  assert.equal(form.settings.fieldPadding.left, '16px');
  assert.equal(form.settings.fieldBorder.style, 'solid');
  assert.equal(form.settings.fieldTypography['font-size'], '14px');
  assert.doesNotMatch(form.settings._cssCustom ?? '', /padding/);
  assert.equal(form.settings.fields[1].resize, 'none');
});

test('grouped fields preserve native field settings and the source label gap', () => {
  const result = compile(`<style>.form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 22px; }
    .field { margin-bottom: 28px; } .field label { margin-bottom: 8px; font-size: 10px; }
    @media (max-width: 640px) { .form-row { grid-template-columns: 1fr; } }</style>
    <main><form><div class="form-row"><div class="field"><label>Name</label><input name="name"></div>
    <div class="field"><label>Email</label><input type="email" name="email"></div></div>
    <div class="field"><label>Message</label><textarea name="message"></textarea></div><button>Send</button></form></main>`);
  const form = result.content.find(item => item.name === 'form');
  assert.equal(form?.settings.fieldMargin?.bottom, '28px');
  assert.equal(form?.settings.labelTypography?.['font-weight'], 'inherit');
  assert.equal(form?.settings.pixflowHtmlGroupedLayout.nodes.find(node => node.attrs?.['data-pixflow-form-class'] === 'form-row').children.filter(node => node.tag === 'div').length, 2);
  assert.match(result.pageSettings.customCss, /data-pixflow-form-class~="field"[^\n]+label[^\n]+data-pixflow-grouped-form[^\n]+\{\s*margin-bottom: 8px;/);
});

test('grouped fields preserve CSS classes with responsive and state punctuation', () => {
  const result = compile(String.raw`<style>
    .form-row { display: grid; grid-template-columns: 1fr; }
    @media (min-width: 640px) { .sm\:two-columns { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    .ink\/40 { color: rgb(0 0 0 / 0.4); }
    .focus\:wide:focus { padding-left: 12px; }
    .gap-2\.5 { gap: 0.625rem; }
  </style><main><form><div class="form-row sm:two-columns">
    <div><label class="ink/40">Name</label><input class="focus:wide" name="name"></div>
    <div><label>Email</label><input type="email" name="email"></div>
  </div><button class="gap-2.5">Send</button></form></main>`);
  const form = result.content.find(item => item.name === 'form');
  const { nodes } = form?.settings.pixflowHtmlGroupedLayout;
  const row = nodes.find(node => node.tag === 'div');
  const firstField = row.children.find(node => node.tag === 'div');
  const label = firstField.children.find(node => node.part === 'label');
  const field = firstField.children.find(node => node.part === 'field');
  const submit = nodes.find(node => node.part === 'submit');
  const tokens = [row.attrs['data-pixflow-form-class'].split(' ').at(-1), label.attrs['data-pixflow-form-class'],
    field.attrs['data-pixflow-form-class'], submit.attrs['data-pixflow-form-class']];
  assert.equal(new Set(tokens).size, 4);
  for (const token of tokens) assert.match(token ?? '', /^[\w-]+$/);
  const css = result.pageSettings.customCss;
  assert.match(css, new RegExp(`@media \\(min-width: 640px\\) \\{[\\s\\S]*?data-pixflow-form-class~="${tokens[0]}"[^\\n]+\\{\\s*grid-template-columns: repeat\\(2,`));
  assert.match(css, new RegExp(`data-pixflow-form-class~="${tokens[1]}"[^\\n]+\\{\\s*color: rgb`));
  assert.match(css, new RegExp(`data-pixflow-form-class~="${tokens[2]}"[^\\n]+:focus[^\\n]+\\{\\s*padding-left: 12px;`));
  assert.match(css, new RegExp(`data-pixflow-form-class~="${tokens[3]}"[^\\n]+\\{\\s*gap: 0.625rem;`));
});

test('grouped quirks forms retain the source textarea line box without overriding authored alignment', () => {
  const source = `<html><style>.inline-copy { vertical-align: middle; }</style><body>
    <main><form><div><input name="name"><input type="email" name="email"></div>
    <div><label>Message</label><textarea class="inline-copy" rows="4" name="message"></textarea></div>
    <button>Send</button></form></main></body></html>`;
  const quirks = compile(source).pageSettings.customCss;
  const baseline = quirks.indexOf('vertical-align: top;');
  const authored = quirks.indexOf('vertical-align: middle;', baseline);
  assert.ok(baseline >= 0 && authored > baseline);
  assert.match(quirks, /textarea:is\(\[data-pixflow-grouped-form[^\n]+\{\s*vertical-align: top;/);
  const standards = compile('<!doctype html>' + source).pageSettings.customCss;
  assert.doesNotMatch(standards, /textarea:is\(\[data-pixflow-grouped-form[^\n]+\{\s*vertical-align: top;/);
});

test('an authored inline form uses native field spacing and preserves the source flex row', () => {
  const result = compile(`<style>
    .subscribe {display: flex; gap: 8px; align-items: center;}
    .email {width: 100%;}
    .send {flex-shrink: 0; padding: 12px 20px;}
    </style><main><form class="subscribe">
    <input type="email" class="email" name="email" placeholder="Email address">
    <button type="submit" class="send">Subscribe</button></form></main>`);
  const form = result.content.find(item => item.name === 'form');
  assert.deepEqual(form?.settings.fieldMargin, { top: '0', right: '0', bottom: '0', left: '0' });
  assert.equal(form?.settings._flexWrap, undefined);
  assert.match(result.pageSettings.customCss, /form\.brxe-form\[data-pixflow-source-form="[^"]+"\] \{ flex-wrap: nowrap; \}/);
  assert.match(result.pageSettings.customCss, /\.submit-button-wrapper \{ flex-shrink: 0; \}/);
});

test('an editable form preserves the direction of its authored layout class', () => {
  const result = compile(`<style>
    .flex { display: flex; } .stack { flex-direction: column; } .gap { gap: .75rem; }
    .full { width: 100%; }
    </style><form class="flex stack gap"><input class="full" type="email" name="email">
      <button class="full" type="submit">Subscribe</button></form>`);
  const form = result.content.find(item => item.name === 'form');
  const stack = result.globalClasses.find(item => item.name === 'stack');
  assert.equal(stack?.settings._flexDirection, 'column');
  assert.ok(form?.settings._cssGlobalClasses?.includes(stack?.id));
  assert.equal(form?.settings._flexDirection, undefined);
  assert.equal(form?.settings._cssCustom, undefined);
  assert.doesNotMatch(result.pageSettings.customCss, /flex-direction:/);
});

test('a source SVG display baseline stays at tag scope, below utility classes', () => {
  const result = compile(`<script src="https://unpkg.com/lucide@latest"></script>
    <style>img, svg, video, canvas { display: block; vertical-align: middle; }
      .inline-icon { display: inline-block; }</style>
    <main><i data-lucide="quote"></i><i class="inline-icon" data-lucide="arrow-right"></i></main>`, { conversionProfile: 'uploaded_html' });
  assert.match(result.pageSettings.customCss, /:where\(#brx-content\) svg \{ display: block; vertical-align: middle; \}/);
  assert.equal(result.globalClasses.find(item => item.name === 'inline-icon')?.settings._display, 'inline-block');
  assert.ok(result.content.filter(item => item.name === 'icon').every(item => !item.settings._display));
});

test('a named Lucide icon within paragraph text remains its own native child', () => {
  const result = compile(`<script src="https://unpkg.com/lucide@latest"></script>
    <style>.where {display:flex; gap:8px;} .globe {width:16px; height:16px;}</style>
    <main><p class="where"><i class="globe" data-lucide="globe" stroke-width="1.5"></i> Bogotá D.C.</p></main>`);
  const paragraph = result.content.find(item => item.settings.tag === 'p');
  assert.equal(paragraph?.children.length, 2);
  const [icon, address] = paragraph!.children.map(id => result.content.find(item => item.id === id));
  assert.equal(icon?.name, 'icon');
  assert.equal(icon?.settings.icon.icon, 'pixflow:lucide-icons:globe');
  assert.equal(icon?.settings.icon.strokeWidth, '1.5');
  assert.equal(address?.settings.tag, 'span');
  assert.match(address?.settings.text ?? '', /Bogotá D\.C\./);
});

test('an authored compact SVG inside a link retains its original paths and native dimensions', () => {
  const result = compile(`<style>.mark { width: 32px; height: 32px; }</style><main>
    <a class="button" href="#home"><svg viewBox="0 0 36 36" id="identity" class="mark" aria-hidden="true">
      <path d="M4 29 14 7h8L32 29Z" fill="currentColor"></path>
      <path d="M12 29 18 17l6 12Z" fill="#f04a23"></path>
    </svg><span>Northline</span></a></main>`, { conversionProfile: 'uploaded_html' });
  const mark = result.content.find(item => item.name === 'svg');
  assert.equal(mark?.settings._cssId, 'identity');
  assert.match(mark?.settings.code ?? '', /fill="#f04a23"/);
  assert.doesNotMatch(mark?.settings.code ?? '', /(?:class="mark"|id="identity")/);
  const global = result.globalClasses.find(item => item.name === 'mark');
  assert.ok(mark?.settings._cssGlobalClasses?.includes(global?.id));
  assert.equal(global?.settings._width, '32px');
  assert.equal(global?.settings._height, '32px');
  assert.equal(result.content.filter(item => item.name === 'icon').length, 0);
});

test('grid class reset precedes native cross-axis alignment regardless of utility token order', () => {
  for (const alignment of ['place-items', 'align-items']) {
    const result = compileMeasuredDocument('<html><style>.layout{display:grid}.centre{' + alignment + ':center}</style><body><section><div class="centre layout"><span>Label</span></div></section></body></html>');
    const el = result.content.find(item => item.settings._cssGlobalClasses?.length === 2);
    const order = el.settings._cssGlobalClasses.map((id: string) => result.globalClasses.find(item => item.id === id)?.name);
    assert.deepEqual(order, ['layout', 'centre']);
  }
});

test('named SVG icons keep intrinsic sizing inside narrow flex tracks without overriding authored limits', () => {
  const icon = (rule: string) => compileMeasuredDocument('<html><head><script src="https://unpkg.com/lucide@latest"></script><style>.track{width:2px;display:flex}.handle{width:36px;display:flex}.glyph{width:16px;height:16px}' + rule + '</style></head><body><section><div class="track"><div class="handle"><i data-lucide="move" class="glyph"></i></div></div></section></body></html>').content.find(n => n.name === 'icon').settings;
  assert.equal(icon('')._widthMax, 'none');
  assert.notEqual(icon('.glyph{max-width:75%}')._widthMax, 'none');
  // Escaped utility names on ancestors cannot constrain a descendant SVG.
  assert.equal(icon(String.raw`.max-w-\[95\%\]{max-width:95%} .xl\:max-w-\[92rem\]{max-width:92rem}`)._widthMax, 'none');
  assert.notEqual(icon('.lucide-move{max-width:75%}')._widthMax, 'none');
  assert.notEqual(icon('.handle > svg{max-inline-size:1em}')._widthMax, 'none');
  const constrained = compileMeasuredDocument(String.raw`<html><head><script src="https://unpkg.com/lucide@latest"></script><style>.track{display:flex}.cap\:icon{max-inline-size:50%}</style></head><body><section><div class="track"><i class="cap:icon" data-lucide="move"></i></div></section></body></html>`);
  assert.notEqual(constrained.content.find(n => n.name === 'icon').settings._widthMax, 'none');
  assert.notEqual(icon('@media(max-width:620px){svg{max-width:16px}}')._widthMax, 'none');
});

test('legacy Lucide names keep the original glyph for elements and submit controls', () => {
  for (const [source, target] of [['check-circle', 'circle-check-big'], ['circle-check', 'circle-check'], ['home', 'house'], ['mic-2', 'mic-vocal']]) {
    const result = compile('<script src="https://unpkg.com/lucide@latest"></script><main>' +
      '<i data-lucide="' + source + '"></i><form><input name="contact" type="email">' +
      '<button type="submit" aria-label="Join"><i data-lucide="' + source + '"></i></button></form></main>');
    const icon = result.content.find(item => item.name === 'icon');
    const form = result.content.find(item => item.name === 'form');
    assert.equal(icon?.settings.icon?.icon, 'pixflow:lucide-icons:' + target);
    assert.ok(icon?.settings._cssClasses.includes('lucide-' + source));
    assert.equal(form?.settings.submitButtonIcon?.icon, 'pixflow:lucide-icons:' + target);
  }
});

test('icon-only Lucide submissions use the native icon control without Bricks default text', () => {
  const result = compile('<script src="https://unpkg.com/lucide@latest"></script><form><input name="contact" type="email"><button type="submit" aria-label="Join"><i data-lucide="arrow-right"></i></button></form>');
  const form = result.content.find(item => item.name === 'form');
  assert.equal(form?.settings.submitButtonIcon?.icon, 'pixflow:lucide-icons:arrow-right');
  assert.equal(form?.settings.submitButtonText, '');
  assert.equal(form?.settings.submitButtonAriaLabel, 'Join');
});

test('a named Lucide submit icon stays editable in the Bricks form control', () => {
  const result = compile(`<script src="https://unpkg.com/lucide@latest"></script>
    <style>.submit-arrow {width: 16px; height: 16px;} .send {display: inline-flex; gap: 10px;}</style>
    <form><input name="contact" type="email"><button type="submit" class="send">
      Send <i class="submit-arrow" data-lucide="arrow-right"></i>
    </button></form>`);
  const form = result.content.find(item => item.name === 'form');
  assert.equal(form?.settings.submitButtonText, 'Send');
  assert.equal(form?.settings.submitButtonIcon?.icon, 'pixflow:lucide-icons:arrow-right');
  assert.equal(form?.settings.submitButtonIcon?.width, '16');
  assert.equal(form?.settings.submitButtonIconPosition, 'right');
  assert.match(result.pageSettings.customCss, /button\[type="submit"\] \{ gap: 10px; \}/);
  assert.ok(result.stage_b_icon_system.icons.some(icon => icon.id === 'arrow-right' && icon.setId === 'lucide-icons'));
});

test('native forms keep an authored submit shadow and its local CSS variables on the actual button', () => {
  const result = compile(`<style>.shadow {--ink: #12345680; --shade: 0 4px 8px var(--ink); box-shadow: var(--shade);}
    .paint {background: #f2f2f2;}</style>
    <form><input name="contact" type="email"><button type="submit" class="shadow paint">Send</button></form>`);
  const form = result.content.find(item => item.name === 'form');
  assert.equal(form?.settings.submitButtonBackgroundColor?.raw, '#f2f2f2');
  assert.equal(form?.settings._boxShadow, undefined);
  assert.match(result.pageSettings.customCss, /button\[type="submit"\] \{[^}]*box-shadow: var\(--shade\);/);
  assert.match(result.pageSettings.customCss, /button\[type="submit"\] \{[^}]*--shade: 0 4px 8px var\(--ink\);[^}]*--ink: #12345680;/);
});

test('a native submit returns to intrinsic width at the authored breakpoint', () => {
  const result = compile(`<style>.submit {width:100%;}
    @media (min-width:640px) {.submit {width:auto;}}
    </style><form><input type="email" name="email"><button class="submit" type="submit">Send</button></form>`);
  const form = result.content.find(item => item.name === 'form');
  assert.equal(form?.settings.submitButtonWidth, 100);
  assert.match(result.pageSettings.customCss, /@media \(min-width:640px\) \{[^}]*\.submit-button-wrapper \{ width: auto !important; \}/);
  assert.equal(form?.settings._cssCustom, undefined);
});

test('a native field preserves the source gap from its immediately preceding label', () => {
  const result = compile(`<style>
    .field > :not([hidden]) ~ :not([hidden]) { --tw-space-y-reverse: 0; margin-top: calc(.5rem * calc(1 - var(--tw-space-y-reverse))); }
    .field label { margin-bottom: 2px; }
    </style><form><div class="field"><label for="email">Email</label>
    <input type="email" id="email"></div><button>Send</button></form>`);
  const css = result.pageSettings.customCss;
  assert.match(css, /\.form-group:nth-child\(1\) > label \{ margin-bottom: 2px; \}/);
  assert.match(css, /label \+ input \{ margin-top: calc\(\.5rem \* calc\(1 - var\(--tw-space-y-reverse, 0\)\)\); \}/);
  assert.equal(result.content.find(item => item.name === 'form')?.settings._cssCustom, undefined);
});

test('imported selects retain their authored appearance without inheriting the Bricks chevron', () => {
  const result = compile(`<style>
    .field { padding: 10px 0; }
    select { appearance: auto; }
    .custom { appearance: none; background-image: linear-gradient(#fff, #eee); background-size: 12px 8px; }
    </style><form><input class="field" name="name">
    <select class="field" name="standard"><option>Standard</option></select>
    <select class="field custom" name="custom"><option>Custom</option></select>
    <button>Send</button></form>`);
  const form = result.content.find(item => item.name === 'form');
  assert.deepEqual(form?.settings.fieldPadding, { top: '10px', right: '0', bottom: '10px', left: '0' });
  assert.match(result.pageSettings.customCss,
    /\.form-group:nth-child\(2\) select \{ appearance: auto; background-image: none; \}/);
  assert.match(result.pageSettings.customCss,
    /\.form-group:nth-child\(3\) select \{ appearance: none; background-image: linear-gradient\(#fff, #eee\); background-size: 12px 8px; \}/);
  assert.equal(form?.settings._cssCustom, undefined);
});

test('editable textareas keep source rows and use the native per-field resize control', () => {
  const result = compile(`<style>.message { resize: none; } .notes { resize: both; }</style>
    <form><textarea class="message" name="message" rows="4"></textarea>
    <textarea class="notes" name="notes" rows="2"></textarea><button>Send</button></form>`);
  const form = result.content.find(item => item.name === 'form');
  assert.ok(form);
  assert.deepEqual(form.settings.fields.map(field => [field.name, field.sourceRows, field.resize]),
    [['message', 4, 'none'], ['notes', 2, 'both']]);
  assert.equal(form.settings.pixflowHtmlImportedFields, true);
  assert.doesNotMatch(form.settings._cssCustom ?? '', /\bresize:/);
});

test('textareas retain intrinsic sizing and scope distinct line height to its own field', () => {
  const result = compile(`<style>.field {font-size:14px;line-height:20px;} .notes {line-height:24px;min-height:7rem;}</style>
    <form><input class="field" name="name"><textarea class="field" name="message" rows="3"></textarea>
    <textarea class="field notes" name="notes" rows="2"></textarea><button>Send</button></form>`);
  const form = result.content.find(item => item.name === 'form');
  assert.deepEqual(form?.settings.fields.filter(field => field.type === 'textarea').map(field => field.sourceRows), [3, 2]);
  const css = result.pageSettings.customCss ?? '';
  assert.match(css, /\.form-group:nth-child\(2\) textarea \{ min-height: 0; \}/);
  assert.match(css, /\.form-group:nth-child\(3\) textarea \{ min-height: 7rem; \}/);
  assert.match(css, /\.form-group:nth-child\(3\) textarea \{ --pixflow-imported-field-line-height: 24px; \}/);
  assert.doesNotMatch(css, /\] textarea \{ min-height:/);
  assert.equal(form?.settings._cssCustom, undefined);
});

test('repeated field typography uses native controls even when one field has its own color', () => {
  const result = compile(`<style>.field { font-size: 14px; line-height: 20px; } .dim { color: #555; }</style>
    <form><input class="field" name="name"><select class="field dim" name="type"><option>New</option></select>
    <textarea class="field" name="notes"></textarea><button>Send</button></form>`);
  const form = result.content.find(item => item.name === 'form');
  assert.equal(form?.settings.fieldTypography?.['font-size'], '14px');
  assert.equal(form?.settings.fieldTypography?.['line-height'], '20px');
  assert.equal(form?.settings.fieldTypography?.color, undefined);
  assert.equal(form?.settings.pixflowHtmlImportedFields, true);
  assert.doesNotMatch(form?.settings._cssCustom ?? '', /\.form-group/);
  assert.match(result.pageSettings.customCss ?? '', /\[data-pixflow-source-form="[a-z0-9]+"\]\s*\.form-group:nth-child\(2\)\s+select\s*\{[^}]*color:\s*#555/);
});

test('a passive submit note remains editable after the imported form', () => {
  const result = compile(`<style>.form-note {font-size:11px;margin-top:16px;}</style>
    <main><section><form><input name="name"><div><button>Send</button>
    <p class="form-note">Appointments are confirmed by email.</p><p aria-live="polite">Waiting</p>
    </div></form><p>Other enquiries</p></section></main>`);
  const form = result.content.find(item => item.name === 'form');
  const parent = result.content.find(item => item.id === form.parent);
  const siblings = parent.children.map(id => result.content.find(item => item.id === id));
  assert.deepEqual(siblings.map(item => item.name), ['form', 'text-basic', 'text-basic']);
  assert.equal(siblings[1].settings.text, 'Appointments are confirmed by email.');
  const style = result.globalClasses.find(item => item.name === 'form-note');
  assert.ok(siblings[1].settings._cssGlobalClasses.includes(style.id));
  assert.equal(style.settings._typography['font-size'], '11px');
});

test('a detached submit note retains the quirks form margin after the note', () => {
  const result = compile(`<html><head><style>
    body {font-size:18px;} .form-flow {width:100%;} .muted-note {margin-top:16px;font-size:10px;}
    .authored-margin {margin-bottom:32px;}
    </style></head><body><main><section>
    <form class="form-flow"><input name="name"><div><button>Send</button><p class="muted-note">We will reply soon.</p></div></form>
    <form class="form-flow authored-margin"><input name="email"><div><button>Ask</button><p class="muted-note">We will help.</p></div></form>
    </section></main></body></html>`);
  const [defaultForm] = result.content.filter(item => item.name === 'form');
  assert.equal(defaultForm?.settings._margin?.bottom, undefined);
  const marker = defaultForm?.settings._attributes?.find(item => item.name === 'data-pixflow-source-form')?.value;
  assert.ok(marker);
  const flow = result.globalClasses.find(item => item.name === 'form-flow');
  assert.deepEqual(flow?.selectors?.map(item => [item.selector, item.settings]), [
    [`&[data-pixflow-source-form="${marker}"] + p`, { _margin: { bottom: '18px' } }],
  ]);
  assert.equal(result.globalClasses.find(item => item.name === 'authored-margin')?.settings._margin?.bottom, '32px');
});

test('native non-submit actions keep their original form association after detaching', () => {
  for (const [id, external] of [['', ''], ['profile', ''], ['signup', 'other']]) {
    const result = compile(`<main><form ${id ? 'id="' + id + '"' : ''}><input name="name">
      <button type="button" ${external ? 'form="' + external + '"' : ''}>Check</button></form>
      <form id="other"><input name="other"><button type="submit">Go</button></form></main>`);
    const form = result.content.find(row => row.name === 'form');
    const action = result.content.find(row => row.name === 'button');
    const attributes = Object.fromEntries(action.settings._attributes.map(attr => [attr.name, attr.value]));
    assert.equal(attributes.type, 'button');
    assert.ok(attributes.form);
    assert.equal(attributes.form, external || id || form.settings._cssId);
    if (id) assert.equal(form.settings._cssId, id);
  }
});

test('a decorated checkbox keeps its inert artwork, editable option and one trailing action', () => {
  const result = compile(`<form><div><input name="city"><input name="county"></div>
    <label><span><input type="checkbox" name="consent"><span><svg viewBox="0 0 24 24" aria-hidden="true" data-icon="test:tick" width="1em">
    <path stroke="currentColor" fill="none" d="M1 2L3 4" /></svg></span></span>Agree</label>
    <button type="button">Next</button></form>`);
  const form = result.content.find(item => item.name === 'form');
  assert.equal(form.settings.fields.at(-1).type, 'checkbox');
  const layout = JSON.stringify(form.settings.pixflowHtmlGroupedLayout || {});
  assert.match(layout, /test:tick/);
  assert.match(layout, /M1 2L3 4/);
  assert.doesNotMatch(layout, /Next/);
  assert.equal(result.content.filter(item => item.name === 'button' && item.settings.text === 'Next').length, 1);
});

test('a final non-submit button is kept without creating an unrequested submit action', () => {
  const result = compile(`<html><head><style>.form-flow {font-size:18px;} .action {margin-top:32px;background:#804120;}</style></head><body>
    <main><section><form class="form-flow"><input name="name"><input name="email"><button class="action" type="button">Request a call</button></form></section></main></body></html>`);
  const form = result.content.find(item => item.name === 'form');
  const button = result.content.find(item => item.name === 'button' && item.settings.text === 'Request a call');
  assert.equal(form?.settings.pixflowHtmlHideGeneratedSubmit, true);
  assert.equal(button?.parent, form.parent);
  assert.equal(button?.settings._attributes?.find(entry => entry.name === 'type')?.value, 'button');
  const action = result.globalClasses.find(item => item.name === 'action');
  assert.ok(button.settings._cssGlobalClasses.includes(action.id));
  assert.equal(action.settings._margin.top, '32px');
  assert.equal(form?.settings._margin?.bottom, undefined);
  const marker = form?.settings._attributes?.find(item => item.name === 'data-pixflow-source-form')?.value;
  assert.ok(marker);
  const flow = result.globalClasses.find(item => item.name === 'form-flow');
  const selector = flow?.selectors?.find(item => item.selector === `&[data-pixflow-source-form="${marker}"] + button`);
  assert.equal(selector?.settings._margin?.bottom, '18px');
});

test('a form with authored sibling spacing omits the extra Bricks field gutter', () => {
  const result = compile(`<style>.spaced > :not([hidden]) ~ :not([hidden]) { margin-top: 24px; }</style>
    <form class="spaced"><div><label>Name</label><input name="name"></div>
    <div><label>Email</label><input name="email"></div><button>Send</button></form>`);
  const form = result.content.find(item => item.name === 'form');
  assert.equal(form?.settings.fieldMargin?.bottom, '0');
  assert.ok(!result.globalClasses.some(item => item.name.startsWith('pixflow-form')));
});

test('shared rows do not impose their grid and gap on individual form controls', () => {
  const result = compile(`<style>.pair { display:grid; gap:24px; }</style>
    <form><div class="pair"><div><label>Name</label><input name="name"></div>
    <div><label>Email</label><input name="email"></div></div><button>Send</button></form>`);
  const form = result.content.find(item => item.name === 'form');
  assert.ok(form);
  assert.doesNotMatch(form.settings._cssCustom ?? '', /\.form-group:nth-child\([12]\)\s*\{[^}]*display:\s*grid/);
});

test('a responsive source field row retains its grid, exact breakpoint and gap', () => {
  const result = compile(`<style>.pair {display:grid;grid-template-columns:1fr;gap:24px;}
    @media (min-width:640px) {.pair {grid-template-columns:repeat(2,minmax(0,1fr));}}
    form > :last-child {margin-bottom:0;}
  </style><form><div class="pair"><div><label>Name</label><input name="name"></div>
    <div><label>Email</label><input name="email"></div></div><button>Send</button></form>`);
  const form = result.content.find(item => item.name === 'form');
  const marker = form?.settings.pixflowHtmlGroupedLayout?.id;
  assert.match(marker ?? '', /^[a-z0-9]+$/);
  assert.deepEqual(form?.settings.fields.map(field => field.width), [undefined, undefined]);
  assert.doesNotMatch(form?.settings._cssCustom ?? '', /margin-inline-start|width:\s*calc/);
  const css = result.pageSettings.customCss;
  assert.match(css, /@media\s*\(min-width:\s*640px\)[\s\S]*data-pixflow-grouped-form/);
  assert.match(css, /grid-template-columns:\s*repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /gap:\s*24px/);
  assert.match(css, /form > :nth-last-child\(1 of :where\(\[data-pixflow-form-source\]\)\)/);
  assert.doesNotMatch(css, /#brxe-[a-z0-9]+[^\n]*form-group/);
});

test('choice fields retain the selected source option when several options have the implicit HTML value', () => {
  const result = compile(`<main><form><div class="choice-row">
    <div><input id="first" type="radio" name="method" checked><label for="first">First</label></div>
    <div><input id="second" type="radio" name="method"><label for="second">Second</label></div>
    </div><ul><li><input type="submit" value="Send"></li></ul></form></main>`);
  const form = result.content.find(item => item.name === 'form');
  const field = form?.settings.fields[0];
  const [first, second] = field.options.split('\n').map(option => option.split(':')[0]);
  assert.notEqual(first, second);
  assert.equal(field.value, first);
  const row = form?.settings.pixflowHtmlGroupedLayout.nodes.find(node => node.tag === 'div');
  const [firstSlot, secondSlot] = row.children.filter(node => node.tag === 'div').map(node => node.children.find(item => item.part === 'field'));
  assert.deepEqual([firstSlot.option, secondSlot.option], [0, 1]);
});

test('a standalone range keeps its browser type and bounds for the Bricks field renderer', () => {
  const result = compile('<main><section><label for="rain">Rain</label><input id="rain" type="range" min="-1.5" max="2" step="any" value="1"></section></main>');
  const form = result.content.find(item => item.name === 'form');
  assert.ok(form);
  const [field] = form.settings.fields;
  assert.equal(field.sourceId, 'rain');
  assert.equal(field.sourceType, 'range');
  assert.deepEqual(field.sourceRange, { min: '-1.5', max: '2', step: 'any' });
  assert.equal(field.value, '1');
  assert.equal(form.settings.pixflowHtmlImportedFields, true);
  assert.equal(form.settings.pixflowHtmlHideGeneratedSubmit, true);
  assert.ok(!form.settings._attributes?.some(attribute => ['id', 'type', 'min', 'max', 'step', 'value'].includes(attribute.name)));
});

test('an imported body inherits its source root line height instead of the destination theme', () => {
  const result = compile(`<style>body { font: 400 15px/1.6 Arial,sans-serif; }
    html { line-height: 1.5; } body { line-height: inherit; }</style>
    <main><section><p>Body copy</p></section></main>`);
  const css = result.themeStylePayload.settings.css.stylesheet;
  assert.doesNotMatch(css, /#brx-content\.pixflow-generated-page \{ line-height: inherit; \}/);
  assert.match(css, /#brx-content\.pixflow-generated-page \{ line-height: 1\.5; \}/);
});

test('editable preformatted blocks preserve literal text and use source typography', () => {
  const result = compile(`<style>pre, code { font-family: ui-monospace, monospace; }
    .terminal { font-size: 11px; color: #e2e8f0; }</style>
    <main><section><pre class="terminal">  export config = {
    sample: "&lt;marker&gt;"
  }</pre><pre><code>const example = {name: "demo"};
  print(example);</code></pre></section></main>`);
  const pre = result.content.find(item => item.settings.customTag === 'pre' && item.settings.text);
  assert.equal(pre?.name, 'text-basic');
  assert.match(pre.settings.text, /^  export config = &#123;\n    sample: "&lt;marker&gt;"\n  &#125;$/);
  const code = result.content.find(item => item.settings.customTag === 'code');
  assert.match(code?.settings.text || '', /const example = &#123;name: "demo"&#125;;\n  print\(example\);/);
  const css = result.themeStylePayload.settings.css.stylesheet;
  assert.match(css, /pre \{ background-color: transparent; color: inherit;[^}]*white-space: pre; \}/);
  assert.match(result.pageSettings.customCss, /pre \{ font-family: ui-monospace, monospace; \}/);
  assert.match(result.pageSettings.customCss, /code \{ font-family: ui-monospace, monospace; \}/);
  assert.match(css, /\.brxe-button\):where\(:not\(pre, code\)\) \{ font-family: inherit; \}/);
  const style = result.globalClasses.find(item => item.name === 'terminal');
  assert.equal(style?.settings._typography?.['font-size'], '11px');
});

test('editable HTML buttons use authored classes without Bricks colour and size presets', () => {
  const result = compile(`<style>.btn-line { border-bottom: 1px solid; padding-bottom: 5px; }
    .small { font-size: 11px; }</style><main><section>
    <a class="btn-line" href="#collection">Explore new in</a>
    <button class="small" type="button">Open the menu</button>
    </section></main>`);
  const buttons = result.content.filter(item => item.name === 'button');
  assert.equal(buttons.length, 2);
  assert.ok(buttons.every(item => item.settings.style === undefined && item.settings.size === undefined));
  const button = result.globalClasses.find(item => item.name === 'btn-line');
  assert.equal(button?.settings._padding?.bottom, '5px');
  assert.match(result.themeStylePayload.settings.css.stylesheet, /a:where\(\.brxe-button\) \{ padding: 0; letter-spacing: inherit; \}/);
});

test('a responsive rich button uses its authored visibility in a flex row', () => {
  const result = compile(`<style>.actions {display:flex;}
    .toggle {display:inline-flex;}
    @media (min-width:800px) {.toggle {display:none;}}
    </style><main><section><div class="actions"><button class="toggle" type="button">
      <span>Open menu</span></button></div></section></main>`);
  const toggle = result.globalClasses.find(entry => entry.name === 'toggle');
  const button = result.content.find(entry => entry.settings.tag === 'button');
  assert.ok(button?.settings._cssGlobalClasses.includes(toggle.id));
  assert.equal(button?.settings._display, undefined);
  assert.equal(button?.settings._direction, undefined);
  assert.equal(toggle.settings._display, 'inline-flex');
  assert.match(toggle.settings._cssCustom || '', /@media\s*\(min-width:\s*800px\)[\s\S]*%root%[^\n]*\{[^}]*display:\s*none/);
});

test('the document paragraph reset stays weaker than responsive class spacing', () => {
  const result = compile(`<style>p { margin:0; } .caption { margin:0; }
    @media(max-width:767px) { .caption { margin:40px 0; } }</style>
    <main><section><p>Intro</p><p class="caption">Caption</p></section></main>`);
  assert.match(result.pageSettings.customCss, /:where\(#brx-content\) p \{ margin: 0; \}/);
  assert.doesNotMatch(result.pageSettings.customCss, /#brx-content p \{ margin: 0; \}/);
  const caption = result.globalClasses.find(item => item.name === 'caption');
  assert.match(caption?.settings['_margin:mobile_portrait']?.top || '', /40px\)?$/);
  assert.match(result.themeStylePayload.settings.css.stylesheet, /p:where\(\.brxe-text, \.brxe-text-basic, \.brxe-div\)/);
});

test('page-scoped list and emphasis defaults stay weaker than authored class controls', () => {
  const result = compile(`<style>
    ul { margin:0; padding:0; list-style:none; }
    b { font-weight:bolder; }
    .facts { margin:28px 0 34px; }
    .facts b { font-weight:600; }
  </style><main><section><ul class="facts"><li><b>Format</b> Studio portraits</li></ul></section></main>`);
  assert.match(result.pageSettings.customCss, /:where\(#brx-content\) ul \{[^}]*margin: 0;/);
  assert.match(result.pageSettings.customCss, /:where\(#brx-content\) b \{[^}]*font-weight: bolder;/);
  assert.doesNotMatch(result.pageSettings.customCss, /#brx-content\s+(?:ul|b) \{/);
  const facts = result.globalClasses.find(item => item.name === 'facts');
  assert.equal(facts?.settings._margin?.top, '28px');
  assert.equal(facts?.selectors?.find(item => item.selector === 'b')?.settings._typography?.['font-weight'], '600');
});

test('the editable section padding reset stays weaker than an authored footer rule', () => {
  const baseline = compile(`<!doctype html><style>footer { padding: clamp(56px, 7vw, 96px) 0 32px; }</style>
    <footer id="contact"><p>Contact the studio.</p></footer>`);
  assert.match(baseline.pageSettings.customCss, /:where\(#brx-content\) footer \{ padding: clamp/);
  assert.match(baseline.themeStylePayload.settings.css.stylesheet,
    /:where\(#brx-content\.pixflow-generated-page\) :where\(\.brxe-section\) \{ padding: 0; \}/);
});

test('bare inline text uses a span without an element-level display override', () => {
  const result = compile('<main><section><ul><li>First <b>then</b> last</li></ul></section></main>');
  const firstWord = result.content.find(item => item.settings.text?.includes('First'));
  assert.equal(firstWord?.name, 'text-basic');
  assert.equal(firstWord.settings.tag, 'span');
  assert.equal(firstWord.settings._display, undefined);
  assert.equal(firstWord.settings._cssCustom, undefined);
});

test('bare caption text avoids CSS intended for the authored span beside it', () => {
  const result = compile(`<style>.quote .author span { display: block; color: #777; font-size: 13px; }</style>
    <main><figure class="quote"><blockquote>Excellent work.</blockquote><figcaption class="author">
      <img src="https://example.com/portrait.jpg" alt=""><div>Johanna Halden<span>Founder, Halden</span></div>
    </figcaption></figure></main>`);
  const name = result.content.find(item => item.settings.text === 'Johanna Halden');
  const credit = result.content.find(item => item.settings.text === 'Founder, Halden');
  assert.equal(name?.settings.tag, 'div');
  assert.equal(name?.settings._display, 'inline');
  assert.equal(name?.settings._cssCustom, undefined);
  assert.equal(credit?.settings.customTag || credit?.settings.tag, 'span');
  assert.ok(result.globalClasses.every(item => ['author', 'quote'].includes(item.name)));
});

test('editable gradients render immediately without disabling lazy loading for image backgrounds', () => {
  const result = compile(`<style>
    .hull .strip { background: linear-gradient(#eee, #789); }
    .numbers { background: linear-gradient(#eee, #789); }
    @media (max-width:767px) { .numbers { background-image: url("https://example.com/coast.jpg"); } }
  </style><main><section class="hull"><div class="strip"><p>Hull</p></div></section>
    <section class="numbers"><p>Numbers</p></section><section class="neutral"><p>Plain</p></section></main>`);
  const elementFor = (name: string) => {
    const sourceClass = result.globalClasses.find(item => item.name === name);
    return result.content.find(item => item.settings._cssGlobalClasses?.includes(sourceClass?.id)
      || item.settings._cssClasses?.split(' ').includes(name));
  };
  assert.equal(elementFor('strip')?.settings.disableLazyLoad, true);
  assert.equal(elementFor('numbers')?.settings.disableLazyLoad, undefined);
  assert.equal(result.pageSettings.disableLazyLoad, undefined);
});

test('an inline gradient shorthand clears the class background colour in native controls', () => {
  const result = compile(`<style>.paint { background-color: #fff; }</style><main>
    <div class="paint" style="background: linear-gradient(225deg, #ffffffee, white)">Shorthand</div>
    <div class="paint" style="background-image: linear-gradient(225deg, #ffffffee, white)">Longhand</div>
    <div class="paint" style="background: linear-gradient(225deg, #ffffffee, white); background-color: red">With colour</div>
    </main>`);
  const styleFor = (text: string) => {
    const child = result.content.find(item => item.settings.text === text);
    return result.content.find(item => item.id === child?.parent)?.settings;
  };
  assert.equal(styleFor('Shorthand')?._gradient?.angle, '225');
  assert.equal(styleFor('Shorthand')?._background?.color?.raw, 'transparent');
  assert.equal(styleFor('Shorthand')?._cssCustom, undefined);
  assert.equal(styleFor('Longhand')?._gradient?.angle, '225');
  assert.equal(styleFor('Longhand')?._background?.color, undefined);
  assert.equal(styleFor('With colour')?._background?.color?.raw, 'red');
});

test('editable gradient variables retain normalized source classes and authored cascade order', () => {
  const result = compile(`<style>${String.raw`
    .paint { background-image: linear-gradient(to top, var(--stops)); }
    .from-black\/70 { --from: rgb(0 0 0 / .7); --stops: var(--from), var(--to); }
    .via-clear { --stops: var(--from), transparent, var(--to); }
    .to-clear { --to: transparent; }`}
    </style><main><section><div class="paint to-clear via-clear from-black/70">Industry</div></section></main>`);
  const text = result.content.find(item => item.settings.text === 'Industry');
  const layer = result.content.find(item => item.id === text?.parent);
  const from = result.globalClasses.find(item => item.name === 'from-black-70');
  assert.ok(layer?.settings._cssGlobalClasses?.includes(from?.id));
  assert.doesNotMatch(layer?.settings._cssClasses ?? '', /from-black\/70/);
  const css = result.pageSettings.customCss;
  assert.match(css, /\.from-black-70[^{}]*\{[^}]*--stops:\s*var\(--from\), var\(--to\)[\s\S]*\.via-clear\s*\{\s*--stops:\s*var\(--from\), transparent, var\(--to\)[\s\S]*\.to-clear\s*\{\s*--to:\s*transparent/);
});

test('a later default sizing rule keeps its source precedence over earlier media sizing', () => {
  const result = compile(`<style>
    @media (max-width:640px) {.chapter {min-height:auto; padding-top:80px;} .pinned {min-height:40vh !important;}}
    .chapter {min-height:115vh;} .pinned {min-height:110vh;}
    @media (max-width:480px) {.chapter {min-height:90vh;}}
  </style><main><section class="chapter"><p>First</p></section><section class="pinned"><p>Second</p></section></main>`);
  const chapter = result.globalClasses.find(item => item.name === 'chapter');
  const pinned = result.globalClasses.find(item => item.name === 'pinned');
  assert.equal(chapter?.settings._heightMin, '115vh');
  const css = [chapter?.settings._cssCustom, result.pageSettings.customCss].filter(Boolean).join('\n');
  assert.doesNotMatch(css, /min-height:\s*auto/);
  assert.match(css, /padding-top:\s*80px/);
  assert.match(css, /min-height:\s*90vh/);
  assert.match(pinned?.settings._cssCustom ?? '', /min-height:\s*40vh !important/);
});

test('compact priority syntax remains valid CSS in reduced-motion rules', () => {
  const result = compile(`<style>
    .reveal { opacity: 0; transform: translateY(26px); }
    @media (prefers-reduced-motion: reduce) {
      .reveal { opacity: 1!important; transform: none ! important; }
    }
    </style><main><section><h2 class="reveal">Visible with reduced motion</h2></section></main>`);
  const reveal = result.globalClasses.find(item => item.name === 'reveal');
  const css = [reveal?.settings._cssCustom, result.pageSettings.customCss].join('\n');
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(css, /opacity:\s*1\s*!\s*important\s*;/i);
  assert.match(css, /transform:\s*none\s*!\s*important\s*;/i);
  assert.doesNotMatch(css, /!\s*important\s*!\s*important/i);
});

test('reduced-motion media rules preserve an authored reveal state and its cascade', () => {
  const result = compile(`<style>
    .reveal {opacity:0; transform:translateY(1.5rem); filter:blur(0.25rem);}
    .reveal.is-visible {opacity:1; transform:translateY(0); filter:blur(0);}
    @media (prefers-reduced-motion: reduce) {
      .reveal {opacity:1; transform:none; filter:none; transition-duration:0.01ms !important;}
    }
    </style><main><section><div class="reveal"><p>Revealed copy</p></div></section></main>`);
  const reveal = result.globalClasses.find(item => item.name === 'reveal');
  assert.equal(reveal?.settings._opacity, '0');
  assert.doesNotMatch(reveal?.settings._cssCustom ?? '', /prefers-reduced-motion/);
  const css = result.pageSettings.customCss ?? '';
  assert.match(css, /#brx-content \.reveal\.is-visible \{[^}]*filter: blur\(0\);/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ #brx-content \.reveal \{[^}]*filter: none;/);
  assert.match(css, /transition-duration: 0\.01ms !important;/);
  assert.doesNotMatch(css, /filter:\s*none\s*!important/);
});

test('later base spacing only replaces the sides it sets on an earlier media rule', () => {
  const result = compile(`<style>
    @media (max-width: 640px) {
      .card { padding: 60px 0 100px; }
      .counter { padding: 20px 1px 2px; margin-bottom: 10vh; }
      .fixed { padding: 5px !important; }
    }
    .card { padding: 10vh 0; }
    .counter { padding-top: 3vh; margin-bottom: 11vh; }
    .fixed { padding: 18px; }
  </style><main><section class="card"><div class="counter fixed">Work</div></section></main>`);
  const classes = new Map(result.globalClasses.map(item => [item.name, item.settings]));
  assert.match(classes.get('card')?._padding?.top ?? '', /10vh/);
  assert.doesNotMatch(classes.get('card')?._cssCustom ?? '', /60px|100px/);
  const counterCss = classes.get('counter')?._cssCustom ?? '';
  assert.doesNotMatch(counterCss, /20px|10vh/);
  assert.match(counterCss, /padding-right: 1px/);
  assert.match(counterCss, /padding-bottom: 2px/);
  assert.match(classes.get('fixed')?._cssCustom ?? '', /padding: 5px !important/);
});

test('editable HTML does not round a source media query to a different Bricks breakpoint', () => {
  const result = compile(`<style>
    .preface { margin-top: 54px; }
    @media (max-width: 820px) { .preface { margin-top: 22px; } }
    @media (max-width: 767px) and (orientation: landscape) { .preface { margin-top: 18px; } }
  </style><main><section><p class="preface">Opening words</p></section></main>`);
  const preface = result.globalClasses.find(item => item.name === 'preface');
  assert.equal(preface?.settings._margin.top, '54px');
  assert.equal(preface.settings['_margin:mobile_landscape'], undefined);
  assert.equal(preface.settings['_margin:mobile_portrait'], undefined);
  assert.match(preface.settings._cssCustom, /@media \(max-width: 820px\)\s*\{\s*%root%\s*\{\s*margin-top: 22px !important;/);
  assert.match(preface.settings._cssCustom, /@media \(max-width: 767px\) and \(orientation: landscape\)\s*\{\s*%root%\s*\{\s*margin-top: 18px !important;/);
});

test('compatible authored border shorthands keep both native sides', () => {
  const result = compile(`<style>#services { border-top: 1px solid #432; border-bottom: 1px solid #432; }
    .panel { border-left: 2px solid #432; border-right: 1px solid #432; }</style>
    <main><section id="services"><div class="panel">Services</div></section></main>`);
  const section = result.content.find(item => item.settings._cssId === 'services');
  assert.deepEqual(section?.settings._border?.width, { top: '1', bottom: '1' });
  const panel = result.globalClasses.find(item => item.name === 'panel');
  assert.deepEqual(panel?.settings._border?.width, { left: '2', right: '1' });
  assert.doesNotMatch(section?.settings._cssCustom || '', /border-(?:top|bottom)/);
});

test('a directional border style lives with its native border width', () => {
  const result = compile(`<style>.top { border-top-width: 1px; border-top-style: solid; }
    .style-only { border-bottom-style: dashed; }</style>
    <main><section><div class="top">One</div><div class="style-only">Two</div></section></main>`);
  const top = result.globalClasses.find(item => item.name === 'top');
  assert.equal(top?.settings._border?.style, 'solid');
  assert.ok(top?.settings._border?.width?.top);
  assert.doesNotMatch(top?.settings._cssCustom || '', /border-top-style/);
  const styleOnly = result.globalClasses.find(item => item.name === 'style-only');
  assert.match(styleOnly?.settings._cssCustom || '', /border-bottom-style:\s*dashed/);
});

test('a standalone imported field does not copy ancestor layout to its form group', () => {
  const result = compile(`<style>.hero { height: 100vh; min-height: 700px; }
    .slot { display: flex; flex-direction: column; }</style>
    <main><section class="hero"><div class="slot"><input type="date" id="arrival"></div></section></main>`);
  const form = result.content.find(item => item.settings.fields?.some(field => field.sourceId === 'arrival'));
  assert.ok(form);
  assert.doesNotMatch(form.settings._cssCustom || '', /height:\s*(100vh|700px)/);
  assert.equal(form.settings._margin, undefined);
  assert.deepEqual(form.settings.fieldMargin, { top: '0', right: '0', bottom: '0', left: '0' });
  assert.equal(form.settings.pixflowHtmlHideGeneratedSubmit, true);
  assert.ok(result.globalClasses.every(item => item.name !== 'pixflow-form-hidden-submit'));
  assert.ok(result.globalClasses.find(item => item.name === 'hero')?.settings._height);
});

test('semantic captions in editable HTML inherit typography instead of Bricks image caption defaults', () => {
  const result = compile(`<style>body { color: #18202a; }
    .scene figcaption { text-align: left; }</style>
    <main><section><figure class="scene"><figcaption class="caption"><h2>The atrium</h2></figcaption></figure></section></main>`);
  const reset = result.themeStylePayload.settings.css.stylesheet;
  assert.match(reset, /figcaption:where\(:not\(\.bricks-image-caption, \.bricks-image-caption-custom\)\) \{ color: inherit; font-size: inherit; margin: 0; text-align: inherit; \}/);
  const heading = result.content.find(item => item.settings.text === 'The atrium');
  assert.ok(heading);
  assert.equal(heading.settings._cssId, undefined);
  assert.equal(heading.settings._typography?.color, undefined);
  const caption = result.content.find(item => item.settings.customTag === 'figcaption');
  assert.ok(caption);
  assert.equal(caption.settings._margin, undefined);
  assert.equal(caption.settings._typography, undefined);
});

test('editable quotes respect a source document reset without overpowering class styling', () => {
  const result = compile(`<style>
    blockquote, figure { margin: 0; }
    .pull-quote { margin-top: 36px; padding-left: 20px; border-left: 1px solid #282628; }
  </style><main><section><blockquote class="pull-quote">A source quote</blockquote></section></main>`);
  const reset = result.themeStylePayload.settings.css.stylesheet;
  assert.match(reset, /\) blockquote \{ position: static; margin: 0; padding: 0; border: 0; font-weight: inherit; font-size: inherit; font-family: inherit; \}/);
  assert.doesNotMatch(reset, /blockquote:is\(\.brxe-/);
  const quote = result.globalClasses.find(item => item.name === 'pull-quote');
  assert.equal(quote?.settings._margin?.top, '36px');
  assert.equal(quote?.settings._padding?.left, '20px');
  assert.equal(quote?.settings._border?.width?.left, '1');
});

test('an editable disclosure keeps its native summary tag with nested elements', () => {
  const result = compile(`<style>.question { display:flex; gap:8px; }</style>
    <main><details class="faq" open><summary class="question">What are the hours? <span>More</span></summary>
    <p>We open at 9am.</p></details><details><summary><span>Where are you?</span></summary>
    <p>Manchester.</p></details></main>`);
  const disclosures = result.content.filter(item => item.settings.customTag === 'details');
  assert.equal(disclosures.length, 2);
  assert.equal(disclosures[0].settings._attributes?.some(item => item.name === 'open'), true);
  assert.equal(disclosures[1].settings._attributes?.some(item => item.name === 'open') ?? false, false);
  for (const disclosure of disclosures) {
    const summary = result.content.find(item => item.id === disclosure.children[0]);
    assert.equal(summary?.settings.customTag, 'summary');
    assert.equal(summary?.name, 'div');
    assert.ok(summary.children.length > 0);
    assert.doesNotMatch(summary.settings._cssCustom ?? '', /display:/);
  }
  assert.equal(result.globalClasses.find(item => item.name === 'question')?.settings._display, 'flex');
  assert.match(result.themeStylePayload.settings.css.stylesheet, /:where\(details\) > :where\(summary\.brxe-div, summary\.brxe-text-basic\) \{ display: list-item; \}/);
});

test('native border widths and colours keep the source reset separate', () => {
  const result = compile(`<style>
    *, ::before, ::after {border-width: 0; border-style: solid;}
    .border-l {border-left-width: 1px;}
    .quote-color {border-color: #c7ff39;}
    .frame {border-width:1px;} .frame-transparent {border-color:transparent;}
  </style><main><blockquote class="border-l quote-color">An editorial quote</blockquote>
    <div class="frame frame-transparent">A transparent frame</div></main>`);
  const width = result.globalClasses.find(item => item.name === 'border-l');
  assert.deepEqual(width?.settings._border, { width: { left: '1' } });
  assert.doesNotMatch(width?.settings._cssCustom ?? '', /border-left-width|border-style/);
  const frame = result.globalClasses.find(item => item.name === 'frame');
  assert.deepEqual(frame?.settings._border, { width: { top: '1', right: '1', bottom: '1', left: '1' } });
  const transparent = result.globalClasses.find(item => item.name === 'frame-transparent');
  assert.deepEqual(transparent?.settings._border, { color: { raw: 'transparent' } });
  const reset = result.themeStylePayload.settings.css.stylesheet;
  assert.match(reset, /blockquote \{[^}]*border-width: 0;/);
  assert.match(result.pageSettings.customCss, /\) \* \{[^}]*border-style: solid;/);
});

test('an authored leading utility wins even if Bricks encounters that class first', () => {
  const result = compile(`<style>.text-xl { font-size: 20px; line-height: 28px; }
    .leading-relaxed { line-height: 1.625; }</style>
    <main><section><p class="leading-relaxed">Intro</p>
    <blockquote class="text-xl leading-relaxed">A source quote</blockquote></section></main>`);
  const leading = result.globalClasses.find(item => item.name === 'leading-relaxed');
  const compound = leading?.selectors?.find(entry => entry.selector === '&.text-xl');
  assert.equal(compound?.settings._typography?.['line-height'], '1.625');
  assert.doesNotMatch(leading?.settings._cssCustom ?? '', /line-height/);
});

test('editable elements use the Bricks ID control and own the styles of authored IDs', () => {
  const result = compile('<style>#portfolio { padding-top: 32px; } #work-title { color: #224433; }</style><main><section id="portfolio"><h2 id="work-title">Current work</h2><a href="#work-title">See the work</a></section></main>');
  const settings = result.content.map(item => item.settings);
  const heading = settings.find(item => item.text === 'Current work');
  assert.equal(heading?._cssId, 'work-title');
  assert.ok(!heading?._attributes?.some(item => item.name === 'id'));
  const section = settings.find(item => item._cssId === 'portfolio');
  assert.equal(section?._padding?.top, '32px');
  assert.ok(heading?._typography?.color);
  assert.ok(!result.globalClasses.some(item => item.name.startsWith('pixflow-source-id-')));
});

test('editable strike elements retain their semantic tag and native authored position', () => {
  const result = compile(`<style>#rail s { position: absolute; left: -1px; width: 3px; height: 3px; clip-path: circle(50%); }</style>
    <main><div id="rail"><s style="top: 18.2%"></s><s>Superseded</s></div></main>`);
  const rail = result.content.find(item => item.settings._cssId === 'rail');
  const markers = result.content.filter(item => item.parent === rail?.id);
  assert.deepEqual(markers.map(({ name, settings }) => [name, settings.customTag]), [['div', 's'], ['text-basic', 's']]);
  assert.equal(markers[0].settings._top, '18.2%');
  assert.equal(markers[1].settings.text, 'Superseded');
  const styles = rail?.selectors?.find(entry => entry.selector === 's')?.settings;
  assert.deepEqual(styles, { _position: 'absolute', _left: '-1px', _width: '3px', _height: '3px' });
  assert.match(rail?.settings._cssCustom ?? '', /clip-path: circle\(50%\);/);
  assert.doesNotMatch(rail?.settings._cssCustom ?? '', /position:|left:|width:|height:/);
});

test('a line break between editable text children remains a line break on the frontend', () => {
  const result = compile('<main><div class="keywords">Direction<br>Identity<br>Motion</div></main>');
  const direction = result.content.find(item => item.settings.text === 'Direction');
  const children = result.content.filter(item => item.parent === direction?.parent);
  assert.deepEqual(children.map(item => item.settings.text || item.settings.html),
    ['Direction', '<br>', 'Identity', '<br>', 'Motion']);
});

test('a styled main keeps its own classes and anchor when navigation precedes it', () => {
  const result = compile(`<style>.pinned { position: fixed; } .hero { position: relative; min-height: 100vh; }</style>
    <html><body><nav class="pinned"><a href="#intro">Explore</a></nav>
    <main id="intro" class="hero"><div><h1>Find your rhythm</h1></div></main></body></html>`);
  const nav = result.content.find(item => item.settings.tag === 'nav');
  const main = result.content.find(item => item.settings._cssId === 'intro');
  const hero = result.globalClasses.find(item => item.name === 'hero');
  assert.ok(nav && main && hero);
  assert.ok(!nav.settings._cssGlobalClasses?.includes(hero.id));
  assert.ok(main.settings._cssGlobalClasses?.includes(hero.id));
  assert.ok(!main.parent);
  assert.equal(main.children.length, 1);
  assert.ok(!main.settings._attributes?.some(attribute => attribute.name === 'id'));
});

test('standalone emphasis keeps the source tag used by CSS and runtime selectors', () => {
  const result = compile(`<style>.metric strong { display: block; font-size: 30px; }</style>
    <main><section><div class="metric"><strong data-count="84">0</strong><small>Projects</small></div></section></main>`);
  const count = result.content.find(item => item.settings.text === '0');
  const label = result.content.find(item => item.settings.text === 'Projects');
  assert.equal(count?.name, 'text-basic');
  assert.equal(count?.settings.customTag, 'strong');
  assert.ok(count?.settings._attributes?.some(attribute => attribute.name === 'data-count' && attribute.value === '84'));
  assert.equal(label?.settings.customTag, 'small');
});

test('keep an empty runtime image when the retained script assigns its source through a local query', () => {
  const source = `<main>
      <section><h2>Selected projects</h2><button data-preview="https://example.com/project.webp">Preview</button></section>
      <div class="archive-preview"><img src="" alt="Archive preview"></div>
    </main>
    <script>
      const preview = document.querySelector('.archive-preview');
      const image = preview.querySelector('img');
      document.querySelector('button').addEventListener('mouseenter', event => {
        image.src = event.currentTarget.dataset.preview;
      });
    </script>`;
  const result = compile(source);
  assert.ok(result.content.some(item => item.name === 'html' && item.settings.html.includes('alt="Archive preview"')));
});

test('editable HTML uses the declared Google font in native typography and supplies the install sidecar', () => {
  const source = `<head>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;700&amp;display=swap">
    <style>.display {font-family: "Space Grotesk", sans-serif;}</style>
  </head><body><main><h1 class="display">Current work</h1></main></body>`;
  const result = compile(source);
  const font = result.stage_b_font_system.fonts?.find(item => item.familyId === 'space-grotesk');
  assert.equal(font?.provider, 'google_fonts');
  assert.deepEqual(font?.requiredWeights, ['400', '700']);
  const owner = result.globalClasses.find(item => item.name === 'display');
  assert.equal(owner?.settings._typography?.['font-family'], 'Space Grotesk');
});

test('arbitrary-value classes preserve authored type on editable inline markup', () => {
  const result = compile(`<head>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1">
    <style>${String.raw`[class*="Space_Grotesk"] {font-family: Geist, sans-serif !important;}
      .font-\[\'Instrument_Serif\'\] {font-family: 'Instrument Serif';}
      .italic {font-style: italic;} .font-normal {font-weight: 400;}`}</style>
    </head><body><main><h1 class="font-['Space_Grotesk']">Make it <em class="font-['Instrument_Serif'] italic font-normal">feel real</em></h1></main></body>`);
  const heading = result.content.find(item => item.name === 'heading');
  assert.equal(heading?.settings.customTag, 'em');
  assert.equal(heading?.settings.text, 'feel real');
  const styles = heading.settings._cssGlobalClasses.map(id => result.globalClasses.find(c => c.id === id).settings._typography);
  assert.deepEqual(Object.assign({}, ...styles), { 'font-family': 'Instrument Serif', 'font-style': 'italic', 'font-weight': '400' });
});

test('editable typography keeps the browser generic fallback in the native font control', () => {
  const result = compile(`<style>.display {font-family: "Unavailable Family", system-ui, sans-serif;}</style>
    <main><section><h2 class="display">Heading</h2></section></main>`);
  const owner = result.globalClasses.find(item => item.name === 'display');
  assert.equal(owner?.settings._typography?.['font-family'], 'system-ui');
  assert.equal(owner?.settings._typography?.fallback, 'sans-serif');
});

test('an important source font stack has one owner with the authored fallback and priority', () => {
  const result = compile(`<style>.serif {font-family:'Newsreader', serif !important;}</style>
    <main><section><h2 class="serif">Field notes</h2></section></main>`);
  const styled = result.globalClasses.find(item => item.name === 'serif');
  assert.match(styled?.settings._cssCustom ?? '', /font-family: 'Newsreader', serif !important;/);
  assert.doesNotMatch(result.pageSettings.customCss ?? '', /\.serif\s*\{[^}]*font-family:/);
});

test('an inline body font retains its family and fallback on the imported page', () => {
  const result = compile(`<!doctype html><html><head>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">
    <style>html {font-family: system-ui;} body {font-family: serif;}</style>
    </head><body style="font-family: 'Inter', sans-serif; font-weight: 500;">
    <main><p>Keep the imported line breaks.</p></main></body></html>`);
  const bodyRules = result.themeStylePayload.ownership.declarations
    .filter(rule => rule.selector === 'body' && rule.property === 'font-family');
  assert.equal(bodyRules.at(-1)?.value, "'Inter', sans-serif");
  assert.match(result.themeStylePayload.settings.css.stylesheet,
    /#brx-content\.pixflow-generated-page \{ font-family: 'Inter', sans-serif; \}/);
  assert.doesNotMatch(result.themeStylePayload.settings.css.stylesheet, /font-family: Arial/);
});

test('a whole-document import preserves finite and variable Google Font weights on the page', () => {
  const result = compile(`<!doctype html><html><head>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;700&amp;family=Inter:wght@100..900">
    <style>body {font: 16px/1.5 Geist,sans-serif} .lead {font-family: Geist, Inter, sans-serif; font-weight: 300;}
    .lead strong {font-family: Geist, Inter, sans-serif !important;}</style>
    </head><body><p class="lead"><strong>Text must wrap</strong> as it did in the source.</p></body></html>`, {
    conversionProfile: 'uploaded_html',
  });
  const geist = result.stage_b_font_system.fonts.find(font => font.family === 'Geist');
  const inter = result.stage_b_font_system.fonts.find(font => font.family === 'Inter');
  assert.match(geist?.sourceWeightAlias ?? '', /^Pixflow Source Geist [a-z0-9]+$/);
  assert.deepEqual(geist?.staticVariants, ['400', '500', '700']);
  assert.match(inter?.sourceWeightAlias ?? '', /^Pixflow Source Inter [a-z0-9]+$/);
  assert.deepEqual(inter?.sourceWeightFaces, ['100..900']);
  const lead = result.globalClasses.find(item => item.name === 'lead');
  assert.equal(lead?.settings._typography?.['font-family'], geist?.sourceWeightAlias);
  assert.equal(lead?.settings._typography?.['font-weight'], '300');
  assert.equal(lead?.settings._typography?.fallback, `Geist, "${inter?.sourceWeightAlias}", Inter, sans-serif`);
  const css = JSON.stringify([result.pageSettings, result.globalClasses, result.themeStylePayload]);
  assert.match(css, /Inter, sans-serif !important/);
  assert.doesNotMatch(css, /sans-serif !important\\"/);
});

test('inline body and element fonts use the exact face ranges declared by the source', () => {
  const result = compile(`<!doctype html><html><head>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600">
    </head><body style="font-family:&quot;Inter&quot;, sans-serif; font-weight:500;">
    <main><h2 style='font: 1rem/1.3 Inter, sans-serif;'>An inline heading</h2></main></body></html>`, {
    conversionProfile: 'uploaded_html',
  });
  const alias = result.stage_b_font_system.fonts[0]?.sourceWeightAlias;
  assert.match(alias ?? '', /^Pixflow Source Inter [a-z0-9]+$/);
  const body = result.themeStylePayload.ownership.declarations.filter(rule => rule.selector === 'body' && rule.property === 'font-family');
  assert.equal(body.at(-1)?.value, `"${alias}", Inter, sans-serif`);
  const heading = result.content.find(item => item.settings.text === 'An inline heading');
  assert.equal(heading?.settings._typography?.['font-family'], alias);
  assert.equal(heading?.settings._typography?.fallback, 'Inter, sans-serif');
});

test('source font intervals retain each style without treating a fallback minimum as another authored face', () => {
  const result = compile(`<!doctype html><html><head>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Newsreader:ital,opsz,wght@0,6..72,400..800;1,6..72,500..750">
    <style>.title {font-family: Newsreader, serif; font-weight: 300;}</style>
    </head><body><h1 class="title">An editorial heading</h1></body></html>`, { conversionProfile: 'uploaded_html' });
  const font = result.stage_b_font_system.fonts.find(item => item.family === 'Newsreader');
  assert.deepEqual(font?.sourceWeightFaces, ['400..800', '500..750italic']);
  assert.deepEqual(font?.staticVariants, ['400', '500italic']);
  const title = result.globalClasses.find(item => item.name === 'title');
  assert.equal(title?.settings._typography?.['font-family'], font?.sourceWeightAlias);
  assert.equal(title?.settings._typography?.['font-weight'], '300');
});

test('logical sibling margins win over the imported zero-specificity reset', () => {
  const result = compile(`<style>
    * {margin:0;}
    :where(.overlap > :not(:last-child)) {margin-inline-end:-16px;}
    .overlap > :not([hidden]) ~ :not([hidden]) {margin-left:-16px;}
    </style><main><div class="overlap"><img src="one.png"><img src="two.png"></div></main>`);
  const css = result.globalClasses.find(item => item.name === 'overlap')?.settings._cssCustom ?? '';
  assert.match(css, /%root% > :where\(:not\(:last-child\)\) \{\s*margin-inline-end: -16px;/);
  assert.match(css, /%root% > :not\(\[hidden\]\) ~ :not\(\[hidden\]\) \{\s*margin-left: -16px;/);
});

test('independent translation still composes with the native transform control', () => {
  const result = compile(`<style>.lifted {translate:0 -8px;} .lifted {transform:translateY(-8px);}</style>
    <main><img class="lifted" src="portrait.png" alt="Portrait"></main>`);
  const lifted = result.globalClasses.find(item => item.name === 'lifted');
  assert.equal(lifted?.settings._transform?.translateY, '-8px');
  assert.match(result.pageSettings.customCss ?? '', /#brx-content \.lifted \{ translate: 0 -8px; \}/);
  assert.doesNotMatch(lifted?.settings._cssCustom ?? '', /translate:/);
});

test('a later source grid definition supersedes an earlier mobile rule with equal specificity', () => {
  const result = compile(`<style>
    .metrics {display: grid; grid-template-columns: repeat(2, 1fr);}
    @media (max-width: 640px) {
      .metrics {grid-template-columns: 1fr;}
      .quote, .entry {grid-column: auto;}
      .related {grid-template-columns: 1fr;}
    }
    .metrics {grid-template-columns: repeat(3, 1fr);}
    .quote {grid-column: 4 / 13;}
    .entry {grid-column: 1 / -1;}
    .related {display: grid;}
    </style><main>
    <div class="metrics"><p class="quote">Quotation</p><p class="entry">Details</p></div>
    <div class="related">Related</div>
    </main>`);
  const metrics = result.globalClasses.find(item => item.name === 'metrics');
  const quote = result.globalClasses.find(item => item.name === 'quote');
  const related = result.globalClasses.find(item => item.name === 'related');
  assert.equal(metrics?.settings._gridTemplateColumns, 'repeat(3, 1fr)');
  assert.doesNotMatch(metrics?.settings._cssCustom ?? '', /grid-template-columns: 1fr/);
  assert.doesNotMatch(quote?.settings._cssCustom ?? '', /grid-column: auto/);
  assert.doesNotMatch(result.pageSettings.customCss ?? '', /grid-column: auto/);
  assert.match(related?.settings._cssCustom ?? '', /grid-template-columns: 1fr/);
});

test('responsive grid placement keeps shorthand and longhand source order across classes', () => {
  const result = compile(`<style>
    .footer-grid { display: grid; }
    @media (min-width: 1024px) {
      .footer-grid { grid-template-columns: repeat(12, minmax(0, 1fr)); }
      .span-two { grid-column: span 2 / span 2; }
      .start-seven { grid-column-start: 7; }
    }
    </style><main><div class="footer-grid"><div class="start-seven span-two"><p>Explore</p></div></div></main>`);
  const css = result.pageSettings.customCss;
  assert.match(css, /@media \(min-width: 1024px\)[\s\S]*?\.span-two\s*\{\s*grid-column: span 2 \/ span 2;[\s\S]*?\.start-seven\s*\{\s*grid-column-start: 7;/);
  assert.ok(result.globalClasses
    .filter(entry => ['span-two', 'start-seven'].includes(entry.name))
    .every(entry => !/grid-column/.test(entry.settings._cssCustom ?? '')));
});

test('source heading defaults also reach an editable heading made of native child elements', () => {
  const result = compile(`<style>h1,h2 {font-weight: inherit;}</style>
    <main><h1><span><i>Marcus</i></span> <span><i>Thorne</i></span></h1></main>`);
  const heading = result.content.find(item => item.settings.customTag === 'h1');
  assert.equal(heading?.name, 'div');
  assert.equal(result.content.filter(item => heading?.children.includes(item.id) && item.name === 'div').length, 2);
  assert.match(result.themeStylePayload.settings.css.stylesheet,
    /h1:where\(\.brxe-heading, \.brxe-div, \.brxe-block\) \{ font-weight: inherit; \}/);
});

test('landmark-scoped dimensions live on native selectors of the existing source class', () => {
  const result = compile(`<style>
    footer .signature {width: 200px; margin-bottom: 28px; clip-path: circle(50%);}
    </style><main><div><img class="signature" src="https://example.test/other.svg" alt="An ordinary signature"></div>
    <footer><img class="signature" src="https://example.test/footer.svg" alt="Footer signature"></footer></main>`);
  const signature = result.globalClasses.find(item => item.name === 'signature');
  assert.equal(signature?.settings._width, undefined);
  const footer = signature?.selectors?.find(item => item.selector === '&:is(footer *)');
  assert.equal(footer?.settings._width, '200px');
  assert.equal(footer?.settings._margin?.bottom, '28px');
  assert.match(signature?.settings._cssCustom ?? '', /clip-path: circle\(50%\)/);
  assert.doesNotMatch(signature?.settings._cssCustom ?? '', /\bwidth:|margin-bottom:/);
});

test('the editable page reset leaves grid children at the browser intrinsic minimum', () => {
  const result = compile(`<style>.cols {display: grid; grid-template-columns: 1fr 1fr;}</style>
    <main><div class="cols"><div><p>example-portfolio-address</p></div><div>Services</div></div></main>`);
  assert.match(result.themeStylePayload.settings.css.stylesheet,
    /:where\(\.brxe-section, \.brxe-container, \.brxe-block, \.brxe-div\) \{ display: block; \}/);
  assert.ok(result.content.every(item => !item.settings._widthMin));
});

test('a full-page import keeps negative layers above its converted document background', () => {
  const result = compile(`<!doctype html><style>
    body {background: #f4ebe1;}
    .section-background {position: absolute; z-index: -10;}
    </style><main><section><div class="section-background">CRAV</div><h1>The burger</h1></section></main>`, {
    conversionProfile: 'uploaded_html',
  });
  const background = result.globalClasses.find(item => item.name === 'section-background');
  assert.equal(String(background?.settings._zIndex), '-10');
  assert.match(result.themeStylePayload.settings.css.stylesheet,
    /#brx-content\.pixflow-generated-page \{[^}]*isolation: isolate;/);
  const fragment = compile('<div class="section-background">A partial import</div>');
  assert.doesNotMatch(fragment.themeStylePayload.settings.css.stylesheet, /isolation: isolate/);
});

test('a fixed inline SVG size keeps its native controls and wins over responsive class sizing', () => {
  const result = compile(`<!doctype html><style>
      @media (min-width: 1024px) { .wide {height: 80px;} .shared {height: 72px;} .forced {height: 90px !important;} }
    </style><main><div>
    <svg class="wide shared forced" viewBox="0 0 1200 120" preserveAspectRatio="none" style="width:1846px;height:50px">
      <path d="M0 10 H1200 V120 H0 Z"></path>
    </svg>
    <div class="shared">Another use without an inline size</div>
    </div></main>`);
  const svg = result.content.find(item => item.name === 'svg');
  assert.equal(svg?.settings._width, '1846px');
  assert.equal(svg?.settings._widthMax, 'none');
  assert.equal(svg?.settings._height, '50px');
  const wide = result.globalClasses.find(item => item.name === 'wide');
  assert.match(wide?.settings._cssCustom ?? '', /%root%%root%%root%%root% \{\s*height: 80px;/);
  const shared = result.globalClasses.find(item => item.name === 'shared');
  assert.match(shared?.settings._cssCustom ?? '', /height: 72px;/);
  const forced = result.globalClasses.find(item => item.name === 'forced');
  assert.match(forced?.settings._cssCustom ?? '', /height: 90px !important;/);
});

test('a bundled browser font is preserved in the native typography and font installer input', () => {
  const result = compile(`<!doctype html><style>
    @font-face { font-family: "Bundle Fixture Sans"; src:url("./pixflow-import/1.woff2") format("woff2"); font-weight:400; }
    .intro { font-family: "Bundle Fixture Sans", sans-serif; }
    </style><main><p class="intro">Bundled font</p></main>`, { localFontRefs: ['./pixflow-import/1.woff2'] });
  assert.equal(result.stage_b_font_system.fonts[0].provider, 'local_asset');
  assert.equal(result.stage_b_font_system.fonts[0].variants[0].sourceRef, './pixflow-import/1.woff2');
  assert.match(result.globalClasses.find(item => item.name === 'intro')?.settings._typography['font-family'] ?? '', /Bundle Fixture Sans/);
});

test('conditional bundled fonts cannot fall through to an unconditional installed copy', () => {
  const result = compile(`<!doctype html><style>
    @media screen and (min-width: 520px) {
      @font-face { font-family: Display; src:url("./pixflow-import/b.woff2");font-weight:600; }
    }
    .headline { font-family:Display,Arial,sans-serif; }
    </style><main><h2 class="headline">Example</h2></main>`, {
    conversionProfile: 'uploaded_html', localFontRefs: ['./pixflow-import/b.woff2'], installedFontFamilies: ['Display'],
  });
  const font = result.stage_b_font_system.fonts[0];
  assert.equal(font.sourceWeightMedia, 'screen and (min-width: 520px)');
  const type = result.globalClasses.find(item => item.name === 'headline')?.settings._typography;
  assert.equal(type?.['font-family'], font.sourceWeightAlias);
  assert.equal(type?.fallback, 'Arial, sans-serif');
});

test('layered size and logical padding utilities keep their precedence over native component defaults', () => {
  const result = compile(`<!doctype html><style>
    @layer tools {
      @layer defaults { .listing { width: fit-content; padding: .5rem; } }
      .wide { width: 100%; }
      .flush { padding-block: 0px; }
    }
    </style><main><ul class="listing wide flush"><li>Title</li></ul></main>`);
  assert.match(result.pageSettings.customCss, /\.wide:is\(\.listing\)[^{]*\{[^}]*width: 100%/);
  assert.match(result.pageSettings.customCss, /\.flush:is\(\.listing\)[^{]*\{[^}]*padding-block: 0px/);
});

test('feature-tested token defaults stay inside the component layer below later variants', () => {
  const result = compile(`<!doctype html><style>
    @layer tools {
      @layer defaults {
        .action { --stroke: navy; border-color: var(--stroke); }
        @supports (color: oklab(0 0 0)) { .action { --stroke: oklab(0 0 0); } }
        .contrast { --stroke: white; }
      }
    }
    </style><main><a class="action contrast" href="#test">More</a></main>`);
  assert.match(result.pageSettings.customCss, /@layer tools\.defaults\s*\{\s*@supports[^{]*\{\s*\.action\s*\{\s*--stroke: oklab/);
});

test('a native all-side border width cannot reset a separate authored colour class', () => {
  const result = compile(`<!doctype html><style>
    @layer utilities {
      .frame { border-style:solid; border-width:2px; }
      .bright { border-color:#fff; }
    }
    </style><main><div class="frame bright">Title</div><div class="frame">Other</div></main>`);
  assert.equal(result.globalClasses.find(c => c.name === 'frame')?.settings._border.width.top, '2');
  assert.ok(result.globalClasses.find(c => c.name === 'bright')?.settings._border.color);
  assert.match(result.pageSettings.customCss, /\.bright:is\(\.frame\)[^{]*\{[^}]*border-color: #fff/);
});

test('logical corners win over the nested radius and a zero solid reset retains currentColor', () => {
  const result = compile(`<!doctype html><style>
    @layer base { * { border: 0 solid; } }
    @layer tools {
      @layer defaults { .panel { border-radius:1rem; } }
      .segment { border-width:1px; border-style:solid; border-start-start-radius:0; }
    }
    </style><main><div class="segment panel">Choice</div></main>`);
  assert.match(result.pageSettings.customCss, /\.segment:is\(\.panel\)[^{]*\{[^}]*border-start-start-radius: 0/);
  assert.equal(result.globalClasses.find(c => c.name === 'segment')?.settings._border.color.raw, 'currentColor');
});

test('a paired border utility retains its feature-tested colour over the basic fallback', () => {
  const result = compile(`<!doctype html><style>
    @layer tools {
      .edge { border-width:1px; border-style:solid; }
      .tone { border-color:red; }
      @supports (color: oklab(0 0 0)) { .tone { border-color:color-mix(in oklab, red 5%, transparent); } }
    }
    </style><main><div class="edge tone">Test</div></main>`);
  assert.match(result.pageSettings.customCss, /@supports [^{]+\{\s*#brx-content \.tone:is\(\.edge\) \{ border-color: color-mix/);
});

test('a parent layer type utility overrides a nested component at its authored breakpoints', () => {
  const result = compile(`<!doctype html><style>
    :root { --small: 0.875rem; }
    @layer tools {
      @layer defaults { .caption { font-size: 2rem; } }
      .small { font-size: var(--small); }
      @media (width >= 60rem) { .large { font-size: 3rem; } }
    }
    </style><main><h2 class="caption small large">Test</h2></main>`);
  const css = result.pageSettings.customCss;
  assert.match(css, /\.small:is\(\.caption\)[^{]*\{[^}]*font-size: var\(--small\)/);
  assert.match(css, /@media \(width >= 60rem\)[^}]*\.large:is\(\.caption\)[^{]*\{[^}]*font-size: 3rem/);
});

test('a full-page bundled font selects only the faces declared by the import', () => {
  const result = compile(`<!doctype html><style>
    @font-face {font-family:"Bundle Fixture Sans";src:url("./pixflow-import/1.woff2");font-weight:700;}
    @font-face {font-family:"Bundle Fixture Sans";src:url("./pixflow-import/2.woff2");font-weight:900;font-style:italic;}
    .intro {font-family:"Bundle Fixture Sans",serif;font-weight:300;}
    </style><main><p class="intro">Choose the nearest authored face</p></main>`, {
    conversionProfile: 'uploaded_html', localFontRefs: ['./pixflow-import/1.woff2', './pixflow-import/2.woff2'],
    installedFontFamilies: ['Bundle Fixture Sans'],
  });
  const font = result.stage_b_font_system.fonts[0];
  assert.match(font.sourceWeightAlias ?? '', /^Pixflow Source Bundle Fixture Sans [a-z0-9]{6}$/);
  assert.deepEqual(font.sourceWeightFaces, ['700', '900italic']);
  const intro = result.globalClasses.find(item => item.name === 'intro');
  assert.equal(intro?.settings._typography?.['font-family'], font.sourceWeightAlias);
  assert.equal(intro?.settings._typography?.['font-weight'], '300');
});

test('a scoped responsive utility preserves the winning native inline SVG height', () => {
  const result = compile(String.raw`<!doctype html><style>
    @media (min-width: 1024px) { .lg\:h-\[80px\] { height: 80px; } }
    </style><main><div>
    <svg class="lg:h-[80px]" viewBox="0 0 1200 120" preserveAspectRatio="none" style="width:1846px;height:50px">
      <path d="M0 10 H1200 V120 H0 Z"></path>
    </svg>
    <div class="lg:h-[80px]">The same utility is also used without an inline height</div>
    </div></main>`);
  const svg = result.content.find(item => item.name === 'svg');
  assert.equal(svg?.settings._height, '50px');
  assert.equal(svg?.settings._cssCustom, undefined);
  assert.match(result.pageSettings.customCss ?? '', /:where\(#brx-content\)\s+:is\([^)]*lg-?[^)]*80px[^)]*\)\s*\{\s*height:\s*80px;/);
});

test('quirks-mode inline boxes use source class selector controls instead of generated IDs', () => {
  const result = compile(`<html><head><style>
      .teaser { padding: 20px; } .go { display: inline-flex; gap: 5px; }
      .stats { display: flex; } .stats b { display: block; } .stats span { font-size: 10px; }
    </style></head><body><main>
      <div class="teaser"><h2>Coats</h2><span class="go">See coats</span></div>
      <div class="stats"><div><b>12</b><span>Styles</span></div></div>
    </main></body></html>`);
  const teaser = result.globalClasses.find(item => item.name === 'teaser');
  const stats = result.globalClasses.find(item => item.name === 'stats');
  assert.deepEqual(teaser?.selectors?.find(item => item.selector === '> h2 + span.go:last-child')?.settings,
    { _display: 'flex', _width: 'fit-content' });
  assert.deepEqual(stats?.selectors?.find(item => item.selector === '> * > b + span:last-child')?.settings,
    { _display: 'block', _width: 'fit-content' });
  for (const text of ['See coats', 'Styles']) {
    const leaf = result.content.find(item => item.settings.text === text);
    assert.ok(leaf);
    assert.equal(leaf.settings._width, undefined);
    assert.doesNotMatch(leaf.settings._cssCustom ?? '', /display:/);
  }
});

test('an absolutely positioned solo inline badge keeps its quirks-mode box without custom CSS', () => {
  const result = compile(`<html><head><style>
    .badge-position { position:absolute; top:16px; left:16px; }
    .badge { display:inline-flex; align-items:center; font-size:11px; line-height:16.5px; padding:4px 10px; }
    </style></head><body><main><div class="badge-position"><span class="badge">Product team</span></div></main></body></html>`);
  const anchor = result.globalClasses.find(item => item.name === 'badge-position');
  assert.deepEqual(anchor?.selectors?.find(item => item.selector === '> span.badge:only-child')?.settings,
    { _display: 'flex', _width: 'fit-content' });
  const badge = result.content.find(item => item.settings.text === 'Product team');
  assert.equal(badge?.settings._cssCustom, undefined);
});

test('a quirks-mode inline link after a block-layout div keeps its intrinsic line box', () => {
  const result = compile(`<html><head><style>
    .copy {padding:20px;} .stats {display:grid;} .go {display:inline-flex; gap:8px;}
    </style></head><body><section><div class="copy"><div class="stats">Since 1985</div>
    <a class="go" href="#rooms">Explore the hotel</a></div></section></body></html>`);
  const copy = result.globalClasses.find(item => item.name === 'copy');
  const selector = copy?.selectors?.find(item => item.selector === '> div + a.go:last-child');
  assert.deepEqual(selector?.settings, { _display: 'flex', _width: 'fit-content' });
});

test('a standalone brand link before a paragraph keeps its quirks-mode line box', () => {
  const result = compile(`<html><head><style>
    .brand { color: #234; } .brand-link { display: inline-flex; gap: 8px; }
    .navigation { display: flex; }
    </style></head><body><footer>
    <div class="brand"><a class="brand-link" href="#home"><span>Northline</span></a><p>Film studio</p></div>
    <div class="navigation"><a class="brand-link" href="#work">Work</a><p>Portfolio</p></div>
    </footer></body></html>`);
  const brand = result.globalClasses.find(item => item.name === 'brand');
  const navigation = result.globalClasses.find(item => item.name === 'navigation');
  const selector = '> a.brand-link:first-child:has(+ p)';
  assert.deepEqual(brand?.selectors?.find(item => item.selector === selector)?.settings,
    { _display: 'flex', _width: 'fit-content' });
  assert.equal(navigation?.selectors?.some(item => item.selector === selector) ?? false, false);
});

test('a standalone text link after an address keeps its own line metrics', () => {
  const result = compile(`<html><head><style>
    .contact {color:#234;} .short-link {font-size:12px;line-height:16px;}
    </style></head><body><main><div class="contact"><address>5 Bridge Street</address>
    <a href="/directions" class="short-link">Get directions</a></div></main></body></html>`);
  const contact = result.globalClasses.find(item => item.name === 'contact');
  assert.deepEqual(contact?.selectors?.find(item => item.selector === '> address + a.short-link:last-child')?.settings,
    { _display: 'block', _width: 'fit-content' });
});

test('a centred inline-flex opening badge keeps its quirks-mode line box without losing alignment', () => {
  const result = compile(`<html><head><style>
    .hero-copy { text-align:center; } .badge { display:inline-flex; font-size:10px; gap:8px; }
    </style></head><body><section><div class="hero-copy"><div class="badge"><span>Now open</span></div>
    <h1>Schedule a visit</h1></div></section></body></html>`);
  assert.match(result.pageSettings.customCss, /\.hero-copy:has\(> div\.badge:first-child \+ h1\)::first-line \{ font-size: 0; line-height: 0; \}/);
  const badge = result.globalClasses.find(item => item.name === 'badge');
  assert.equal(badge?.settings._display, 'inline-flex');
});

test('a centred opening badge keeps its line box inside a semantic section', () => {
  const result = compile(`<html><head><style>
    .intro {text-align:center;} .badge {display:inline-flex; font-size:12px; padding:4px;}
    </style></head><body><main><section class="intro"><div class="badge"><span></span>Welcome</div>
    <h2>Beauty that feels personal</h2></section></main></body></html>`);
  assert.match(result.pageSettings.customCss, /section\.intro:has\(> div\.badge:first-child \+ h2\)::first-line \{ font-size: 0; line-height: 0; \}/);
});

test('a centred trailing inline-flex link keeps the source line box and its horizontal alignment', () => {
  const result = compile(`<html><head><style>
    .card-copy { text-align:center; } .links { display:flex; }
    .profile { display:inline-flex; font-size:12px; line-height:16px; }
    .authored-profile { display:inline-flex; font-size:12px; vertical-align:middle; }
    </style></head><body><section><div class="card-copy"><h3>Team</h3>
    <div class="links">Contact</div><a class="profile" href="/team">View profile</a></div>
    <div class="card-copy"><h3>More</h3>
    <div class="links">Contact</div><a class="authored-profile" href="/more">View profile</a></div></section></body></html>`);
  const css = result.pageSettings.customCss;
  assert.match(css, /div\.card-copy > div \+ a\.profile:last-child \{ vertical-align: top; \}/);
  assert.doesNotMatch(css, /\.authored-profile:last-child[^}]*vertical-align: top/);
  const profile = result.globalClasses.find(item => item.name === 'profile');
  assert.equal(profile?.settings._display, 'inline-flex');
});

test('quirks-mode segmented heading metrics use a native selector on the authored class', () => {
  const result = compile(`<html><head><style>
    .line { display: block; overflow: hidden; } .word { line-height: .9; }
    </style></head><body><main><h1><span class="line"><span class="word">Make</span></span></h1>
    <p class="line">Other content using the class</p></main></body></html>`);
  const line = result.globalClasses.find(item => item.name === 'line');
  const wrapper = result.content.find(item => item.name === 'div' && item.settings.customTag === 'span');
  assert.equal(wrapper?.settings._typography?.['line-height'], undefined);
  assert.equal(line?.settings._typography?.['line-height'], undefined);
  const segmented = line?.selectors?.find(entry => entry.selector === '&:has(> span.word:only-child)');
  assert.deepEqual(segmented?.settings._typography, { 'line-height': '0' });
});

test('quirks-mode animated heading lines retain independent metrics across an authored break', () => {
  const html = `<html><head><style>
    .title { font: bold 100px/.88 Arial; } .serif { font-family: Georgia, serif; }
    </style></head><body><main>
    <h2 class="title"><span data-letters>Line one</span><br><span data-letters class="serif">Line two</span></h2>
    </main><script>window.collectLetters = () => document.querySelectorAll('[data-letters]');</script></body></html>`;
  const result = compile(html, { conversionProfile: 'uploaded_html', preserveStandaloneModules: true });
  const heading = result.content.find(item => item.name === 'heading');
  const lines = result.content.filter(n => n.parent === heading.parent);
  assert.deepEqual(lines.map(n => n.settings.text || n.settings.html), ['Line one', '<br>', 'Line two']);
  assert.equal(lines.filter(n => n.settings._attributes?.some(a => a.name === 'data-letters')).length, 2);
  assert.equal(heading?.settings._cssId, undefined);
  const title = result.globalClasses.find(item => item.name === 'title');
  const selector = '&:has(> span[data-letters] + br + span[data-letters])';
  assert.deepEqual(title?.selectors?.find(row => row.selector === selector + ' > span[data-letters]')?.settings,
    { _display: 'block' });
  assert.deepEqual(title?.selectors?.find(row => row.selector === selector + ' > br')?.settings,
    { _display: 'none' });
  const standards = compile('<!doctype html>' + html, { conversionProfile: 'uploaded_html', preserveStandaloneModules: true });
  assert.ok(!standards.globalClasses.find(item => item.name === 'title')?.selectors?.some(row => row.selector.includes('[data-letters]')));
});

test('a quirks-mode text-only description uses its own line box below a heading', () => {
  const source = `<html><head><style>
    .schedule { color: #222; } .detail { font-size: 14px; line-height: 20px; }
    </style></head><body><main><section class="schedule"><div><h4>Sunrise Vinyasa</h4>
      <span class="detail">60 min · All levels</span></div></section></main></body></html>`;
  const result = compile(source);
  const schedule = result.globalClasses.find(item => item.name === 'schedule');
  const line = schedule?.selectors?.find(entry => entry.selector === '> * > h4 + span.detail:last-child');
  assert.deepEqual(line?.settings, { _display: 'block', _width: 'fit-content' });
  assert.equal(schedule?.settings._cssCustom, undefined);
  assert.equal(compile('<!doctype html>' + source).globalClasses.find(item => item.name === 'schedule')
    ?.selectors?.some(entry => entry.selector === '> * > h4 + span.detail:last-child') ?? false, false);
});

test('a quirks-mode opening label keeps its authored REM line metrics', () => {
  const result = compile(`<html><head><style>
      .intro { text-align:center; } .eyebrow { font-size:.75rem; line-height:1rem; }
    </style></head><body><section><div class="intro"><span class="eyebrow">Our expertise</span>
    <h2>Find the right treatment</h2></div></section></body></html>`);
  assert.match(result.pageSettings.customCss, /\.intro:has\(> span\.eyebrow:first-child \+ h2\)::first-line \{ font-size: \.75rem; line-height: 1rem; \}/);
  assert.ok(result.content.every(item => !item.settings._cssCustom?.includes('::first-line')));
});

test('a quirks-mode label after a block-level strong keeps its short line box', () => {
  const result = compile(`<html><head><style>
    .metrics { display:grid; } .metrics strong { display:block; font-size:30px; }
    .metrics span { font-size:10px; }
    </style></head><body><section><div class="metrics"><div>
    <strong data-count="84">0</strong><span>Projects delivered</span></div></div></section></body></html>`);
  const owner = result.globalClasses.find(item => item.name === 'metrics');
  const selector = owner?.selectors?.find(item => item.selector === '> * > strong + span:last-child');
  assert.deepEqual(selector?.settings, { _display: 'block', _width: 'fit-content' });
  const label = result.content.find(item => item.settings.text === 'Projects delivered');
  assert.equal(label?.settings._cssId, undefined);
  assert.equal(label?.settings._cssCustom, undefined);
});

test('quirks-mode inline boxes can reuse an authored ID selector for native controls', () => {
  const result = compile(`<html><head><style>
      #index .go {display: inline-flex; gap: 8px;}
    </style></head><body><section id="index"><div><h3>Coats</h3><span class="go">See coats</span></div>
    </section></body></html>`);
  const owner = result.content.find(item => item.settings._cssId === 'index');
  assert.deepEqual(owner?.selectors?.find(item => item.selector === '> * > h3 + span.go:last-child')?.settings,
    { _display: 'flex', _width: 'fit-content' });
  const leaf = result.content.find(item => item.settings.text === 'See coats');
  assert.equal(leaf?.settings._width, undefined);
  assert.doesNotMatch(leaf?.settings._cssCustom ?? '', /display:/);
});

test('an installed WordPress face does not replace a same-name font from the source browser', () => {
  const result = compile(`<style>:root { --sans: "Inter", system-ui, sans-serif; }
    body {font-family:var(--sans);} .lead { font-family: Inter, sans-serif; }</style>
    <main><section><p class="lead">Keep the local typeface</p></section></main>`, {
    installedFontFamilies: ['Inter'],
    localFontFamilies: ['Inter'],
  });
  assert.match(result.pageSettings.customCss, /@font-face\s*\{[^}]*font-family: "Pixflow Local Inter";[^}]*local\("Inter Regular"\)/);
  assert.doesNotMatch(result.pageSettings.customCss, /url\(/);
  const lead = result.globalClasses.find(item => item.name === 'lead');
  assert.equal(lead?.settings._typography?.['font-family'], 'Pixflow Local Inter');
  assert.equal(lead?.settings._typography?.fallback, 'sans-serif');
});

test('section padding from source classes remains editable on those classes', () => {
  const result = compile(`<style>
    .feature { padding-bottom: 12px; }
    .offset { padding-top: 0; }
    .feature { padding: 40px 16px 48px; }
    @media (max-width: 767px) { .feature { padding: 24px 12px; } }
  </style><main><section id="feature" class="feature offset"><h2>Current work</h2></section></main>`);
  const section = result.content.find(item => item.settings._cssId === 'feature');
  assert.equal(section?.settings._padding, undefined);
  const feature = result.globalClasses.find(item => item.name === 'feature');
  assert.equal(feature?.settings._padding?.top, '40px');
  assert.equal(feature?.settings._padding?.bottom, '48px');
  assert.match(feature?.settings._padding?.left || '', /16px\)?$/);
  assert.equal(feature?.settings._padding?.right, feature?.settings._padding?.left);
});

test('layout children use native grid placement and preserve unsupported media widths', () => {
  const result = compile(`<style>
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); }
    .tile { grid-column: 2 / 4; grid-row: 1; clip-path: inset(3px); }
    .heading { grid-column: 1 / 3; }
    @media (max-width: 840px) { .tile { grid-column: auto; } }
  </style><main><section><div class="grid"><div class="tile"><p>Example card</p></div>
    <h2 class="heading">Current work</h2></div></section></main>`);
  const tile = result.globalClasses.find(item => item.name === 'tile');
  const heading = result.globalClasses.find(item => item.name === 'heading');
  assert.equal(tile?.settings._gridItemColumnSpan, '2 / 4');
  assert.equal(tile?.settings._gridItemRowSpan, '1');
  assert.doesNotMatch(tile?.settings._cssCustom || '', /grid-column:\s*2/);
  assert.match(tile?.settings._cssCustom || '', /@media\s*\(max-width:\s*840px\)/);
  assert.match(tile?.settings._cssCustom || '', /clip-path:\s*inset\(3px\)/);
  assert.equal(heading?.settings._gridItemColumnSpan, undefined);
  assert.match(heading?.settings._cssCustom || '', /grid-column:\s*1\s*\/\s*3/);
});

test('a heading with separate block line masks keeps native grid placement and editable children', () => {
  const result = compile(`<style>
    .grid { display:grid; grid-template-columns:repeat(3, 1fr); }
    .headline { grid-column:1 / -1; }
    .mask { overflow:hidden; }
    .headline .mask:nth-child(2) { padding-left:10px; }
    </style><main><section><div class="grid"><h1 class="headline" id="headline">
      <div class="mask"><span>Visual systems</span></div>
      <div class="mask"><span>built to move</span></div>
    </h1></div></section></main>`);
  const heading = result.content.find(item => item.settings._cssId === 'headline');
  assert.equal(heading?.name, 'div');
  assert.equal(heading?.settings.customTag, 'h1');
  assert.equal(heading?.settings.text, undefined);
  const masks = result.content.filter(item => item.parent === heading!.id && item.name === 'div');
  assert.equal(masks.length, 2);
  const phrases = result.content.filter(item => masks.some(mask => mask.id === item.parent));
  assert.deepEqual(phrases.map(item => item.settings.text), ['Visual systems', 'built to move']);
  const layout = result.globalClasses.find(item => item.name === 'headline');
  assert.equal(layout?.settings._gridItemColumnSpan, '1 / -1');
  assert.doesNotMatch(layout?.settings._cssCustom || '', /grid-column:/);
});

test('editable inline styles stay on their element with readable unmatched CSS', () => {
  const result = compile(`<main><section><div id="inline-card"
    style="padding: 16px 24px; border-radius: 8px; --tilt: 4deg; clip-path: inset(3px)">
    <p>Example card</p></div></section></main>`);
  const card = result.content.find(item => item.settings._cssId === 'inline-card');
  assert.equal(card?.settings._padding?.top, '16px');
  assert.ok(card?.settings._border?.radius);
  assert.match(card?.settings._cssCustom || '', /\n\s+--tilt: 4deg;\n\s+clip-path: inset\(3px\);/);
  assert.doesNotMatch(card?.settings._cssCustom || '', /padding|border-radius/);
  assert.ok(!result.globalClasses.some(item => item.name.startsWith('pixflow-inline-')));
});

test('editable CSS uses the native grayscale and drop-shadow controls', () => {
  const result = compile(`<style>.photo { filter: grayscale(1) drop-shadow(0 20px 60px rgba(0,0,0,0.6)); }</style>
    <main><section><div class="photo">Example image treatment</div></section></main>`);
  const photo = result.globalClasses.find(item => item.name === 'photo');
  assert.equal(photo?.settings._cssFilters?.grayscale, '1');
  assert.deepEqual(photo?.settings._cssFilters?.['drop-shadow'].values, { offsetX: '0', offsetY: '20px', blur: '60px' });
  assert.doesNotMatch(photo?.settings._cssCustom || '', /filter:/);
});

test('editable layout utilities compose without inventing or resetting display', () => {
  const result = compile(`<style>
    .hidden {display:none} .flex-col {flex-direction:column} .grid-cols-3 {grid-template-columns:repeat(3, 1fr)}
    .flex {display:flex} .items-end {align-items:flex-end}
  </style><main><section><div class="hidden flex-col">Menu</div>
    <div class="flex items-end">Actions</div><div class="grid-cols-3">Features</div></section></main>`);
  const byName = new Map(result.globalClasses.map(item => [item.name, item.settings]));
  assert.equal(byName.get('hidden')?._display, 'none');
  assert.equal(byName.get('flex-col')?._direction, 'column');
  assert.equal(byName.get('flex-col')?._display, undefined);
  assert.equal(byName.get('grid-cols-3')?._display, undefined);
  assert.equal(byName.get('grid-cols-3')?.['_gridTemplateColumns:mobile_portrait'], undefined);
  assert.equal(byName.get('flex')?._alignItems, undefined);
  assert.equal(byName.get('items-end')?._alignItems, 'flex-end');
});

test('editable form dates project to native Datepicker controls with source field metadata', () => {
  const result = compile(`<main><section><form>
    <label for="check-in">Check in</label><input id="check-in" name="arrival" type="date" min="2027-01-01" required>
    <button type="submit">Check availability</button>
  </form></section></main>`);
  const form = result.content.find(item => item.name === 'form');
  assert.ok(form?.settings.pixflowHtmlImportedFields);
  const date = form?.settings.fields[0];
  assert.equal(date?.type, 'datepicker');
  assert.equal(date?.sourceType, 'date');
  assert.equal(date?.sourceId, 'check-in');
  assert.equal(date?.min, '2027-01-01');
  assert.equal(date?.required, true);
  assert.ok(!result.content.some(item => item.name === 'html' && item.settings.html?.includes('<form')));
});

test('a generated form wrapper does not duplicate the source ID of a standalone field', () => {
  const result = compile('<main><section><input id="arrival" name="arrival_date" type="date"></section></main>');
  const form = result.content.find(item => item.name === 'form');
  assert.equal(form?.settings.fields[0]?.sourceId, 'arrival');
  assert.equal(form?.settings._cssId, undefined);
});

test('standalone body class styles reach the imported page foundation', () => {
  const result = compile(`<html><head><style>.paper { background-color: #f4f1ea; color: #1c1a16; }</style></head>
    <body class="paper"><main><section><h1>Example</h1></section></main></body></html>`);
  const foundation = JSON.stringify(result.themeStylePayload);
  assert.match(foundation, /#f4f1ea/i);
  assert.match(foundation, /#1c1a16/i);
  assert.ok(!result.content.some(item => item.settings._background?.color?.raw === '#f4f1ea'));
});

test('script-only state styles do not create a global class record', () => {
  const result = compile(`<style>.runtime-state { opacity: .6; }</style>
    <main><section><div class="overlay">Menu</div></section></main>
    <script>document.querySelector('.overlay').classList.add('runtime-state');</script>`);
  assert.ok(!result.globalClasses.some(item => item.name === 'runtime-state'));
  assert.match(result.pageSettings.customCss || '', /\.runtime-state\s*\{[^}]*opacity:\s*\.6/);
  assert.match(result.pageSettings.customScriptsBodyFooter || '', /classList\.add\('runtime-state'\)/);
});

test('script-built rows keep authored layout, state and media rules without global classes', () => {
  const html = [
    '<style>.slot {display:grid;grid-template-columns:88px 1fr;}',
    '.slot.now {color:red;} .slot .genre {opacity:.6;}',
    '@media(max-width:760px){.slot .genre{display:none;}}</style>',
    '<main><section><div id="slots"></div></section></main>',
    '<script>const live=true;document.getElementById("slots").innerHTML = ',
    '`<div class="slot ${live ? "now" : ""}"><span class="genre">News</span></div>`;</script>',
  ].join('');
  const result = compile(html);
  assert.ok(!result.globalClasses.some(item => ['slot', 'now', 'genre'].includes(item.name)));
  const css = result.pageSettings.customCss || '';
  assert.match(css, /\.slot\s*\{[^}]*grid-template-columns:\s*88px 1fr/);
  assert.match(css, /\.slot\.now\s*\{[^}]*color:\s*red/);
  assert.match(css, /@media\s*\(max-width:760px\)\s*\{[^}]*\.slot\s+\.genre\s*\{[^}]*display:\s*none/);
});

test('empty utility variables remain valid CSS instead of replacing composed effects with unset', () => {
  const result = compile(`<style>
    *, ::before, ::after { --tw-blur: ; --tw-grayscale: ; }
    .effect { --tw-grayscale: grayscale(100%); filter: var(--tw-blur) var(--tw-grayscale); }
  </style><main><section><div class="effect">Image effect</div></section></main>`);
  const effect = result.globalClasses.find(item => item.name === 'effect');
  assert.match(effect?.settings._cssCustom || '', /filter:\s*var\(--tw-blur\)\s+var\(--tw-grayscale\)/);
  assert.match(result.pageSettings.customCss || '', /--tw-blur:\s*;/);
  assert.doesNotMatch(effect?.settings._cssCustom || '', /filter:\s*unset/);
});

test('Bricks 2.5 exposes descendant typography on the existing class selector', () => {
  const result = compile(`<style>.prose p {font-size:19px; margin-bottom:22px;}</style>
    <main><section><div class="prose"><p>Example</p></div></section></main>`);
  const prose = result.globalClasses.find(item => item.name === 'prose');
  assert.equal(prose?.selectors?.[0]?.selector, 'p');
  assert.equal(prose?.selectors?.[0]?.settings._typography?.['font-size'], '19px');
  assert.ok(!result.globalClasses.some(item => item.name === 'pixflow-source-prose-p-style'));
  assert.ok(!result.content.some(item => item.settings.text === 'Example' && item.settings._typography?.['font-size']));
});

test('browser layout defaults do not add ID-level widths to editable wrappers', () => {
  const result = compile(`<style>.rail {display:flex;}.pill {display:inline-flex;}.inset {max-width:32rem;}</style>
    <main><section><div class="rail"><div class="pill"><span>One</span></div><div class="inset">Two</div></div></section></main>`);
  const classes = result.globalClasses.filter(item => ['rail', 'pill', 'inset'].includes(item.name)).map(item => item.id);
  const wrappers = result.content.filter(item => item.settings._cssGlobalClasses?.some(id => classes.includes(id)));
  assert.equal(wrappers.length, 3);
  assert.ok(wrappers.every(item => item.settings._width === undefined && item.settings._widthMax === undefined));
  assert.match(JSON.stringify(result.themeStylePayload), /\.brxe-block[^}]*width: auto/);
});

test('editable buttons with nested content inherit the page width reset', () => {
  const result = compile(`<style>.square {width:44px;}</style><main><section>
    <button type="button"><span>Open</span></button><button type="button" class="square"><span>Close</span></button>
  </section></main>`);
  const buttons = result.content.filter(item => item.name === 'block' && item.settings.tag === 'button');
  assert.equal(buttons.length, 2);
  assert.ok(buttons.every(item => item.settings._width === undefined));
  const square = result.globalClasses.find(item => item.name === 'square');
  assert.equal(square.settings._width, '44px');
  assert.match(result.themeStylePayload.settings.css.stylesheet, /\.brxe-block[^}]*width: auto/);
});

test('declared Lucide icons use the native icon control and the original icon set', () => {
  const result = compile(`<script src="https://unpkg.com/lucide@latest"></script>
    <style>.small-mark {width:1rem;height:1rem}</style>
    <main><section><button><i data-lucide="feather" class="small-mark"></i> Book now</button><i data-lucide="home"></i></section></main>
    <script>lucide.createIcons({attrs: {'stroke-width': 1.5}});</script>`);
  const icon = result.content.find(item => item.name === 'icon');
  assert.equal(icon?.settings.icon?.icon, 'pixflow:lucide-icons:feather');
  assert.equal(icon?.settings.icon?.strokeWidth, '1.5');
  assert.ok(result.content.some(item => item.settings.icon?.icon === 'pixflow:lucide-icons:house'
    && item.settings._cssClasses?.includes('lucide-home')));
  assert.ok(result.stage_b_icon_system.iconSets.some(set => set.setId === 'lucide-icons'));
  assert.match(result.pageSettings.customScriptsBodyFooter || '', /globalThis\.lucide\?\.createIcons\?\.\(/);
  const style = result.globalClasses.find(item => item.name === 'small-mark')?.settings;
  assert.equal(style?._width, '1rem');
  assert.doesNotMatch(style?._cssCustom || '', /width:|height:/);
});

test('an editable source preserves an already-rendered Iconify glyph exactly', () => {
  const result = compile(`<style>.glyph { color: red; }</style><main><section>
    <svg id="direction" class="glyph" data-icon="solar:arrow-right-linear" width="16" height="16" viewBox="0 0 24 24">
      <path fill="none" stroke="currentColor" d="M4 12H20M14 18L20 12L14 6"/>
    </svg></section></main>`);
  const icon = result.content.find(item => item.settings._cssId === 'direction');
  assert.equal(icon?.name, 'svg');
  assert.match(icon.settings.code, /M4 12H20M14 18L20 12L14 6/);
  assert.match(icon.settings.code, /width="16" height="16"/);
  assert.doesNotMatch(icon.settings.code, /\bclass="glyph"|\bid="direction"/);
  assert.ok(result.globalClasses.some(item => item.name === 'glyph' && icon.settings._cssGlobalClasses.includes(item.id)));
});

test('an imported Lucide class can fill the outline group in its native icon asset', () => {
  const result = compile(`<script src="https://unpkg.com/lucide@latest"></script>
    <style>.rated { fill: currentColor; }</style><main><section>
    <i data-lucide="star" class="rated"></i><i data-lucide="star"></i>
    </section></main>`);
  const style = result.globalClasses.find(item => item.name === 'rated');
  const icons = result.content.filter(item => item.name === 'icon');
  assert.equal(icons.length, 2);
  assert.ok(icons.every(item => item.settings.icon.icon === 'pixflow:lucide-icons:star'));
  assert.ok(icons[0].settings._cssGlobalClasses.includes(style.id));
  assert.ok(!icons[1].settings._cssGlobalClasses?.includes(style.id));
  assert.match(style.settings._cssCustom, /%root% > \[data-pixflow-icon-outline\] \{\s*fill: inherit;/);
});

test('editable headings and linked buttons keep an authored Iconify glyph as an editable child', () => {
  const glyph = '<svg data-icon="solar:arrow-right-linear" viewBox="0 0 24 24"><path d="M4 12H20"/></svg>';
  const result = compile(`<main><section>
    <h4 id="where">${glyph} Where to find us</h4>
    <a id="book" class="btn" href="#where">${glyph} Book a visit</a>
  </section></main>`);
  const heading = result.content.find(item => item.settings._cssId === 'where');
  const anchor = result.content.find(item => item.settings._cssId === 'book');
  assert.equal(heading?.settings.customTag, 'h4');
  assert.equal(anchor?.settings.tag, 'a');
  assert.match(JSON.stringify(anchor.settings.link), /#where/);
  for (const parent of [heading, anchor]) {
    assert.ok(result.content.some(item => item.parent === parent.id && item.name === 'svg'));
    assert.ok(result.content.some(item => item.parent === parent.id && item.settings.text?.trim()));
  }
});

test('editable SVG artwork uses native stroke width only when it preserves child styling', () => {
  const result = compile(`<main><section>
    <svg id="uniform" style="stroke-width: 1.5" viewBox="0 0 24 24">
      <path stroke="currentColor" stroke-width="1.5" d="M4 12H20"/>
      <path stroke="currentColor" d="M12 4V20"/>
    </svg>
    <svg id="weighted" style="stroke-width: 1.5" viewBox="0 0 24 24">
      <path stroke="currentColor" stroke-width="2" d="M4 12H20"/>
      <path stroke="currentColor" d="M12 4V20"/>
    </svg>
    </section></main>`);
  const uniform = result.content.find(item => item.settings._cssId === 'uniform');
  const weighted = result.content.find(item => item.settings._cssId === 'weighted');
  assert.equal(uniform?.name, 'svg');
  assert.equal(uniform?.settings.strokeWidth, '1.5');
  assert.doesNotMatch(uniform?.settings._cssCustom || '', /stroke-width:/);
  assert.equal(weighted?.settings.strokeWidth, undefined);
  assert.match(weighted?.settings._cssCustom || '', /stroke-width: 1\.5;/);
  assert.match(weighted?.settings.code || '', /stroke-width="2"/);
});

test('source body typography takes precedence over HTML defaults on the imported page root', () => {
  const result = compile(`<!doctype html><style>
    body {font-family: Georgia, serif;line-height:1.7;}
    html {font-family: system-ui;line-height:1.5;}
  </style><html><body><main><section><p>Opening copy</p></section></main></body></html>`);
  const sheet = result.themeStylePayload.settings.css.stylesheet;
  assert.match(sheet, /font-family: Georgia, serif/);
  assert.match(sheet, /line-height: 1\.7/);
  assert.doesNotMatch(sheet, /font-family: system-ui|line-height: 1\.5/);
});

test('exact breakpoint spacing stays editable without a second scoped override', () => {
  for (const shared of [false, true]) {
    const result = compile('<style>.frame .inside {padding:24px;}' +
      '@media(max-width:767px){.frame .inside {padding:4px 10px 7px;will-change:opacity;}}' +
      '@media(max-width:540px){.frame .inside {padding:2px;}}</style>' +
      '<main><section class="frame"><div class="inside">Inside</div></section>' +
      (shared ? '<div class="inside">Independent</div>' : '') + '</main>');
    const child = result.globalClasses.find(item => item.name === 'inside');
    const parent = result.globalClasses.find(item => item.name === 'frame');
    const owner = shared ? parent?.selectors?.find(item => item.selector === '.inside') : child;
    assert.match(owner?.settings['_padding:mobile_landscape']?.right ?? '', /10px/);
    assert.match(owner?.settings['_padding:mobile_portrait']?.bottom ?? '', /7px/);
    if (shared) assert.equal(child?.settings['_padding:mobile_landscape'], undefined);
    const css = result.globalClasses.map(item => item.settings._cssCustom ?? '').join('\n');
    assert.doesNotMatch(css, /padding:\s*4px 10px 7px/);
    assert.match(css, /will-change:\s*opacity/);
    assert.match(css, /padding:\s*2px/);
  }
});

test('inline descendants keep their clipping and spacing in native selectors', () => {
  const result = compile('<style>.title span {display:inline-block;overflow:hidden;vertical-align:bottom;}' +
    '.facts .number small {margin-left:4px;}</style><main><section class="facts">' +
    '<h1 class="title"><span>First</span> <span>Last</span></h1>' +
    '<p class="number">Nine<small>years</small></p></section></main>');
  const parent = result.globalClasses.find(item => item.name === 'title');
  const facts = result.globalClasses.find(item => item.name === 'facts');
  assert.equal(parent?.selectors?.find(item => item.selector === 'span')?.settings._overflow, 'hidden');
  assert.equal(facts?.selectors?.find(item => item.selector === '.number small')?.settings._margin?.left, '4px');
  const css = [...result.globalClasses.map(item => item.settings._cssCustom), result.pageSettings.customCss].join('\n');
  assert.doesNotMatch(css, /(?:\.title|%root%) span\s*\{[^}]*overflow:\s*hidden/);
  assert.doesNotMatch(css, /small\s*\{[^}]*margin-left:\s*4px/);
  assert.match(css, /vertical-align:\s*bottom/);
});

test('responsive descendant typography stays in the existing class selector', () => {
  const result = compile(`<style>.details p {max-width:28ch;font-size:20px;}
    @media (max-width:767px) {.details p {font-size:16px;}}</style>
    <main><section class="details"><p>Project information</p></section></main>`);
  const details = result.globalClasses.find(item => item.name === 'details');
  assert.equal(details?.selectors?.[0]?.settings['_typography:mobile_landscape']?.['font-size'], '16px');
  assert.ok(!result.globalClasses.some(item => item.name === 'pixflow-source-details-p-style'));
});

test('image rules use the authored parent selector without inventing a helper class', () => {
  const result = compile(`<style>.hero-bg img {width:100%;height:100%;object-fit:cover;object-position:50% 20%;}</style>
    <main><section><div class="hero-bg"><img src="https://example.com/hero.jpg" alt="Studio"></div></section></main>`);
  const parent = result.globalClasses.find(item => item.name === 'hero-bg');
  const selector = parent?.selectors?.find(item => item.selector === 'img');
  assert.equal(selector?.settings._width, '100%');
  assert.equal(selector?.settings._height, '100%');
  assert.equal(selector?.settings._objectFit, undefined);
  assert.ok(!result.globalClasses.some(item => item.name.startsWith('pixflow-source-hero-bg-img')));
  const css = [parent?.settings?._cssCustom, result.pageSettings.customCss].filter(Boolean).join('\n');
  assert.match(css, /object-fit:\s*cover/);
  assert.match(css, /object-position:\s*50% 20%/);
  const img = result.content.find(item => item.name === 'image');
  assert.equal(img?.settings._cssId, undefined);
  assert.equal(img?.settings._cssCustom, undefined);
});

test('a cover video fills its native Bricks wrapper through the existing parent class', () => {
  const result = compile(`<style>.scene {position:relative;min-height:420px;}
    .scene video {position:absolute;inset:0;width:100%;height:100%;object-fit:cover;}</style>
    <main><section><figure class="scene"><video src="https://example.com/clip.mp4" muted></video></figure></section></main>`);
  const scene = result.globalClasses.find(item => item.name === 'scene');
  assert.equal(scene?.selectors?.find(item => item.selector === 'video')?.settings._width, '100%');
  const wrapper = scene?.selectors?.find(item => item.selector === '.brxe-video');
  assert.equal(wrapper?.settings._position, 'absolute');
  assert.equal(wrapper?.settings._height, '100%');
  assert.equal(wrapper?.settings._objectFit, undefined);
  const video = result.content.find(item => item.name === 'video');
  assert.equal(video?.settings._cssCustom, undefined);
  assert.ok(!result.globalClasses.some(item => item.name.startsWith('pixflow-source-scene-video')));
});

test('classes and controls on an authored video reach the actual Bricks media element', () => {
  const result = compile(`<style>.fill {height:100%;width:100%;} .crop {object-fit:cover;}</style>
    <main><section><video class="fill crop" src="https://example.com/clip.mp4" muted controls
      data-media-preset="play-once" aria-label="Walking tour"></video></section></main>`);
  const fill = result.globalClasses.find(item => item.name === 'fill');
  const media = fill?.selectors?.find(item => item.selector === '&:where(.brxe-video) video');
  assert.equal(media?.settings._height, '100%');
  assert.equal(media?.settings._width, '100%');
  const crop = result.globalClasses.find(item => item.name === 'crop');
  assert.match(crop?.settings._cssCustom || '', /%root%:where\(\.brxe-video\) video\s*\{[^}]*object-fit:\s*cover/);
  const video = result.content.find(item => item.name === 'video');
  assert.equal(video?.settings.fileMute, true);
  assert.equal(video?.settings.fileControls, true);
  assert.equal(video?.settings.pixflowHtmlImportedVideo, true);
});

test('classless navigation retains its own desktop and mobile rules', () => {
  const result = compile(`<!doctype html><style>
    .ticker .label {display:flex; padding-right:12px;}
    nav {display:flex;align-items:center;justify-content:space-between;}
    nav ul {display:flex;gap:26px;list-style:none;}
    nav a {font:500 11px/1 Arial,sans-serif;}
    @media (max-width:900px) {nav ul {display:none;}}
  </style><nav><ul><li><a href="#work">Work</a></li></ul></nav>
  <main><section id="work"><div class="ticker"><p class="label">News</p></div></section></main>`);
  const css = result.pageSettings.customCss || '';
  assert.match(css, /:where\(#brx-content\) nav\s*\{[^}]*display:\s*flex/);
  assert.match(result.themeStylePayload.settings.css.stylesheet,
    /:where\(#brx-content\.pixflow-generated-page\) :where\(\.brxe-section, \.brxe-container, \.brxe-block, \.brxe-div\) \{ display: block;/);
  assert.match(css, /nav ul\s*\{[^}]*gap:\s*26px/);
  assert.match(css, /nav a\s*\{[^}]*font:\s*500 11px\/1/);
  assert.match(css, /@media\s*\(max-width:\s*900px\)\s*\{[^}]*nav ul\s*\{[^}]*display:\s*none/);
});

test('an imported flex column stretches its children unless the source sets alignment', () => {
  const result = compile(`<!doctype html><style>.card {display:flex;flex-direction:column;}
    .start {align-items:flex-start;}</style><main><section>
    <div class="card"><div>Full-width card image</div><p>Full-width content</p></div>
    <div class="card start"><div>Intrinsic-width content</div><p>Aligned at the start</p></div>
    </section></main>`);
  const card = result.globalClasses.find(item => item.name === 'card');
  const start = result.globalClasses.find(item => item.name === 'start');
  assert.equal(card?.settings._direction, 'column');
  assert.equal(start?.settings._alignItems, 'flex-start');
  assert.ok(result.content.every(item => item.settings._alignItems === undefined));
  assert.match(result.themeStylePayload.settings.css.stylesheet,
    /:where\(#brx-content\.pixflow-generated-page\) :where\(\.brxe-section, \.brxe-container, \.brxe-block, \.brxe-div\) \{ [^}]*align-items: normal;/);
});

test('an authored work section does not add a synthesized container-shell class', () => {
  const result = compile(`<style>.work {overflow:clip;padding-bottom:80px;}
    .wrap {max-width:1120px;margin-inline:auto;}</style><main><section id="work" class="work">
    <div class="wrap"><h2>Selected work</h2><p>Project details</p></div></section></main>`);
  const section = result.content.find(item => item.settings._cssId === 'work');
  const container = result.content.find(item => item.parent === section.id);
  const work = result.globalClasses.find(item => item.name === 'work');
  const wrap = result.globalClasses.find(item => item.name === 'wrap');
  assert.deepEqual(result.globalClasses.map(item => item.name).sort(), ['work', 'wrap']);
  assert.deepEqual(container.settings._cssGlobalClasses, [wrap.id]);
  assert.equal(work.settings._overflow, 'clip');
  assert.equal(work.settings._padding.bottom, '80px');
  assert.equal(section.settings._overflow, undefined);
});

test('an editable section gives the later authored class precedence over class attribute order', () => {
  const result = compile(`<style>.edge {padding-top:40px;} .edge {padding-top:0;}
    .intro {padding:140px 0 160px;} .paper {background:white;}</style>
    <main><section id="studio" class="intro paper edge"><div><h2>Studio</h2></div></section></main>`);
  const section = result.content.find(item => item.settings._cssId === 'studio');
  const names = new Map(result.globalClasses.map(item => [item.id, item.name]));
  const attached = section.settings._cssGlobalClasses.map(id => names.get(id));
  assert.ok(attached.indexOf('intro') > attached.indexOf('edge'));
  assert.equal(section.settings._padding, undefined);
  assert.equal(result.globalClasses.find(item => item.name === 'intro')?.settings._padding?.top, '140px');
});

test('responsive root variables keep their source order on the generated content root', () => {
  const result = compile(`<style>
    :root {--gutter:20px;--card-gap:30px;}
    @media(max-width:640px) {:root {--gutter:16px;--card-gap:12px;}}
    :root {--card-gap:24px;}
    .content {padding-inline:var(--gutter);gap:var(--card-gap);}
    </style><main><section><div class="content">Responsive spacing</div></section></main>`);
  const css = result.pageSettings.customCss || '';
  assert.match(css, /@media\s*\(max-width:\s*640px\)\s*\{\s*#brx-content\.pixflow-generated-page\s*\{[^}]*--gutter:\s*16px/);
  assert.match(css, /#brx-content\.pixflow-generated-page\s*\{[^}]*--card-gap:\s*12px[^}]*\}[\s\S]*#brx-content\.pixflow-generated-page\s*\{[^}]*--card-gap:\s*24px/);
});

test('an authored ID owns native descendant selector controls and only the unsupported CSS remains', () => {
  const result = compile(`<style>#showcase .copy {padding-top:47px;font-size:27px;clip-path:inset(0);}</style>
    <main><section id="showcase"><div class="copy">Feature copy</div></section></main>`);
  const section = result.content.find(item => item.settings._cssId === 'showcase');
  const selector = section?.selectors?.find(entry => entry.selector === '.copy');
  assert.equal(selector?.settings._padding?.top, '47px');
  assert.equal(selector?.settings._typography?.['font-size'], '27px');
  assert.match(section?.settings._cssCustom || '', /%root% \.copy\s*\{[^}]*clip-path:\s*inset\(0\)/);
  assert.doesNotMatch(section?.settings._cssCustom || '', /padding-top|font-size/);
  assert.doesNotMatch(result.pageSettings.customCss || '', /#showcase[^{}]*\.copy[^{}]*\{[^}]*padding-top/);
  assert.ok(!result.globalClasses.some(item => item.name.startsWith('pixflow-')));
});

test('an older Bricks version retains authored ID descendant styles as CSS', () => {
  const result = compile(`<style>#showcase > .copy {padding-top:47px;}</style>
    <main><section id="showcase"><div class="copy">Feature copy</div></section></main>`, { bricksVersion: '2.4' });
  const section = result.content.find(item => item.settings._cssId === 'showcase');
  assert.equal(section?.selectors, undefined);
  assert.match(section?.settings._cssCustom || '', /%root% > \.copy\s*\{[^}]*padding-top:\s*47px/);
});

test('an authored ID selector keeps native layout and transitions editable', () => {
  const result = compile(`<style>
    #navigation .menu { display: inline-flex; align-items: center; gap: 8px; opacity: .8;
      transition: opacity .25s, transform .4s; will-change: transform; }
    #navigation .menu:hover { opacity: 1; }
    </style><main><section id="navigation"><div class="menu">Navigation</div></section></main>`);
  const section = result.content.find(item => item.settings._cssId === 'navigation');
  const settings = section?.selectors?.find(entry => entry.selector === '.menu')?.settings;
  assert.equal(settings?._display, 'inline-flex');
  assert.equal(settings?._alignItems, 'center');
  assert.equal(settings?._columnGap, '8px');
  assert.equal(settings?._rowGap, '8px');
  assert.equal(settings?._opacity, '.8');
  assert.equal(settings?._cssTransition, 'opacity .25s, transform .4s');
  assert.match(section?.settings._cssCustom || '', /%root% \.menu\s*\{[^}]*will-change:\s*transform/);
  assert.match(section?.settings._cssCustom || '', /%root% \.menu:hover\s*\{[^}]*opacity:\s*1/);
  assert.doesNotMatch(section?.settings._cssCustom || '', /display:|gap:|transition:/);
});

test('an authored ID descendant keeps the declared Google font in native typography', () => {
  const result = compile(`<head>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Chakra+Petch:wght@400;700">
    <style>#showcase h1 { font-family: 'Chakra Petch', sans-serif; font-weight: 700; color: #20242b; text-transform: uppercase; }</style>
    </head><body><main><section id="showcase"><h1>Current work</h1></section></main></body>`);
  const section = result.content.find(item => item.settings._cssId === 'showcase');
  const typography = section?.selectors?.find(entry => entry.selector === 'h1')?.settings._typography;
  assert.equal(typography?.['font-family'], 'Chakra Petch');
  assert.equal(typography?.fallback, 'sans-serif');
  assert.equal(typography?.['font-weight'], '700');
  assert.deepEqual(typography?.color, { raw: '#20242b' });
  assert.equal(typography?.['text-transform'], 'uppercase');
  assert.doesNotMatch(section?.settings._cssCustom ?? '', /font-family:|color:|text-transform:/);
});

test('authored ID descendants use native grid and flex controls while keeping the original custom breakpoint', () => {
  const result = compile(`<style>
    #work .gallery { display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: auto 1fr; gap: 18px; }
    #work .toolbar { display: flex; flex-direction: column; flex-wrap: wrap; }
    #work .cover { aspect-ratio: 4/3; overflow: hidden; }
    @media (max-width: 860px) { #work .gallery { grid-template-columns: 1fr; } }
  </style><main><section id="work"><div class="gallery">Gallery</div>
    <div class="toolbar">Actions</div><div class="cover">Cover</div></section></main>`);
  const section = result.content.find(item => item.settings._cssId === 'work');
  const selectors = Object.fromEntries((section?.selectors ?? []).map(entry => [entry.selector, entry.settings]));
  assert.equal(selectors['.gallery']?._gridTemplateColumns, '1fr 1fr');
  assert.equal(selectors['.gallery']?._gridTemplateRows, 'auto 1fr');
  assert.equal(selectors['.toolbar']?._direction, 'column');
  assert.equal(selectors['.toolbar']?._flexWrap, 'wrap');
  assert.equal(selectors['.cover']?._aspectRatio, '4/3');
  assert.equal(selectors['.cover']?._overflow, 'hidden');
  assert.doesNotMatch(section?.settings._cssCustom ?? '', /grid-template-rows|flex-wrap|flex-direction|aspect-ratio|overflow:/);
  const customCss = `${section?.settings._cssCustom ?? ''}\n${result.pageSettings.customCss ?? ''}`;
  assert.doesNotMatch(customCss, /grid-template-columns:\s*1fr 1fr/);
  assert.match(customCss, /@media\s*\(max-width:\s*860px\)[\s\S]*grid-template-columns:\s*1fr\b/);
});

test('authored ID descendant controls preserve grid placement, offsets and interactions without increasing priority', () => {
  const result = compile(`<style>
    #work .tile { grid-column: 1 / 6; grid-row: 2 / 3; justify-self: end;
      inset: 24vh 0 26vh 0; perspective: 900px; perspective-origin: 50% 50%;
      transform-origin: 0 50%; pointer-events: none; cursor: pointer;
      align-self: end; background-color: #e3ded3; }
    #work .gallery { justify-items: end; }
    @media (max-width: 860px) { #work .tile { align-self: start; } }
  </style><main><section id="work"><div class="gallery"><div class="tile">Tile</div></div></section></main>`);
  const section = result.content.find(item => item.settings._cssId === 'work');
  const selectors = Object.fromEntries((section?.selectors ?? []).map(entry => [entry.selector, entry.settings]));
  assert.equal(selectors['.tile']?._gridItemColumnSpan, '1 / 6');
  assert.equal(selectors['.tile']?._gridItemRowSpan, '2 / 3');
  assert.equal(selectors['.tile']?._gridItemJustifySelf, 'end');
  assert.equal(selectors['.tile']?._top, '24vh');
  assert.equal(selectors['.tile']?._bottom, '26vh');
  assert.equal(selectors['.tile']?._perspective, '900px');
  assert.equal(selectors['.tile']?._perspectiveOrigin, '50% 50%');
  assert.equal(selectors['.tile']?._transformOrigin, '0 50%');
  assert.equal(selectors['.tile']?._pointerEvents, 'none');
  assert.equal(selectors['.tile']?._cursor, 'pointer');
  assert.equal(selectors['.tile']?._background?.color?.raw, '#e3ded3');
  assert.equal(selectors['.gallery']?._justifyItemsGrid, 'end');
  assert.equal(selectors['.tile']?._alignSelf, undefined);
  assert.match(section?.settings._cssCustom ?? '', /align-self:\s*end/);
  assert.doesNotMatch(section?.settings._cssCustom ?? '', /grid-(?:column|row)|inset:|perspective|pointer-events|background-color/);
});

test('authored ID descendants use supported effects and preserve transforms that need exact CSS', () => {
  const result = compile(`<style>
    #work .tile { flex: 0 0 auto; filter: drop-shadow(-20px 30px 60px rgba(18,20,26,.16));
      transform: translateY(-50%); white-space: nowrap; text-decoration: none; border-radius: 50%; }
    #work .motion { filter: none; transform: rotate(12.5deg) translateX(8px); }
  </style><main><section id="work"><div class="tile">Tile</div>
    <div class="motion">Motion</div></section></main>`);
  const section = result.content.find(item => item.settings._cssId === 'work');
  const tile = section?.selectors?.find(entry => entry.selector === '.tile')?.settings;
  assert.equal(tile?._flexGrow, '0');
  assert.equal(tile?._flexShrink, '0');
  assert.equal(tile?._flexBasis, 'auto');
  assert.equal(tile?._cssFilters?.['drop-shadow']?.values.blur, '60px');
  assert.equal(tile?._transform?.translateY, '-50%');
  assert.equal(tile?._typography?.['white-space'], 'nowrap');
  assert.equal(tile?._typography?.['text-decoration'], 'none');
  assert.equal(tile?._border?.radius?.top, '50%');
  const css = section?.settings._cssCustom ?? '';
  assert.doesNotMatch(css, /drop-shadow|translateY|white-space|text-decoration|border-radius|flex:/);
  assert.match(css, /filter:\s*none/);
  assert.match(css, /transform:\s*rotate\(12\.5deg\) translateX\(8px\)/);
});

test('an authored ID retains exact descendant chains in native selectors and keeps dynamic rules in CSS', () => {
  const result = compile(`<style>
    #gallery > .row .photo.featured { width: 88%; overflow: hidden; }
    #gallery > .row .photo.featured:hover { width: 96%; }
  </style><main><section id="gallery"><div class="row"><div class="photo featured">Photo</div></div></section></main>`);
  const section = result.content.find(item => item.settings._cssId === 'gallery');
  const nativeSelector = section?.selectors?.find(entry => entry.selector === '> .row .photo.featured');
  assert.equal(nativeSelector?.settings._width, '88%');
  assert.equal(nativeSelector?.settings._overflow, 'hidden');
  assert.match(section?.settings._cssCustom ?? '', /%root% > \.row \.photo\.featured:hover\s*\{[^}]*width:\s*96%/);
  assert.doesNotMatch(section?.settings._cssCustom ?? '', /88%|overflow:\s*hidden/);
  assert.doesNotMatch(result.pageSettings.customCss ?? '', /#gallery\s*>\s*\.row\s+\.photo\.featured\s*\{[^}]*88%/);
  assert.doesNotMatch(result.pageSettings.customCss ?? '', /#gallery\s*>\s*\.row\s+\.photo\.featured\s*\{[^}]*overflow:\s*hidden/);
  assert.ok(!result.globalClasses.some(item => item.name.startsWith('pixflow-')));
});

test('authored ID selector lists and compound class states keep their Bricks controls and scope', () => {
  const result = compile(`<style>
    #gallery .first, #gallery .second { display: block; overflow: hidden; margin-bottom: 4px; }
    #gallery.is-open .first { opacity: 1; }
    #gallery .first:hover, #gallery .second:hover { opacity: .8; }
    @media (max-width: 860px) { #gallery.is-open .first { opacity: .5; } }
  </style><main><section id="gallery"><div class="first">First</div><div class="second">Second</div></section></main>`);
  const section = result.content.find(item => item.settings._cssId === 'gallery');
  const controls = Object.fromEntries((section?.selectors ?? []).map(entry => [entry.selector, entry.settings]));
  assert.equal(controls['.first']?._margin?.bottom, '4px');
  assert.equal(controls['.second']?._overflow, 'hidden');
  assert.equal(controls['&.is-open .first']?._opacity, '1');
  const css = `${section?.settings._cssCustom ?? ''}\n${result.pageSettings.customCss ?? ''}`;
  assert.doesNotMatch(css, /margin-bottom:\s*4px|overflow:\s*hidden|opacity:\s*1\b/);
  assert.match(css, /\.first:hover/);
  assert.match(css, /@media\s*\(max-width:\s*860px\)[\s\S]*\.is-open\s+\.first[^}]*opacity:\s*\.5/);
});

test('a scoped native selector stays in sync with its authored interaction when a class collides', () => {
  const result = compile(`<style>#gallery.is-open { opacity: .8; }</style>
    <main><section id="gallery"><div>Gallery</div></section></main>
    <script>document.getElementById('gallery').classList.add('is-open');</script>`, {
    existingGlobalClasses: [{ id: 'existing', name: 'is-open', settings: { _opacity: '.2' } }],
  });
  const section = result.content.find(item => item.settings._cssId === 'gallery');
  const native = section?.selectors?.find(entry => entry.settings._opacity === '.8');
  const state = native?.selector.match(/^&\.((?:[a-z]{3}-)?is-open)$/)?.[1];
  assert.ok(state);
  assert.ok(JSON.stringify(result.pageSettings).includes(`classList.add('${state}')`));
  assert.ok(!result.globalClasses.some(item => item.name === state));
  assert.doesNotMatch(result.pageSettings.customCss ?? '', /#gallery[^{}]*is-open[^{}]*\{[^}]*opacity:\s*\.8/);
});

test('legacy Bricks keeps the authored ID descendant fallback stack intact', () => {
  const result = compile(`<style>#showcase h1 { font-family: 'Unknown Face', system-ui, sans-serif; }</style>
    <main><section id="showcase"><h1>Current work</h1></section></main>`, { bricksVersion: '2.4' });
  const section = result.content.find(item => item.settings._cssId === 'showcase');
  assert.match(section?.settings._cssCustom ?? '', /font-family: 'Unknown Face', system-ui, sans-serif;/);
});

test('a selector keeps its authored class without saving unused names', () => {
  const result = compile(`<style>nav .wordmark {font-size:26px;letter-spacing:.26em}</style>
    <nav><div class="wordmark unused">Studio</div></nav><main><section>Work</section></main>`);
  const wordmark = result.globalClasses.find(item => item.name === 'wordmark');
  assert.ok(result.content.some(item => item.settings._cssClasses === 'wordmark'
    || (wordmark && item.settings._cssGlobalClasses?.includes(wordmark.id))));
  assert.ok(!result.globalClasses.some(item => item.name === 'unused'));
  assert.match(`${result.pageSettings.customCss || ''}\n${wordmark?.settings._cssCustom?.replaceAll('%root%', '.wordmark') || ''}`,
    /nav \.wordmark\s*\{[^}]*font-size:\s*26px/);
});

test('fallback CSS keeps later declarations in their original cascade order', () => {
  const result = compile(`<style>nav :is(p) {letter-spacing:.02em}
    nav p {letter-spacing:.03em} nav :is(p) {letter-spacing:.08em}</style>
    <nav><p>Studio</p></nav><main><section>Work</section></main>`);
  const css = result.pageSettings.customCss || '';
  assert.match(css, /letter-spacing:\s*\.02em[\s\S]*letter-spacing:\s*\.03em[\s\S]*letter-spacing:\s*\.08em/);
});

test('a scoped structural spacing fallback retains its source specificity', () => {
  const result = compile(`<style>
    .stack { display: flex; }
    :where(.stack > :not(:last-child)) { margin-inline-start: 0; margin-inline-end: -16px; }
    .stack > :not([hidden]) ~ :not([hidden]) { margin-right: 0; margin-left: -16px; }
    </style><main><section class="stack"><div>One</div><div>Two</div><div>Three</div></section></main>`);
  const css = result.pageSettings.customCss || '';
  assert.match(css, /:where\(#brx-content\) :where\(\.stack > :not\(:last-child\)\) \{[^}]*margin-inline-end: -16px;/);
  assert.doesNotMatch(css, /(?:^|\n)#brx-content :where\(\.stack > :not\(:last-child\)\)/);
  const stack = result.globalClasses.find(item => item.name === 'stack');
  assert.equal(stack?.settings._display, 'flex');
  assert.match(stack?.settings._cssCustom ?? '', /~ :not\(\[hidden\]\) \{[^}]*margin-left: -16px;/);
});

test('a shared alignment utility has an editable Bricks grid selector even when the layout name collides', () => {
  const result = compile('<style>.middle{align-items:center}.frame{display:grid}.rail{display:flex}</style><main><div class="rail middle">A</div><div class="frame middle">B</div></main>', {
    existingGlobalClasses: [{ id: 'existing', name: 'frame', settings: { _display: 'block' } }],
  });
  const frame = result.globalClasses.find(item => item.settings._display === 'grid');
  const middle = result.globalClasses.find(item => item.name === 'middle');
  assert.ok(frame && frame.name !== 'frame');
  assert.equal(middle?.settings._alignItems, 'center');
  assert.equal(middle?.selectors?.find(item => item.selector === '&.' + frame.name)?.settings._alignItemsGrid, 'center');
  assert.doesNotMatch(middle?.settings._cssCustom ?? '', /align-items/);
});

test('Bricks 2.5 native alignment replaces redundant utility CSS without dropping grid reset protection', () => {
  const source = `<style>
    .flex-row {display: flex;} .flex-align {align-items: center;justify-content: space-between;}
    .grid-row {display: grid;} .grid-align {align-items: end;justify-content: center;}
    @media (min-width: 600px) {.responsive-grid {display: grid;}}
    .responsive-align {align-items: start;}
    </style><main><section class="flex-row flex-align"><div>Flex</div></section>
    <section class="grid-row grid-align"><div>Grid</div></section>
    <section class="responsive-grid responsive-align"><div>Responsive grid</div></section></main>`;
  const result = compile(source);
  const settings = (name: string) => result.globalClasses.find(item => item.name === name)?.settings;
  assert.equal(settings('flex-align')?._alignItems, 'center');
  assert.equal(settings('flex-align')?._alignItemsGrid, 'center');
  assert.equal(settings('flex-align')?._justifyContentGrid, 'space-between');
  assert.doesNotMatch(settings('flex-align')?._cssCustom ?? '', /align-items|justify-content/);
  assert.equal(settings('grid-align')?._alignItemsGrid, 'end');
  const gridClass = result.globalClasses.find(item => item.name === 'grid-align');
  assert.equal(gridClass?.selectors?.find(item => item.selector === '&.grid-row')?.settings._alignItemsGrid, 'end');
  assert.doesNotMatch(settings('grid-align')?._cssCustom ?? '', /align-items/);
  assert.doesNotMatch(settings('grid-align')?._cssCustom ?? '', /justify-content/);
  assert.match(settings('responsive-grid')?._cssCustom ?? '', /@media \(min-width: 600px\)[\s\S]*display: grid/);
  assert.equal(settings('responsive-align')?._alignItemsGrid, 'start');
  assert.doesNotMatch(settings('responsive-align')?._cssCustom ?? '', /align-items/);
  const legacy = compile(source, { bricksVersion: '2.4' });
  const legacyFlex = legacy.globalClasses.find(item => item.name === 'flex-align');
  assert.match(legacyFlex?.settings._cssCustom ?? '', /align-items: center !important/);
});

test('a later unconditional clip reset wins over an earlier mobile clip', () => {
  const result = compile(`<style>
    .edge { clip-path: polygon(0 7vw, 100% 0, 100% 100%, 0 100%); }
    @media (max-width: 640px) {
      .edge { clip-path: polygon(0 5vw, 100% 0, 100% 100%, 0 100%); }
      .important-edge { clip-path: inset(4px) !important; }
      .active-edge { clip-path: inset(6px); }
    }
    .edge, .important-edge { clip-path: none; }
    </style><main><section class="edge"><h2>Work</h2></section>
    <section class="important-edge">Always clipped</section>
    <section class="active-edge">Clipped on mobile</section></main>`);
  const css = (result.pageSettings.customCss || '') + '\n' + result.globalClasses.map(item => item.settings._cssCustom || '').join('\n');
  assert.doesNotMatch(css, /polygon\(0 5vw/);
  assert.match(css, /clip-path: none/);
  assert.match(css, /clip-path: inset\(4px\) !important/);
  assert.match(css, /clip-path: inset\(6px\)/);
});

test('an authored embedded background image survives the Bricks URL control limits', () => {
  const embedded = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E";
  const result = compile(`<style>
    .texture { background-color: #faf4ee; background-image: url("${embedded}"); }
    .cover { background-image: url("https://images.example.test/cover.webp"); }
    </style><main><section class="texture">Texture</section><section class="cover">Cover</section></main>`);
  const texture = result.globalClasses.find(item => item.name === 'texture');
  const cover = result.globalClasses.find(item => item.name === 'cover');
  assert.equal(texture?.settings._background?.color?.raw, '#faf4ee');
  assert.equal(texture?.settings._background?.image, undefined);
  assert.ok(texture?.settings._cssCustom?.includes(`background-image: url("${embedded}");`));
  assert.equal(cover?.settings._background?.image?.url, 'https://images.example.test/cover.webp');
  assert.doesNotMatch(cover?.settings._cssCustom ?? '', /background-image/);
});

test('a horizontal rule from a reset uses the native Bricks line controls', () => {
  const result = compile(`<style>
    *, ::before, ::after { border-width: 0; border-style: solid; }
    hr { height: 0; border-top-width: 1px; color: inherit; }
    .rule { border-color: #695d48; margin: 2rem 0; }
    .zero { border-width: 0; }
    </style><main><section><p>First</p><hr class="rule"><p>Second</p><hr class="zero"></section></main>`);
  const [rule, zero] = result.content.filter(item => item.name === 'divider');
  assert.equal(rule?.settings.height, '1');
  assert.equal(rule?.settings.style, 'solid');
  assert.equal(rule?.settings.color?.raw, '#695d48');
  assert.equal(rule?.settings._cssCustom, undefined);
  assert.equal(rule?.settings._cssId, undefined);
  assert.equal(zero?.settings.height, undefined);
});

test('page-only overflow clipping keeps source sticky content tied to the viewport', () => {
  const result = compile(`<!doctype html><html><head><style>
    body { overflow-x: hidden; }
    .pinned { position: sticky; top: 95px; }
    .scroller { overflow-x: hidden; overflow-y:auto; }
    </style></head><body><main><section><h2 class="pinned">Selected work</h2>
    <div class="scroller">Separate scroller</div></section></main></body></html>`);
  const css = result.themeStylePayload.settings.css.stylesheet;
  assert.match(css, /#brx-content\.pixflow-generated-page \{ overflow-x: clip; \}/);
  const pinned = result.globalClasses.find(item => item.name === 'pinned');
  const scroller = result.globalClasses.find(item => item.name === 'scroller');
  assert.equal(pinned?.settings._position, 'sticky');
  assert.equal(pinned?.settings._top, '95px');
  assert.notEqual(scroller?.settings._overflow, 'clip');
});

test('responsive transform resets let an authored animation update the inline transform', () => {
  const result = compile(`<style>
    .plan:nth-child(2) { transform: translateY(38px); }
    @media (max-width: 900px) { .plan:nth-child(2) { transform: none; } }
    @media (max-width: 640px) { .plan:hover { transform: none !important; } }
    </style><main><section><div class="plan">First</div><div class="plan">Second</div></section></main>`);
  const plan = result.globalClasses.find(item => item.name === 'plan');
  assert.equal(plan?.selectors?.find(item => item.selector === '&:nth-child(2)')?.settings._transform?.translateY, '38px');
  assert.doesNotMatch(plan?.settings._cssCustom ?? '', /transform: none/);
  assert.match(result.pageSettings.customCss, /\.plan:nth-child\(2\) \{ transform: none; \}/);
  assert.match(result.pageSettings.customCss, /\.plan:hover \{ transform: none !important; \}/);
});

test('native controls on an attached relationship class do not get a duplicate page rule', () => {
  const result = compile(`<style>.feature .body {padding-top:14svh; max-width:30ch;}
    .feature .body p {font-size:15px;}
    @media (max-width:767px) {.feature .body {padding-top:0;}}
    </style><main><section class="feature"><div class="body"><p>Intro</p></div></section>
    <section class="other"><div class="body"><p>Other</p></div></section></main>`);
  const feature = result.globalClasses.find(item => item.name === 'feature');
  assert.equal(feature?.selectors?.find(item => item.selector === '.body')?.settings._padding?.top, '14svh');
  assert.ok(!result.globalClasses.some(item => item.name === 'pixflow-source-feature-body-style'));
  assert.doesNotMatch(result.pageSettings.customCss || '', /\.feature \.body\s*\{[^}]*padding-top:\s*14svh/);
  assert.doesNotMatch(result.pageSettings.customCss || '', /\.feature \.body p\s*\{[^}]*font-size:\s*15px/);
});

test('an uploaded page retains authored property registration used by native controls', () => {
  const result = compile(`<!doctype html><html><head><style>
    @property --edge-style { syntax: "*"; inherits: false; initial-value: solid; }
    .panel { border-width:1px; border-style:var(--edge-style); border-color:#bea791; }
    </style></head><body><main><div class="panel"><p>Bordered panel</p></div></main></body></html>`,
    { conversionProfile: 'uploaded_html' });
  const panel = result.globalClasses.find(item => item.name === 'panel');
  assert.equal(panel?.settings._border?.style, 'var(--edge-style)');
  assert.match(result.pageSettings.customCss, /@property --edge-style\s*\{\s*syntax: "\*";\s*inherits: false;\s*initial-value: solid;\s*\}/);
  assert.doesNotMatch(panel?.settings._cssCustom ?? '', /border-(?:style|width|color):/);
});

test('structural spacing stays on the original global class selector', () => {
  const result = compile(`<style>.tile:last-child {margin-bottom:0;}
    .tile + .tile {padding-top:18px;}</style><main><section>
    <div class="tile">First</div><div class="tile">Second</div></section></main>`);
  const tile = result.globalClasses.find(item => item.name === 'tile');
  assert.equal(tile?.selectors?.find(item => item.selector === '&:last-child')?.settings._margin?.bottom, '0');
  assert.equal(tile?.selectors?.find(item => item.selector === '+ .tile')?.settings._padding?.top, '18px');
  assert.deepEqual(result.globalClasses.map(item => item.name), ['tile']);
});

test('an authored image reset remains weaker than a native height class', () => {
  const result = compile(`<style>img {height:auto}.logo {height:24px}</style>
    <main><section><img class="logo" src="https://example.com/logo.png" alt="Studio"></section></main>`);
  assert.equal(result.globalClasses.find(item => item.name === 'logo')?.settings._height, '24px');
  assert.match(result.pageSettings.customCss || '', /:where\(#brx-content\) img\s*\{[^}]*height:\s*auto/);
  assert.doesNotMatch(result.pageSettings.customCss || '', /#brx-content img\s*\{[^}]*height:\s*auto/);
});

test('an imported Chart.js chart requests the page dependency without retaining the CDN script', () => {
  const result = compile(`<script src="https://cdn.jsdelivr.net/npm/chart.js"></script>
    <main><section><canvas id="chart"></canvas></section></main>
    <script>new Chart(document.getElementById('chart'), { type: 'bar', data: {} });</script>`);
  assert.equal(result.pageSettings.pixflowJsLibraryChartJs, '1');
  assert.ok(result.pageSettings.pixflowScriptFragments?.[0]?.dependencies.includes('chart-js'));
  assert.doesNotMatch(result.pageSettings.customScriptsBodyFooter || '', /cdn\.jsdelivr/);
  const unsupported = compile(`<script src="https://example.com/chart.js"></script>
    <main><section><canvas id="chart"></canvas></section></main><script>new Chart(document.getElementById('chart'), {});</script>`);
  assert.equal(unsupported.pageSettings.pixflowJsLibraryChartJs, undefined);
});

test('a published Unicorn Studio scene uses the managed page dependency', () => {
  const source = `<main><section><div data-us-project="PublishedExampleScene" class="scene"></div></section></main>
    <script>
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/gh/hiunicornstudio/unicornstudio.js@v1.4.29/dist/unicornStudio.umd.js';
      script.onload = () => UnicornStudio.init();
      document.head.appendChild(script);
    </script>`;
  const result = compile(source);
  assert.equal(result.pageSettings.pixflowJsLibraryUnicornStudio, '1');
  assert.equal(result.pageSettings.pixflowHtmlImportMotion, true);
  assert.ok(result.content.some(el => el.settings._attributes?.some(attr =>
    attr.name === 'data-us-project' && attr.value === 'PublishedExampleScene')));
  assert.doesNotMatch(result.pageSettings.customScriptsBodyFooter || '', /cdn\.jsdelivr/);

  for (const unsupported of [
    source.replace('cdn.jsdelivr.net', 'example.com'),
    source.replace('data-us-project=', 'data-us-project-src='),
    source.replace('v1.4.29', 'v1.4.28'),
  ]) {
    assert.equal(compile(unsupported).pageSettings.pixflowJsLibraryUnicornStudio, undefined);
  }
});

test('an editable page retains both authorised Anime.js runtimes as page dependencies', () => {
  const result = compile(`<main><p class="pulse">Editorial layout</p></main>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/animejs/3.2.2/anime.min.js"></script>
    <script>anime({ targets: '.pulse', opacity: [0.6, 1] });</script>
    <script type="module">
      import { animate } from 'https://esm.sh/animejs';
      animate('.pulse', { opacity: [0, 1] });
    </script>`, { preserveStandaloneModules: true });
  const settings = result.pageSettings;
  assert.equal(settings.pixflowHtmlImportMotion, true);
  assert.equal(settings.pixflowJsLibraryAnimeLegacy, '1');
  assert.equal(settings.pixflowJsLibraryAnimeModule, '1');
  const module = settings.pixflowScriptFragments.find(fragment => fragment.scriptType === 'module');
  assert.deepEqual(module?.dependencies, ['anime-js-module']);
  assert.match(module?.code ?? '', /animejs@5\.0\.1\/dist\/bundles\/anime\.esm\.min\.js/);
  const classic = settings.pixflowScriptFragments.find(fragment => !fragment.scriptType);
  assert.deepEqual(classic?.dependencies, ['anime-js-legacy']);
  assert.match(classic?.code ?? '', /anime\(\{/);
  const unapproved = compile(`<main><p>Editorial layout</p></main>
    <script src="https://unapproved.example/anime.min.js"></script>
    <script>anime({ targets: '.pulse' });</script>
    <script type="module">
      import { animate } from 'https://esm.sh/animejs';
      import 'https://unapproved.example/setup.js';
      animate('.pulse', { opacity: 1 });
    </script>`, { preserveStandaloneModules: true });
  assert.equal(unapproved.pageSettings.pixflowJsLibraryAnimeLegacy, undefined);
  assert.equal(unapproved.pageSettings.pixflowJsLibraryAnimeModule, undefined);
  assert.equal(unapproved.pageSettings.pixflowScriptFragments.some(fragment => fragment.scriptType === 'module'), false);
});

test('class-only Anime.js targets keep their authored hook without creating a global class', () => {
  const result = compile(`<main><div class="pulse">Editorial layout</div></main>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/animejs/3.2.2/anime.min.js"></script>
    <script>anime({ targets: '.pulse', opacity: [0.6, 1] });</script>`);
  const target = result.content.find(item => /\bpulse\b/.test(item.settings._cssClasses ?? ''));
  assert.ok(target, 'the animated target must remain selectable');
  assert.ok(result.globalClasses.every(item => item.name !== 'pulse'));
  assert.match(result.pageSettings.customScriptsBodyFooter, /targets: '\.pulse'/);
});

test('editable imports preserve literal SVG paths in authored interaction scripts', () => {
  const glyph = '<svg viewBox="0 0 24 24"><path d="M4 12h16" fill="none" stroke="currentColor"/></svg>';
  const source = `<main><section><div id="products"></div></section></main>
    <script>const glyph = '${glyph}'; document.getElementById('products').innerHTML = glyph;</script>`;
  const content = compile(source).pageSettings.customScriptsBodyFooter || '';
  assert.ok(content.includes(glyph));
  assert.doesNotMatch(content, /pixflow-icon-placeholder/);
  const other = compile(source.replace(glyph, '<svg><text>Sample</text></svg>')).pageSettings.customScriptsBodyFooter || '';
  assert.doesNotMatch(other, /<text>/);
});

test('editable backgrounds keep multiple source layers together in formatted CSS', () => {
  const result = compile(`<!doctype html><html><head><style>
      #layered { background-color: #304c61; background-image: url('./overlay.png'), url('./dots.svg'), linear-gradient(45deg, #123456, #7ab890); background-size: auto, 64px 64px, cover; }
    </style></head><body><main><section id="layered"><h1>Layered background</h1></section></main></body></html>`);
  const element = result.content.find(item => item.settings._cssId === 'layered');
  assert.ok(element);
  assert.equal(element.settings._background?.image, undefined);
  assert.equal(element.settings._background?.color?.raw, '#304c61');
  assert.match(element.settings._cssCustom ?? '', /background-image: url\(['"]?\.\/overlay\.png['"]?\),\s*url\(['"]?\.\/dots\.svg['"]?\),\s*linear-gradient\(45deg, #123456, #7ab890\);/);
  assert.match(element.settings._cssCustom ?? '', /\n\s+background-size: auto, 64px 64px, cover;/);
});

test('the editable foundation yields to authored responsive body and heading type', () => {
  const result = compile(`<!doctype html><style>
    body {font-size: 16pt;}
    h1 {font-size: 4em;}
    @media (max-width: 736px) {body {font-size: 12pt;} h1 {font-size: 2em;}}
  </style><main><section><h1>Responsive type</h1></section></main>`);
  assert.match(result.pageSettings.customCss, /@media \(max-width: 736px\)\s*\{\s*#brx-content\.pixflow-generated-page\s*\{\s*font-size:\s*12pt/);
  assert.match(result.pageSettings.customCss, /@media \(max-width: 736px\)\s*\{\s*:where\(#brx-content\.pixflow-generated-page\) h1:where\(\.brxe-heading, \.brxe-div, \.brxe-block\)\s*\{\s*font-size:\s*2em/);
});

test('a later base width suppresses the matching member of a grouped media rule', () => {
  const result = compile(`<!doctype html><style>
    .container, .container-sm {width:100%;}
    @media (min-width: 1200px) {.container, .container-sm {max-width: 1140px; padding-inline: 12px;}}
    .container {max-width:960px;}
  </style><main><section><div class="container">Pricing</div><div class="container-sm">Content</div></section></main>`);
  const a = result.globalClasses.find(item => item.name === 'container');
  assert.equal(a?.settings._widthMax, '960px');
  assert.doesNotMatch(JSON.stringify(a?.settings), /1140px/);
  assert.match(JSON.stringify(result.globalClasses.find(item => item.name === 'container-sm')?.settings), /1140px/);
});

test('later flex sizing on a direct-child selector beats a simple child class', () => {
  const result = compile(`<!doctype html><style>
    .row {display:flex; flex-wrap:wrap;}
    .column {flex:1 0 0%;}
    .stacked > * {flex:0 0 auto; width:100%;}
    .restore {flex:1 0 auto;}
    @media (min-width: 768px) {.stacked > * {flex:1 0 auto; width:33.333%;}}
  </style><main><section><div class="row stacked">
      <div class="column" id="child">A</div>
      <div class="column restore" id="restored">B</div>
      <div class="column" id="override" style="flex:2 0 0%">C</div>
    </div></section></main>`);
  const settings = id => result.content.find(item => item.settings._cssId === id)?.settings;
  assert.equal(settings('child')?._flexGrow, '0');
  assert.equal(settings('child')?._flexBasis, 'auto');
  assert.equal(settings('restored')?._flexGrow, undefined);
  assert.equal(settings('override')?._flexGrow, '2');
});

test('grouped responsive type retains the same body scope as the page foundation', () => {
  const result = compile(`<!doctype html><style>
    body, input, select, textarea {font-size: 16pt;}
    @media screen and (max-width: 736px) {body, input, select, textarea {font-size: 12pt;}}
  </style><main><section><h1>Grouped responsive type</h1></section></main>`, { conversionPolicy: { sourceContract: 'editable-html-empty-document', generationScope: 'full_page', conversionProfile: 'uploaded_html' } });
  assert.match(result.pageSettings.customCss, /@media screen and \(max-width: 736px\)\s*\{\s*#brx-content\.pixflow-generated-page\s*\{\s*font-size:\s*12pt/);
});

test('segmented headings retain spaces around native inline marks and links', () => {
  const result = compile(`<!doctype html><main><section>
    <h1>Meet <strong>Photon</strong>, a template from <a href="https://example.test">the library</a>.</h1>
  </section></main>`);
  const heading = result.content.find(item => item.settings.tag === 'h1' && item.children.length > 1);
  assert.ok(heading);
  const children = heading.children.map(id => result.content.find(item => item.id === id));
  assert.equal(children[0]?.settings.text, 'Meet&#32;');
  assert.equal(children[2]?.settings.text, ', a template from&#32;');
});

test('tag-qualified styles sharing a class retain their separate selector scopes', () => {
  const result = compile(`<!doctype html><style>
    section.special, article.special {text-align:center;}
    header.special {text-align:right;}
  </style><main><section class="special"><header class="special"><h1>Title</h1></header>
    <article class="special"><p>Article</p></article></section></main>`);
  const css = [result.pageSettings.customCss, ...result.globalClasses.map(c => c.settings._cssCustom)].join('\n');
  assert.match(css, /section\.special\s*\{\s*text-align:\s*center/);
  assert.match(css, /article\.special\s*\{\s*text-align:\s*center/);
  assert.match(css, /header\.special\s*\{\s*text-align:\s*right/);
});

test('an editable semantic table is excluded from the block layout reset', () => {
  const result = compile(`<!doctype html><main><section><h1>Prices</h1>
    <table><thead><tr><th>Name</th><th>Price</th></tr></thead>
    <tbody><tr><td>Basic</td><td>£18</td></tr></tbody></table>
    </section></main>`);
  assert.match(result.themeStylePayload.settings.css.stylesheet, /:not\(:where\(table,caption,colgroup,col,thead,tbody,tfoot,tr,th,td\)\)\s*\{ display: block;/);
});

test('editable button variants do not project body typography over button variables', () => {
  const result = compile(`<!doctype html><style>
    body {font-size: 16px; line-height: 1.5; color: #222;}
    .btn {font-size: var(--button-size, 1rem); line-height: 1.3; color: white;}
    .btn-small {--button-size: .75rem;}
  </style><main><section><a class="btn btn-small" href="#more">More</a></section></main>`);
  assert.equal(result.globalClasses.find(item => item.name === 'btn-small')?.settings._typography, undefined);
  assert.equal(result.globalClasses.find(item => item.name === 'btn')?.settings._typography?.['font-size'], 'var(--button-size, 1rem)');
});

test('editable linked prose retains standalone inline whitespace', () => {
  const result = compile(`<!doctype html><main><section><p><a href="#first">First</a> <a href="#second">Second</a></p></section></main>`);
  const container = result.content.find(item => item.settings.tag === 'p' && item.children.length);
  assert.ok(container);
  const children = container.children.map(id => result.content.find(item => item.id === id));
  assert.equal(children[1]?.settings.html, '&#32;');
});

test('editable overlapping viewports retain authored important lengths without dropping other declarations', () => {
  const result = compile(`<!doctype html><style>
    .container {max-width:60em;}
    @media screen and (max-width: 980px) {.container {max-width:100% !important;}}
    @media screen and (max-width: 480px) {.container {max-width:calc(100% - 3em); padding:1rem;}}
  </style><main><section><div class="container">Viewport</div></section></main>`);
  const css = [result.pageSettings.customCss, ...result.globalClasses.map(item => JSON.stringify(item.settings))].join('\n');
  assert.doesNotMatch(css, /calc\(100% - 3em\)/);
  assert.match(css, /1rem/);
});

test('editable tag-chain defaults keep their specificity below list class rules', () => {
  const result = compile(`<!doctype html><style>
    ul li {padding-left:.5em;}
    ul.actions li {padding-left:1em;}
  </style><main><section><ul class="actions"><li>Action</li></ul></section></main>`);
  const css = [result.pageSettings.customCss, ...result.globalClasses.map(item => item.settings._cssCustom)].join('\n');
  assert.match(css, /:where\(#brx-content\) ul li\s*\{/);
});

test('authored landmark typography and link display beat the imported element defaults', () => {
  const result = compile(`<!doctype html><style>
    footer h4 {font-size: 13px; font-weight: 600; margin-bottom: 14px;}
    footer a {display: block; padding: 5px 0;}
    a.inline {display:inline;}
    .card .fav {display:grid;}
    footer .dynamic a.closed {display:none;}
    [hidden]:where(:not([hidden="until-found"])) {display:none;}
    @media (max-width:640px) {.collapsed a {display:none;}}
  </style><main><section><footer><div><h4>Help</h4>
    <a href="#">Contact</a><a class="inline" href="#">Legal</a></div>
    <div class="collapsed"><a href="#">Details</a></div>
    <div class="dynamic"><a class="filter" href="#">Toggle</a></div></footer></section></main>
    <script>document.querySelectorAll('.card .fav'); document.querySelector('.filter').classList.toggle('closed');</script>`);
  const anchor = text => result.content.find(item => item.name === 'text-link' && item.settings.text === text);
  assert.equal(anchor('Contact')?.settings._display, 'block');
  assert.match(anchor('Contact')?.settings._cssCustom ?? '', /%root%\[hidden\]:where\(:not\(\[hidden="until-found"\]\)\) \{\s*display: none;/);
  assert.notEqual(anchor('Legal')?.settings._display, 'block');
  assert.notEqual(anchor('Details')?.settings._display, 'block');
  assert.notEqual(anchor('Toggle')?.settings._display, 'block');
  const css = result.pageSettings.customCss;
  assert.match(css, /:where\(#brx-content\) footer h4\s*\{/);
  const reset = result.themeStylePayload.settings.css.stylesheet;
  assert.match(reset, /h4:where\(\.brxe-heading, \.brxe-div, \.brxe-block\)/);
  assert.doesNotMatch(reset, /h4:is\(\.brxe-heading, \.brxe-div, \.brxe-block\)/);
  assert.match(reset, /a:where\(\.brxe-text-link,[^)]+\) \{ color: #0000ee; text-decoration: underline; \}/);
});

test('editable SVG sprites and local references use native SVG artwork', () => {
  const result = compile(`<!doctype html><main><section>
    <svg id="sprite" style="display:none"><symbol id="sun" viewBox="0 0 16 16"><circle cx="8" cy="8" r="5"/></symbol></svg>
    <button type="button"><svg id="mark" aria-hidden="true"><use href="#sun"></use></svg>Theme</button>
    <svg id="external"><use href="https://example.test/sprite.svg#sun"></use></svg>
  </section></main>`);
  const byId = id => result.content.find(item => item.settings._cssId === id);
  assert.match(byId('sprite')?.settings.code ?? '', /<symbol id="sun"/);
  assert.match(byId('mark')?.settings.code ?? '', /<use href="#sun"/);
  assert.doesNotMatch(byId('external')?.settings.code ?? '', /https:\/\/example\.test/);
});

test('editable literal SVGs retain a plain-text title and description', () => {
  const result = compile(`<!doctype html><main><section><a href="#search" aria-label="Search">
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" role="img">
      <title>Search</title><desc>Magnifying glass</desc><circle cx="10.5" cy="10.5" r="7.5"/><path d="M21 21l-5.2-5.2"/>
    </svg></a></section></main>`);
  const svg = result.content.find(el => el.name === 'svg');
  assert.match(svg?.settings.code ?? '', /<title>Search<\/title>/);
  assert.match(svg?.settings.code ?? '', /<desc>Magnifying glass<\/desc>/);
  assert.match(svg?.settings.code ?? '', /<circle\b/);
});

test('an intrinsic inline flex item keeps its authored link width with a negative gutter', () => {
  const result = compile(`<!doctype html><style>
    .rail {display:inline-flex;}
    .rail a {margin-left:-2px;padding-inline:1rem;}
    @media (max-width:736px) { .rail .bounded {max-width:80%;} }
  </style><main><nav class="rail"><a href="#">Next</a><a class="bounded" href="#">Back</a></nav></main>`);
  const link = text => result.content.find(el => el.name === 'text-link' && el.settings.text === text);
  assert.equal(link('Next')?.settings._widthMax, 'none');
  assert.notEqual(link('Back')?.settings._widthMax, 'none');
});

test('editable bundle images retain the authored resource when there is no source set', () => {
  const result = compile(`<!doctype html><main><section>
    <img src="./pixflow-import/1.jpg" alt="Original">
    <img src="./pixflow-import/2.jpg" srcset="./pixflow-import/3.jpg 2x" alt="Responsive">
    <img src="https://assets.example/photo.jpg" alt="Remote">
  </section></main>`);
  const image = alt => result.content.find(el => el.name === 'image' && el.settings.altText === alt);
  const sourceResolution = alt => image(alt)?.settings._attributes?.find(attr => attr.name === 'data-pixflow-image-resolution')?.value;
  assert.equal(sourceResolution('Original'), 'source');
  assert.equal(sourceResolution('Responsive'), undefined);
  assert.equal(sourceResolution('Remote'), undefined);
});

test('observed overhanging images can exceed the Bricks default width cap', () => {
  const html = '<!doctype html><style>.logo {width:4rem}.logo img{width:4.5rem}</style><main><div class="logo"><img src="./pixflow-import/1.jpg" alt="Mark"></div></main>';
  const { previewHtml } = preparePixflowEditableHtmlEvidenceSource(html);
  const [parent, image] = [...previewHtml.matchAll(/<(?:div|img)\b[^>]*data-pf-source-id="([^"]+)"/g)].map(match => match[1]);
  const node = (width: number, max: string) => ({
    styles: { 'max-width': max },
    rect: { width },
    provenance: { viewport: 'desktop' },
  });
  const sourceEvidence = { renderedSnapshot: {
    available: true,
    captureMode: 'script-disabled-import',
    viewports: [{ id: 'desktop', width: 1440 }],
    nodesBySourceId: { [parent]: [node(64, 'none')], [image]: [node(72, 'none')] },
  } };
  const result = compile(html, { sourceEvidence });
  assert.equal(result.content.find(el => el.name === 'image')?.settings._widthMax, 'none');
  const bounded = compile(html.replace('.logo img{width:4.5rem}', '.logo img{width:4.5rem;max-width:100%}'), { sourceEvidence });
  assert.notEqual(bounded.content.find(el => el.name === 'image')?.settings._widthMax, 'none');
});

test('browser evidence preserves the authored SVG reference in measured imports', () => {
  const html = `<!doctype html><main><section>
    <svg id="sprite" style="display:none"><symbol id="sun" viewBox="0 0 16 16"><circle cx="8" cy="8" r="5"/></symbol></svg>
    <button type="button"><svg id="sun-icon" aria-hidden="true"><use href="#sun"></use></svg>Theme</button>
  </section></main>`;
  const prepared = preparePixflowEditableHtmlEvidenceSource(html);
  assert.match(prepared.previewHtml, /<use href="#sun" data-pf-source-id="pf-source-\d+"/);
  const result = compile(prepared.sourceHtml, { sourceEvidence: { renderedSnapshot: {
    available: true,
    captureMode: 'script-disabled-import',
    viewports: [],
    nodesBySourceId: {},
  } } });
  const icon = result.content.find(item => item.settings._cssId === 'sun-icon');
  assert.equal(icon?.name, 'svg');
  assert.match(icon?.settings.code ?? '', /<use href="#sun"/);
  assert.doesNotMatch(icon?.settings.code ?? '', /data-pf-source-id=/);
});

test('editable list prose retains punctuation, spacing and inline code semantics', () => {
  const result = compile(`<!doctype html><main><section><ul>
    <li>Before <abbr title="Hypertext">HTML</abbr> plus <code>&lt;tag&gt;</code> after.</li>
    <li>Next item</li>
  </ul></section></main>`);
  const list = result.content.find(item => item.settings.tag === 'ul');
  assert.ok(list);
  const html = list.children.map(id => result.content.find(item => item.id === id));
  const item = html.find(el => el?.settings.tag === 'li');
  assert.ok(item);
  assert.match(html[1]?.settings.html ?? '', /&#10;/);
  const children = item.children.map(id => result.content.find(el => el.id === id));
  assert.equal(children[0]?.settings.text, 'Before&#32;');
  assert.equal(children[2]?.settings.text, '&#32;plus&#32;');
  assert.equal(children[3]?.settings.customTag, 'code');
  assert.equal(children[3]?.settings.text, '&lt;tag&gt;');
  assert.equal(children[4]?.settings.text, '&#32;after.');
});

test('editable SVG dimensions populate native controls only on axes without matching CSS', () => {
  const result = compile(`<!doctype html><style>
    .invisible:not(:focus) {width:1px;}
    .row > * {width:75%;}
    @media (min-width: 650px) {.responsive {width: 90px; height: 80%;}}
    </style>
    <main><section class="row"><div><svg id="proportional" width="100%" height="100%"><rect width="100%" height="100%"/></svg>
    <svg id="styled" class="responsive" width="100%" height="96"><rect width="100%" height="100%"/></svg></div>
    <svg id="direct" width="100%" height="96"><rect width="100%" height="100%"/></svg></section></main>`);
  assert.equal(result.content.find(item => item.settings._cssId === 'proportional')?.settings._width, '100%');
  assert.equal(result.content.find(item => item.settings._cssId === 'proportional')?.settings._height, '100%');
  assert.equal(result.content.find(item => item.settings._cssId === 'styled')?.settings._width, undefined);
  assert.equal(result.content.find(item => item.settings._cssId === 'styled')?.settings._height, undefined);
  assert.equal(result.content.find(item => item.settings._cssId === 'direct')?.settings._width, undefined);
});

test('an authored horizontal rule keeps its tag when native Divider controls cannot represent it', () => {
  const result = compile(`<!doctype html><style>hr {margin: 1rem 0; border-top: 1px solid; opacity: .25;}</style>
    <main><section><p>Above</p><hr><p>Below</p></section></main>`);
  assert.ok(result.content.some(item => item.name === 'div' && item.settings.customTag === 'hr'));
  assert.match(result.pageSettings.customCss, /hr\s*\{[^}]*opacity:\s*\.25/);
});

test('editable pseudo-element artwork keeps semicolons inside CSS asset URLs', () => {
  const data = "data:image/svg+xml;charset=utf8,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E";
  const result = compile(`<!doctype html><style>.edge::before {content:"";background-image:url("${data}");}</style>
    <main><section class="edge"><h1>Angle</h1></section></main>`);
  const css = [result.pageSettings.customCss, ...result.globalClasses.map(c => c.settings._cssCustom)].join('\n');
  assert.ok(css.includes(`url("${data}")`));
  assert.doesNotMatch(css, /charset=utf8,[^\n]*http: \/\//);
});

test('editable media dimensions ignore a sibling pseudo-element on an unrelated control', () => {
  const result = compile(`<!doctype html><style>
    .floating textarea:focus ~ label::after { height: 1.5em; }
  </style><main><section><svg width="100%" height="100%"><rect width="100%" height="100%"/></svg></section></main>`);
  assert.equal(result.content.find(item => item.name === 'svg')?.settings._height, '100%');
});

test('editable document root keeps responsive rem sizing and paints fixed backdrops on the canvas', () => {
  const result = compile(`<!doctype html><style>
    html { font-size: 16pt; }
    body { background-image: url('./backdrop.jpg'); background-attachment: fixed; }
    @media (max-width: 1280px) { html { font-size: 11pt; } }
  </style><main><section><h1>Document sizing</h1></section></main>`, {
    conversionPolicy: {sourceContract: 'editable-html-empty-document', generationScope: 'full_page', conversionProfile: 'uploaded_html'},
  });
  const css = result.pageSettings.customCss;
  assert.match(css, /@media \(max-width: 1280px\) \{ html \{ font-size: 11pt; \} \}/);
  assert.match(css, /body \{ background-attachment: fixed; \}/);
  assert.match(css, /#brx-content\.pixflow-generated-page \{ background: transparent !important; \}/);
});

test('editable direct search forms retain native fields and source submit variables', () => {
  const result = compile(`<!doctype html><style>
    .flex {display:flex !important;}
    .gutter {margin-right:.5rem;}
    .submit {--button-padding: 8px; padding: var(--button-padding);}
  </style><main><section><form class="flex" role="search">
    <input class="gutter" aria-label="Search" type="search"><button class="submit" type="submit">Search</button>
    </form></section></main>`);
  const form = result.content.find(item => item.name === 'form');
  assert.equal(form?.settings._width, 'auto');
  assert.equal(form?.settings.fields.length, 1);
  assert.match(result.pageSettings.customCss, /\.form-group:first-child \{ width: auto; flex: 0 1 auto; margin: 0; margin-right: \.5rem;/);
  assert.match(result.pageSettings.customCss, /--button-padding: 8px;/);
});

test('responsive generic ID child padding does not outrank specific native controls', () => {
  const result = compile(`<!doctype html><style>
    #layout > * {padding: 2rem;}
    #layout > .cards {padding: 0;}
    @media (max-width: 720px) {#layout > * {padding: 1rem;}}
    @media (max-width: 580px) {#layout > * {width: 100%; margin-left: 0;}}
  </style><main><section id="layout"><div class="cards"><h1>Cards</h1></div></section></main>`);
  assert.match(result.pageSettings.customCss, /@media \(max-width: 720px\) \{ :where\(#brx-content\) #layout > \* \{ padding: 1rem;/);
  assert.match(result.pageSettings.customCss, /@media \(max-width: 580px\) \{ #brx-content #layout > \* \{ width: 100%; margin-left: 0;/);
});

test('responsive ID child padding shares the source cascade for type and universal children', () => {
  const result = compile(`<!doctype html><style>
    #articles > *, #more > * {padding: 4rem;}
    #details > section {padding: 4rem;}
    #details > section.split {padding: 0;}
    @media screen and (max-width: 736px) {
      #articles > * {padding: 2rem;}
      #details > section {padding: 2rem;}
    }
  </style><main><div id="articles"><footer>Page navigation</footer></div>
    <footer id="details"><section>Read</section><section class="split">Contact</section></footer>
    <div id="more"><p>More</p></div></main>`);
  const articles = result.content.find(item => item.settings?._cssId === 'articles');
  const details = result.content.find(item => item.settings?._cssId === 'details');
  assert.doesNotMatch(articles?.settings._cssCustom ?? '', /padding:/);
  assert.match(result.content.find(item => item.settings?._cssId === 'more')?.settings._cssCustom ?? '', /padding: 4rem;/);
  assert.ok(!details?.selectors?.some(entry => entry.selector === '> section' && entry.settings._padding));
  assert.match(result.pageSettings.customCss, /:where\(#brx-content\) #articles > \* \{ padding: 4rem; \}/);
  assert.match(result.pageSettings.customCss, /:where\(#brx-content\) #details > section \{ padding: 4rem; \}/);
  assert.match(result.pageSettings.customCss, /@media screen and \(max-width: 736px\) \{ :where\(#brx-content\) #details > section \{ padding: 2rem; \}/);
  assert.doesNotMatch(result.pageSettings.customCss, /(?:^|\{)\s*#brx-content #details > section \{ padding: 2rem;/m);
});

test('native form labels retain a shared authored tag font weight', () => {
  const result = compile(`<!doctype html><style>label {font-weight: 700;}</style>
    <main><form><label for="person">Name</label><input id="person" name="person">
      <label for="reply">Email</label><input id="reply" name="reply" type="email">
      <button type="submit">Send</button></form></main>`);
  const form = result.content.find(item => item.name === 'form');
  assert.equal(form?.settings.labelTypography?.['font-weight'], '700');
});

test('a tag-qualified margin default yields to an authored contextual margin', () => {
  const result = compile(`<!doctype html><style>
      header.lead {margin-bottom: 3em;}
      .feature .intro header.lead {margin: 0 0 2em;}
      @media (max-width: 736px) {header.lead {margin-bottom: 0;}}
    </style><main><section class="feature"><div class="intro"><header class="lead"><h2>Feature</h2></header><p>Copy</p></div></section><section><header class="lead"><h2>Elsewhere</h2></header></section></main>`);
  const lead = result.globalClasses.find(item => item.name === 'lead');
  assert.equal(lead?.settings._margin?.bottom, '3em');
  assert.match(lead?.settings._cssCustom ?? '', /margin-bottom: 0;/);
  assert.doesNotMatch(lead?.settings._cssCustom ?? '', /margin-bottom: 0 !important;/);
});

test('responsive list fallbacks respect positional margins and authored important widths', () => {
  const result = compile(`<!doctype html><style>
      .tiles li {margin-top: 3em;}
      .tiles li:nth-child(1) {margin-top: 0;}
      @media (max-width: 736px) {.tiles li {width: 100%; margin-top: 2em;}}
      @media (max-width: 980px) {.area .content .actions {width: calc(100% + 1em);}}
      @media (max-width: 736px) {ul.actions:not(.fixed) {width: 100% !important;}}
    </style><main><section class="area"><div class="content"><ul class="tiles"><li>First</li><li>Second</li></ul>
      <ul class="actions"><li><a href="#">Action</a></li></ul></div></section></main>`);
  assert.match(result.pageSettings.customCss, /:where\(#brx-content\) \.tiles li \{ margin-top: 2em;/);
  const actions = result.globalClasses.find(item => item.name === 'actions');
  assert.match(actions?.settings._cssCustom ?? '', /width: calc\(100% \+ 1em\);/);
  assert.match(actions?.settings._cssCustom ?? '', /width: 100%\s*!important;/);
});

test('responsive child widths keep the priority of an authored narrow layout reset', () => {
  const result = compile(`<!doctype html><style>
    .columns {display:flex;}
    .columns.wide > :nth-child(odd) {width:66%;}
    @media (max-width:1280px) {.columns.wide > :nth-child(odd) {width:60%;}}
    @media (max-width:640px) {.columns > * {width:100% !important;}}
  </style><main><div class="columns wide"><section>One</section><section>Two</section></div></main>`);
  const css = result.globalClasses.map(item => item.settings._cssCustom ?? '').join('\n');
  assert.match(css, /width: 60%;/);
  assert.doesNotMatch(css, /width: 60% !important;/);
  assert.match(css, /width: 100% !important;/);
});

test('a responsive list margin yields to the source first-child exception', () => {
  const result = compile(`<!doctype html><style>
    ul.links > li {display:inline-block;}
    ul.links > li:first-child {margin:0;}
    @media (max-width:480px) {ul.links > li {display:block;margin:.5em 0 0;}}
  </style><main><ul class="links"><li>Terms</li><li>Contact</li></ul></main>`);
  const css = result.globalClasses.find(item => item.name === 'links')?.settings._cssCustom ?? '';
  assert.match(css, /margin(?:-top)?:[\s\S]*?0?\.5em/);
  assert.doesNotMatch(css, /margin(?:-top)?:[^;]*0?\.5em[^;]*!important/);
  assert.match(css, /> li:first-child\s*\{\s*margin:\s*0;/);
});

test('ID-scoped class spacing stays with a competing positional child rule', () => {
  const result = compile(`<!doctype html><style>
    #contact > .inner > :nth-child(2n) {padding-left:3em;}
    #contact > .inner > .split {padding:0;}
  </style><main><section id="contact"><div class="inner"><div>Form</div><div class="split">Details</div></div></section></main>`);
  const contact = result.content.find(element => element.settings._cssId === 'contact');
  const css = contact?.settings._cssCustom ?? '';
  assert.match(css, /:nth-child\(2n\)\s*\{\s*padding-left: 3em;/);
  assert.match(css, /> \.split\s*\{\s*padding: 0;/);
  assert.ok(css.indexOf('padding-left: 3em;') < css.indexOf('padding: 0;'));
});

test('authored contextual positioning wins over a Bricks class on the descendant', () => {
  const result = compile(`<!doctype html><style>
    .icon {position:relative;} ul.contact-labels li h3 {position:absolute;}
  </style><main><ul class="contact-labels"><li><h3 class="icon">Address</h3>Somewhere</li></ul></main>`);
  assert.match(result.pageSettings.customCss, /#brx-content ul\.contact-labels li h3\s*\{\s*position: absolute;/);
});

test('static document classes keep source layout in the imported page scope', () => {
  const result = compile(`<!doctype html><style>
    #story { padding-top: 64px; }
    body.intro #story { margin-top: -40px; }
    @media (max-width:736px) {
      #story { padding-top: 32px; }
      body.intro #story { padding-top: 0; }
    }
  </style><body class="intro"><section id="story"><h1>Story</h1></section></body>`);
  const css = result.pageSettings.customCss;
  assert.match(css, /body:is\(\.intro, :where\(:has\(#brx-content\)\)\) #brx-content #story \{[^}]*margin-top: -40px;/);
  assert.match(css, /@media \(max-width:736px\) \{ body:is\(\.intro, :where\(:has\(#brx-content\)\)\) #brx-content #story \{[^}]*padding-top: 0;/);
});

test('an important responsive base rule outranks a normal variant rule', () => {
  const result = compile(`<!doctype html><style>
    .shell { width: 51em; }
    .shell.compact { width: 38em; }
    @media (max-width:980px) { .shell.compact { width: 72%; } }
    @media (max-width:480px) { .shell { width: 100% !important; } }
  </style><body><div class="shell compact"><h1>Story</h1></div></body>`);
  const css = result.globalClasses.map(item => item.settings._cssCustom ?? '').join('\n') + result.pageSettings.customCss;
  assert.match(css, /width: 72%;/);
  assert.doesNotMatch(css, /width: 72% !important;/);
  assert.match(css, /width: 100% !important;/);
});

test('authored icon fonts stay inside editable action links', () => {
  const result = compile(`<!doctype html><style>
    .glyph:before { content: "◆"; }
    .button { display: inline-flex; padding: 6px 12px; }
  </style><body><a class="button" href="https://example.test"><span class="icon"><i class="glyph"></i></span><span>Read guide</span></a></body>`);
  const icon = result.content.find(element => element.settings.customTag === 'i');
  const link = result.content.find(element => element.settings.link?.useDynamicData === 'https://example.test');
  assert.ok(link?.children.length);
  assert.ok(icon && result.content.some(element => element.parent === link.id && element.children.includes(icon.id)));
  assert.equal(link.settings.icon, undefined);
});

test('standalone text fields keep an editable backing control and explicit frontend projection', () => {
  const result = compile(`<!doctype html><style>.input {padding:6px 12px;}</style><body>
    <p><input class="input" id="join" type="email" name="email" placeholder="Email" required></p>
    <form><input class="input" type="email" name="form-email"><button type="submit">Send</button></form>
  </body>`);
  const field = result.content.find(element => element.settings.fields?.[0]?.sourceId === 'join');
  assert.equal(field?.name, 'form');
  assert.equal(field?.settings.pixflowHtmlStandaloneInput, true);
  assert.deepEqual(field?.settings.actions, []);
  assert.ok(result.content.some(element => element.name === 'form'
    && element.settings.fields[0]?.name === 'form-email' && !element.settings.pixflowHtmlStandaloneInput));
});

test('non-navigating source actions preserve the authored anchor tag', () => {
  const result = compile(`<!doctype html><style>.button {display:inline-flex;}</style><body>
    <a class="button">Notify me</a>
  </body>`);
  const action = result.content.find(element => element.settings.text === 'Notify me');
  assert.equal(action?.name, 'button');
  assert.equal(action?.settings.tag, 'a');
  assert.equal(action?.settings.link, undefined);
});

test('generic form field CSS keeps its source specificity against grouped styles', () => {
  const result = compile(`<!doctype html><style>
    form input[type="text"] {background:#fff;}
    .dark form input[type="text"] {background:#222;}
    .nested {display:grid;grid-template-columns:1fr 1fr;}
  </style><section class="dark"><form><div class="nested">
    <div><input type="text" id="name"><label for="name">Name</label></div>
    <input type="text" id="other">
  </div><button type="submit">Send</button></form></section>`);
  assert.ok(result.content.some(element => element.settings.pixflowHtmlGroupedLayout));
  assert.doesNotMatch(result.pageSettings.customCss, /(?:^|\n)#brx-content form input\[type="text"\]/);
});

test('responsive spacing fallbacks keep stronger authored resets', () => {
  const result = compile(`<!doctype html><style>
    .band {padding: 6em 0 4em;}
    .band.flush {padding:0;}
    ul.actions {margin:0 0 2em;}
    #hero :last-child {margin-bottom:0;}
    @media (max-width:736px) {
      .band {padding:3em 2em 1em;}
      ul.actions {margin:0 0 2em;}
    }
  </style><body><section id="hero" class="band flush"><h1>Story</h1><ul class="actions"><li>Read</li></ul></section></body>`);
  const css = result.globalClasses.map(item => (item.settings._cssCustom ?? '').replaceAll('%root%', '.' + item.name)).join('\n');
  assert.match(css, /\.band:not\(:where\([^\n]*\.flush[^\n]*\)\) \{[\s\S]*?padding:/);
  assert.match(css, /ul\.actions:not\(:where\(#hero :last-child\)\) \{\s*margin-bottom: 2em !important;/);
});

test('flattened body font sizes remain relative to the imported document root', () => {
  const profile = { conversionPolicy: {
    sourceContract: 'editable-html-empty-document', generationScope: 'full_page', conversionProfile: 'uploaded_html',
  } };
  const result = compile(`<!doctype html><style>
    html {font-size:16px;}
    :root {--source-body-size:1em;}
    body {font-size:var(--source-body-size);}
    p {margin: 0;}
  </style><body><h1>Docs</h1><p>Text</p></body>`, profile);
  const css = result.themeStylePayload.settings.css.stylesheet;
  assert.match(css, /#brx-content\.pixflow-generated-page \{ font-size: 1rem; \}/);
  assert.doesNotMatch(css, /font-size: var\(--source-body-size\)/);

  const responsive = compile(`<!doctype html><style>
    :root {--source-body-size:1em;}
    body {font-size:var(--source-body-size);}
    @media (max-width:600px) { :root {--source-body-size:1.25em;} }
  </style><body><h1>Docs</h1></body>`, profile);
  assert.match(responsive.themeStylePayload.settings.css.stylesheet, /font-size: var\(--source-body-size\)/);

  const descendant = compile(`<!doctype html><style>
    .badge {--source-body-size:1.25em;}
    body {font-size:var(--source-body-size);}
  </style><body><h1 class="badge">Docs</h1></body>`, profile);
  assert.match(descendant.themeStylePayload.settings.css.stylesheet, /font-size: var\(--source-body-size\)/);
});

test('a navigation link fallback yields to a native contextual selector', () => {
  const result = compile(`<!doctype html><style>
    .nav-link {padding:var(--link-y) var(--link-x);}
    .menu {--link-y:.5rem;--link-x:1rem;}
    .scroller .nav-link {padding-top:.75rem;padding-bottom:.75rem;}
  </style><nav class="menu"><a class="nav-link" href="#other">Other</a>
    <div class="scroller"><a class="nav-link" href="#browse">Browse</a></div>
  </nav>`);
  assert.match(result.pageSettings.customCss, /:where\(#brx-content\) \.nav-link \{ padding:/);
});

test('overlapping responsive column widths stay together on the source row class', () => {
  const result = compile(`<!doctype html><style>
    .row {display:flex;flex-wrap:wrap;}
    .row > .wide {width:100%;}
    @media (max-width:1280px) {.row > .narrow {width:60%;}}
    @media (max-width:980px) {.row > .wide {width:100%;}}
  </style><div class="row"><div class="wide narrow"><h1>Column</h1></div></div>`);
  const row = result.globalClasses.find(c => c.name === 'row');
  const child = result.globalClasses.find(c => c.name === 'narrow');
  assert.match(row?.settings._cssCustom ?? '', /max-width:1280px[\s\S]*width: 60% !important;[\s\S]*max-width:980px[\s\S]*width: 100% !important;/);
  assert.doesNotMatch(child?.settings._cssCustom ?? '', /width: 60% !important;/);
});

test('a sized textarea retains its floating label and wrapper', () => {
  const result = compile(`<!doctype html><style>
    .float {position:relative;}
    .float label {position:absolute;inset:0;}
    .float textarea:not(:placeholder-shown) ~ label {transform:scale(.85);}
  </style><form><div class="float">
    <textarea id="message" style="height:10rem" placeholder="Your message"></textarea>
    <label for="message">Message</label></div><button type="submit">Send</button>
    <div class="form-note">Read the <a href="/privacy">privacy notice</a>.</div></form>`);
  const form = result.content.find(element => element.name === 'form');
  const row = form?.settings.pixflowHtmlGroupedLayout?.nodes.find(node => node.tag === 'div');
  assert.deepEqual(row?.children.filter(x => typeof x !== 'string').map(x => x.part), ['field', 'label']);
  assert.match(result.pageSettings.customCss, /#message[^{}]+\{\s*height: 10rem;/);
  assert.match(result.pageSettings.customCss, /textarea:not\(:placeholder-shown\) ~ label/);
  assert.match(JSON.stringify(form?.settings.pixflowHtmlGroupedLayout), /"href":"\/privacy"/);
});

test('responsive spacing retains tagged variants and final-child resets', () => {
  const result = compile(`<!doctype html><style>
    header.major {padding:4em 0;margin-bottom:6em;}
    header.major.last {padding-bottom:0;margin-bottom:0;}
    .card > :last-child {margin-bottom:0;}
    @media (max-width:736px) {
      header.major {padding:3em 1em;margin-bottom:2em;}
      ul.actions {margin:0 0 2em;}
    }
  </style><section class="card"><header class="major"><h1>Title</h1></header>
    <header class="major last"><h2>Details</h2></header>
    <ul class="actions"><li>Read more</li></ul></section><footer class="major">End</footer>`);
  const css = result.globalClasses.map(item => (item.settings._cssCustom ?? '').replaceAll('%root%', '.' + item.name)).join('\n');
  assert.match(css, /header\.major:not\(:where\(header\.major\.last\)\) \{[^}]*padding-bottom: 3em !important;/);
  assert.match(css, /ul\.actions:not\(:where\(\.card > :last-child\)\) \{[^}]*margin-bottom: 2em !important;/);
  assert.doesNotMatch(result.pageSettings.customCss, /(?:^|\n)#brx-content header\.major \{ (?:padding|margin-bottom):/);
  assert.match(result.pageSettings.customCss, /#brx-content header\.major:not\(:where\(header\.major\.last\)\), :where\(#brx-content\) header\.major:where\(header\.major\.last\)/);
});

test('a responsive float default yields to a more specific source variant', () => {
  const result = compile(`<!doctype html><style>
    .feature .image {display:inline-block;width:50%;}
    .feature.left .image {float:left;}
    @media (max-width:736px) {.feature .image {float:none;width:100%;}}
  </style><section class="feature left"><h1>Feature</h1><div class="image"></div></section>`);
  const css = result.globalClasses.map(item => (item.settings._cssCustom ?? '').replaceAll('%root%', '.' + item.name)).join('\n');
  assert.match(css, /\.feature \.image:not\(:where\(\.feature\.left \.image\)\) \{[^}]*float: none !important;/);
});

test('an emphasis wrapper with a native link keeps its semantic tag', () => {
  const result = compile(`<!doctype html><style>small {font-size:.875em}</style>
    <main><small class="update-link"><a href="/updates">All updates</a></small></main>`);
  const link = result.content.find(element => element.name === 'text-link');
  const wrapper = result.content.find(element => element.id === link?.parent);
  assert.equal(wrapper?.settings.tag, 'custom');
  assert.equal(wrapper?.settings.customTag, 'small');
});

test('an authored empty paragraph keeps a native wrapper for spacing and selectors', () => {
  const result = compile(`<!doctype html><style>.prose > p {margin-bottom: 1em;}</style>
    <main><div class="prose">An article<p></p></div></main>`);
  assert.ok(result.content.some(element => element.name === 'div' && element.settings.tag === 'p'));
});

test('generic form action fallbacks yield to grouped form variants', () => {
  const result = compile(`<!doctype html><style>
    input[type="reset"] {background-color: blue;}
    input[type="reset"].quiet {background-color: gray;}
    </style><main><form><div><input id="name" placeholder="Name"></div>
    <div><input type="reset" class="quiet" value="Clear"><button>Submit</button></div></form></main>`);
  assert.ok(result.content.some(element => element.settings.pixflowHtmlGroupedLayout));
  assert.match(result.pageSettings.customCss, /#brx-content input\[type="reset"\]:not\(:where\(\[data-pixflow-grouped-form\] \*\)\)/);
  assert.match(result.pageSettings.customCss, /\[data-pixflow-form-class~="quiet"\]/);
});

test('a responsive default float preserves the priority of a compound source variant', () => {
  const result = compile(`<!doctype html><style>
    .card .photo {width:50%;display:inline-block;}
    .card.left .photo {float:left;}
    @media (max-width:736px) {.card .photo {float:none;width:100%;}}
    </style><main><div class="card left"><a class="photo" href="/work"><img src="work.jpg"></a></div></main>`);
  assert.match(result.pageSettings.customCss, /#brx-content \.card \.photo:not\(:where\(\.card\.left \.photo\)\)/);
  assert.match(result.pageSettings.customCss, /:where\(#brx-content\) \.card \.photo:where\(\.card\.left \.photo\)/);
});

test('a height-constrained intrinsic image retains automatic width and height', () => {
  const result = compile(`<!doctype html><style>.frame img {position:absolute;min-height:100%;min-width:100%;}</style>
    <main><div class="frame"><img src="photo.jpg" alt="Crop"></div></main>`);
  const image = result.content.find(element => element.settings.altText === 'Crop');
  assert.equal(image?.settings._width, 'auto');
  assert.equal(image?.settings._height, 'auto');
});

test('an unresolved archive stylesheet does not disable source font collision handling', () => {
  const result = compile(`<!doctype html><link rel="stylesheet" href="cid:css-unavailable@mhtml.blink">
    <style>:root {--family: Inter, Arial, sans-serif;} body {font-family:var(--family);}</style>
    <main><h1>Source type</h1></main>`, { installedFontFamilies: ['Inter'], localFontFamilies: ['Inter'] });
  assert.match(JSON.stringify(result.pageSettings), /Pixflow Local Inter/);
});

test('a native background image keeps intrinsic sizing unless the source sets a size', () => {
  const result = compile(`<!doctype html><style>
    .texture {background-image:url('./texture.png');}
    .photo {background-image:url('./photo.jpg');background-size:cover;}
    .responsive {background-image:url('./panel.png');}
    .compact {background-image:url('./nested/panel.png');}
    .panel .compact {background:url('./nested/panel.png') center/cover;}
    @media(max-width:736px) {.panel .responsive {background-size:contain;}}
    </style><main><div class="texture">Tiles</div><div class="photo">Photo</div>
    <div class="panel"><div class="responsive">Responsive</div><div class="compact">Compact</div></div></main>`);
  assert.equal(result.globalClasses.find(item => item.name === 'texture')?.settings._background?.size, 'auto');
  assert.equal(result.globalClasses.find(item => item.name === 'photo')?.settings._background?.size, 'cover');
  assert.notEqual(result.globalClasses.find(item => item.name === 'responsive')?.settings._background?.size, 'auto');
  assert.notEqual(result.globalClasses.find(item => item.name === 'compact')?.settings._background?.size, 'auto');
});

test('literal SVGs keep the SVG minimums and authored responsive sizes', () => {
  const result = compile(`<!doctype html><style>
    .bounded {min-width:2em;}
    @media(max-width:736px){.bounded{min-height:3em;max-width:90%;}}
    </style><main><div>
    <svg class="plain" viewBox="0 0 40 20"><path d="M0 0h40v20Z"/></svg>
    <svg class="bounded" viewBox="0 0 40 20"><path d="M0 0h40v20Z"/></svg>
    </div></main>`);
  const [plain, bounded] = result.content.filter(element => element.name === 'svg');
  assert.equal(plain?.settings._widthMin, '0');
  assert.equal(plain?.settings._heightMin, '0');
  assert.equal(plain?.settings._widthMax, 'none');
  assert.equal(bounded?.settings._widthMin, undefined);
  assert.equal(bounded?.settings._heightMin, undefined);
  assert.equal(bounded?.settings._widthMax, undefined);
});

test('a structural button keeps its word spacing before an inline SVG', () => {
  const result = compile(`<!doctype html><main><button type="button">Menu <svg viewBox="0 0 20 20"><path d="M0 0h20v20Z"/></svg></button></main>`);
  assert.ok(result.content.some(element => element.settings.text === 'Menu&#32;'));
});

test('a native SVG can retain its intrinsic width below responsive source rules', () => {
  const result = compile(`<!doctype html><style>.other:has(img){max-width:10rem;} .limited{max-width:80%}</style>
    <main><a href="#test"><svg width="13" height="13" viewBox="0 0 13 13"><path d="M1 1h4"/></svg></a></main>`);
  assert.match(result.themeStylePayload.settings.css.stylesheet, /@layer bricks\s*\{[^}]*svg\.brxe-svg[^{]*\{ max-width: none;/);
});

test('direct parent border color outranks a deeper layer child default', () => {
  const result = compile(`<!doctype html><style>
    @layer widget {
      @layer defaults { .choice:is(.row > .choice) {border-color:transparent} }
      .lift > .choice { border-color:var(--edge, red); }
    }
    </style><main><div class="row lift"><span class="choice">Choice</span></div></main>`);
  assert.match(result.pageSettings.customCss, /(?:^|\n)#brx-content \.lift > \.choice \{ border-color:/);
});

test('an inline icon and label keep their space in list items without adding flex children', () => {
  const icon = '<svg class="icon" viewBox="0 0 16 16"><path d="M1 1h4"/></svg>';
  const result = compile(`<!doctype html><style>.icon{display:inline-block}.row{display:flex}</style>
    <main><ul><li>${icon} <span>Label</span></li><li class="row">${icon} <span>Label</span></li></ul></main>`);
  assert.equal(result.content.filter(element => element.name === 'html' && element.settings.html === '&#32;').length, 1);
});

test('an inline block gap inside a semantic section stays in the text flow', () => {
  const result = compile(`<!doctype html><style>.media,.copy{display:inline-block;}</style>
    <main><section><a class="media" href="/work"><img alt="Work" src="photo.jpg"></a> <div class="copy">Description</div></section></main>`);
  assert.ok(result.content.some(element => element.name === 'html' && element.settings.html === '&#32;'));
});

test('a scoped header keeps the narrower authored bottom border reset', () => {
  const result = compile(`<!doctype html><style>@media(max-width:736px){header.major{border-bottom:1px solid #eee;}}
    header.major.last{border-bottom:0;}</style><main><header class="major">One</header><header class="major last">Two</header></main>`);
  assert.match(result.pageSettings.customCss, /:where\(#brx-content\) header\.major:where\(header\.major\.last\)/);
});

test('an ID-scoped first child reset beats a responsive list padding fallback', () => {
  const result = compile(`<!doctype html><style>
    #details .legal li:first-child{padding:0;}
    @media(max-width:480px){#details .legal li{display:block;padding:.75em 0 0;}}
    </style><main><div id="details"><ul class="legal"><li>First</li><li>Second</li></ul></div></main>`);
  assert.match(result.globalClasses.find(item => item.name === 'legal')?.settings._cssCustom ?? '', /:not\(:where\(#details \.legal li:first-child\)\)/);
  assert.match(result.pageSettings.customCss, /:where\(#brx-content\) #details \.legal li:where\(#details \.legal li:first-child\)/);
});

test('an input-style native submit keeps the source input line height rules', () => {
  const result = compile(`<!doctype html><style>input,textarea{line-height:1.75;}
    :is(input,button){color:red;}</style><main><form><div><input id="name"><label for="name">Name</label></div><div><input type="submit" value="Send"></div></form></main>`);
  assert.match(result.pageSettings.customCss, /:is\(input, button:where\(\[data-pixflow-form-submit-input\]\)\):is\(\[data-pixflow-grouped-form=/);
  assert.match(result.pageSettings.customCss, /button:where\(:not\(\[data-pixflow-form-submit-input\]\)\)\):is\(\[data-pixflow-grouped-form=/);
});

test('a local font alias can find the closest installed weight', () => {
  const result = compile(`<!doctype html><style>body{font-family:Inter, sans-serif;}</style><main><h1>Source type</h1></main>`,
    { installedFontFamilies: ['Inter'], localFontFamilies: ['Inter'] });
  const rule = result.pageSettings.customCss.match(/@font-face\s*\{[^}]*font-weight: 800;\s*font-style: normal;[^}]*}/)?.[0];
  assert.match(rule ?? '', /local\("Inter ExtraBold"\).*local\("Inter Black"\).*local\("Inter Bold"\).*local\("Inter SemiBold"\)/);
});

test('a tokenised padding fallback keeps its native variants in the cascade', () => {
  const result = compile(`<!doctype html><style>
    .action {--vertical:4px;--horizontal:8px;padding:var(--vertical) var(--horizontal);display:inline-block;}
    .wide {padding:16px 24px;} #feature {padding:20px;}
    </style><main><div class="action wide">Wide</div><div id="feature" class="action">Feature</div></main>`);
  assert.match(result.pageSettings.customCss, /:where\(#brx-content\) \.action \{ padding: var\(--vertical\) var\(--horizontal\);/);
});

test('the extra page breakpoint fallback also respects an authored first-child reset', () => {
  const result = compile(`<!doctype html><style>
    #details .legal li:first-child{padding:0;}
    @media(max-width:481px){#details .legal li{display:block;padding:.75em 0 0;}}
    </style><main><div id="details"><ul class="legal"><li>First</li><li>Second</li></ul></div></main>`);
  assert.doesNotMatch(result.pageSettings.customCss, /#brx-content #details \.legal li \{[^}]*\bpadding:/);
  assert.match(result.pageSettings.customCss, /:where\(#brx-content\) #details \.legal li:where\(#details \.legal li:first-child\)/);
});

test('source browser evidence preserves whitespace beside a contextual inline block', () => {
  const html = `<!doctype html><style>.media {display:inline-block;}.story.special .copy{display:inline-block;}</style>
    <main><section class="story special"><a class="media" href="/work"><img src="photo.jpg"></a> <div id="copy" class="copy">Description</div></section></main>`;
  const prepared = preparePixflowEditableHtmlEvidenceSource(html);
  const sourceNodeId = prepared.previewHtml.match(/id="copy"[^>]*data-pf-source-id="([^"]+)"/)?.[1] ?? '';
  assert.ok(sourceNodeId);
  const result = compile(prepared.sourceHtml, { sourceEvidence: { renderedSnapshot: {
    captureMode: 'script-disabled-import', nodesBySourceId: { [sourceNodeId]: [{ styles: {display:'inline-block'} }] },
  } } });
  assert.ok(result.content.some(element => element.name === 'html' && element.settings.html === '&#32;'));
});

test('grouped text fields restore their authored browser alignment inside a centered form', () => {
  const result = compile(`<!doctype html><style>form{text-align:center;} .centered{text-align:center;}</style>
    <main><form><div><input id="name" placeholder="Name"><label for="name">Name</label></div>
    <div><textarea id="message" class="centered"></textarea><label for="message">Message</label></div>
    <button type="submit">Send</button></form></main>`);
  assert.match(result.pageSettings.customCss, /input:where\(:not\(\[type="submit"\], \[type="reset"\], \[type="button"\]\)\):is\(\[data-pixflow-grouped-form=.+\), textarea:is\(\[data-pixflow-grouped-form=.+\) \{\s*text-align: start;/);
  assert.match(result.pageSettings.customCss, /\[data-pixflow-form-class~="centered"\].*\{\s*text-align: center;/);
});

test('an ID-scoped mobile list reset can clear the normal items without overriding the first', () => {
  const result = compile(`<!doctype html><style>#region .links li{margin-left:1em;}
    #region .links li:first-child{margin:0;}
    @media(max-width:481px){#region .links li{display:block;margin:0;}}</style>
    <main><div id="region"><ul class="links"><li>First</li><li>Second</li></ul></div></main>`);
  assert.match(result.globalClasses.find(item => item.name === 'links')?.settings._cssCustom ?? '', /li:not\(:where\(#region \.links li:first-child\)\) \{\s*margin: 0 !important;/);
  assert.match(result.pageSettings.customCss, /#brx-content #region \.links li:not\(:where\(#region \.links li:first-child\)\)/);
});
test('layered document margins outrank the Bricks fallback on quotes, paragraphs and headings', () => {
  const result = compile(`<!doctype html><style>
    @layer base { *, ::before, ::after { margin: 0; } }
    @layer spacing { p { margin-block: 1rem; } }
  </style><main><section><h2>Notes</h2><blockquote><p>Test</p></blockquote></section></main>`);
  const css = result.themeStylePayload.settings.css.stylesheet;
  for (const selector of ['h2:', 'blockquote', 'p:where']) {
    const lines = css.split('\n').filter(line => line.includes(') ' + selector) && line.includes('margin:'));
    assert.ok(lines.length && lines.every(line => line.startsWith('@layer bricks {')), lines.join('\n'));
  }
  assert.match(result.pageSettings.customCss, /@layer base[^}]+margin: 0;/);
});

test('editable spacing shorthands keep unresolved scoped variables alongside physical sides', () => {
  const result = compile(String.raw`<!doctype html><style>
    @layer theme { :root { --unit: .5rem; --gap\.5: calc(var(--unit) * 1.5); } }
    @layer components { .panel { padding-inline:var(--gap\.5);padding-top:1rem;padding-bottom:2rem; } }
  </style><main><section><div class="panel">Panel</div></section></main>`);
  const panel = result.globalClasses.find(item => item.name === 'panel');
  assert.equal(panel?.settings._padding?.top, '1rem');
  const token = String.raw`var(--gap\.5)`;
  assert.ok((panel?.settings._padding?.left === token && panel.settings._padding.right === token)
    || [panel?.settings._cssCustom, result.pageSettings.customCss].some(css => css?.includes('padding-inline: ' + token + ';')));
});

test('a layered responsive html size keeps the media query and rem-based native controls', () => {
  const result = compile(`<!doctype html><style>
    @layer base { html {font-size: .9375rem;} @media (min-width: 900px) {html {font-size:1rem;}} }
    .panel {padding:2rem;}
  </style><main><section class="panel"><h2>Notes</h2></section></main>`, {
    conversionPolicy: {sourceContract: 'editable-html-empty-document', generationScope: 'full_page', conversionProfile: 'uploaded_html'},
  });
  assert.ok(/@layer base\s*\{\s*@media \(min-width: 900px\)\s*\{\s*html\s*\{\s*font-size: 1rem;/.test(result.pageSettings.customCss));
  assert.match(result.globalClasses.find(item => item.name === 'panel')?.settings._padding?.top, /^(?:2rem|var\(--[\w-]+, 2rem\))$/);
  assert.doesNotMatch(result.themeStylePayload.settings.css.stylesheet, /font-size: 15px !important/);
});
test('a later width token in the same layer wins over an earlier media cap', () => {
  const result = compile(`<!doctype html><style>
    :root {--measure: 72rem;}
    @layer sizes {
      @media (min-width: 900px) { .wrap { max-width: 900px; } }
      .wrap { max-width:var(--measure); }
    }
    @layer different { @media (min-width: 1100px) { .other { max-width:1100px; } } }
    @layer sizes { .other { max-width:80rem; } }
  </style><section class="wrap"><div class="other">Inside</div></section>`);
  const wrapper = result.globalClasses.find(c => c.name === 'wrap')?.settings;
  assert.equal(wrapper._widthMax, 'var(--measure)');
  assert.doesNotMatch(wrapper._cssCustom || '', /max-width: 900px/);
  assert.match(result.globalClasses.find(c => c.name === 'other')?.settings._cssCustom, /max-width: 1100px/);
});

test('a layered padding variable on a button outranks the Bricks anchor reset', () => {
  const result = compile(`<!doctype html><style>
    @layer ui { .button { --inset: .5rem 1rem; padding: var(--inset); } }
    </style><main><section><a href="#more" class="button">More</a></section></main>`);
  const css = result.themeStylePayload.settings.css.stylesheet;
  assert.match(css, /@layer bricks \{ [^{}]*a:where\(\.brxe-button\) \{ padding: 0;/);
});

test('native grid gap precedes the authored axis override even when HTML class order differs', () => {
  const result = compile(`<!doctype html><style>
    .matrix { display:grid; gap:1rem; } .flush {row-gap:0;}
    </style><main><section><div class="flush matrix">Grid</div></section></main>`);
  const names = new Map(result.globalClasses.map(item => [item.id, item.name]));
  const order = result.content.map(item => item.settings._cssGlobalClasses?.map(id => names.get(id)))
    .find(list => list?.includes('matrix'));
  assert.ok(order.indexOf('matrix') < order.indexOf('flush'));
});

test('layered breakpoint grid lines can override a native full-span class on the same element', () => {
  const result = compile(`<!doctype html><style>
    @layer utilities { .full { grid-column:1/-1; }
      @media (min-width: 900px) { .third { grid-column-end: 9; } }
    }</style><main><section><div class="full third">Text</div><div class="full">Image</div></section></main>`);
  assert.match(result.pageSettings.customCss, /@media \(min-width: 900px\) \{ #brx-content \.third:where\(\.full\) \{ grid-column-end: 9;/);
});
test('shared shadow host defaults and unsupported breakpoint sizes keep the root cascade', () => {
  const result = compile(`<!doctype html><style>
    @layer theme { :root, :host {--max:1300px;} }
    @layer base { html {font-size: .9375rem;} @media (min-width:900px){html {font-size:1rem;}} }
    @layer utilities { @media (min-width:660px) { .frame {height:6.25rem;max-width:660px;} }
      .frame {max-width:var(--max);} }
    </style><section class="frame">Content</section>`);
  const frame = result.globalClasses.find(c => c.name === 'frame')?.settings;
  assert.match(frame._cssCustom, /height: 6\.25rem/);
  assert.doesNotMatch(frame._cssCustom, /max-width: 660px/);
});

test('layered document colours paint the content behind transparent section gaps without leaking into fragments', () => {
  const source = `<!doctype html><style>
    :root {--paper:#fff;}
    @layer palette { .paper { background-color: var(--paper); } }
    @layer palette { @media (min-width:800px) { .paper { background-color: #faf9ee; } } }
    </style><body class="paper"><main><section class="paper">Hello</section></main></body>`;
  const {pageSettings} = compile(source);
  assert.match(pageSettings.customCss, /@layer palette\s*\{\s*#brx-content\.pixflow-generated-page\s*\{\s*background-color: var\(--paper\);/);
  assert.match(pageSettings.customCss, /@media \(min-width:800px\)\s*\{\s*@layer palette\s*\{\s*#brx-content\.pixflow-generated-page\s*\{\s*background-color: #faf9ee;/);
  const fragment = compile(source, {conversionPolicy: {generationScope:'section', sourceContract:'editable-html-empty-document'}});
  assert.doesNotMatch(fragment.pageSettings.customCss || '', /#brx-content\.pixflow-generated-page\s*\{\s*background-color: var\(--paper\);/);
});

test('document state backgrounds keep the authored positive and negative conditions together', () => {
  const result = compile(`<!doctype html><style>
    :root {--cover:#fff;} .bar {background-color:#eee}
    html:has([data-cover]):not([data-scrolled]) #top {background-color:var(--cover)}
    </style><header id="top" class="bar">Hi</header><main><div data-cover="true">Hello</div></main>`);
  assert.match(result.pageSettings.customCss, /#brx-content:has\(\[data-cover\]\):not\(\[data-scrolled\]\) #top \{ background-color: var\(--cover\);/);
});

test('editable action links keep their responsive labels and hidden decorative glyphs', () => {
  const result = compile(`<style>.compact{display:none}@media(max-width:640px){.compact{display:inline}.long{display:none}}</style>
    <main><section><a id="contact" href="/sales" class="btn"><span class="compact">Ask</span><span class="long">Ask sales</span></a>
    <a id="get" href="/file" class="btn">Get<div aria-hidden="true"><span>↓</span></div></a></section></main>`);
  for (const id of ['contact','get']) {
    const anchor = result.content.find(item => item.settings._cssId === id);
    assert.equal(anchor.settings.tag, 'a');
    assert.ok(anchor.children.length >= 2);
  }
  assert.ok(result.content.some(item => item.settings.text === '↓'));
});

test('a word boundary after a comment survives before an editable inline link', () => {
  const result = compile('<main><small>Since <!-- -->2019<!-- --> <a href="/team">Our team</a></small></main>');
  const parent = result.content.find(item => item.settings.customTag === 'small');
  const parts = result.content.filter(item => item.parent === parent.id);
  const linkIndex = parts.findIndex(item => item.name === 'text-link');
  assert.match(parts[linkIndex - 1].settings.html || parts[linkIndex - 1].settings.text, /&#32;$/);
});

test('layered padding does not weaken the separate Bricks letter spacing reset', () => {
  const result = compile(`<style>@layer components { .btn { padding: .5rem; } }</style>
    <main><section><a class="btn" href="#info">Info</a></section></main>`);
  const css = result.themeStylePayload.settings.css.stylesheet;
  assert.ok(css.split('\n').some(line => !line.includes('@layer') && line.includes('a:where(.brxe-button)') && line.includes('letter-spacing: inherit;')));
});

test('a reused hidden class wins over a later registered component until its authored breakpoint', () => {
  const html = `<!doctype html><style>
    @layer components { .action { display:inline-flex; } }
    @layer utilities { .off {display:none;} @media (min-width: 900px) { .lg\\:wide {display:inline-flex;} } }
    </style><main><section><a id="info" href="/info" class="action off lg:wide">Info</a></section></main>`;
  const prepared = preparePixflowEditableHtmlEvidenceSource(html);
  const id = prepared.previewHtml.match(/id="info"[^>]*data-pf-source-id="([^"]+)"/)?.[1] ?? '';
  assert.ok(id);
  const result = compile(prepared.sourceHtml, { sourceEvidence: { renderedSnapshot: {
    captureMode: 'script-disabled-import', nodesBySourceId: { [id]: [{styles:{display:'flex'}}, {styles:{display:'none'}}] },
  } } });
  assert.match(result.pageSettings.customCss || '', /#brx-content \.off:where\(\.action:is\(\.lg\\:wide,\.lg-wide\)\) \{ display: none;/);
  assert.match(result.pageSettings.customCss || '', /@media \(min-width: 900px\) \{ #brx-content \.off:where\(\.action:is\(\.lg\\:wide,\.lg-wide\)\) \{ display: inline-flex;/);
});

test('highlighted source lines stay editable and own their browser-normalised line breaks', () => {
  const result = compile('<style>.row {color: navy}</style><main><pre><code><span class="row"><span style="color:red">  &lt;x&gt;</span></span>\r\r\n<span class="row">  after</span>\r\n<span class="row">end</span></code></pre></main>');
  const code = result.content.find(item => item.settings.customTag === 'code');
  assert.ok(code);
  const rows = result.content.filter(item => item.parent === code.id);
  assert.deepEqual(rows.map(item => item.name), ['div', 'html', 'text-basic', 'text-basic']);
  const token = result.content.find(item => item.parent === rows[0].id);
  assert.equal(token.settings.text, '&#32;&#32;&lt;x&gt;');
  assert.equal(token.settings._typography.color.raw, 'red');
  assert.equal(rows[1].settings.html, '&#10;&#10;');
  assert.deepEqual(rows.slice(2).map(item => item.settings.text), ['&#32;&#32;after&#10;', 'end']);
  assert.ok([rows[0], rows[2], rows[3]].every(item => item.settings._cssGlobalClasses?.length === 1));
});

test('preserves independent inline separators, preformatted indentation and non-inline code siblings', () => {
  const result = compile('<main><code><span>A</span> <span>B</span></code><pre><code><span>A</span>\n  <span>B</span></code></pre><pre><span style="display:block">X</span>\n<span>Y</span></pre></main>');
  assert.deepEqual(result.content.filter(item => item.name === 'html').map(item => item.settings.html),
    ['&#32;', '&#10;&#32;&#32;', '&#10;']);
});

test('empty highlighted lines stay empty, inline and structurally editable between line breaks', () => {
  const result = compile('<main><pre><code><span>one</span>\n<span></span>\n<span>three</span></code></pre></main>');
  const code = result.content.find(item => item.settings.customTag === 'code');
  const children = result.content.filter(item => item.parent === code?.id);
  assert.deepEqual(children.map(item => item.name), ['text-basic', 'div', 'html', 'text-basic']);
  assert.equal(children[0].settings.text, 'one&#10;');
  assert.equal(children[1].settings.tag, 'span');
  assert.equal(children[2].settings.html, '&#10;');
  assert.match(result.themeStylePayload.settings.css.stylesheet,
    /:where\(pre code\.brxe-div, pre span\.brxe-div\) \{ display: inline; \}/);
});

test('only discards anonymous spacing between items consistently in grid or flex across source widths', () => {
  function convert(displays: string[]) {
    const prepared = preparePixflowEditableHtmlEvidenceSource('<main><button id="tools"><span>Filter</span> <span>items</span></button></main>');
    const id = prepared.previewHtml.match(/id="tools"[^>]*data-pf-source-id="([^"]+)"/)?.[1] ?? '';
    assert.ok(id);
    const widths = ['desktop', 'bricks_base', 'mobile'];
    return compile(prepared.sourceHtml, { sourceEvidence: { renderedSnapshot: {
      captureMode: 'script-disabled-import', viewports: widths.map(id => ({id})),
      nodesBySourceId: { [id]: displays.map((display, i) => ({styles:{display}, provenance:{viewport:widths[i]}})) },
    } } }).content;
  }
  const flex = convert(['inline-flex', 'flex', 'grid']);
  assert.equal(flex.filter(item => item.name === 'html').length, 0);
  assert.deepEqual(flex.filter(item => item.name === 'text-basic').map(item => item.settings.text), ['Filter', 'items']);
  for (const widths of [['flex', 'grid', 'inline'], ['flex'], []]) {
    assert.ok(convert(widths).some(item => item.settings.html === '&#32;'));
  }
});

test('a code example keeps spaces around operators and between highlighted tokens', () => {
  const result = compile('<main><code><span>one</span><span> </span><span>two</span><span> + </span><span>three</span></code></main>');
  const words = result.content.map(item => item.settings.text || '').join('').replaceAll('&#32;', ' ');
  assert.equal(words, 'one two + three');
});

test('inert imported subscriptions use editable fields without reconnecting the source endpoint', () => {
  const result = compile('<main><form action="https://example.test/sub" method="post"><input type="email" required><button>Subscribe</button></form></main>',
    {sourceEvidence:{renderedSnapshot:{captureMode:'script-disabled-import'}}});
  const form = result.content.find(item => item.name === 'form');
  assert.equal(form?.settings.fields[0].type, 'email');
  assert.deepEqual(form.settings.actions, []);
  assert.doesNotMatch(JSON.stringify(form.settings), /example\.test/);
});

test('a nested ordinary button stays with its one labelled input without becoming a submit', () => {
  const result = compile('<main><form><h5>Updates</h5><div><label for="address">Address</label><input type="email" id="address"><button type="button">Check</button></div></form></main>');
  const form = result.content.find(item => item.name === 'form');
  const nodes = form?.settings.pixflowHtmlGroupedLayout?.nodes;
  assert.equal(nodes?.[1].children[2].attrs.type, 'button');
  assert.equal(nodes[1].children[0].attrs.for, 'address');
  assert.equal(form.settings.pixflowHtmlHideGeneratedSubmit, true);
});

test('a disabled group, range and file input stay inside their native editable form', () => {
  const result = compile('<main><form><fieldset disabled><legend>Files</legend><label for="attachment">Attach</label><input id="attachment" type="file"><input type="range" step="0.5"><button>Send</button></fieldset></form></main>');
  const form = result.content.find(item => item.name === 'form');
  assert.equal(form?.settings.fields[0].type, 'file');
  assert.equal(form.settings.fields[1].sourceRange.step, '0.5');
  assert.equal(form.settings.pixflowHtmlGroupedLayout.nodes[0].attrs.disabled, 'disabled');
});

test('a dialog close form retains a non-network method and an editable close button', () => {
  const result = compile('<main><dialog><form method="dialog"><button>Close</button></form></dialog></main>');
  const close = result.content.find(item => item.settings.customTag === 'form');
  assert.ok(close?.settings._attributes.some(a => a.name === 'method' && a.value === 'dialog'));
  assert.ok(result.content.some(item => item.parent === close.id && item.settings.tag === 'button'));
});

test('a source body class qualifies the height of a native child across widths', () => {
  const result = compile('<style>#lead{height:14em}.landing #lead{height:24em}@media(max-width:700px){#lead{height:10em}.landing #lead{height:16em}}</style><body class="landing"><section id="lead">Hello</section></body>');
  const css = result.pageSettings.customCss;
  assert.ok(css.includes('#brx-content.pixflow-generated-page #lead { height: 24em;'));
  assert.ok(css.includes('#brx-content.pixflow-generated-page #lead { height: 16em;'));
});

test('a background colour function after an image is never part of its URL', () => {
  const result = compile('<style>#cover{background:url("https://example.org/asset.png") rgb(11, 22, 33)}</style><section id="cover">Look</section>');
  const settings = result.content.find(el => el.settings._cssId === 'cover').settings;
  assert.equal(settings._background.image.url,'https://example.org/asset.png');
  assert.equal(settings._background.color.raw, 'rgb(11, 22, 33)');
});

test('a responsive class or child gutter cannot defeat an ID spacing declaration', () => {
  const result = compile('<style>.band{padding:3em}#lead{padding:0}@media(max-width:700px){.band{padding:1em}.line > *{padding:8px}#box{padding-top:2rem}}</style><main><section id="lead" class="band">Intro</section><div class="line"><div id="box">Content</div></div></main>');
  const css = result.globalClasses.map(row => row.settings._cssCustom).join(' ');
  assert.ok(!/padding:\s*(1em|8px) !important/.test(css));
  assert.ok(css.includes('1em') && css.includes('8px'));
});


test('imported choice labels inherit foreground below authored class colours', () => {
  const result = compile(`<!doctype html><main><label><input type="checkbox" name="compact"><span>Compact</span></label></main>`);
  assert.match(result.themeStylePayload.settings.css.stylesheet, /@layer bricks \{ :where\(#brx-content\.pixflow-generated-page\) label\.brxe-div \{ color: inherit;/);
});

test('a standalone radio or checkbox retains its clickable card label and disabled state', () => {
  const result = compile(`<main>
    <label><input type="radio" name="size" value="s"><div>Small</div></label>
    <label><input type="radio" name="size" value="m" disabled><div>Medium</div></label>
    <label><input type="checkbox" name="rush"><div>Rush</div></label>
    </main>`);
  const controls = result.content.filter(item => item.settings.pixflowHtmlStandaloneInput);
  assert.equal(controls.length, 3);
  for (const item of controls) {
    const parent = result.content.find(node => node.id === item.parent);
    assert.equal(parent?.settings.customTag, 'label');
    assert.equal(parent?.settings.tag, 'custom');
  }
  assert.ok(controls[1].settings._attributes.some(item => item.name === 'disabled'));
});

test('separate select, textarea, radio and file controls keep their authored boundaries', () => {
  const result = compile('<main><input type="radio" name="tab" checked><div>Panel</div><textarea></textarea><select><option>A</option></select><input type="file"></main>');
  const fields = result.content.filter(item => item.name === 'form');
  assert.equal(fields.length,4);
  assert.ok(fields.every(item => item.settings.pixflowHtmlStandaloneInput));
});

test('a two-value border width maps to distinct native edges', () => {
  const result = compile('<style>.rule{border-width:1px 0px;border-style:solid}</style><section class="rule">Test</section>');
  assert.deepEqual(result.globalClasses.find(row => row.name==='rule').settings._border.width,
    {top:'1', right:'0', bottom:'1', left:'0'});
});

test('comments splitting a text node before an inline link preserve the word boundary', () => {
  const result = compile('<main><div>Find<!-- --> <a href="/story">the story</a> now</div></main>');
  const text = result.content.map(i => i.settings.text || i.settings.html || '').join('').replaceAll('&#32;',' ');
  assert.equal(text,'Find the story now');
});

test('native popover buttons retain their relationship to a closed panel', () => {
  const result = compile('<main><button popovertarget="menu">Open</button><div id="menu" popover>Menu</div></main>');
  const attrs = result.content.flatMap(i => i.settings._attributes || []);
  assert.ok(attrs.some(a => a.name === 'popover'));
  assert.ok(attrs.some(a => a.name === 'popovertarget' && a.value === 'menu'));
});

test('default heading alignment has lower specificity than an authored responsive tag rule', () => {
  const result = compile('<style>@media(max-width:600px){h3{text-align:center}}</style><main><h3>Title</h3></main>');
  assert.ok(!JSON.stringify(result.pageSettings).includes(') .brxe-heading { text-align: inherit;'));
});


test('grouped email keeps a bounded path icon and a clipped status region', () => {
  const result = compile('<main><form><div><svg class="glyph" viewBox="0 0 20 20" fill="currentColor"><path d="M0 0L1 1Z"/></svg><input type="email"></div><div><button>Join</button></div></form></main>');
  const layout = result.content.find(item => item.name === 'form').settings.pixflowHtmlGroupedLayout;
  assert.deepEqual(layout?.nodes[0].children[0].paths,['M0 0L1 1Z']);
  assert.ok(result.pageSettings.customCss.includes('.screen-reader-text[data-form-status]'));
});

test('an inline citation inside a quote retains its original line box', () => {
  const result = compile('<main><blockquote>Test<footer>From <cite>Source</cite></footer></blockquote></main>');
  assert.ok(JSON.stringify(result.themeStylePayload).includes('blockquote cite'));
});
test('a bounded utility never escapes its nested upper breakpoint', () => {
  const result = compile('<style>@media(min-width:40rem){.row{display:grid}@media not all and (min-width:64rem){.tile:nth-child(2n)::before{display:block}}.row{gap:2em}}</style><main><div class="row"><div class="tile">One</div><div class="tile">Two</div></div></main>');
  const css = result.globalClasses.find(row => row.name === 'tile').settings._cssCustom;
  assert.match(css, /@media\s*\(min-width:\s*40rem\)\s*\{\s*@media not all and \(min-width:\s*64rem\)/);
  assert.equal(css.match(/display:\s*block/g)?.length, 1);
});

test('class token attribute selectors preserve local exclusion hooks without new global classes', () => {
  const result = compile('<style>.copy :where(figure):not(:where([class~="example"] *)){margin:2em}</style><main><div class="copy"><div class="example"><figure>Photo</figure></div></div></main>');
  assert.ok(result.content.some(row => row.settings?._cssClasses === 'example'));
  assert.ok(!result.globalClasses.some(row => row.name === 'example'));
});

test('a scoped universal reset cannot out-rank an ID descendant class', () => {
  const result = compile('<style>#offer *{display:revert;color:revert} #offer .layout{display:flex}</style><main><div id="offer"><div class="layout">Hello</div></div></main>');
  assert.ok(result.pageSettings.customCss.includes(':where(#brx-content) #offer *'));
});
test('a button using a partial font reset does not inherit the surrounding heading weight', () => {
  const result = compile('<style>button,input{font-family:inherit;font-size:inherit;line-height:inherit}</style><main><h2><button>Details</button></h2></main>');
  assert.match(result.themeStylePayload.settings.css.stylesheet, /button:where\(\.brxe-button\)[^{]*\{[^}]*font-weight: revert;/);
});

test('a layered field reset remains below authored utility radii', () => {
  const result = compile('<style>@layer base{input{border-radius:0}}@layer utilities{.pill{border-radius:var(--pill)}}</style><main><form><input class="pill" type="email"><button>Join</button></form></main>');
  assert.ok(result.themeStylePayload.settings.css.stylesheet.split('\n').some(line => line.startsWith('@layer base {') && line.includes('input { border-radius:')));
});

test('a flex descendant carries both alignment axes in the native selector', () => {
  const result = compile('<style>.tile figure{align-items:center;justify-content:center;display:flex}</style><main><div class="tile"><figure>Media</figure></div></main>');
  const rule = result.globalClasses.find(row => row.name === 'tile').selectors.find(row => row.selector === 'figure');
  assert.equal(rule.settings._alignItems,'center');
});

test('layered descendant spacing keeps its authored parent layer priority', () => {
  const result = compile('<style>@layer lib.defaults{.data :where(td, th){padding-block:2rem}}@layer lib{.small :where(td, th){padding-block:.5rem}}</style><main><table class="data small"><tr><td>Test</td></tr></table></main>');
  assert.match(result.pageSettings.customCss, /:where\(#brx-content\) \.small:is\(\.data\) :where\(td, th\)/);
});

test('expanded shorthand resets cannot cancel later ID-owned axes and type controls', () => {
  const result = compile('<style>#box{font:initial;flex-flow:initial}#box{display:flex;flex-flow:column wrap;font-size:14px;line-height:1.5}</style><main><div id="box"><p>One</p><p>Two</p></div></main>');
  const box = result.content.find(row => row.settings._cssId === 'box');
  assert.equal(box.settings._direction,'column');
  assert.equal(box.settings._typography['font-size'],'14px');
  assert.match(result.pageSettings.customCss, /#brx-content #box \{[^}]*flex-flow:\s*column wrap;[^}]*font-size:\s*14px;/);
});

test('an unlabelled search control retains its native input type in the preview', () => {
  const result = compile('<main><form><input type="search" placeholder="Find"><button>Go</button></form></main>');
  const form = result.content.find(row => row.name === 'form');
  assert.equal(form.settings.fields[0].sourceType, 'search');
  assert.equal(form.settings.pixflowHtmlImportedFields, true);
});

test('entity-encoded markup in a bare text node stays editable literal text', () => {
  const result = compile('<main><table><tr><td>Images in &lt;figure&gt; tags<!--end--></td></tr></table></main>');
  const literal = result.content.find(item => item.settings.text?.includes('Images in'));
  assert.equal(literal.settings.text, 'Images in &lt;figure&gt; tags');
});
test('parent layer direct child padding takes precedence over more specific nested axes', () => {
  const result = compile('<style>:root{--box:2rem;--p:1rem}@layer lib.defaults{.item:is(.row > .item){padding-inline:var(--p)}}@layer lib{.boxed > .item{padding:var(--box)}}</style><main><div class="row boxed"><div class="item">Thing</div></div></main>');
  assert.match(result.pageSettings.customCss, /^#brx-content \.boxed > \.item \{ padding: var\(--box\); \}/m);
});

test('image-only button links keep the editable image inside the anchor', () => {
  const {content} = compile('<main><a href="#profile" role="button"><img src="avatar.png" width="32" height="32" alt="Your profile"></a></main>');
  const image = content.find(item => item.name === 'image');
  assert.ok(image);
  assert.equal(content.find(item => item.id === image.parent).settings.tag, 'a');
});

test('nearby ascending mobile-first tiers must retain distinct priority across class sheets', () => {
  const {globalClasses} = compile(`<style>@media(min-width:1200px){.mid{width:83%}}
    @media(min-width:1400px){.wide{width:66%}}</style>
    <main><div class="wide">First</div><div class="mid wide">Second</div></main>`);
  const rank = name => globalClasses.find(c => c.name === name).settings._cssCustom.match(/%root%/g)?.length;
  assert.ok(rank('wide') > rank('mid'));
});

test('mixed placeholder and nested checkbox fields keep their original layout slots', () => {
  const {content} = compile(`<form><div class="field"><div><input class="control large" type="email" placeholder="Email"></div></div>
    <div class="field"><label><input type="checkbox">Keep me signed in</label></div>
    <button>Enter</button></form>`);
  const form = content.find(el => el.name === 'form');
  assert.equal(form.settings.fields.length, 2);
  assert.match(JSON.stringify(form.settings.pixflowHtmlGroupedLayout?.nodes)||'', /control large/);
});

test('a grouped floating form keeps an inline disclosure below its submit button inside the form', () => {
  const {content} = compile(`<form><div><input id="user"><label for="user">User</label></div>
    <button>Join</button><hr><small class="notice">You can cancel</small></form>`);
  const form = content.find(el => el.name === 'form');
  assert.deepEqual(form.settings.pixflowHtmlGroupedLayout.nodes.filter(n=>typeof n === 'object').map(n=>n.part || n.tag),['div','submit','hr','small']);
  assert.equal(content.filter(el => el.settings.text === 'You can cancel').length,0);
});

test('anonymous secondary actions in a saved form never force raw HTML or a remote submission', () => {
  const {content} = compile(`<main><form><div><input type="email" id="mail"><label for="mail">Email</label></div>
    <button type="submit">Join</button><small>Read our terms</small><hr><h2>Other ways</h2>
    <button type="submit">Other login</button></form></main>`);
  assert.ok(!content.some(el => el.name === 'html'));
  const form = content.find(el => el.name === 'form');
  assert.deepEqual(form.settings.actions, []);
  assert.equal(form.settings.submitButtonText, 'Join');
  assert.ok(content.some(el=>el.name==='button' && el.settings.text==='Other login'));
});

test('contextual margin and type overrides survive broad mobile class resets', () => {
  const {pageSettings, globalClasses} = compile(`<style>
    #main .action.alt{margin-bottom:0} .action.large{font-size:1.5em}
    @media(max-width:736px){#main .action{margin:0 0 1em}.action{font-size:1em}}
    </style><main><div id="main"><a href="#" class="action large alt">Go</a></div></main>`);
  assert.match(pageSettings.customCss,/#main \.action\.alt\s*\{[^}]*margin-bottom/);
  assert.match(globalClasses.find(c=>c.name==='action').settings._cssCustom,/:not\(:where\([^)]*\.action\.large/);
});

test('anonymous actions keep the native form owner, distinct named submissions stay unsupported', () => {
  const { content } = compile(`<main><form><input name="contact">
    <button type="submit">Go</button><button type="submit">Try another method</button></form></main>`);
  const action = content.find(el => el.name === 'button');
  const owner = content.find(el => el.name === 'form');
  assert.ok(owner.settings._cssId);
  assert.equal(action.settings._attributes.find(attr => attr.name === 'form')?.value, owner.settings._cssId);
  assert.equal(action.settings._attributes.find(attr => attr.name === 'type')?.value, 'submit');
  const named = compile(`<main><form><input name="q"><button type="submit" name="mode" value="1">One</button>
    <button type="submit" name="mode" value="2">Two</button></form></main>`);
  assert.ok(!named.content.some(el => el.name === 'form'));
});

test('image asset resolution and intrinsic sizing are local to unqualified bundled files', () => {
  const { content } = compile(`<style>#band{background:url("./pixflow-import/2.jpg")} .portrait img{padding:5px}</style>
    <main><section id="band"><figure class="portrait"><img src="./pixflow-import/1.png"></figure>
    <img src="https://assets.example/2.png" width="100"></section></main>`);
  const [image, other] = content.filter(el => el.name === 'image');
  assert.ok(image.settings._attributes.some(attr => attr.name === 'data-pixflow-bundled-original'));
  assert.equal(image.settings._width, 'auto');
  assert.ok(!other.settings._attributes?.some(attr => attr.name === 'data-pixflow-bundled-original'));
  assert.equal(content.find(el => el.settings._cssId === 'band')?.settings._background?.size, 'auto');
});

test('only an authored generated suffix requires a space after an inline image', () => {
  const { content } = compile(`<style>.toggle::after{content:"";display:inline-block}</style>
    <main><a class="toggle" role="button" href="#"><img src="one.jpg"> </a>
    <a role="button" href="#"><img src="two.jpg"> </a></main>`);
  const spaces = content.filter(el => el.label === 'Word spacing');
  assert.equal(spaces.filter(el => content.find(parent => parent.id === el.parent)?.settings.tag === 'a').length, 1);
});

test('inline separators keep authored nonbreaking and collapsible spaces distinct', () => {
  const { content } = compile('<main><p><a href="#">First</a> &nbsp;·\u00a0 <a href="#">Next</a></p></main>');
  assert.ok(content.some(el => el.settings.text === '&#32;&#160;·&#160;&#32;'));
});

test('a real search input without a submit has no extra native group spacing', () => {
  const { pageSettings } = compile('<main><form role="search"><input type="search"></form></main>');
  assert.match(pageSettings.customCss, /\.form-group:not\(\.submit-button-wrapper\)\s*\{\s*padding-bottom: 0/);
});


test('adjacent choice cards stay native and preserve the field owner and label', () => {
  const { content } = compile(`<style>.check:checked + label {background: red}</style>
    <main><div><input class="check" id="a" type="radio" name="size" checked><label for="a">Small</label>
    <input class="check" id="b" type="radio" name="size"><label for="b">Large</label></div></main>`);
  assert.equal(content.filter(el => el.settings.pixflowHtmlStandaloneInput).length, 2);
  assert.equal(content.filter(el => el.settings.customTag === 'label').length, 2);
  assert.deepEqual(content.filter(el => el.settings.customTag === 'label')
    .map(el => el.settings._attributes?.find(attr => attr.name === 'for')?.value), ['a', 'b']);
  assert.equal(content.some(el => el.name === 'html' && /<input/.test(el.settings.html)), false);
});

test('single search inputs keep utility paint priority in native controls and scoped placeholder rules', () => {
  const { content, pageSettings } = compile(`<style>.dark{color:white!important;background-color:var(--panel,#234)!important}
    .entry{color:black;background-color:white}.entry::placeholder{color:#bbb;opacity:1}</style>
    <main><form><input class="dark entry" type="search" placeholder="Look up"></form></main>`);
  const { settings } = content.find(el => el.name === 'form');
  assert.equal(settings.fieldTypography.color.raw, 'white');
  assert.equal(settings.fieldBackgroundColor.raw, 'var(--panel,#234)');
  assert.equal(settings.placeholderTypography?.color?.raw, '#bbb');
  assert.match(pageSettings.customCss, /input::placeholder\s*\{\s*opacity: 1/);
  assert.doesNotMatch(pageSettings.customCss, /input::placeholder\s*\{[^}]*color: #bbb/);
});

test('standalone input placeholders use a same-element selector on the actual input class', () => {
  const { content, globalClasses } = compile('<style>.hint::placeholder{color:red}input::placeholder{color:blue}</style><input class="hint" placeholder="Name">');
  const input = content.find(el => el.name === 'form');
  assert.ok(input.settings.pixflowHtmlStandaloneInput);
  assert.equal(input.settings.placeholderTypography, undefined);
  const owner = globalClasses.find(el => el.name === 'hint');
  assert.equal(owner.selectors?.find(el => el.selector === '&::placeholder')?.settings._typography.color.raw, 'red');
  assert.doesNotMatch(owner.settings._cssCustom || '', /color: red/);
});

test('common placeholder styles move to native controls even when a reset follows the class', () => {
  const { content, pageSettings } = compile('<style>.hint::placeholder{color:var(--muted,#555);font-style:italic}input::placeholder,textarea::placeholder{opacity:1;color:#aaa}</style><form><div><label>First<input class="hint" placeholder="Name"></label></div><div><textarea class="hint" placeholder="Details"></textarea></div><button>Go</button></form>');
  const { settings } = content.find(el => el.name === 'form');
  assert.equal(settings.placeholderTypography?.color?.raw, 'var(--muted,#555)');
  assert.equal(settings.placeholderTypography?.['font-style'], 'italic');
  assert.doesNotMatch(pageSettings.customCss, /#brx-content (input|textarea)::placeholder/);
});

test('Bricks shares placeholder controls with selects so preserve distinct and conditional styles', () => {
  for (const [css, extra] of [
    ['', '<select><option>One</option></select>'],
    ['.other::placeholder{color:blue}', '<input class="other" placeholder="Surname">'],
    ['@media(max-width:700px){.hint::placeholder{color:orange}}', ''],
  ]) {
    const { content, pageSettings } = compile('<style>input::placeholder{color:grey}.hint::placeholder{color:red}' + css + '</style><form><input class="hint" placeholder="Name">' + extra + '<button>Go</button></form>');
    assert.equal(content.find(el => el.name === 'form').settings.placeholderTypography?.color, undefined);
    assert.match(pageSettings.customCss, /::placeholder\s*\{[^}]*color: red/);
  }
});

test('a positional reset stays below ID-qualified descendant spacing in the page scope', () => {
  const { pageSettings } = compile(`<style>section:last-child{margin-bottom:0} #features section{margin:3em 0}</style>
    <main><div id="features"><div><section><p>Example</p></section></div></div></main>`);
  assert.match(pageSettings.customCss, /#brx-content #features section\s*\{\s*margin: 3em 0/);
});

test('standalone choices keep their checked paint when the input replaces Bricks form markup', () => {
  const { pageSettings } = compile(`<style>.tick{background-color:white}.tick:checked{background-color:blue}</style>
    <main><label><input type="checkbox" checked class="tick">Label</label></main>`);
  assert.match(pageSettings.customCss || '', /\.tick:checked\s*\{\s*background-color: blue/);
});

test('overlapping ancestor colour rules keep author order across separate Bricks IDs', () => {
  const { pageSettings } = compile(`<style>#band a{color:red}#note a{color:inherit}</style>
    <main><div id="band"><a href="#">A</a><div id="note"><a href="#">B</a></div></div></main>`);
  assert.match(pageSettings.customCss || '', /#brx-content #band a\s*\{\s*color: red[^]*#brx-content #note a\s*\{\s*color: inherit/);
});

test('native input and submit typography use the same bundled face as ordinary controls', () => {
  const { content, globalClasses } = compile(`<style>
    @font-face{font-family:"Bundle Fixture Sans";src:url("./pixflow-import/1.woff2") format("woff2");font-weight:400}
    .face{font-family:"Bundle Fixture Sans","Segoe UI",sans-serif}
    </style><main><p class="face">Test</p><form><input class="face" type="email">
      <button type="submit" class="face">Join</button></form></main>`, {
    conversionProfile: 'uploaded_html', localFontRefs: ['./pixflow-import/1.woff2'],
  });
  const font = globalClasses.find(c => c.name === 'face').settings._typography['font-family'];
  const { settings } = content.find(e => e.name === 'form');
  assert.match(font, /Bundle Fixture Sans/);
  assert.equal(settings.submitButtonTypography['font-family'], font);
  assert.equal(settings.fieldTypography['font-family'], font);
});

test('a generated inline spacer keeps the leading interword gap', () => {
  const { content } = compile('<style>#cover::before{content:"";display:inline-block}#cover>div{display:inline-block}</style><main><section id="cover"> <div>First</div></section><section> <div>Second</div></section></main>');
  assert.equal(content.filter(el => el.label === 'Word spacing').length, 1);
});

test('responsive descendant widths respect class-qualified exceptions', () => {
  const { pageSettings } = compile('<style>.tiles a{width:45%}.tiles a.wide{width:100%}@media(max-width:600px){.tiles a{width:48%}}</style><main><div class="tiles"><a href="#" class="wide">One</a><a href="#">Two</a></div></main>');
  assert.match(pageSettings.customCss || '', /#brx-content \.tiles a\.wide\s*\{[^}]*width: 100%/);
});

test('a shared class gutter wins over an earlier padding when used together', () => {
  const { pageSettings } = compile('<style>:root{--g:1rem}.padded{padding:4rem}.unit{padding:var(--g)}</style><main><div class="unit padded">First</div><div class="unit">Second</div></main>');
  assert.match(pageSettings.customCss || '', /\.unit\.padded\s*\{[^}]*padding: var\(--g\)/);
});

test('nested field wrappers and a disclosure remain inside a native form', () => {
  const { content } = compile('<main><form><div class="line"><div class="control"><input type="email"></div></div><button>Join</button><br><small><em>Note</em></small></form></main>');
  const form = content.find(item => item.name === 'form');
  assert.equal(form.settings.fields[0].type, 'email');
  assert.deepEqual(form.settings.pixflowHtmlGroupedLayout?.nodes.filter(n=>typeof n === 'object').map(n=>n.part || n.tag), ['div','submit','br','small']);
});

test('a submit-only form with nested content has no synthetic text field', () => {
  const { content } = compile('<main><form><button type="submit">Basket <span>2</span></button></form></main>');
  assert.ok(content.some(el => el.settings.customTag === 'form'));
  assert.ok(content.some(el => el.settings.text === '2'));
  assert.ok(!content.some(el => el.settings.fields?.length));
});

test('structural emphasis with a link stays inline inside heading text', () => {
  const { content } = compile('<main><h2>Read <em>more <a href="#">here</a></em></h2></main>');
  assert.equal(content.find(el => el.settings.customTag === 'em' || el.settings.tag === 'em')?.settings._display, 'inline');
});

test('direct-child column sizes retain base and breakpoint priority over generic row sizing', () => {
  const { pageSettings } = compile('<style>.line>*{width:100%}.cell{flex:1 0 0%}.two>*{flex:0 0 auto;width:50%}@media(min-width:800px){.four>*{width:25%}}</style><main><div class="line two four"><div class="cell">One</div></div></main>');
  assert.match(pageSettings.customCss || '', /#brx-content \.two\s*>\s*\*\s*\{[^}]*width: 50%/);
});
test('breakpoint base sizing does not cancel qualified width or inner padding', () => {
  const { pageSettings } = compile('<style>.box{width:70%}.box.narrow{width:50%}.panel > .body{padding:1rem}.panel > .body.flat{padding-top:0}@media(max-width:1600px){.box{width:60%}.box.narrow{width:40%}.panel > .body{padding:2rem}}</style><main><div class="panel box narrow"><div class="body flat">Join</div></div></main>');
  assert.match(pageSettings.customCss || '', /#brx-content \.box\.narrow\s*\{[^}]*width: 40%/);
  assert.match(pageSettings.customCss || '', /#brx-content \.panel > \.body\.flat\s*\{[^}]*padding-top: 0/);
});

test('mixed-case CSS custom properties stay distinct and usable in classes', () => {
  const result = compile('<style>:root{--inkTone:#142536;--inktone:#fff}.line p{color:var(--inkTone)}</style><main><div class="line"><p>Body</p></div></main>');
  assert.match(JSON.stringify(result.themeStylePayload), /--inkTone:/);
});

test('grouped native submit controls respect qualified input colours', () => {
  const { content } = compile('<style>.action{background-color:#369}input[type="submit"].quiet{background-color:#555}</style><main><form><input type="email"><div><input type="submit" class="action quiet" value="Save"></div></form></main>');
  const form = content.find(item => item.name === 'form');
  assert.equal(form.settings.submitButtonBackgroundColor.raw, '#555');
});

test('class prefix icon selectors survive Bricks class renaming', () => {
  const { pageSettings } = compile('<style>[class^="ico-"]::before{font-family:Test}.ico-tick::before{content:"x"}</style><main><button><i class="ico-tick"></i> Order</button></main>');
  assert.match(pageSettings.customCss || '', /\.ico-tick\)::before\s*\{[^}]*font-family: Test/);
});

test('a transparent fixed pointer-free overlay does not obstruct canvas selection', () => {
  const { content } = compile('<style>.stack .overlay{position:fixed;opacity:0;pointer-events:none}.fixed{position:fixed;opacity:1}</style><main><div class="stack"><div class="overlay">Popup</div><div class="fixed">Toolbar</div></div></main>');
  assert.equal(content.find(el => el.id === content.find(child => child.settings.text === 'Popup')?.parent)?.settings._hideElementBuilder, true);
  assert.ok(!content.find(el => el.id === content.find(child => child.settings.text === 'Toolbar')?.parent)?.settings._hideElementBuilder);
});

test('italic leaves preserve separators and words while empty decorative slots stay structural', () => {
  const r = compileMeasuredDocument('<html><body><section><a href="#start"><b>A</b><i>/</i><b>B</b></a><div><i>Now</i><i></i></div></section></body></html>');
  const leaves = r.content.filter(n => n.settings.customTag === 'i');
  assert.deepEqual(leaves.map(n => [n.name, n.settings.text]), [['text-basic', '/'], ['text-basic', 'Now'], ['div', undefined]]);
});

test('a fixed click-through texture cannot block editing the page underneath', () => {
  const { content } = compile('<style>.veil{position:fixed;inset:0;z-index:5;opacity:.1;pointer-events:none}.bar{position:fixed;top:0;z-index:5;pointer-events:none}.tools{position:fixed;inset:0;z-index:5}</style><div class="veil" id="texture"></div><div class="bar" id="status"></div><div class="tools" id="tools"></div><main><h1>Heading</h1></main>');
  const settings = (id: string) => content.find(node => node.settings._cssId === id)?.settings;
  assert.equal(settings('texture')._hideElementBuilder, true);
  assert.ok(!settings('tools')._hideElementBuilder);
  assert.ok(!settings('status')._hideElementBuilder);
});

test('a generated breakpoint width cannot overrule a narrower variant', () => {
  const { globalClasses } = compile('<style>.box{width:1360px}.box.small{width:1020px}@media screen and (max-width:1680px){.box{width:1200px}.box.small{width:900px}}</style><main><div class="box small">Box</div></main>');
  assert.doesNotMatch(JSON.stringify(globalClasses), /width: 1200px !important/);
});

test('a same-name local family keeps a normal face for synthesized emphasis when italic is unavailable', () => {
  const result = compile('<style>body{font-family:Inter,sans-serif}</style><main><p><em>Emphasis</em></p></main>', {
    installedFontFamilies: ['Inter'], localFontFamilies: ['Inter'],
  });
  assert.match(result.pageSettings.customCss, /font-family: "Pixflow Local Base Inter";\s*src: local\("Inter Regular"\)/);
  assert.match(JSON.stringify(result.themeStylePayload), /Pixflow Local Base Inter/);
});


test('an authored state transform and ID spacing retain priority over breakpoint resets', () => {
  const { pageSettings } = compile('<style>.band.hide.right>.inner{transform:translateX(100%)}#join{padding-bottom:0}#end ul.links{margin:0}@media(max-width:600px){.band .inner{transform:none}.band.large{padding:3rem}#end>*{margin-bottom:1em}}</style><main><section id="join" class="band hide right large"><div class="inner">Intro</div></section><div id="end"><ul class="links"><li>Link</li></ul></div></main>');
  assert.match(pageSettings.customCss, /#brx-content \.band\.hide\.right\s*>\s*\.inner[^{}]*\{[^}]*translateX/);
  assert.match(pageSettings.customCss, /#brx-content #join\s*\{[^}]*padding-bottom/);
  assert.match(pageSettings.customCss, /#brx-content #end ul\.links\s*\{[^}]*margin/);
});

test('grouped submit resets yield to generic input tracking', () => {
  const { pageSettings } = compile('<style>input{letter-spacing:0.025em}</style><main><form><input type="email"><div><input type="submit" value="Request"></div></form></main>');
  assert.match(pageSettings.customCss, /button:where\(\[type="submit"\]\):is\(\[data-pixflow-grouped-form/);
});

test('the source viewport body retains its collapsing margin outside a clipped root', () => {
  const result = compile('<style>body{height:100vh;background:#eee}html{overflow-x:hidden;overflow-y:scroll;background-color:#fff}.start{margin-top:8rem}</style><main><div class="start">A</div></main>');
  assert.match(result.themeStylePayload.settings.css.stylesheet, /overflow: clip visible/);
});


test('ID-qualified containing blocks position absolute children inside the open canvas', () => {
  const { content } = compile('<style>#shell section > .frame{position:relative}.art.fill{position:absolute;inset:0}</style><main id="shell"><section><div class="frame"><span class="art fill">Photo</span></div></section></main>');
  const art = content.find(el => el.settings.text === 'Photo');
  const frame = content.find(el => el.id === art.parent);
  assert.equal(frame.settings._position, 'relative');
});


test('editable IDs keep their exact HTML spelling in native controls independently of Bricks keys', () => {
  const result = compile(`<!doctype html><main id="MainArea"><h1 id="2026-title">Title</h1>
    <section id="-info"><button id="app:Open"><span id="a.b">Open</span></button>
    <a href="#2026-title">Top</a><form id="Help.Form"><fieldset>
    <label id="email-label" for="email:Primary">Email</label><input type="email" id="email:Primary">
    </fieldset><button type="submit" id="sendNow">Send</button></form></section></main>`);
  for (const id of ['MainArea','2026-title','-info','app:Open','a.b','Help.Form']) {
    const matches = result.content.filter(item => item.settings._cssId === id);
    assert.equal(matches.length, 1, id);
    assert.match(matches[0].id, /^[a-z0-9]{6}$/);
    assert.ok(!matches[0].settings._attributes?.some(attribute => attribute.name === 'id'));
  }
  const form = result.content.find(item => item.name === 'form');
  assert.equal(form?.settings.fields[0].sourceId, 'email:Primary');
  const slots = form?.settings.pixflowHtmlGroupedLayout.nodes;
  const label = slots.find(slot => slot.tag === 'fieldset').children.find(slot => slot.part === 'label');
  assert.equal(label.attrs.for, 'email:Primary');
  assert.equal(label.attrs.id, 'email-label');
  assert.equal(slots.find(slot => slot.part === 'submit').attrs.id, 'sendNow');
});

test('markup and dynamic expressions are never used as native CSS IDs', () => {
  const result = compile('<main><h1 id="a b">Title</h1><div id="{post_id}">Result</div><p id="a;bad">Text</p></main>');
  assert.ok(!result.content.some(item => item.settings._cssId));
});

test('unskinned native controls retain browser chrome while authored borders win', () => {
  const page = (extra: string) => compile(`<!doctype html><style>h1 { color:navy } button,input { font:inherit; padding:8px; } ${extra}</style>
    <main><button type="button"><span>Show</span></button><form><fieldset><input type="email"></fieldset><button type="submit">Go</button></form></main>`).themeStylePayload.settings.css.stylesheet;
  assert.match(page(''), /appearance: revert; border: revert;/);
  assert.doesNotMatch(page('@media(max-width:500px){button{border:0}}'), /appearance: revert; border: revert;/);
});

test('flat translate3d uses Bricks axes, preserving subpixels, percentages and the stacking context', () => {
  const result = compile(`<style>.rise{transform:translate3d(0px,0.001px,0px)}</style>
    <main><div class="rise">First</div>
    <div id="stage" style="transform:translate(0%, 30%) translate3d(0px, 0px, 0px)">Second</div>
    <div id="plane" style="transform:translate3d(0px,0px,0px)">Plane</div>
    <div id="depth" style="transform:translate3d(3px,5px,12px)">Depth</div></main>`);
  const named = (id: string) => result.content.find(it => it.settings._cssId === id)?.settings;
  const rise = result.globalClasses.find(item => item.name === 'rise')?.settings;
  assert.deepEqual(rise?._transform, {translateX: '0px', translateY: '0.001px'});
  assert.deepEqual(named('stage')._transform, {translateX: '0%', translateY: '30%'});
  assert.deepEqual(named('plane')._transform, {translateX: '0px', translateY: '0px'});
  for (const setting of [rise, named('stage'), named('plane')]) assert.doesNotMatch(setting?._cssCustom || '', /translate3d/);
  assert.match(named('depth')._cssCustom, /translate3d\(3px,\s*5px,\s*12px\)/);
});

test('nested media declarations retain their class and width and survive native control projection', () => {
  const page = compile(String.raw`<style>@layer utilities {
    .wide\:feature { @media (width >= 1200px) { grid-column: 2 / span 14; } }
  }</style><main><div id="story" class="wide:feature">Read more</div></main>`);
  const story = page.content.find(it => it.settings._cssId === 'story');
  const owner = page.globalClasses.find(it => story.settings._cssGlobalClasses?.includes(it.id));
  assert.ok(owner);
  assert.match(JSON.stringify(owner), /span 14/);
  assert.match(JSON.stringify(owner), /1200px/);
});

test('transform controls never truncate fractional rotations in a flat animation', () => {
  const page = compile('<div id="tilt" style="transform:translate3d(1px,2px,0px) rotate(-1.75deg)">Tilt</div>');
  const tilt = page.content.find(it => it.settings._cssId === 'tilt');
  assert.match(tilt.settings._cssCustom || '', /rotate\(-1\.75deg\)/);
});


test('a form inside a button cannot break the surrounding DOM when Bricks adds its own submit', () => {
  const page = compile('<header><button class="find" id="toggle" data-search="open"><form><input placeholder="Search"></form></button></header><section id="next">More</section>');
  const outer = page.content.find(item => item.settings._cssId === 'toggle');
  assert.equal(outer.settings.tag, 'div');
  assert.ok(outer.settings._attributes.some(attr => attr.name === 'data-search'));
  assert.ok(page.content.some(item => item.parent === outer.id && item.name === 'form'));
  assert.ok(page.content.some(item => item.settings._cssId === 'next'));
});

test('editable verification distinguishes canvas fallbacks from native IDs and does not echo private source', () => {
  const result = compile('<main><div id="details" data-prefix="secret-marker" aria-label="More">Details</div><canvas id="chart"></canvas></main>');
  const report = result.summary.editableVerification;
  assert.equal(report.canvasCount, 1);
  assert.equal(report.missingNativeIds, 1);
  assert.equal(report.unmatchedAttributes, 0);
  assert.equal(report.requiresReview, true);
  assert.doesNotMatch(JSON.stringify(report), /secret-marker/);
  const clean = compile('<main><div id="details" data-active="1" aria-label="More">Details</div></main>');
  assert.equal(clean.summary.editableVerification.requiresReview, false);
});

test('theme and translation attributes stay editable without enabling event handlers', () => {
  const page = compile('<main><article id="intro" theme="light" translate="no" onclick="go()">Hello</article></main>');
  const attrs = page.content.find(item => item.settings._cssId === 'intro').settings._attributes;
  assert.ok(attrs.some(attr => attr.name === 'theme' && attr.value === 'light'));
  assert.ok(attrs.some(attr => attr.name === 'translate' && attr.value === 'no'));
  assert.ok(!attrs.some(attr => attr.name === 'onclick'));
});

test('native class order honors named layers for logical gutters regardless of source or attachment order', () => {
  const result = compile(`<style>@layer layout, utilities;
    @layer utilities { .flush {padding-inline:0px} }
    @layer layout { .rail {display:grid;padding:0 var(--outer)} }
    </style><main><div class="flush rail" id="a">One</div><div class="rail flush" id="b">Two</div><div class="rail" id="c">Three</div></main>`);
  const names = (id: string) => result.content.find(item => item.settings._cssId === id).settings._cssGlobalClasses
    .map((key: string) => result.globalClasses.find(entry => entry.id === key)?.name);
  assert.deepEqual(names('a'), ['rail','flush']);
  assert.deepEqual(names('b'), ['rail','flush']);
  assert.deepEqual(names('c'), ['rail']);
});

test('imported native text stays selectable on the editing canvas above pointer-transparent layers', () => {
  const baseline = compile('<style>.overlay {pointer-events:none}</style><section><canvas></canvas><div class="overlay"><h1>Editable title</h1></div></section>');
  const css = baseline.themeStylePayload.settings.css.stylesheet;
  assert.match(css, /(?:^|\n)#brx-content\.pixflow-generated-page\.bricks-draggable-root \.bricks-draggable-item\[data-id\]:is\(\.brxe-heading[^)]*\) \{ pointer-events: auto !important; \}/);
  assert.equal(baseline.globalClasses.find(row => row.name === 'overlay')?.settings._pointerEvents, 'none');
  assert.ok(!css.includes('canvas { pointer-events: none'));
});

test('component-scoped element resets retain tag specificity below their component variants', () => {
  const result = compile('<style>h2[data-v-abc],ul[data-v-abc]{margin:0;display:block}.intro .title[data-v-abc]{margin-top:50px}.intro .links[data-v-abc]{display:flex}</style><main class="intro"><h2 class="title" data-v-abc>News</h2><ul class="links" data-v-abc><li>Find us</li></ul></main>');
  for (const tag of ['h2', 'ul']) assert.ok(result.pageSettings.customCss.includes(':where(#brx-content) ' + tag + '[data-v-abc]'));
});

test('component-scoped sibling spacing stays in one class in authored order', () => {
  const result = compile('<!doctype html><style>.panel.alt .row .title[data-v-ab12],.panel.alt .row .line[data-v-ab12]{margin-top:12px}.panel .row .photo + .title[data-v-ab12]{margin-top:32px}</style><div class="panel alt"><div class="row"><div class="photo">Photo</div><div class="title" data-v-ab12>Title</div><div class="line" data-v-ab12>Line</div></div></div>');
  const owners = result.globalClasses.filter(item => /margin-top:\s*32px/.test(item.settings._cssCustom || ''));
  assert.deepEqual(owners.map(item => item.name), ['title']);
  assert.match(owners[0].settings._cssCustom, /margin-top:\s*12px[\s\S]*margin-top:\s*32px/);
  assert.match(result.globalClasses.find(item => item.name === 'line')?.settings._cssCustom || '', /margin-top:\s*12px/);
});

test('grouped form slots keep empty CSS scope attributes without data payloads', () => {
  const result = compile('<!doctype html><style>.wrap[data-v-ab12]{display:flex}.box[data-v-ab12]{height:35px}</style><form><label for="name" data-v-ab12>Name</label><div class="wrap" data-v-ab12><input class="box" data-v-ab12 data-v-extra="payload" type="text" id="name"><input type="submit" value="Join" data-v-ab12></div></form>');
  const layout = result.content.find(item => item.name === 'form')?.settings.pixflowHtmlGroupedLayout;
  assert.ok(layout);
  assert.equal(JSON.stringify(layout).split('"data-v-ab12":true').length - 1, 4);
  assert.doesNotMatch(JSON.stringify(layout), /data-v-extra/);
});

test('an overlay with an inert canvas is reviewed even when its markup survives', () => {
  const result = compile('<section><canvas id="stage" inert data-effect="wash" width="120"></canvas></section>');
  const report = result.summary.editableVerification;
  assert.equal(report.canvasCount, 1);
  assert.equal(report.missingNativeIds, 1);
  assert.ok(report.unmatchedAttributes >= 2);
  assert.equal(report.requiresReview, true);
});

test('a canvas-only experience cannot qualify on a matching empty frame', () => {
  const report = compile('<main><canvas width="640" height="480"></canvas></main>').summary.editableVerification;
  assert.equal(report.canvasCount, 1);
  assert.equal(report.requiresReview, true);
});

test('a grouped field ID does not masquerade as the native form element ID', () => {
  const result = compile('<form id="contact"><div><label for="address">Email</label><input id="address" type="email"></div><button>Send</button></form>');
  assert.equal(result.content.find(item => item.name === 'form')?.settings._cssId, 'contact');
  assert.equal(result.summary.editableVerification.missingNativeIds, 1);
});

test('editable verification counts element-owned CSS separately from class CSS', () => {
  const result = compile('<style>#lead::before {content:"i"} .intro::after {content:"."}</style><div class="intro" id="lead">Hello</div>');
  assert.ok(result.content.some(item => item.settings._cssCustom));
  assert.equal(result.summary.editableVerification.elementCustomCss, 1);
  assert.equal(result.summary.editableVerification.requiresReview, true);
  const shared = compile('<style>.intro::after {content:"."}</style><div class="intro">Hello</div>');
  assert.equal(shared.summary.editableVerification.elementCustomCss, 0);
});

test('repeated SVG fragment IDs are flagged without exposing values in diagnostics', () => {
  const icon = '<svg viewBox="0 0 20 20"><path id="private-shape" d="M0 0H20V20Z"/></svg>';
  const report = compile('<div>' + icon + icon + '</div>').summary.editableVerification;
  assert.equal(report.duplicateSourceIds, 1);
  assert.equal(report.requiresReview, true);
  assert.doesNotMatch(JSON.stringify(report), /private-shape/);
});

test('native attributes on an ordinary interactive element satisfy the global control checks', () => {
  const result = compile('<section><div id="tour" data-step="2" aria-label="Tour" draggable="false" tabindex="0" hidden>Tour</div></section>');
  const report = result.summary.editableVerification;
  assert.equal(report.missingNativeIds, 0);
  assert.equal(report.unmatchedAttributes, 0);
  assert.equal(report.duplicateSourceIds, 0);
  assert.equal(report.addedPixflowClasses, 0);
});

test('an inert document flags incomplete measured content before reporting editable success', () => {
  const page = compile('<main>Headline</main>', { sourceEvidence: { renderedSnapshot: {
    captureMode: 'script-disabled-import', viewports: [
      { completeness: { empty: true, missingImages: 2, canvas: 1 } },
      { completeness: { empty: false, missingImages: 1, canvas: 0 } },
    ],
  } } });
  assert.equal(page.summary.editableVerification.emptyViewports, 1);
  assert.equal(page.summary.editableVerification.missingImages, 2);
  assert.equal(page.summary.editableVerification.requiresReview, true);
});

test('native SVG controls own safe root attributes without duplicating them in signed markup', () => {
  const page = compile('<main><svg id="badge" viewBox="0 0 20 20" role="img" data-v-demo="" aria-label="Logo" width="20" height="20"><defs><clipPath id="clip"><circle r="4"/></clipPath></defs><g clip-path="url(#clip)" aria-label="Inside"><path d="M0 0H10V10Z"/></g></svg></main>', { conversionProfile: 'uploaded_html' });
  const mark = page.content.find(item => item.name === 'svg')?.settings;
  assert.equal(mark._cssId, 'badge');
  const attrs = Object.fromEntries(mark._attributes.map((x: {name:string;value?:string}) => [x.name, x.value ?? '']));
  assert.equal(attrs['data-v-demo'], '');
  assert.equal(attrs.role, 'img');
  assert.equal(attrs['aria-label'], 'Logo');
  assert.doesNotMatch(mark.code, /data-v-demo|aria-label="Logo"|role="img"/);
  assert.match(mark.code, /aria-label="Inside"/);
  assert.match(mark.code, /id="clip"/);
  assert.match(mark.code, /url\(#clip\)/);
  assert.match(mark.code, /viewBox="0 0 20 20"/);
  assert.equal(page.summary.editableVerification.embeddedSvgIds, 1);
  assert.equal(page.summary.editableVerification.missingNativeIds, 1);
});

test('grouped controls retain passive label and field attributes without forwarding event handlers', () => {
  const page = compile('<form><div class="wrap" lang="en"><label for="mail" title="Contact">Email</label><input type="email" id="mail" aria-describedby="hint" autocomplete="email" onclick="bad()"><small id="hint">Hint</small></div><button type="submit">Send</button></form>');
  const layout = JSON.stringify(page.content.find(item => item.name === 'form')?.settings.pixflowHtmlGroupedLayout);
  assert.match(layout, /"lang":"en"/);
  assert.match(layout, /"title":"Contact"/);
  assert.match(layout, /"aria-describedby":"hint"/);
  assert.doesNotMatch(layout, /onclick|bad\(/);
});

const inertUpload = { sourceEvidence: { renderedSnapshot: { captureMode: 'script-disabled-import' } } };

test('a state class on embedded artwork does not duplicate another native component state', () => {
  const result = compile(`<style>.tile {opacity:0} .tile.on {opacity:1}
    .chart g.on {fill:blue}</style>
    <main><div class="tile">Welcome</div><svg class="chart" viewBox="0 0 1 1">
    <g class="on"><circle r="1"/></g></svg></main>
    <script>document.querySelector('.tile').classList.add('on')</script>`, inertUpload);
  assert.doesNotMatch(result.pageSettings.customCss, /\.tile\.on\s*\{[^}]*opacity:/);
  assert.match(result.pageSettings.customCss, /\.chart g\.on/);
});

test('reduced motion keeps its base reset without overriding an editable active selector', () => {
  const result = compile(`<style>.tile { opacity:0 } .tile.shown {opacity:.8}
    @media (prefers-reduced-motion:reduce){.tile {opacity:1;transition:none!important}}
    </style><main><div class="tile">Example</div></main>
    <script>document.querySelector('.tile').classList.add('shown')</script>`, inertUpload);
  const css = result.pageSettings.customCss;
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /\.tile:not\(:where\(\.tile\.shown\)\)/);
  assert.doesNotMatch(css, /\.tile\.shown\s*\{[^}]*opacity/);
  assert.match(css, /transition:\s*none\s*!important/);
});

test('a class toggled on the document is not a native element selector owner', () => {
  const result = compile(`<style>.ready .banner .intro {opacity:1;transform:none}</style>
  <section class="banner"><p class="intro">Intro</p></section>
  <script>document.body.classList.add('ready')</script>`, inertUpload);
  const text = result.globalClasses.find(c => c.name === 'intro');
  assert.match(text.settings._cssCustom, /\.ready \.banner %root%\s*\{[^}]*opacity:\s*1/);
  assert.ok(!result.globalClasses.some(c => c.name === 'ready'));
});

test('nested class rules in scripted imports have one editable owner and retain motion overrides', () => {
  const result = compile(`<style>
    .measure .track i {display:block;width:var(--amount, 12%);opacity:.7}
    .measure h3 .symbol {padding:0 .15em}
    .heading span i {font-style:normal;transform:translateY(100%)}
    .active .heading span i {transform:none}
  </style><section class="measure"><h3 class="heading"><span><i>Name</i></span><span class="symbol">*</span></h3>
  <div class="track"><i>Progress</i></div></section>
  <script>document.body.classList.add('active');document.querySelector('.track').style.setProperty('--amount', '46%')</script>`, inertUpload);
  const measure = result.globalClasses.find(c => c.name === 'measure');
  const track = measure.selectors?.find(s => s.selector === '.track i');
  assert.equal(track?.settings._display, 'block');
  assert.match(track.settings._width, /^var\(--amount,\s*12%\)$/);
  assert.equal(track.settings._opacity, '.7');
  assert.equal(measure.selectors.find(s => s.selector === 'h3 .symbol')?.settings._padding.left, '.15em');
  const heading = result.globalClasses.find(c => c.name === 'heading');
  assert.equal(heading.selectors?.find(s => s.selector === 'span i')?.settings._typography?.['font-style'], 'normal');
  assert.match(heading.settings._cssCustom, /translateY\(100%\)/);
  for (const c of result.globalClasses) assert.doesNotMatch(c.settings._cssCustom || '', /width:\s*var\(--amount|padding:\s*0 .15em/);
  assert.equal(result.styleOwnershipReport.declarations.find(s => s.selector === '.measure .track i' && s.property === 'width')?.ownerId, measure.id);
});

test('a scripted variant can independently style itself and its text child', () => {
  const result = compile(`<style>
    .notice {color:#111}
    .notice.highlight {color:#eee}
    .notice.highlight em {color:#222}
    .notice.highlight strong {color:#ddd}
  </style><section class="notice"><em>Time</em><strong>Closed</strong></section>
  <script>document.querySelector('.notice').classList.toggle('highlight')</script>`, inertUpload);
  const owner = result.globalClasses.find(c => c.name === 'notice');
  for (const [suffix, color] of [['', '#eee'], [' em', '#222'], [' strong', '#ddd']]) {
    const selector = '&.highlight' + suffix;
    const variant = owner.selectors?.find(s => s.selector === selector);
    assert.equal(variant?.settings._typography?.color?.raw, color, selector);
    const proof = result.styleOwnershipReport.declarations.find(row => row.selector === '.notice.highlight' + suffix);
    assert.equal(proof?.control, 'selectors[' + selector + ']._typography');
  }
  assert.doesNotMatch(owner.settings._cssCustom || '', /color:/);
  assert.doesNotMatch(result.pageSettings?.customCss || '', /\.notice\.highlight(?:\s+\w+)?\s*\{[^}]*color:/);
});

test('scripted class variants use editable native selectors without freezing the initial state', () => {
  const result = compile(`<style>
    .item {opacity:0;transform:translateY(18px)}
    .item.ready {opacity:1;transform:translateY(0);clip-path:inset(0)}
    .item.bright {background-color:#fff}
    .item.first {color:red} .item.second {color:blue}
    @media (min-width:801px) {.item.ready {width:75%}}
  </style><section><div class="item">Title</div></section>
  <script>document.querySelector('.item').classList.add('ready')</script>`, inertUpload);
  const item = result.globalClasses.find(c => c.name === 'item');
  const variants = new Map(item.selectors?.map(row => [row.selector, row.settings]));
  assert.equal(variants.get('&.ready')?._opacity, '1');
  assert.ok(variants.get('&.ready')?._transform);
  assert.ok(variants.get('&.bright')?._background?.color);
  assert.match(item.settings._cssCustom, /clip-path:\s*inset\(0\)/);
  assert.match(item.settings._cssCustom, /color:\s*red;[\s\S]*color:\s*blue;/);
  assert.doesNotMatch(item.settings._cssCustom, /opacity:\s*1;/);
  assert.doesNotMatch(result.pageSettings?.customCss || '', /\.item\.ready\s*\{[^}]*opacity:/);
  const proof = result.styleOwnershipReport.declarations.find(row => row.selector === '.item.ready' && row.property === 'opacity');
  assert.equal(proof?.ownerId, item.id);
  assert.equal(proof?.control, 'selectors[&.ready]._opacity');
  assert.match(JSON.stringify(result), /801px/);
});
test('capture-only individual transform resets do not require CSS when nothing sets those axes', () => {
  const page = compile('<div id="tile" style="translate:none;rotate:none;scale:none;transform:translateX(10px)">Card</div>', inertUpload);
  const settings = page.content.find(x => x.settings._cssId === 'tile')?.settings;
  assert.ok(settings._transform);
  assert.doesNotMatch(settings._cssCustom || '', /(?:translate|rotate|scale):\s*none/);
  const competing = compile('<style>.tile:hover{rotate:40deg}</style><div class="tile" id="test" style="rotate:none">Card</div>', inertUpload);
  assert.match(competing.content.find(x => x.settings._cssId === 'test')?.settings._cssCustom || '', /rotate:\s*none/);
});

test('repeated inline declarations move to the original class controls only for identical consumers', () => {
  const html = '<section><div class="tile" style="padding:12px;opacity:.5">One</div><div class="tile" style="padding:12px;opacity:.9">Two</div></section>';
  const page = compile(html, inertUpload);
  const tile = page.globalClasses.find(item => item.name === 'tile');
  assert.match(tile?.settings._padding?.top || '', /^(?:12px|var\(--[\w-]+,\s*12px\))$/);
  const items = page.content.filter(item => item.settings._cssGlobalClasses?.includes(tile?.id));
  assert.equal(items.length, 2);
  assert.ok(items.every(item => !item.settings._padding && item.settings._opacity));
  const mixed = compile(html.replace('</section>', '<div class="tile">Three</div></section>'), inertUpload);
  assert.equal(mixed.globalClasses.find(item => item.name === 'tile')?.settings._padding, undefined);
  const conditional = compile('<style>@media(max-width:600px){.tile{padding:0}}</style>' + html, inertUpload);
  assert.equal(conditional.globalClasses.find(item => item.name === 'tile')?.settings._padding, undefined);
});

test('editable CSS audit identifies owner and reason without retaining CSS values', () => {
  const findings: Array<{ ownerId: string; reason: string }> = [];
  const audit = auditPixflowEditableCssControls({
    content: [{ id: 'cta', settings: { _cssId: 'offer', _cssCustom: '#offer { color: red; --brand: secret; }' } }],
    globalClasses: [{ id: 'card', name: 'feature', settings: { _cssCustom: [
      '.feature { padding: 1rem; color: red !important; }',
      '.feature:hover { color: blue; }',
      '@media (min-width: 600px) { .feature { margin: 1rem; } }',
    ].join('\n') } }],
  }, (entry: { ownerId: string; reason: string }) => findings.push(entry));
  assert.equal(audit.elementCustomCss, 1);
  assert.equal(audit.nativeCssCandidates, 2);
  assert.equal(audit.customCssReasons.customProperty, 1);
  assert.equal(audit.customCssReasons.priority, 1);
  assert.equal(audit.customCssReasons.contextualSelector, 1);
  assert.equal(audit.customCssReasons.conditional, 1);
  assert.deepEqual(findings.filter(item => item.reason === 'nativeCandidate').map(item => item.ownerId), ['cta', 'card']);
  assert.doesNotMatch(JSON.stringify(findings), /secret/);
});

test('an unrelated utility or absent widget does not force capture transform resets onto every element', () => {
  const page = compile('<style>.spin { rotate: 40deg } .widget * { scale: 2 } .shift:hover { translate: 20px }</style>'
    + '<div id="unrelated" style="rotate:none;scale:none;translate:none">A</div>'
    + '<div class="spin shift" id="active" style="rotate:none;translate:none">B</div>', inertUpload);
  const css = (id: string) => page.content.find(x => x.settings._cssId === id)?.settings._cssCustom || '';
  assert.doesNotMatch(css('unrelated'), /(?:translate|rotate|scale):\s*none/);
  assert.match(css('active'), /rotate:\s*none/);
  assert.match(css('active'), /translate:\s*none/);
  const descendant = compile('<style>.widget * { scale: 2 }</style><div class="widget"><div id="kid" style="scale:none">Card</div></div>', inertUpload);
  assert.match(descendant.content.find(x => x.settings._cssId === 'kid')?.settings._cssCustom || '', /scale:\s*none/);
});

test('saved media surfaces retain their own tag, dimensions, classes, IDs and passive attributes', () => {
  const page = compile('<style>.stage { position: relative }</style><main><canvas class="stage" data-engine="drawing" width="640" height="300" id="chart"></canvas><picture data-view="photo"><source data-format="wide" media="(min-width: 600px)" srcset="./pixflow-import/1.jpg"><img id="portrait" draggable="false" src="./pixflow-import/2.jpg" alt="Work"></picture></main>', inertUpload);
  const stage = page.content.find(e => e.settings._cssId === 'chart');
  assert.equal(stage?.settings.customTag, 'canvas');
  assert.ok(stage.settings._cssGlobalClasses.includes(page.globalClasses.find(c => c.name === 'stage').id));
  assert.equal(stage.settings._attributes.find(a => a.name === 'width').value, '640');
  const picture = page.content.find(e => e.settings.customTag === 'picture');
  const children = page.content.filter(e => e.parent === picture?.id);
  assert.equal(children[0]?.settings.customTag, 'source');
  assert.equal(children[0].settings._attributes.find(a => a.name === 'srcset').value, './pixflow-import/1.jpg');
  assert.equal(children[1].name, 'image');
  assert.equal(children[1].settings._cssId, 'portrait');
  assert.equal(page.summary.editableVerification.unmatchedAttributes, 0);
  assert.equal(page.summary.editableVerification.canvasCount, 1);
  assert.equal(page.summary.editableVerification.requiresReview, true);
});

test('saved split text keeps passive attributes on the editable child, including nested masks', () => {
  const page = compile('<h2><span><div aria-hidden="true" id="word">Title</div></span></h2><p aria-label="Body"><div aria-hidden="true" id="bodyword">Body</div></p>', inertUpload);
  for (const id of ['word', 'bodyword']) {
    const part = page.content.find(e => e.settings._cssId === id);
    assert.equal(part.settings._attributes.find(a => a.name === 'aria-hidden').value, 'true');
    assert.ok(part.settings.text);
  }
  assert.equal(page.summary.editableVerification.missingNativeIds, 0);
});

test('qualified ID rules retain tag specificity and data-state selectors in Bricks controls', () => {
  const page = compile('<style>section#intro .lead {padding-top:3rem} #intro[data-tone="dark"] .lead {opacity:0.8} #intro .lead:hover {color:#abcdef}</style><section id="intro" data-tone="dark"><p class="lead">Hello</p></section>', inertUpload);
  const e = page.content.find(e => e.settings._cssId === 'intro');
  const selectors = new Map(e.selectors?.map(row => [row.selector,row.settings]));
  assert.equal(selectors.get('&:is(section) .lead')?._padding?.top, '3rem');
  assert.equal(selectors.get('&[data-tone="dark"] .lead')?._opacity, '0.8');
  assert.ok(selectors.get('.lead:hover')?._typography?.color);
  assert.doesNotMatch(e.settings._cssCustom || '', /padding-top|opacity|color/);
});

test('an initially plain imported field can acquire a native ID and attributes after insertion', () => {
  const page = compile('<form><label>Name <input name="name" required></label><button>Send</button></form>', inertUpload);
  const form = page.content.find(n => n.name === 'form');
  assert.equal(form.settings.fields[0].sourceId, undefined);
  assert.equal(form.settings.fields[0].sourceAttributes, undefined);
  assert.equal(form.settings.pixflowHtmlImportedFields, true);
});

test('verification recognizes the saved field ID for a standalone input outside a source form', () => {
  const page = compile('<section><input id="booking-date" name="arrival" type="date"></section>', inertUpload);
  assert.equal(page.content.find(n => n.name === 'form')?.settings.fields[0].sourceId, 'booking-date');
  assert.equal(page.summary.editableVerification.fieldControlIds, 1);
  assert.equal(page.summary.editableVerification.missingNativeIds, 1);
});

test('the imported field retains its ID and safe attributes independently of the form', () => {
  const page = compile('<form id="contact"><input id="email" type="email" aria-label="Email" data-example="test" onclick="bad()"><button>Send</button></form>', inertUpload);
  const form = page.content.find(e => e.name === 'form');
  assert.equal(form.settings._cssId, 'contact');
  assert.equal(form.settings.fields[0].sourceId, 'email');
  assert.equal(page.summary.editableVerification.fieldControlIds, 1);
  assert.equal(form.settings.fields[0].sourceAttributes.find(a => a.name === 'data-example').value, 'test');
  assert.ok(!JSON.stringify(form.settings.fields[0]).includes('onclick'));
});

test('shared inline effects belong to the authored class only when all members match', () => {
  const result = compile('<main><div class="step" style="--delay: .3s">A</div><div class="step" style="--delay: .3s">B</div><div class="panel" style="--paint: blue">C</div><div class="panel">D</div></main>', inertUpload);
  const step = result.globalClasses.find(c => c.name === 'step');
  assert.match(step?.settings?._cssCustom || '', /--delay:\s*\.3s/);
  assert.equal(result.content.filter(n => n.settings._cssCustom?.includes('--delay')).length, 0);
  assert.ok(!result.globalClasses.find(c => c.name === 'panel')?.settings?._cssCustom?.includes('--paint'));
  assert.ok(result.content.some(n => n.settings._cssCustom?.includes('--paint')));
});

test('native responsive pictures retain state-qualified ancestor image controls', () => {
  const result = compile('<style>[data-motion="pan"]:not(.paused){overflow:hidden}[data-motion="pan"]:not(.paused) img{position:absolute;top:50%;left:50%;height:120%;width:auto;object-fit:cover}</style><main><div class="frame" data-motion="pan"><picture><source type="image/webp" srcset="./pixflow-import/1.webp"><img src="./pixflow-import/2.jpg"></picture></div><div class="frame">Static</div></main>', inertUpload);
  const frame = result.globalClasses.find(c => c.name === 'frame');
  const native = frame?.selectors?.find(item => item.selector === '&[data-motion="pan"]:not(.paused) img')?.settings;
  assert.equal(native?._position, 'absolute');
  assert.equal(native?._height, '120%');
  assert.equal(native?._objectFit, 'cover');
  assert.ok(!frame.settings._height);
  assert.equal(frame.selectors.find(item => item.selector === '&[data-motion="pan"]:not(.paused)')?.settings._overflow, 'hidden');
  const source = result.content.find(e => e.settings.customTag === 'source');
  assert.equal(source.settings._attributes.filter(a => a.name === 'type').length, 1);
});

test('arbitrary utility selectors do not suppress matching inline reset controls', () => {
  const page = compile('<style>.scale-\\[1\\.2\\] {scale:1.2}</style><main><div id="match" class="scale-[1.2]" style="scale:none">A</div><div id="other" style="scale:none">B</div></main>', inertUpload);
  const element = (id: string) => page.content.find(e => e.settings._cssId === id);
  assert.match(element('match').settings._cssCustom || page.globalClasses.find(c => c.name === 'scale-[1.2]')?.settings?._cssCustom || '', /scale:\s*none/);
  assert.doesNotMatch(element('other').settings._cssCustom || '', /scale:\s*none/);
});

test('frozen class descendants keep native control selectors with mixed effect CSS', () => {
  const result = compile('<style>.lead .description[data-v-post] {padding-top:2rem; color:#ff1122;clip-path:inset(0)} .lead[data-muted] {opacity:.6}</style><section class="lead" data-muted><p class="description" data-v-post>Text</p></section>', inertUpload);
  const lead = result.globalClasses.find(c => c.name === 'lead');
  assert.ok(result.globalClasses.some(c => c.selectors?.some(item => item.settings._padding?.top === '2rem')));
  assert.ok(lead.selectors?.some(item => item.selector === '&[data-muted]' && item.settings._opacity === '.6'));
  assert.ok(JSON.stringify(result).includes('clip-path'));
});

test('frozen file references preserve passive SVG details without converting to stock icons', () => {
  const result = compile('<div><svg width="16" height="16" viewBox="0 0 16 16"><path data-v-1234="" d="M0 1L3 3"></path></svg></div>', inertUpload);
  assert.match(result.content.find(item => item.name === 'svg')?.settings.code || '', /data-v-1234/);
});
test('inert archived frame anchors have no remote source or executable content', () => {
  const result = compile('<main><iframe id="embed" role="presentation" aria-hidden="true" src="cid:archive" style="display:none!important"></iframe></main>', inertUpload);
  const e = result.content.find(item => item.settings._cssId === 'embed');
  assert.equal(e?.name, 'div');
  assert.equal(e.settings._display, 'none');
  assert.doesNotMatch(JSON.stringify(e.settings), /cid:|iframe/);
});
test('capture-only form rows keep their field slots and disclosure links', () => {
  const result = compile('<form><div class="row" data-ui="address" style="opacity:0;transform:matrix(1,0,0,1,0,-50)"><input id="addr" name="street" type="text"></div><div class="terms"><a href="/terms" title="Read terms">Terms</a></div><button type="submit" data-ui="action">Send</button></form>', inertUpload);
  const form = result.content.find(n => n.name === 'form');
  const layout = form.settings.pixflowHtmlGroupedLayout;
  assert.ok(layout?.nodes.some(n => n.attrs?.['data-ui'] === 'address'));
  assert.ok(layout.nodes.some(n => n.part === 'submit' && n.attrs['data-ui'] === 'action'));
  assert.ok(JSON.stringify(layout.nodes).includes('Read terms'));
});

test('competing scoped states keep the source order when moving a rule would hide the page', () => {
  const result = compile('<style>.panel[data-v-a] {opacity:0;overflow:hidden}.panel.ready[data-v-a] {opacity:1}</style><main><div class="panel ready" data-v-a>Welcome</div></main>', inertUpload);
  const panel = result.globalClasses.find(c => c.name === 'panel');
  const css = panel?.settings?._cssCustom || '';
  assert.match(css, /opacity:\s*0;[\s\S]*opacity:\s*1;/);
  assert.ok(!panel.selectors?.some(s => s.settings._opacity === '0'));
});

test('an SVG stripped of its last attribute remains a Bricks-compatible SVG opening tag', () => {
  const page = compile('<div><svg class="mark" id="brand"><use xlink:href="#symbol"></use></svg></div>', inertUpload);
  const e = page.content.find(n => n.settings._cssId === 'brand');
  assert.equal(e?.name, 'svg');
  assert.match(e.settings.code, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg">/);
  assert.match(e.settings.code, /href="#symbol"/);
});

test('a saved form with a separate link action keeps its wrapper and actionable text', () => {
  const result = compile('<form><input name="term" data-v-aaa><div class="go" data-v-aaa><a data-v-aaa href="/search?q"><span data-v-aaa style="opacity: 1;">Search</span></a></div></form>', inertUpload);
  const form = result.content.find(n => n.name === 'form');
  const nodes = form.settings.pixflowHtmlGroupedLayout?.nodes;
  const action = nodes?.find(n => n.tag === 'div')?.children?.[0];
  assert.equal(action?.attrs?.href, '/search?q');
  assert.equal(action.children[0].children[0], 'Search');
  assert.ok(form.settings.pixflowHtmlHideGeneratedSubmit);
});
test('zero-depth translations use editable Bricks axes without flattening 3D transforms', () => {
  const result = compile('<style>#outer .slide{transform:translate3d(15%, 12px, 0px)} #outer .card{transform:translate3d(0, 0, 40px)}</style><div id="outer"><div class="slide">Slide</div><div class="card">Depth</div></div>', inertUpload);
  const root = result.content.find(n => n.settings._cssId === 'outer');
  assert.ok(root.selectors?.some(s => s.settings._transform?.translateX === '15%' && s.settings._transform.translateY === '12px'));
  assert.match(root.settings._cssCustom || '', /40px/);
});

test('verifies scoped document language variants and rewritten class aliases against their emitted CSS', () => {
  const result = compile('<style>html:lang(ar){direction:rtl} .-banner .-active .box{background:none;transition:0.3s}</style><main class="-banner"><section class="-active"><div class="box">Text</div></section></main>', inertUpload);
  assert.match(result.pageSettings.customCss, /#brx-content:lang\(ar\)/);
  assert.equal(result.styleOwnershipReport.silentLossCount, 0, JSON.stringify(result.styleOwnershipReport.errors));
});

test('responsive body typography is verified against the isolated page foundation rule', () => {
  const result = compile('<style>html {font-size:10px} @media only screen and (max-width:599px){body{font-size:4rem}} @media only screen and (min-width:600px){body{font-size:2rem}}</style><main><h1>Headline</h1></main>', {
    ...inertUpload, conversionPolicy: { sourceContract: 'editable-html-empty-document', generationScope: 'full_page', conversionProfile: 'uploaded_html' },
  });
  assert.match(result.pageSettings.customCss, /#brx-content\.pixflow-generated-page\s*\{\s*font-size:\s*4rem;/);
  assert.equal(result.styleOwnershipReport.silentLossCount, 0, JSON.stringify(result.styleOwnershipReport.errors));
});

test('plain breaks and non-breaking spaces stay inside one editable text control per authored run', () => {
  const html = `<!doctype html><main><section>
    <h1>text<br>text</h1><p>text&nbsp;text</p><span>text<br>text</span>
    <h2><span>First<br>line</span><span>Next&nbsp;word</span></h2>
    <p><span>One&nbsp;two<br>three</span></p>
  </section></main>`;
  for (const input of [html, preparePixflowEditableHtmlEvidenceSource(html).sourceHtml]) {
    const result = compile(input);
    const values = result.content.filter(n => n.settings.text).map(n => [n.name, n.settings.text]);
    assert.deepEqual(values, [
      ['heading', 'text<br>text'], ['text-basic', 'text&nbsp;text'], ['text-basic', 'text<br>text'],
      ['heading', 'First<br>line'], ['heading', 'Next&nbsp;word'], ['text-basic', 'One&nbsp;two<br>three'],
    ]);
    assert.equal(result.summary.editableVerification.requiresReview, false);
    assert.equal(result.content.some(n => n.name === 'html'), false);
  }
});

test('editable text preserves nested spans as separately owned Bricks controls on empty and existing canvases', () => {
  for (const sourceContract of ['editable-html-empty-document', 'editable-html-import']) {
    const result = compile(`<!doctype html><main><section>
      <h1><span>Text</span><span>Text 2</span></h1>
      <p><span>One</span><span>Two</span></p>
      <h3 id="title">Start <span id="segment" data-index="2"><i>here</i></span><br><span>End</span></h3>
      <span><span>A</span><span>B</span></span>
      <h4>Plain heading</h4>
    </section></main>`, { sourceContract, conversionPolicy: { sourceContract,
      generationScope: sourceContract === 'editable-html-import' ? 'section' : 'full_page' } });
    const nodes = result.content;
    const children = (parent: any) => parent.children.map((id: string) => nodes.find(n => n.id === id));
    for (const [tag, words] of [['h1', ['Text', 'Text 2']], ['p', ['One', 'Two']], ['span', ['A', 'B']]] as const) {
      const root = nodes.find(n => n.name === 'div' && n.settings.customTag === tag && n.children.length === 2);
      assert.ok(root, tag);
      assert.equal(root.settings.tag, 'custom');
      assert.equal(root.settings.text, undefined);
      assert.deepEqual(children(root).map(n => [n.parent, n.name, n.settings.customTag || n.settings.tag, n.settings.text]),
        words.map(word => [root.id, tag === 'h1' ? 'heading' : 'text-basic', 'span', word]));
    }
    const title = nodes.find(n => n.settings._cssId === 'title');
    assert.equal(title.settings.customTag, 'h3');
    const [prefix, segment, lineBreak, end] = children(title);
    assert.equal(prefix.settings.text, 'Start&#32;');
    assert.equal(segment.settings._cssId, 'segment');
    assert.ok(segment.settings._attributes.some(a => a.name === 'data-index' && a.value === '2'));
    assert.equal(children(segment)[0].settings.text, 'here');
    assert.equal(children(segment)[0].settings.customTag, 'i');
    if (sourceContract === 'editable-html-empty-document') {
      assert.match(result.themeStylePayload.settings.css.stylesheet, /:where\(span\.brxe-div,[^)]*\) \{ display: inline; \}/);
      assert.match(result.themeStylePayload.settings.css.stylesheet, /#brx-content\.pixflow-generated-page\.bricks-draggable-root [^{}]*> \.brxe-html \{ display: inline; \}/);
    }
    assert.equal(lineBreak.settings.html, '<br>');
    assert.equal(end.settings.text, 'End');
    assert.ok(nodes.some(n => n.name === 'heading' && n.settings.tag === 'h4' && n.settings.text === 'Plain heading'));
    assert.ok(!nodes.some(n => /<span\b/i.test(n.settings.text ?? '')));
    assert.equal(result.summary.editableVerification.embeddedTextElements, 0);
  }
});

test('saved animated paragraphs and nested heading masks expose styled fragments as editable nodes', () => {
  const result = compile('<style>.word{letter-spacing:1px}</style><main><h2><div class="mask"><p><span class="sr-only">Brief</span><span class="line" style="opacity:1"><span class="word" style="display:inline-block">Brief</span></span></p></div></h2><p><span class="word" style="opacity:0.5">Hello</span> <span class="word" style="opacity:1">world</span></p></main>', inertUpload);
  const leaves = result.content.filter(n => n.settings?.text);
  assert.ok(!leaves.some(n => /<(?:span|div|p)\b/.test(n.settings.text)));
  assert.ok(leaves.some(n => n.name === 'text-basic' && n.settings.text === 'Hello' && n.settings._opacity === '0.5'));
  assert.ok(leaves.some(n => n.name === 'heading' && n.settings.text === 'Brief' && n.settings._display === 'inline-block'));
  assert.equal(result.globalClasses.filter(n => n.name === 'word').length, 1);
});

test('saved paragraphs retain the editable class of single inline children and counters', () => {
  const result = compile('<style>.counter { color:red; }</style><main><p>0<span class="counter">42</span></p><p><span class="counter">38</span></p></main>', inertUpload);
  const cls = result.globalClasses.find(n => n.name === 'counter');
  const leaves = result.content.filter(e => e.settings._cssGlobalClasses?.includes(cls?.id));
  assert.deepEqual(leaves.map(n => n.settings.text), ['42', '38']);
  assert.ok(result.content.some(n => n.settings.text === '0'));
});

function compileMeasuredDocument(source: string) {
  return compile(source, {
    sourceEvidence: { renderedSnapshot: { captureMode: 'script-disabled-import', available: true } },
    conversionPolicy: { sourceContract: 'editable-html-empty-document', generationScope: 'full_page', conversionProfile: 'uploaded_html' },
  });
}

test('ordinary mobile-first type utilities yield to subsequent native font-size edits', () => {
  const r = compileMeasuredDocument(String.raw`<html><style>.base{font-size:14px}
    @media (min-width: 640px){.sm\:title{font-size:1.75rem;line-height:1.2}}
    @media (min-width: 960px){.lg\:title{font-size:3rem}}
    @media (min-width: 1024px){.forced{font-size:4rem!important}}
    </style><body><section><h2 class="base sm:title lg:title">Studio</h2><p class="forced">Fixed</p></section></body></html>`);
  const css = r.globalClasses.map(c => c.settings._cssCustom || '').join('\n');
  assert.match(css, /font-size:\s*1\.75rem/);
  assert.doesNotMatch(css, /(?:1\.75rem|3rem|1\.2)\s*!important/);
  assert.match(css, /4rem\s*!important/);
  assert.doesNotMatch(r.pageSettings.customCss || '', /#brx-content\s+\S+title\S*\s*\{[^}]*font-size/);
});

test('a leading icon component never becomes markup in a heading or paragraph text control', () => {
  const result = compileMeasuredDocument(
    '<html><body><section><h4><iconify-icon icon="solar:map-linear"></iconify-icon> Venue</h4>' +
    '<p><iconify-icon icon="solar:clock-linear"></iconify-icon> Hours</p></section></body></html>',
  );
  assert.equal(result.content.some(item => item.settings.text?.includes('<iconify-icon')), false);
  for (const tag of ['h4', 'p']) {
    const parent = result.content.find(item => item.settings.customTag === tag);
    assert.equal(parent?.name, 'div');
    assert.equal(parent.children.length, 2);
  }
});

test('an unresolved standalone icon keeps its authored bottom margin without an extra text baseline', () => {
  const r = compileMeasuredDocument('<html><style>.space{margin-bottom:20px}</style><body><section><iconify-icon class="space" id="before" icon="solar:absent"></iconify-icon><h2>Heading</h2><p><iconify-icon id="inline" class="space" icon="solar:absent"></iconify-icon> Document</p></section></body></html>');
  const slot = r.content.find(n => n.settings._cssId === 'before');
  assert.equal(slot.settings._display, 'block');
  assert.equal(slot.settings._width, 'fit-content');
  assert.equal(r.content.find(n => n.settings._cssId === 'inline').settings._display, 'inline-block');
});

test('an unavailable icon component keeps its name and inline footprint without inventing artwork', () => {
  const result = compileMeasuredDocument(
    '<html><body><section><iconify-icon icon="solar:unknown-linear" id="glyph" aria-label="Map"></iconify-icon>' +
    '<h3>Find us</h3></section></body></html>',
  );
  const slot = result.content.find(item => item.settings._cssId === 'glyph');
  assert.ok(slot);
  assert.equal(slot.settings.customTag, 'span');
  assert.equal(slot.settings._display, 'inline-block');
  assert.equal(slot.settings._attributes.find(a => a.name === 'icon').value, 'solar:unknown-linear');
  assert.equal(slot.settings._attributes.find(a => a.name === 'aria-label').value, 'Map');
  assert.equal(result.summary.editableVerification.unresolvedIcons, 1);
  assert.equal(result.summary.editableVerification.requiresReview, true);
});

test('a video that depends on its src for visibility cannot wait for intersection to gain that src', () => {
  const result = compileMeasuredDocument(
    '<html><head><style>.demo video{display:none}.demo video[src]{display:block}</style></head><body>' +
    '<section class="demo"><video id="demo" src="https://example.com/movie.mp4" preload="metadata"></video></section>' +
    '<section><video id="plain" src="https://example.com/other.mp4"></video></section></body></html>',
  );
  const video = result.content.find(item => item.settings._cssId === 'demo');
  assert.equal(video?.name, 'video');
  assert.equal(video.settings.disableLazyLoad, true);
  assert.equal(video.settings.filePreload, 'metadata');
  assert.equal(result.content.find(item => item.settings._cssId === 'plain')?.settings.disableLazyLoad, undefined);
});

test('generated text around an editable link counter avoids author rules that hide spans', () => {
  const result = compileMeasuredDocument(
    '<html><head><style>nav .tools span{opacity:.55}@media(max-width:700px){nav .tools span{display:none}}</style></head>' +
    '<body><nav><div class="tools"><span>Profile</span><a href="#list">Items (<b id="total">3</b>)</a></div></nav></body></html>',
  );
  const counter = result.content.find(item => item.settings._cssId === 'total');
  assert.ok(counter);
  const leaves = result.content.filter(item => item.parent === counter.parent && item.id !== counter.id);
  assert.deepEqual(leaves.map(item => item.settings.text), ['Items (', ')']);
  for (const leaf of leaves) {
    assert.equal(leaf.settings.tag, 'div');
    assert.equal(leaf.settings._display, 'inline');
  }
  assert.equal(result.content.find(item => item.settings.text === 'Profile')?.settings.tag, 'span');
});

test('measured imports with scripts keep picture sources and the fallback image individually editable', () => {
  const result = compileMeasuredDocument(
    '<html><body><section><picture><source media="(max-width:640px)" srcset="https://example.com/sm.jpg">' +
    '<img id="feature-image" src="https://example.com/lg.jpg" alt="Riverside"></picture></section>' +
    '<script>document.querySelector("picture")</script></body></html>',
  );
  const picture = result.content.find(item => item.settings.customTag === 'picture');
  assert.ok(picture);
  const children = result.content.filter(item => item.parent === picture.id);
  assert.equal(children[0].settings.customTag, 'source');
  assert.equal(children[0].settings._attributes.find(attr => attr.name === 'media').value, '(max-width:640px)');
  assert.equal(children[1].name, 'image');
  assert.equal(children[1].settings._cssId, 'feature-image');
  assert.equal(children[1].settings.altText, 'Riverside');
});

test('a script-populated drawing surface keeps its authored element ID and native canvas tag', () => {
  const r = compileMeasuredDocument('<html><body><section><canvas id="graphic" width="420" data-color="ocean"></canvas></section><script>document.getElementById("graphic").getContext("2d");</script></body></html>');
  const node = r.content.find(n => n.settings._cssId === 'graphic');
  assert.equal(node?.settings.customTag, 'canvas');
  assert.equal(node.settings._attributes.find(a => a.name === 'data-color').value, 'ocean');
  assert.equal(node.settings._attributes.find(a => a.name === 'width').value, '420');
  assert.equal(r.summary.editableVerification.canvasCount, 1);
});

test('empty image slots targeted by a script retain a native ID and editable alternative text', () => {
  const r = compileMeasuredDocument('<html><body><section><img id="feature" decoding="async" alt="Portrait"></section><script>const p=document.getElementById("feature");p.src="./portrait.webp"</script></body></html>');
  const n = r.content.find(n => n.settings._cssId === 'feature');
  assert.equal(n?.settings.customTag, 'img');
  assert.equal(n.settings._attributes.find(a => a.name === 'alt').value, 'Portrait');
  assert.equal(n.settings._attributes.find(a => a.name === 'decoding').value, 'async');
  assert.ok(!n.settings._attributes.some(a => a.name === 'src'));
});

test('a script can distinguish an authored empty image source from an absent one', () => {
  const r = compileMeasuredDocument('<html><body><section><img id="feature" src="" alt="Preview"></section><script>const p=document.getElementById("feature");p.src="./preview.webp"</script></body></html>');
  const n = r.content.find(n => n.settings._cssId === 'feature');
  assert.equal(n.settings.customTag, 'img');
  // Bricks represents an empty attribute using a name-only row.
  assert.deepEqual(n.settings._attributes.filter(a => a.name === 'src').map(a => a.value ?? ''), ['']);
});

test('nested anchor text and trailing inline artwork remain separate editable children', () => {
  const r = compileMeasuredDocument('<html><body><section><a class="btn" href="#view"><span>Open</span></a><a class="btn" href="#view">View <b>→</b></a><div id="view">Example</div></section></body></html>');
  const children = r.content.filter(n => ['span', 'b'].includes(n.settings.customTag || n.settings.tag) && n.settings.text);
  assert.equal(r.content.some(n => /<(b|span)>/.test(n.settings.text || '')), false);
  assert.ok(children.some(n => n.settings.text === 'Open'));
  assert.ok(children.some(n => n.settings.text === '→'));
  for (const c of children.filter(n => ['Open', '→'].includes(n.settings.text))) {
    const link = r.content.find(n => n.id === c.parent);
    assert.equal(link?.settings.link?.useDynamicData, '#view');
  }
});

test('an icon-only form submission keeps its accessible label, geometry and native edit controls separate', () => {
  const convert = (path: string) => compileMeasuredDocument('<html><head><style>.action{display:flex}.glyph{font-size:18px}</style></head><body><section><form><input type="email"><button class="action" type="submit" aria-label="Subscribe"><svg class="glyph" width="1em" height="1em" viewBox="0 0 24 24"><g fill="none">' + path + '</g></svg></button></form></section></body></html>').content.find(n => n.name === 'form').settings;
  const s = convert('<path d="M1 4L7 5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path fill="currentColor" d="M2 3L5 2"/>');
  assert.equal(s.submitButtonText, '');
  assert.equal(s.submitButtonAriaLabel, 'Subscribe');
  const slot = s.pixflowHtmlGroupedLayout.nodes.find(n => n.part === 'submit');
  assert.equal(slot.glyph.paths[0].stroke, 'currentColor');
  assert.equal(slot.glyph.paths[0]['stroke-width'], '1.5');
  assert.equal(slot.glyph.paths[0].fill, 'none');
  assert.equal(slot.glyph.paths[1].fill, 'currentColor');
  assert.equal(slot.glyph.attrs['data-pixflow-form-class'], 'glyph');
  for (const invalid of ['<image href="https://example.invalid"/>', '<path stroke="url(#external)" d="M1 4"/>', '<path d="M2badData"/>']) {
    assert.ok(!convert(invalid).pixflowHtmlGroupedLayout.nodes.find(n => n.part === 'submit').glyph);
  }
});

test('a source submit class on an otherwise flat native form remains an editable layout slot', () => {
  const r = compileMeasuredDocument('<html><head><style>.primary{padding:16px 24px;background:#111;color:white;position:relative}.primary span{display:block}</style></head><body><section><form><input type="email"><button class="primary" type="submit"><span>Subscribe</span></button></form></section></body></html>');
  const f = r.content.find(n => n.name === 'form');
  assert.equal(f.settings.submitButtonText, 'Subscribe');
  assert.ok(f.settings.pixflowHtmlGroupedLayout);
  assert.match(JSON.stringify(f.settings.pixflowHtmlGroupedLayout), /primary/);
});

test('a native selector for a final inline-flex line must not be cancelled by a duplicated page display declaration', () => {
  const r = compileMeasuredDocument('<html><head><style>#features .entry{display:grid}#features .caption{display:inline-flex;gap:8px;font:500 11px/1 sans-serif}</style></head><body><section id="features"><a class="entry"><div><h3>One</h3><p>Two</p><span class="caption">Read <i>→</i></span></div></a></section></body></html>');
  const root = r.content.find(n => n.settings._cssId === 'features');
  assert.ok(root.selectors.some(s => s.selector.includes('span.caption:last-child') && s.settings._display === 'flex'));
  assert.doesNotMatch(r.pageSettings.customCss || '', /#brx-content #features \.caption\s*\{[^}]*display:\s*inline-flex/);
});

test('escaped utility selectors paint a pure gradient without relying on the lazy image loader', () => {
  const result = compileMeasuredDocument(String.raw `<html><style>.bg-\[spot\]{background-image:radial-gradient(ellipse at 68% 17%,rgba(77,126,83,.24),transparent 48%)}.bg-\[image\]{background-image:linear-gradient(black,transparent),url(./photo.jpg)}</style><body><section><div id="art" class="bg-[spot]"></div><div id="picture" class="bg-[image]"></div></section></body></html>`);
  assert.equal(result.content.find(n => n.settings._cssId === 'art')?.settings.disableLazyLoad, true);
  assert.equal(result.content.find(n => n.settings._cssId === 'picture')?.settings.disableLazyLoad, undefined);
});

test('inline photographs in a mixed heading stay editable and preserve the semantic heading', () => {
  const result = compileMeasuredDocument('<html><body><section><h2 id="intro">First <img src="https://example.com/still.jpg" id="scene" alt="Worker" class="cutaway"> then <em>next</em></h2></section></body></html>');
  const root = result.content.find(n => n.settings._cssId === 'intro');
  assert.equal(root?.settings.customTag, 'h2');
  assert.equal(root?.name, 'div');
  assert.equal(root.settings.text, undefined);
  const photo = result.content.find(n => n.settings._cssId === 'scene');
  assert.equal(photo?.name, 'image');
  assert.equal(photo.parent, root.id);
  assert.equal(photo.settings.altText, 'Worker');
  assert.ok(result.content.some(n => n.parent === root.id && n.settings.customTag === 'em' && n.settings.text === 'next'));
});

test('responsive inset resets keep later offsets on grouped descendants in source order', () => {
  const r = compileMeasuredDocument('<html><style>.scene picture{display:block;position:absolute;inset:0}.scene video{position:absolute;inset:0}@media(max-width:680px){.scene picture,.scene video{--size:80vw;inset:auto;top:calc(5vw + 12px);left:10%;width:var(--size)}}</style><body><section class="scene"><picture><img src="https://example.com/a.jpg" alt="Hill"></picture></section></body></html>');
  const css = r.pageSettings.customCss || '';
  for (const tag of ['picture', 'video']) {
    const blocks = [...css.matchAll(new RegExp('#brx-content \\.scene ' + tag + '\\s*\\{([^}]*)\\}', 'g'))].map(m => m[1]).join(';');
    assert.match(blocks, /inset:\s*auto/);
    assert.ok(blocks.lastIndexOf('top:') > blocks.lastIndexOf('inset:'), blocks);
    assert.ok(blocks.lastIndexOf('left:') > blocks.lastIndexOf('inset:'), blocks);
  }
});
