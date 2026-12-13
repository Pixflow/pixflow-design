import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { buildPixflowBricksPageFoundationThemeStyle } from '../html-to-bricks-compatibility.mjs';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function buildBaseline(html: string, plan: Record<string, unknown>): Record<string, any> {
  const directory = mkdtempSync(join(tmpdir(), 'pixflow-page-foundation-'));
  temporaryDirectories.push(directory);
  const htmlFile = join(directory, 'index.html');
  writeFileSync(htmlFile, html);
  const bridgeModuleUrl = new URL('../bricks-handoff-cli.mjs', import.meta.url).href;
  const output = execFileSync(process.execPath, [
    '--input-type=module',
    '--eval',
    `const { buildPixflowStageBHtmlBaseline } = await import(${JSON.stringify(bridgeModuleUrl)});
     const baseline = await buildPixflowStageBHtmlBaseline({
       htmlFile: ${JSON.stringify(htmlFile)},
       plan: ${JSON.stringify(plan)},
     });
     process.stdout.write(JSON.stringify(baseline));`,
  ], { encoding: 'utf8' });
  return JSON.parse(output);
}

function inspectFoundation(payload: Record<string, unknown>): Record<string, any> {
  const bridgeModuleUrl = new URL('../bricks-handoff-cli.mjs', import.meta.url).href;
  const output = execFileSync(process.execPath, [
    '--input-type=module',
    '--eval',
    `const { inspectPixflowStageBPageFoundationContract } = await import(${JSON.stringify(bridgeModuleUrl)});
     process.stdout.write(JSON.stringify(inspectPixflowStageBPageFoundationContract(${JSON.stringify(payload)})));`,
  ], { encoding: 'utf8' });
  return JSON.parse(output);
}

const completeDocument = `<!doctype html><html><head><style>
  body { color: #202124; background-color: #fafafa; font-family: Inter, sans-serif; font-size: 17px; line-height: 1.6; }
  h1 { color: #111; font-size: 52px; line-height: 1.05; margin: 0; }
  a { color: #1457d9; text-decoration: underline; }
  section { padding: 64px 24px; }
  .container { width: 100%; max-width: 1180px; margin-inline: auto; }
  button { color: white; background-color: #1457d9; border-radius: 8px; padding: 12px 20px; }
  input, textarea, select { color: #202124; background-color: white; border: 1px solid #c7c7c7; padding: 10px 12px; }
  :focus-visible { outline: 2px solid #1457d9; }
  .card { background: white; border-radius: 16px; transform: translateY(-2px); }
</style></head><body>
  <header><a href="/">Brand</a></header>
  <main><section><div class="container"><h1>Title</h1><a href="#more">More</a><button>Go</button><input value="x"><article class="card">Card</article></div></section><section><div class="container">Second</div></section></main>
  <footer><a href="/legal">Legal</a></footer>
</body></html>`;

