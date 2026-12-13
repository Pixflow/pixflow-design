import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  buildPixflowStyleOwnershipReport,
  formatBricksControlCss,
  extractPixflowCssClassNames,
  parsePixflowStylesheetDeclarations,
  topLevelStyleRules,
  replacePixflowCssClassSelector,
  resolvePixflowSimpleClassCascade,
} from '../html-to-bricks-style-ownership.mjs';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function buildBaseline(html: string, sourceContract?: string): Record<string, any> {
  const directory = mkdtempSync(join(tmpdir(), 'pixflow-style-ownership-'));
  temporaryDirectories.push(directory);
  const htmlFile = join(directory, 'index.html');
  writeFileSync(htmlFile, html);
  const bridgeModuleUrl = new URL('../bricks-handoff-cli.mjs', import.meta.url).href;
  const output = execFileSync(process.execPath, [
    '--input-type=module',
    '--eval',
    `const { buildPixflowStageBHtmlBaseline, normalizeStageBRootOnlyCustomCssForTest } = await import(${JSON.stringify(bridgeModuleUrl)});
     const baseline = await buildPixflowStageBHtmlBaseline({
       htmlFile: ${JSON.stringify(htmlFile)},
       plan: {
         sourceId: 'style-ownership-test',
         title: 'Style ownership test',
         conversionProfile: 'uploaded_html',
         conversionPolicy: { conversionProfile: 'uploaded_html', sourceContract: ${JSON.stringify(sourceContract)} },
       },
     });
     normalizeStageBRootOnlyCustomCssForTest(baseline);
     process.stdout.write(JSON.stringify(baseline));`,
  ], { encoding: 'utf8' });
  return JSON.parse(output);
}

function classByName(baseline: Record<string, any>, name: string): Record<string, any> {
  return baseline.globalClasses.find((item: Record<string, any>) => item.name === name);
}

