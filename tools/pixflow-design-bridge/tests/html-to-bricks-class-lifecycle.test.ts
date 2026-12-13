import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { collectRetainedScriptClassHooks, reconcilePixflowHtmlClassRenameDependencies } from '../html-to-bricks-class-lifecycle.mjs';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function buildBaseline(html: string): Record<string, any> {
  const directory = mkdtempSync(join(tmpdir(), 'pixflow-class-lifecycle-'));
  temporaryDirectories.push(directory);
  const htmlFile = join(directory, 'index.html');
  writeFileSync(htmlFile, html);
  const bridgeModuleUrl = new URL('../bricks-handoff-cli.mjs', import.meta.url).href;
  return JSON.parse(execFileSync(process.execPath, [
    '--input-type=module',
    '--eval',
    `const { buildPixflowStageBHtmlBaseline } = await import(${JSON.stringify(bridgeModuleUrl)});
     const baseline = await buildPixflowStageBHtmlBaseline({
       htmlFile: ${JSON.stringify(htmlFile)},
       plan: {
         sourceId: 'class-lifecycle-test',
         title: 'Class lifecycle test',
         conversionProfile: 'uploaded_html',
         conversionPolicy: { conversionProfile: 'uploaded_html' },
       },
     });
     process.stdout.write(JSON.stringify(baseline));`,
  ], { encoding: 'utf8' }));
}