describe('Pixflow HTML-to-Bricks page foundation', () => {
  it('inherits source heading leading and keeps the list reset on an extracted footer', () => {
    const html = '<!doctype html><html><head><style>body{font:16px/1.5 sans-serif}footer ul{list-style:none}</style></head><body><main><section><h3>Highlights</h3></section></main><footer data-od-id="site-footer"><h4>Index</h4><ul><li>Contact</li></ul></footer></body></html>';
    const baseline = buildBaseline(html, {
      sourceId: 'footer-defaults', conversionPolicy: { conversionProfile: 'uploaded_html', sourceContract: 'editable-html-empty-document' },
      footerPlan: { detected: true, includeFooter: true, selectedSectionOdId: 'site-footer' },
    });
    const heading = baseline.footerContent.find((element: any) => element.name === 'heading');
    const list = baseline.footerContent.find((element: any) => element.settings.tag === 'ul');
    expect(heading.settings._typography['line-height']).toBe('inherit');
    expect(list.settings._cssCustom).toContain('list-style: none');
    expect(baseline.themeStylePayload.settings.css.stylesheet)
      .toMatch(/h3:where\(\.brxe-heading, \.brxe-div, \.brxe-block\)\s*\{[^}]*line-height: inherit/);
  });

  it('keeps an editable bare name outside the span style for its neighbouring description', () => {
    const html = '<main><section class="entry"><style>.entry .author span { display: block; font-size: 13px } .btn { display: inline-flex; gap: 14px }</style><figcaption class="author"><img src="face.jpg" alt=""><div>Photographer<span>Studio lead</span></div></figcaption><a class="btn" href="#about">Read <b>→</b></a></section></main>';
    const baseline = buildBaseline(html, { sourceId: 'editable-caption' });
    const name = baseline.content.find((element: any) => element.settings.text === 'Photographer');
    expect(name.settings).toMatchObject({ tag: 'div', _display: 'inline' });
    const buttonClass = baseline.globalClasses.find((item: any) => item.name === 'btn');
    expect(buttonClass.settings._columnGap).toBeTruthy();
    expect(buttonClass.settings.iconGap).toBe(buttonClass.settings._columnGap);
  });

  it('keeps a segmented heading editable with native wrappers, word controls and a real inter-word space', () => {
    const html = '<style>.title span i { transition-delay: var(--d) }</style><main><section><h1 class="title" id="hname" aria-label="Casey River"><span><i style="--d:.05s">Casey</i></span> <span><i style="--d:.17s">River</i></span></h1><h2>Ordinary <em>emphasis</em></h2></section></main>';
    const baseline = buildBaseline(html, { sourceId: 'split-heading' });
    const nodes = baseline.content;
    expect(baseline.globalClasses.find((item: any) => item.name === 'title')?.settings._cssCustom).toContain('transition-delay: var(--d)');
    const root = nodes.find((n: any) => n.name === 'div' && n.settings.customTag === 'h1');
    expect(root).toBeDefined();
    const children = root.children.map((id: string) => nodes.find((n: any) => n.id === id));
    expect(children.map((n: any) => n.settings.customTag || n.settings.html)).toEqual(['span', '&#32;', 'span']);
    for (const [index, word, delay] of [[0, 'Casey', '.05s'], [2, 'River', '.17s']] as const) {
      const wrapper = children[index];
      const leaf = nodes.find((n: any) => n.id === wrapper.children[0]);
      expect(wrapper).toMatchObject({ name: 'div', parent: root.id });
      expect(leaf).toMatchObject({ name: 'heading', parent: wrapper.id, settings: { tag: 'custom', customTag: 'i', text: word } });
      expect(leaf.settings._cssCustom).toBe(`%root% {\n  --d: ${delay};\n}`);
    }
    expect(nodes.some((n: any) => n.name === 'heading' && n.settings.tag === 'h2' && n.settings.text.includes('<em>emphasis</em>'))).toBe(true);
  });

  it('keeps document margins and the root font size off the destination when adding a section', () => {
    const html = '<html><head><style>html { font-size: 18px } body { margin: 8px } .workshop { padding: 32px }</style></head><body><section class="workshop"><h2>Workshop</h2></section></body></html>';
    const baseline = buildBaseline(html, {
      sourceId: 'scoped-workshop',
      conversionPolicy: { conversionProfile: 'uploaded_html', generationScope: 'section' },
      sourceEvidence: { renderedSnapshot: { viewports: [{
        id: 'desktop', documentStyles: { body: { 'margin-top': '8px', 'padding-top': '0px' } },
      }] } },
    });
    const css = baseline.pageSettings.customCss || '';
    expect(css).not.toMatch(/#brx-content\s*\{[^}]*margin(?:-top)?:\s*8px/);
    expect(css).not.toMatch(/(?:^|\})\s*html\s*\{[^}]*font-size:/);
    expect(baseline.content.some((element: { name: string }) => element.name === 'heading')).toBe(true);
  });

  it('rejects malformed or globally unsafe page-foundation sidecars before apply', () => {
    const inspection = inspectFoundation({
      schema: 'pixflow.html_to_bricks.page_foundation.v1',
      version: 1,
      mode: 'page_foundation',
      owner: 'pixflow_html_to_bricks',
      scope: 'current_page',
      nativeGlobalScopeSafe: false,
      templateOwnership: { content: 'source_owned', header: 'destination_preserved', footer: 'destination_preserved' },
      settings: { typography: { typographyBody: { 'font-size': '18px' } }, css: { stylesheet: 'body { color: red; }' } },
      ownership: { declarations: [] },
    });

    expect(inspection.errors.map((issue: Record<string, any>) => issue.id)).toEqual(expect.arrayContaining([
      'stage_b_page_foundation_unsafe_native_scope',
      'stage_b_page_foundation_stylesheet_unscoped',
    ]));
  });

  it('maps semantic broad defaults through the versioned compatibility adapter', () => {
    const result = buildPixflowBricksPageFoundationThemeStyle({
      id: 'source-foundation',
      label: 'Source foundation',
      semanticDefaults: {
        bodyTypography: { 'font-family': 'Inter', 'font-size': '17px' },
        siteBackground: { color: { raw: '#fafafa' } },
        link: { typography: { color: { raw: '#1457d9' } }, cssSelectors: '#brx-content a' },
        focusOutline: '2px solid #1457d9',
        section: { padding: { top: '64px', right: '0', bottom: '64px', left: '0' } },
      },
      stylesheet: '/* compatibility */',
    }, { bricksVersion: '2.4-beta', runtimeObserved: true });

    expect(result).toMatchObject({
      ok: true,
      value: {
        settings: {
          typography: {
            typographyBody: { 'font-family': 'Inter', 'font-size': '17px' },
            focusOutline: '2px solid #1457d9',
          },
          general: { siteBackground: { color: { raw: '#fafafa' } } },
          links: { typography: { color: { raw: '#1457d9' } }, cssSelectors: '#brx-content a' },
          section: { padding: { top: '64px', right: '0', bottom: '64px', left: '0' } },
          css: { stylesheet: '/* compatibility */' },
        },
      },
    });
    expect(result.value.compatibility).toMatchObject({ profileId: 'bricks-2.4', supported: true });
  });

  it('emits a versioned native page foundation when source-owned header and footer make page-wide controls safe', () => {
    const baseline = buildBaseline(completeDocument, {
      sourceId: 'foundation-native',
      title: 'Foundation native',
      conversionProfile: 'uploaded_html',
      conversionPolicy: { conversionProfile: 'uploaded_html' },
      headerPlan: { includeHeader: true, scope: 'current-page' },
      footerPlan: { includeFooter: true, scope: 'current-page' },
    });
    const payload = baseline.themeStylePayload;

    expect(payload).toMatchObject({
      schema: 'pixflow.html_to_bricks.page_foundation.v1',
      version: 1,
      mode: 'page_foundation',
      owner: 'pixflow_html_to_bricks',
      scope: 'current_page',
      templateOwnership: { content: 'source_owned', header: 'source_owned', footer: 'source_owned' },
      compatibility: { profileId: 'bricks-2.4', supported: true },
    });
    expect(payload.settings).toEqual(expect.objectContaining({
      typography: expect.objectContaining({ typographyBody: expect.any(Object), typographyHeadingH1: expect.any(Object), focusOutline: '2px solid #1457d9' }),
      general: { siteBackground: { color: { raw: expect.any(String) } } },
      links: expect.objectContaining({ typography: expect.any(Object) }),
      section: expect.objectContaining({ padding: expect.any(Object) }),
      container: expect.objectContaining({ widthMax: '1180px' }),
      button: expect.any(Object),
      form: expect.any(Object),
      css: { stylesheet: expect.stringContaining('Pixflow page-foundation compatibility reset') },
    }));
    expect(payload.ownership.nativeDeclarationCount).toBeGreaterThan(0);
    expect(payload.ownership.stylesheetDeclarationCount).toBeGreaterThan(0);
    expect(payload.dependencies).toMatchObject({ cssVariables: expect.any(Array), paletteOrVariableResources: expect.any(Array) });
    const pageCss = baseline.pageSettings.customCss || '';
    expect(pageCss).not.toContain(':where(#brx-content) :where(h1)');
    expect(pageCss).not.toMatch(/body, #brx-content\s*\{[^}]*font-size:\s*17px/);
    expect(baseline.styleOwnershipReport).toMatchObject({ ok: true, silentLossCount: 0 });
    expect(baseline.styleOwnershipReport.destinations.theme_style_native_control).toBeGreaterThan(0);
    expect(baseline.summary.themeStylePayloadIncluded).toBe(true);
  });

  it('keeps component styles on classes and scopes the foundation stylesheet when shared templates are preserved', () => {
    const baseline = buildBaseline(completeDocument, {
      sourceId: 'foundation-content-only',
      title: 'Foundation content only',
      conversionProfile: 'uploaded_html',
      conversionPolicy: { conversionProfile: 'uploaded_html' },
      headerPlan: { includeHeader: false, scope: 'preserve' },
      footerPlan: { includeFooter: false, scope: 'preserve' },
    });
    const payload = baseline.themeStylePayload;
    const card = baseline.globalClasses.find((item: Record<string, any>) => item.name === 'card');

    expect(payload.templateOwnership).toEqual({ content: 'source_owned', header: 'destination_preserved', footer: 'destination_preserved' });
    expect(payload.nativeGlobalScopeSafe).toBe(false);
    expect(payload.settings).toEqual({
      conditions: expect.any(Object),
      css: { stylesheet: expect.stringMatching(/#brx-content\.pixflow-generated-page/) },
    });
    expect(payload.settings.css.stylesheet).not.toMatch(/#brx-header|#brx-footer/);
    expect(payload.settings.css.stylesheet).not.toMatch(/(?:^|[},])\s*(?::root|html|body)\b/im);
    expect(inspectFoundation(payload).errors).toEqual([]);
    expect(card.settings._background).toBeDefined();
    expect(card.settings._transform).toBeDefined();
    expect(baseline.styleOwnershipReport).toMatchObject({ ok: true, silentLossCount: 0 });
  });

  it('scopes direct foundation selectors without outranking class-owned component styles', () => {
    const baseline = buildBaseline(`<!doctype html><html><head><style>
      h2 { font-size: inherit; font-weight: inherit; }
      .text-h2 { font-size: 48px; font-weight: 500; }
    </style></head><body>
      <header><h2 class="text-h2">Header title</h2></header>
      <main><h2 class="text-h2">Get started with ChatGPT</h2></main>
      <footer>Destination footer</footer>
    </body></html>`, {
      sourceId: 'foundation-specificity',
      title: 'Foundation specificity',
      conversionProfile: 'uploaded_html',
      conversionPolicy: { conversionProfile: 'uploaded_html' },
      headerPlan: { includeHeader: true, scope: 'current-page' },
      footerPlan: { includeFooter: false, scope: 'preserve' },
    });
    const stylesheet = baseline.themeStylePayload.settings.css.stylesheet;
    const headingClass = baseline.globalClasses.find((item: Record<string, any>) => item.name === 'text-h2');

    expect(stylesheet).toContain(':where(#brx-content.pixflow-generated-page, #brx-header) h2.brxe-heading { font-size: inherit; }');
    expect(stylesheet).toContain(':where(#brx-content.pixflow-generated-page, #brx-header) h2.brxe-heading { font-weight: inherit; }');
    expect(stylesheet).not.toContain('#brx-content.pixflow-generated-page h2, #brx-header h2');
    expect(stylesheet).not.toContain('#brx-footer');
    expect(headingClass.settings._typography).toEqual(expect.objectContaining({
      'font-size': '48px',
      'font-weight': '500',
    }));
    expect(baseline.themeStylePayload.ownership.declarations).toEqual(expect.arrayContaining([
      expect.objectContaining({ selector: 'h2', property: 'font-size', destination: 'theme_style_stylesheet' }),
    ]));
    expect(baseline.styleOwnershipReport).toMatchObject({ ok: true, silentLossCount: 0 });
  });

  it('uses frozen browser document evidence when broad defaults are inherited without a direct body rule', () => {
    const baseline = buildBaseline('<!doctype html><html><body><header>Head</header><main><h1>Title</h1></main><footer>Foot</footer></body></html>', {
      sourceId: 'foundation-browser-evidence',
      title: 'Foundation browser evidence',
      conversionProfile: 'uploaded_html',
      conversionPolicy: { conversionProfile: 'uploaded_html' },
      headerPlan: { includeHeader: true, scope: 'current-page' },
      footerPlan: { includeFooter: true, scope: 'current-page' },
      sourceEvidence: { renderedSnapshot: { viewports: [{
        id: 'desktop',
        documentStyles: {
          html: { 'font-size': '16px', 'background-color': 'rgb(250, 250, 250)' },
          body: { color: 'rgb(32, 33, 36)', 'font-family': 'Inter, sans-serif', 'font-size': '18px', 'font-weight': '400', 'line-height': '28px', 'background-color': 'rgba(0, 0, 0, 0)' },
        },
      }] } },
    });

    expect(baseline.themeStylePayload.settings).toEqual(expect.objectContaining({
      typography: expect.objectContaining({ typographyBody: expect.objectContaining({ 'font-size': '18px', 'line-height': '28px' }) }),
      general: { siteBackground: { color: { raw: 'rgb(250, 250, 250)' } } },
    }));
    expect(baseline.themeStylePayload.ownership.declarations).toEqual(expect.arrayContaining([
      expect.objectContaining({ selector: 'body', property: 'font-size', provenance: 'browser_computed_page_wide_evidence', destination: 'theme_style_native_control' }),
    ]));
    expect(baseline.pageSettings.customCss || '').not.toMatch(/body, #brx-content\s*\{[^}]*font-size:\s*18px/);
  });
});