describe('Pixflow HTML style ownership', () => {
  it('continues past escaped quote and bracket utilities to later responsive rules', () => {
    const css = String.raw`.font-\[\'Space_Grotesk\'\], .font-\[\'Instrument_Serif\'\] {font-family:'Space Grotesk';}
      @media (min-width: 640px) { .sm\:grid-cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); } }`;
    const declarations = parsePixflowStylesheetDeclarations(css);
    expect(declarations).toHaveLength(3);
    expect(declarations.at(-1)).toMatchObject({
      selector: String.raw`.sm\:grid-cols-2`, property: 'grid-template-columns', media: '(min-width: 640px)',
    });
    expect(topLevelStyleRules(css)).toContain(String.raw`.font-\[\'Space_Grotesk\'\]`);
  });

  it('does not credit another selector, media condition or class for a missing CSS declaration', () => {
    const report = buildPixflowStyleOwnershipReport({
      cssText: 'nav ul { display:flex } @media(max-width:900px){nav ul{display:none}} .ticker .label { white-space:nowrap }',
      sourceHtml: '<nav><ul></ul></nav><div class="ticker"><span class="label">News</span></div>',
      sourceClassIdByName: new Map([['ticker', 'ticker-id'], ['label', 'label-id']]),
      globalClasses: [{ id: 'ticker-id', name: 'ticker', settings: { _cssCustom: '%root% .other { white-space: nowrap; }' } }],
      pageSettings: { customCss: '#brx-content nav ul { display:flex } #brx-content .other { display:none }' },
    });
    expect(report.declarations.map(item => item.emitted)).toEqual([true, false, false]);
  });
  it('keeps a descendant selector out of the tag-qualified global class cascade', () => {
    const resolved = resolvePixflowSimpleClassCascade({ rules: [
      { selector: '.wordmark', index: 1, declarations: { 'font-size': '20px' } },
      { selector: 'nav .wordmark', index: 2, declarations: { 'font-size': '26px' } },
      { selector: 'div.wordmark', index: 3, declarations: { 'font-weight': '800' } },
    ] });
    expect(resolved.declarationsByClass.get('wordmark')).toEqual({ 'font-size': '20px', 'font-weight': '800' });
    const report = buildPixflowStyleOwnershipReport({
      cssText: '.wordmark {font-size:20px} nav .wordmark {font-size:26px}',
      cascadeDecisions: resolved.decisions,
    });
    expect(report.declarations[1]).toMatchObject({ selector: 'nav .wordmark', destination: 'scoped_class_css', emitted: false });
  });
  it('honors an authored ID selector and preserves a responsive paragraph on its source class', () => {
    const html = `<style>html,:host{line-height:1.5}#portrait{width:100%;height:100%;object-fit:cover;object-position:50% 0;will-change:transform}
      .intro .opening-copy{max-width:390px;font-size:19px;line-height:1.45}@media(max-width:767px){.intro .opening-copy{font-size:16px}}</style>
      <section class="hero"><div class="photo"><img id="portrait" data-credit="Studio" src="studio.webp"></div><div class="intro"><p class="opening-copy">Opening copy</p></div></section>`;
    const baseline = buildBaseline(html, 'editable-html-empty-document');
    const image = baseline.content.find((el: any) => el.name === 'image');
    const paragraph = baseline.content.find((el: any) => el.settings.text === 'Opening copy');
    expect(image.settings).toMatchObject({ _cssId: 'portrait', _width: '100%', _height: '100%', _objectFit: 'cover', _objectPosition: '50% 0' });
    expect(image.settings._attributes?.some((a: any) => a.name === 'id')).toBeFalsy();
    const openingCopy = classByName(baseline, 'opening-copy');
    expect(openingCopy.settings).toMatchObject({ _widthMax: '390px', _typography: { 'font-size': '19px', 'line-height': '1.45' } });
    expect(openingCopy.settings['_typography:mobile_landscape']['font-size']).toMatch(/16px\)?$/);
    expect(paragraph.settings._cssGlobalClasses).toContain(openingCopy.id);
    expect(paragraph.settings._typography?.['font-size']).toBeUndefined();
    expect(paragraph.settings._widthMax).toBeUndefined();
    expect(baseline.globalClasses.map((c: any) => c.name)).not.toEqual(expect.arrayContaining([expect.stringMatching(/pixflow-source-(id-portrait|intro-opening-copy-style)/)]));
    expect(baseline.pageSettings.customCss).not.toMatch(/#portrait\s*\{[^}]*object-fit/);
    expect(baseline.styleOwnershipReport.declarations.find((d: any) => d.property === 'object-fit')).toMatchObject({ destination: 'element_native_control', ownerId: image.id, emitted: true });
    expect(image.settings._cssCustom).toContain('will-change');
  });

  it('keeps shared styles and state-dependent image crops in their selector scope', () => {
    const baseline = buildBaseline(`<style>.shared img{width:80%}.only img{object-fit:cover}.only:hover img{object-fit:contain}</style>
      <section><div class="shared"><img src="a.webp"><img src="b.webp"></div><div class="only"><img src="c.webp"></div></section>`, 'editable-html-import');
    expect(classByName(baseline, 'pixflow-source-shared-img-style')).toBeDefined();
    expect(baseline.content.filter((e: any) => e.name === 'image').every((e: any) => !e.settings._objectFit)).toBe(true);
  });

  it('retains conditional and non-Bricks breakpoint rules at their original scope', () => {
    const baseline = buildBaseline(`<style>.story img{width:60%}@supports(display:grid){.story img{width:72%}}
      .opening p{font-size:20px}@media(max-width:713px){.opening p{font-size:14px}}</style>
      <section class="story"><img src="one.webp"><div class="opening"><p>Introduction</p></div></section>`, 'editable-html-import');
    const bindings = baseline.styleOwnershipReport.declarations.filter((d: any) => ['.opening p', '.story img'].includes(d.selector));
    expect(bindings.length).toBe(4);
    expect(bindings.some((d: any) => d.destination === 'element_native_control')).toBe(false);
  });

  it('leaves a crop switchable when a script changes the ancestor class', () => {
    const baseline = buildBaseline(`<style>.portrait img{object-fit:cover}.portrait.expanded img{object-fit:contain}</style>
      <div class="portrait"><img src="portrait.webp"></div>
      <script>document.querySelector('.portrait').classList.toggle('expanded')</script>`, 'editable-html-import');
    expect(baseline.content.find((el: any) => el.name === 'image').settings).not.toHaveProperty('_objectFit');
    expect(classByName(baseline, 'pixflow-source-portrait-img-style')).toBeDefined();
  });
  it('never promotes reduced-motion and responsive descendant styles into unconditional controls', () => {
    const css = '@charset "utf-8"; .photo img { transform: scale(1.08) } @media (prefers-reduced-motion: reduce) { [data-frame] img, .name span { transform: none!important } } @supports (display:grid) { .pair { display:grid } } .caption { content:"a;{b}" }';
    const base = topLevelStyleRules(css);
    expect(base).toContain('scale(1.08)');
    expect(base).toContain('content:"a;{b}"');
    expect(base).not.toMatch(/none!important|display:grid/);
  });
  it('leaves only the unavailable effect on a mixed descendant rule', () => {
    const baseline = buildBaseline('<style>.marquee .track { display:flex; gap:12px; animation:scroll 8s linear infinite }</style><section class="marquee"><div class="track">Latest work</div></section>');
    const owner = classByName(baseline, 'pixflow-source-marquee-track-style');
    expect(owner.settings._display).toBe('flex');
    expect(owner.settings._rowGap).toMatch(/^var\(--pf-source-spacing-/);
    expect(owner.settings._columnGap).toBe(owner.settings._rowGap);
    expect(baseline.content.some((el: { settings?: { _cssGlobalClasses?: string[] } }) =>
      el.settings?._cssGlobalClasses?.includes(owner.id))).toBe(true);
    for (const name of ['marquee', 'track']) {
      const css = classByName(baseline, name).settings._cssCustom;
      expect(css).toContain('animation: scroll 8s linear infinite');
      expect(css).not.toMatch(/display:|gap:/);
    }
  });

  it('keeps the original spacing in native controls when a scoped import has no variable sheet', () => {
    const baseline = buildBaseline('<style>.row .track { display:flex; gap:12px; padding:12px }</style><div class="row"><div class="track">Track</div></div>', 'editable-html-import');
    expect(classByName(baseline, 'pixflow-source-row-track-style')).toBeUndefined();
    const settings = classByName(baseline, 'track').settings;
    expect(settings._rowGap).toMatch(/^var\(--pf-source-spacing-[\w-]+, 12px\)$/);
    expect(settings._columnGap).toBe(settings._rowGap);
  });

  it('keeps the styled arrow inside a native button and CSS for script-created tiles', () => {
    const baseline = buildBaseline(`<style>
      * { margin: 0 } .btn { display: inline-flex } .btn b { display: grid; width: 40px }
      .plane { position: absolute; width: 170% } .tile { display: flex; gap: 12px }
    </style><section><a class="btn" href="#gallery">Open <b>→</b></a><div id="gallery" class="plane"></div></section>
    <script>const tile = document.createElement('div'); tile.className = 'tile'; document.getElementById('gallery').append(tile);</script>`, 'editable-html-import');
    expect(baseline.content.find((element: any) => element.name === 'button')?.settings.text).toContain('<b>→</b>');
    expect(classByName(baseline, 'plane').settings._widthMax).toBe('none');
    expect(baseline.pageSettings.customCss).toMatch(/\.tile\s*\{[^}]*display:\s*flex/);
  });

  it('preserves an intrinsically wide marquee, an editable portrait caption and inline list spacing', () => {
    const baseline = buildBaseline('<style>.row{display:flex}.track{display:flex;flex:none}.author img{width:40px;height:40px}</style><section><div class="row"><div class="track">Client names</div></div><figure><figcaption class="author"><img src="https://example.test/portrait.jpg"><div>Artist</div></figcaption></figure><ul><li><b>Work</b> — editorial</li></ul></section>', 'editable-html-import');
    const track = classByName(baseline, 'track');
    const marquee = baseline.content.find((item: any) => item.settings._cssGlobalClasses?.includes(track.id));
    expect(marquee.settings._widthMax).toBeUndefined();
    expect(JSON.stringify(baseline.themeStylePayload)).toMatch(/\.brxe-block[^}]*max-width: none/);
    const caption = baseline.content.find((item: any) => item.settings.customTag === 'figcaption');
    expect(baseline.content.some((item: any) => item.parent === caption.id && item.name === 'image')).toBe(true);
    expect(baseline.content.some((item: any) => item.settings.text === '&#32;— editorial')).toBe(true);
  });

  it('retains unstyled literal script selectors on their native elements without creating empty global classes', () => {
    const baseline = buildBaseline(`<section class="sequence"><div class="moving unused"><img src="portrait.webp" alt="Portrait"></div></section>
      <script>document.querySelectorAll('.sequence .moving img').forEach(img => { img.style.opacity = '1' });</script>`, 'editable-html-import');
    const local = baseline.content.map((node: any) => node.settings?._cssClasses).filter(Boolean);
    expect(local).toEqual(expect.arrayContaining(['sequence', 'moving']));
    expect(local.join(' ')).not.toContain('unused');
    expect(classByName(baseline, 'moving')).toBeUndefined();
  });

  it('preserves the shorter opening inline line only for a quirks-mode document', () => {
    const html = '<html><head><style>.label{font-size:12px}</style></head><body><section class="copy"><span class="label">Studio</span><h2>Portfolio</h2></section></body></html>';
    const baseline = buildBaseline(html, 'editable-html-import');
    expect(baseline.pageSettings.customCss).toMatch(/\.copy:has\(> span\.label:first-child \+ h2\)::first-line\s*\{[^}]*font-size: 12px/);
    expect(baseline.content.every((node: any) => !node.settings?._cssCustom?.includes('::first-line'))).toBe(true);
    const standards = buildBaseline('<!doctype html>' + html, 'editable-html-import');
    expect(standards.pageSettings.customCss || '').not.toContain('::first-line');
  });

  it('keeps a standalone inline-flex label at its text width above a heading in quirks mode', () => {
    const html = '<html><head><style>.label{display:inline-flex;align-items:center;gap:8px}</style></head><body><div><div class="label"><span>Studio</span></div><h2>Portfolio</h2></div></body></html>';
    const compiled = buildBaseline(html, 'editable-html-import');
    expect(compiled.pageSettings.customCss).toMatch(/div > div\.label:first-child:has\(\+ h2\) \{\s+display: flex;\s+width: fit-content;/);
    expect(compiled.content.every((node: any) => node.settings?._width !== 'fit-content')).toBe(true);
    const standards = buildBaseline('<!doctype html>' + html, 'editable-html-import');
    expect(standards.pageSettings.customCss ?? '').not.toContain('width: fit-content;');
  });

  it('preserves the requested Google optical axis when the installed font has more axes', () => {
    const baseline = buildBaseline('<html><head><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600&amp;family=Bodoni+Moda:opsz,wght@6..96,400"><style>body {font:16px/1.5 Inter,sans-serif} .title {font-family:"Bodoni Moda",serif}</style></head><body><section><h2 class="title">Studio</h2></section></body></html>', 'editable-html-import');
    const css = baseline.themeStylePayload.settings.css.stylesheet;
    expect(css.trimEnd()).toMatch(/#brx-content\.pixflow-generated-page \{ font-optical-sizing: none; \}$/);
    expect(baseline.content[0].settings._cssCustom ?? '').not.toContain('font-optical-sizing');
    expect(classByName(baseline, 'title').settings._cssCustom).toContain('font-optical-sizing: auto');
  });

  it('keeps a descendant rule scoped when another instance is outside its ancestor', () => {
    const baseline = buildBaseline('<style>.track { color: red } .row .track { display: grid }</style><div class="row"><div class="track">Inside</div></div><div class="track">Outside</div>', 'editable-html-import');
    const owner = classByName(baseline, 'pixflow-source-row-track-style');
    const matched = baseline.content.filter((node: any) => node.settings?._cssGlobalClasses?.includes(owner.id));
    expect(matched).toHaveLength(1);
    expect(classByName(baseline, 'track').settings._display).not.toBe('grid');
  });

  it('gives standalone quotations native controls and keeps inline quotations inside editable text', () => {
    const baseline = buildBaseline('<style>.stat q { display:block; margin-top:14px; font-style:italic }</style><div class="stat"><q>Standalone</q><p>A sentence with <q>inline</q>.</p></div>', 'editable-html-import');
    const owner = classByName(baseline, 'pixflow-source-stat-q-style');
    expect(owner.settings._typography['font-style']).toBe('italic');
    const quote = baseline.content.find((node: any) => node.settings?.text === 'Standalone');
    expect(quote.settings._cssGlobalClasses).toContain(owner.id);
    const paragraph = baseline.content.find((node: any) => node.settings?.text?.includes('<q>inline</q>'));
    expect(paragraph.settings._cssCustom).toContain('%root% q');
    expect(paragraph.settings._cssCustom).toContain('margin-top: 14px');
  });

  it('indents fallback rules and preserves quoted delimiters and URL data', () => {
    const input = '@media (hover:hover){%root%::after{content:"a;{b}";background:url("data:image/svg+xml;a,b");}}';
    const expected = [
      '@media (hover:hover) {', '  %root%::after {', '    content: "a;{b}";',
      '    background: url("data:image/svg+xml;a,b");', '  }', '}',
    ].join('\n');
    expect(formatBricksControlCss(input)).toBe(expected);
    expect(formatBricksControlCss(expected)).toBe(expected);
  });

  it('preserves Tailwind arbitrary values, CSS-variable gradients, and min-width media queries', () => {
    const baseline = buildBaseline(`<!doctype html><html><head><style>
      :root {
        --gradient-hero: radial-gradient(ellipse at top right, hsl(195 80% 28%) 0%, hsl(220 60% 10%) 55%, hsl(222 70% 6%) 100%);
      }
      h1 { font-size: inherit; font-weight: inherit; font-family: Arial, sans-serif; }
      .bg-gradient-hero { background-image: var(--gradient-hero); }
      .text-\\[2\\.75rem\\] { font-size: 2.75rem; line-height: 1.05; }
      .font-bold { font-weight: 700; }
      .hidden { display: none; }
      @media (min-width: 1024px) {
        .lg\\:text-\\[4\\.5rem\\] { font-size: 4.5rem; }
        .lg\\:flex { display: flex; }
      }
    </style></head><body><main><section class="bg-gradient-hero"><nav class="hidden lg:flex">Links</nav>
      <h1 class="text-[2.75rem] lg:text-[4.5rem] font-bold">Engineering materials</h1>
    </section></main></body></html>`);
    const background = classByName(baseline, 'bg-gradient-hero');
    const mobileHeading = classByName(baseline, 'text--2-75rem');
    const desktopHeading = classByName(baseline, 'lg-text--4-5rem');
    const boldHeading = classByName(baseline, 'font-bold');
    const desktopFlex = classByName(baseline, 'lg-flex');

    expect(baseline.globalClasses.map((item: Record<string, any>) => item.name)).toEqual(expect.arrayContaining([
      'bg-gradient-hero',
      'text--2-75rem',
      'lg-text--4-5rem',
    ]));
    expect(background.settings._gradient).toEqual(expect.objectContaining({
      gradientType: 'radial',
      colors: expect.arrayContaining([
        expect.objectContaining({ color: { raw: 'hsl(195 80% 28%)' } }),
        expect.objectContaining({ color: { raw: 'hsl(222 70% 6%)' } }),
      ]),
    }));
    expect(background.settings?._background?.color?.raw).not.toBe('var(--gradient-hero)');
    expect(mobileHeading.settings._typography).toMatchObject({
      'font-size': '2.75rem',
      'line-height': '1.05',
    });
    expect(desktopHeading.settings._cssCustom).toMatch(
      /@media \(min-width: 1024px\).*%root%\s*\{\s*font-size:\s*4\.5rem !important;/s,
    );
    expect(desktopHeading.settings['_typography:tablet_portrait']).toBeUndefined();
    expect(boldHeading.settings._typography).toEqual({ 'font-weight': '700' });
    expect(desktopFlex.settings._cssCustom).toMatch(
      /@media \(min-width: 1024px\).*display:\s*flex !important;\s*flex-direction:\s*row !important;/s,
    );
    expect(baseline.pageSettings.customCss).toContain('html { font-size: 16px; }');
    // Theme-style compatibility CSS is scoped to the generated content root;
    // the page-level source baseline remains separately covered above. This
    // prevents imported HTML from mutating the destination site's global html
    // defaults while preserving the authored 16px baseline inside the owned
    // Bricks content tree.
    expect(baseline.themeStylePayload.settings.css.stylesheet).toContain(
      '#brx-content.pixflow-generated-page { font-size: 16px !important; }',
    );
    expect(baseline.themeStylePayload.settings.css.stylesheet).toContain(
      '#brx-content.pixflow-generated-page { --gradient-hero: radial-gradient(ellipse at top right, hsl(195 80% 28%) 0%, hsl(220 60% 10%) 55%, hsl(222 70% 6%) 100%); }',
    );
    expect(baseline.styleOwnershipReport).toMatchObject({ ok: true, silentLossCount: 0 });
    expect(baseline.globalClasses.map((item: Record<string, any>) => item.name))
      .not.toEqual(expect.arrayContaining([expect.stringMatching(/^stage-a-/)]));
  });

  it('keeps authored web-font identity in the deterministic converter and delegates delivery to its font sidecar', () => {
    const baseline = buildBaseline(`<!doctype html><html><head><style>
      body { font-family: Inter, system-ui, sans-serif; }
      h1 { font-family: "Space Grotesk", Inter, sans-serif; letter-spacing: -.02em; }
      .hero-title { font-size: 4.5rem; line-height: 1.02; }
    </style></head><body><main><h1 class="hero-title">Material science</h1></main></body></html>`);
    const heading = baseline.content.find((item: Record<string, any>) => item.name === 'heading');
    const classes = new Map(baseline.globalClasses.map((item: Record<string, any>) => [item.id, item]));
    const headingClasses = (heading.settings._cssGlobalClasses || []).map((id: string) => classes.get(id));

    expect(headingClasses.map((item: Record<string, any>) => item.name)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/^stage-a-/)]),
    );
    expect(baseline.themeStylePayload.settings.css.stylesheet).toContain(
      ':where(#brx-content.pixflow-generated-page) h1.brxe-heading { font-family: "Space Grotesk", Inter, sans-serif; }',
    );
    expect(baseline.stage_b_font_system.fonts).toEqual(expect.arrayContaining([
      expect.objectContaining({ family: 'Space Grotesk', installAction: 'install_before_stage_b_insert' }),
    ]));
    expect(baseline.stage_b_font_system.fonts).toEqual(expect.arrayContaining([
      expect.objectContaining({ family: 'Inter', installAction: 'install_before_stage_b_insert' }),
    ]));
  });

  it('recognises collision-aliased relationship selectors as emitted page CSS', () => {
    const report = buildPixflowStyleOwnershipReport({
      cssText: '.grid-cursor .grid-prose__w-full { max-width: 1140px; margin-inline: auto; }',
      sourceHtml: '<main class="grid-cursor"><div class="grid-prose__w-full">Content</div></main>',
      globalClasses: [
        { id: 'grid-id', name: 'cur-grid-cursor', settings: {} },
        { id: 'prose-id', name: 'cur-grid-prose__w-full', settings: {} },
      ],
      sourceClassIdByName: new Map([
        ['grid-cursor', 'grid-id'],
        ['grid-prose__w-full', 'prose-id'],
      ]),
      pageSettings: {
        customCss: '#brx-content :is(.grid-cursor,.cur-grid-cursor) :is(.grid-prose__w-full,.cur-grid-prose__w-full) { max-width: 1140px; margin-inline: auto; }',
      },
    });

    expect(report).toMatchObject({ ok: true, silentLossCount: 0 });
    expect(report.declarations).toEqual(expect.arrayContaining([
      expect.objectContaining({ selector: '.grid-cursor .grid-prose__w-full', property: 'max-width', destination: 'page_css', emitted: true }),
      expect.objectContaining({ selector: '.grid-cursor .grid-prose__w-full', property: 'margin-inline', destination: 'page_css', emitted: true }),
    ]));
  });

  it('keeps CSS-escaped class identifiers whole through selector extraction and root scoping', () => {
    const selector = '.card:hover .text-white\\/58';

    expect(extractPixflowCssClassNames(selector)).toEqual(['card', 'text-white/58']);
    expect(replacePixflowCssClassSelector(selector, 'text-white/58', '%root%')).toBe('.card:hover %root%');
    expect(replacePixflowCssClassSelector(selector, 'card', '%root%')).toBe('%root%:hover .text-white\\/58');
  });

  it('retains identical media provenance for compact and spaced media-query syntax', () => {
    const declarations = parsePixflowStylesheetDeclarations([
      'body { width: 60vw; }',
      '@media(max-width:480px) { body { width: 70vw; } }',
      '@media (max-width: 767px) { body { margin: 10vh auto; } }',
    ].join('\n'));

    expect(declarations).toEqual(expect.arrayContaining([
      expect.objectContaining({ selector: 'body', property: 'width', value: '60vw', media: '' }),
      expect.objectContaining({ selector: 'body', property: 'width', value: '70vw', media: '(max-width:480px)' }),
      expect.objectContaining({ selector: 'body', property: 'margin', value: '10vh auto', media: '(max-width: 767px)' }),
    ]));
  });

  it('resolves grouped rules, specificity, important declarations, states, and fluid values without flattening the cascade', () => {
    const baseline = buildBaseline(`<!doctype html><html><head><style>
      .card, .panel { display: grid; gap: clamp(12px, 2vw, 28px); color: blue; }
      div.card { color: red; }
      .card { color: green; padding: 1rem !important; }
      .card { padding: 2rem; }
      .card:hover, .panel:focus-visible { color: purple; transform: translateY(-2px); }
      @media (max-width: 478px) {
        .card, .panel { grid-template-columns: 1fr; clip-path: inset(0 round 12px); }
      }
    </style></head><body><main><div class="card">Card</div><section class="panel" tabindex="0">Panel</section></main></body></html>`);
    const card = classByName(baseline, 'card');
    const panel = classByName(baseline, 'panel');

    expect(card.settings._display).toBe('grid');
    expect(panel.settings._display).toBe('grid');
    expect(card.settings._columnGap).toMatch(/^var\(--pf-source-spacing-/);
    expect(panel.settings._rowGap).toBe(card.settings._columnGap);
    expect(baseline.tokenGraphReport.mutationIntent.resourceAdditions.variables).toEqual(expect.arrayContaining([
      expect.objectContaining({ value: 'clamp(12px, 2vw, 28px)', semanticRole: 'spacing' }),
    ]));
    expect(card.settings._typography.color.raw).toBe('red');
    expect(card.settings._padding).toBeUndefined();
    expect(card.settings._cssCustom).toContain('padding: 1rem !important');
    expect(card.settings['_typography:hover'].color.raw).toBe('purple');
    expect(panel.settings['_typography:focus-visible'].color.raw).toBe('purple');
    expect(card.settings['_gridTemplateColumns:mobile_portrait']).toBe('1fr');
    expect(panel.settings['_gridTemplateColumns:mobile_portrait']).toBe('1fr');
    expect(card.settings._cssCustom).toContain('@media (max-width: 478px)');
    expect(card.settings._cssCustom).toContain('clip-path: inset(0 round 12px)');
    expect(
      baseline.styleOwnershipReport,
      JSON.stringify(baseline.styleOwnershipReport.errors, null, 2),
    ).toMatchObject({
      ok: true,
      unresolvedDeclarationCount: 0,
      silentLossCount: 0,
    });
  });

  it('does not lift unrelated same-class selectors from elements that are absent from the source DOM', () => {
    const baseline = buildBaseline(`<!doctype html><html><head><style>
      .d-none { display: none; }
      .dropdown-menu.d-none { opacity: 0; transform: translateX(-45%) scale(.8); }
      @media (min-width: 576px) { .d-sm-block { display: block !important; } }
    </style></head><body><main>
      <img class="d-none d-sm-block" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==">
    </main></body></html>`);
    const hidden = classByName(baseline, 'd-none');

    expect(hidden.settings._display).toBe('none');
    expect(hidden.settings._opacity).toBeUndefined();
    expect(hidden.settings._transform).toBeUndefined();
  });

  it('preserves isolated gap axes on their global class without duplicating two-axis gap ownership', () => {
    const baseline = buildBaseline(`<!doctype html><html><head><style>
      :root { --spacing: 4px; }
      .gap-x { display: flex; column-gap: calc(var(--spacing) * 3); }
      .gap-y { display: flex; row-gap: calc(var(--spacing) * 2); }
      .gap-both { display: flex; gap: calc(var(--spacing) * 4) calc(var(--spacing) * 5); }
      .gap-responsive { display: flex; }
      @media (max-width: 478px) {
        .gap-responsive { column-gap: calc(var(--spacing) * 6); }
      }
    </style></head><body><main>
      <p class="gap-x"><span>Column</span><span>gap</span></p>
      <p class="gap-y"><span>Row</span><span>gap</span></p>
      <p class="gap-both"><span>Both</span><span>axes</span></p>
      <p class="gap-responsive"><span>Responsive</span><span>gap</span></p>
    </main></body></html>`);
    const gapX = classByName(baseline, 'gap-x');
    const gapY = classByName(baseline, 'gap-y');
    const gapBoth = classByName(baseline, 'gap-both');
    const gapResponsive = classByName(baseline, 'gap-responsive');

    expect(gapX.settings._columnGap).toBeUndefined();
    expect(gapX.settings._rowGap).toBeUndefined();
    expect(gapX.settings._cssCustom).toMatch(/%root%\s*\{\s*column-gap:\s*calc\(var\(--spacing\) \* 3\);\s*\}/);
    expect(gapX.settings._cssCustom).not.toContain('row-gap:');

    expect(gapY.settings._columnGap).toBeUndefined();
    expect(gapY.settings._rowGap).toBeUndefined();
    expect(gapY.settings._cssCustom).toMatch(/%root%\s*\{\s*row-gap:\s*calc\(var\(--spacing\) \* 2\);\s*\}/);
    expect(gapY.settings._cssCustom).not.toContain('column-gap:');

    expect(gapBoth.settings._rowGap).toBe('calc(var(--spacing) * 4)');
    expect(gapBoth.settings._columnGap).toBe('calc(var(--spacing) * 5)');
    expect(gapBoth.settings._cssCustom || '').not.toMatch(/(?:^|[;{]\s*)(?:column-gap|row-gap|gap)\s*:/);

    expect(gapResponsive.settings['_columnGap:mobile_portrait']).toBeUndefined();
    expect(gapResponsive.settings._cssCustom).toMatch(/@media \(max-width: 478px\).*%root%\s*\{\s*column-gap:\s*calc\(var\(--spacing\) \* 6\);/s);

    expect(baseline.styleOwnershipReport.declarations).toEqual(expect.arrayContaining([
      expect.objectContaining({ selector: '.gap-x', property: 'column-gap', destination: 'scoped_class_css', emitted: true }),
      expect.objectContaining({ selector: '.gap-y', property: 'row-gap', destination: 'scoped_class_css', emitted: true }),
      expect.objectContaining({ selector: '.gap-both', property: 'gap', destination: 'global_class_native_control', emitted: true }),
      expect.objectContaining({ selector: '.gap-responsive', property: 'column-gap', media: '(max-width: 478px)', destination: 'scoped_class_css', emitted: true }),
    ]));
    expect(baseline.styleOwnershipReport).toMatchObject({
      ok: true,
      unresolvedDeclarationCount: 0,
      silentLossCount: 0,
    });
  });

  it('keeps relationship, pseudo-element, attribute, and keyframe behaviour at a scoped fallback owner', () => {
    const baseline = buildBaseline(`<!doctype html><html><head><style>
      .grid > .card + .card { margin-top: 8px; }
      .card[data-active="true"] { filter: blur(1px); }
      .card::before { content: ""; mask-image: linear-gradient(#000, transparent); }
      .card { animation: pulse 1s ease-in-out infinite; }
      @keyframes pulse { from { opacity: .6; } to { opacity: 1; } }
    </style></head><body><main><div class="grid"><article class="card" data-active="true">One</article><article class="card">Two</article></div></main></body></html>`);
    const grid = classByName(baseline, 'grid');
    const card = classByName(baseline, 'card');

    expect(`${grid.settings._cssCustom || ''}\n${card.settings._cssCustom || ''}`).toContain('%root%');
    expect(`${grid.settings._cssCustom || ''}\n${card.settings._cssCustom || ''}`).toContain('[data-active="true"]');
    expect(card.settings._cssCustom).toContain('::before');
    expect(card.settings._cssCustom).toContain('mask-image');
    expect(card.settings._cssCustom).toContain('animation: pulse 1s ease-in-out infinite');
    expect(baseline.pageSettings.customCss).toContain('@keyframes pulse');
    expect(baseline.styleOwnershipReport).toMatchObject({
      ok: true,
      unresolvedDeclarationCount: 0,
      silentLossCount: 0,
    });
    expect(baseline.styleOwnershipReport.destinations).toEqual(expect.objectContaining({
      global_class_native_control: expect.any(Number),
      scoped_class_css: expect.any(Number),
      page_css: expect.any(Number),
    }));
    expect(baseline.styleOwnershipReport.declarations).toEqual(expect.arrayContaining([
      expect.objectContaining({ selector: '.card::before', property: 'mask-image', destination: 'scoped_class_css' }),
      expect.objectContaining({ selector: '@keyframes pulse', destination: 'page_css' }),
    ]));
  });

  it('keeps shorthand order, important longhands, and inherited parent typography semantically distinct', () => {
    const baseline = buildBaseline(`<!doctype html><html><head><style>
      .parent { color: rgb(12, 34, 56); font-family: Arial, sans-serif; }
      .box { margin-left: 20px; margin: 10px; }
      .box { margin: 12px; margin-left: 24px !important; }
    </style></head><body><main><div class="parent"><span class="child">Inherited</span></div><div class="box">Box</div></main></body></html>`);
    const parent = classByName(baseline, 'parent');
    const child = classByName(baseline, 'child');
    const box = classByName(baseline, 'box');

    expect(parent.settings._typography.color.raw).toBe('rgb(12, 34, 56)');
    expect(parent.settings._typography['font-family']).toBe('Arial');
    expect(child?.settings?._typography?.color).toBeUndefined();
    expect(box.settings._margin).toEqual({
      top: expect.stringMatching(/^var\(--pf-source-spacing-/),
      right: expect.stringMatching(/^var\(--pf-source-spacing-/),
      bottom: expect.stringMatching(/^var\(--pf-source-spacing-/),
      left: expect.stringMatching(/^var\(--pf-source-spacing-/),
    });
    expect(new Set(Object.values(box.settings._margin))).toHaveLength(1);
    expect(box.settings._cssCustom).toContain('margin-left: 24px !important');
    expect(baseline.styleOwnershipReport).toMatchObject({ ok: true, silentLossCount: 0 });
  });

  it('does not lift a tag-qualified class rule when the class is used by mixed element tags', () => {
    const usageByClass = new Map([
      ['item', { tags: ['div', 'span'] }],
    ]);
    const resolved = resolvePixflowSimpleClassCascade({
      usageByClass,
      rules: [{ index: 1, selector: 'div.item', declarations: { color: 'red' } }],
    });

    expect(resolved.declarationsByClass.get('item')).toEqual({});
    expect(resolved.decisions).toEqual([
      expect.objectContaining({
        selector: 'div.item',
        property: 'color',
        safelyLiftable: false,
        destination: 'scoped_class_css',
      }),
    ]);
  });
});

it('keeps root declarations around nested rules out of the flat property list', () => {
  const declarations = parsePixflowStylesheetDeclarations(`
    :root {
      background: #eef;
      & ::-webkit-scrollbar { width: 10px; }
      @media (width < 480px) { --gap: 12px; }
      font-size: 14px;
    }
  `);
  expect(declarations.map(({ selector, property, value }) => [selector, property, value])).toEqual([
    [':root', 'background', '#eef'],
    [':root', 'font-size', '14px'],
  ]);
});