describe('Pixflow HTML class lifecycle', () => {
  it('keeps GSAP tween targets, timeline pins and ScrollTrigger options bound to renamed classes', () => {
    const code = `gsap.timeline()
      .to('.opening span', { opacity: 0 })
      .from('.panel', { opacity: 0 });
      const timeline = gsap.timeline({ scrollTrigger: { trigger: '.panel', pin: '.opening', endTrigger: '.end' } });
      timeline.to('.panel small', { x: 20 });
      gsap.fromTo('.panel', { opacity: 0 }, { opacity: 1 });
      const panels = gsap.utils.toArray('.panel, .end');
      ScrollTrigger.batch('.panel', { onEnter: batch => batch });
      const copy = { label: '.panel', href: '/.panel' };`;
    const classes = ['opening', 'panel', 'end'].map(sourceName => ({
      sourceName, publicName: `import-${sourceName}`, disposition: 'retained',
    }));
    const pageSettings = { customScriptsBodyFooter: code };
    expect(collectRetainedScriptClassHooks(code)).toEqual(['opening', 'panel', 'end']);
    reconcilePixflowHtmlClassRenameDependencies({ lifecycleReport: { classes }, pageSettings });
    expect(pageSettings.customScriptsBodyFooter).toContain(".to(':is(.opening,.import-opening) span'");
    expect(pageSettings.customScriptsBodyFooter).toContain("trigger: ':is(.panel,.import-panel)'");
    expect(pageSettings.customScriptsBodyFooter).toContain("pin: ':is(.opening,.import-opening)'");
    expect(pageSettings.customScriptsBodyFooter).toContain("endTrigger: ':is(.end,.import-end)'");
    expect(pageSettings.customScriptsBodyFooter).toContain("timeline.to(':is(.panel,.import-panel) small'");
    expect(pageSettings.customScriptsBodyFooter).toContain("gsap.utils.toArray(':is(.panel,.import-panel), :is(.end,.import-end)')");
    expect(pageSettings.customScriptsBodyFooter).toContain("ScrollTrigger.batch(':is(.panel,.import-panel)'");
    expect(pageSettings.customScriptsBodyFooter).toContain("label: '.panel', href: '/.panel'");
  });

  it('rewrites native relative selectors when imported descendant classes collide', () => {
    const globalClasses = [{
      id: 'parent',
      name: 'parent',
      selectors: [
        { selector: '.stick > [class~="meter"]', settings: { _position: 'sticky' } },
        { selector: '&:last-child', settings: { _margin: { bottom: '0' } } },
      ],
    }];
    reconcilePixflowHtmlClassRenameDependencies({
      globalClasses,
      lifecycleReport: { classes: [
        { sourceName: 'stick', publicName: 'import-stick', disposition: 'retained' },
        { sourceName: 'meter', publicName: 'import-meter', disposition: 'retained' },
      ] },
    });
    expect(globalClasses[0]?.selectors.map(item => item.selector)).toEqual([
      '.import-stick > [class~="import-meter"]', '&:last-child',
    ]);
  });

  it('keeps literal Tailwind class mutations working after a collision rename', () => {
    const code = `nav.classList.add('bg-white/90');
      link.classList.replace('hover:text-white', 'hover:text-neutral-900');
      box.classList.toggle('w-[calc(100%-1rem)]', expanded);`;
    const aliases = new Map([
      ['bg-white/90', 'nav-background'], ['hover:text-white', 'link-hover-light'],
      ['hover:text-neutral-900', 'link-hover-dark'], ['w-[calc(100%-1rem)]', 'box-width'],
    ]);
    const pageSettings = { customScriptsBodyFooter: code };
    const classes = [...aliases].map(([sourceName, publicName]) => ({ sourceName, publicName, disposition: 'retained' }));
    expect(collectRetainedScriptClassHooks(code, { classListChangesOnly: true })).toEqual([...aliases.keys()]);
    reconcilePixflowHtmlClassRenameDependencies({ lifecycleReport: { classes }, pageSettings });
    expect(pageSettings.customScriptsBodyFooter).toContain("add('nav-background')");
    expect(pageSettings.customScriptsBodyFooter).toContain("replace('link-hover-light', 'link-hover-dark')");
    expect(pageSettings.customScriptsBodyFooter).toContain("toggle('box-width', expanded)");
  });

  it('keeps a reveal selector in sync when an unrenamed escaped class precedes it', () => {
    const inlineType = String.raw`.font-\[\'Instrument_Serif\'\] { font-family: 'Instrument Serif'; }`;
    const pageSettings = {
      customCss: `${inlineType}\n[data-reveal].is-in { opacity: 1; }`,
      customScriptsBodyFooter: "item.classList.add('is-in');",
    };
    reconcilePixflowHtmlClassRenameDependencies({
      lifecycleReport: { classes: [{ sourceName: 'is-in', publicName: 'site-is-in', disposition: 'retained' }] },
      pageSettings,
    });
    expect(pageSettings.customCss).toContain(inlineType);
    expect(pageSettings.customCss).toContain('[data-reveal]:is(.is-in,.site-is-in)');
    expect(pageSettings.customScriptsBodyFooter).toContain("add('site-is-in')");
  });

  it('prunes unreachable stylesheet classes and retains direct, rich-markup, and script-hook dependencies with reasons', () => {
    const html = `<!doctype html><html><head><style>
      .used { color: red; }
      .rich-mark { font-weight: 700; }
      .is-open { opacity: 1; }
      .unused { color: blue; }
      .unused-child .never-present { margin-top: 8px; }
    </style></head><body><main>
      <p class="used">Before <em class="rich-mark">Rich</em> after</p>
    </main><script>document.querySelector('.used')?.classList.add('is-open');</script></body></html>`;
    const baseline = buildBaseline(html);
    const names = baseline.globalClasses.map((item: Record<string, any>) => item.name);

    expect(names).toEqual(expect.arrayContaining(['used', 'rich-mark', 'is-open']));
    expect(names).not.toEqual(expect.arrayContaining(['unused', 'unused-child', 'never-present']));
    expect(baseline.classLifecycleReport).toMatchObject({
      schema: 'pixflow.html_to_bricks.class_lifecycle.v1',
      ok: true,
      orphanReferenceCount: 0,
      unexplainedUnusedClassCount: 0,
    });
    expect(baseline.classLifecycleReport.classes).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceName: 'used', disposition: 'retained', reasons: expect.arrayContaining(['direct_element_reference']) }),
      expect.objectContaining({ sourceName: 'is-open', disposition: 'retained', reasons: expect.arrayContaining(['retained_visual_script_hook']) }),
      expect.objectContaining({ sourceName: 'unused', disposition: 'pruned', reasons: expect.arrayContaining(['unreachable_from_emitted_output']) }),
    ]));
    for (const element of [...baseline.content, ...baseline.headerContent, ...baseline.footerContent]) {
      expect((element.settings?._attributes || []).some((attribute: Record<string, any>) => attribute.name === 'class')).toBe(false);
    }

    const rerun = buildBaseline(html);
    expect(rerun.globalClasses).toEqual(baseline.globalClasses);
    expect(rerun.classLifecycleReport).toEqual(baseline.classLifecycleReport);
  });

  it('deduplicates generated inline signatures but preserves distinct authored class vocabulary', () => {
    const baseline = buildBaseline(`<!doctype html><html><head><style>
      .alpha, .beta { color: red; }
    </style></head><body><main>
      <div class="alpha" style="padding: 4px">Alpha</div>
      <div class="beta" style="padding: 4px">Beta</div>
    </main></body></html>`);
    const inlineClasses = baseline.globalClasses.filter((item: Record<string, any>) => item.name.startsWith('pixflow-inline-'));

    expect(inlineClasses).toHaveLength(1);
    expect(baseline.globalClasses.map((item: Record<string, any>) => item.name)).toEqual(
      expect.arrayContaining(['alpha', 'beta']),
    );
    expect(baseline.classLifecycleReport.duplicateSignatures).toEqual(expect.arrayContaining([
      expect.objectContaining({
        publicNames: expect.arrayContaining(['alpha', 'beta']),
        disposition: 'retained_distinct',
        reason: 'preserved_distinct_source_vocabulary',
      }),
    ]));
  });
});
