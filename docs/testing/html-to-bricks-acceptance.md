# HTML to Bricks acceptance rules

**Build a compiler that verifies what it produces.** Every new test page must expand coverage of a shared conversion rule. Name the rule, the new variation and the assertion that would catch a regression. A page that already works can add coverage by exercising a new combination of features. Never optimise for a particular fixture.

## Non-negotiable checks

- **Native CSS first.** Keep authored class styling on the corresponding reusable class, in its Bricks data controls. Keep element-specific styling in the element’s controls. A single declaration in `_cssCustom` that an appropriate native control can express faithfully **fails the import**, even at 100% visual parity.
- **Preserve identity.** Every authored element ID belongs in that element’s `_cssId` control. Preserve attributes and values in the corresponding element controls. A matching value on a different node fails. Distinguish native subcontrols and inert content explicitly as described below.
- **No extra Pixflow classes.** Do not invent helper classes, duplicate a source class for individual elements or put shared styling on element IDs. Do not overwrite unrelated classes or variables.
- **Strict visual threshold.** Require **>99.8% on desktop and >99.8% on mobile**, zero horizontal viewport overflow and working components. Exactly 99.8% fails. Never average the two scores.

## How to use this file

Use this checklist for the shared HTML compiler and **Bricks toolbar → Pixflow → HTML to Bricks → Convert & insert**. The older [handoff tests](../pixflow-bricks-handoff-test-rules.md) cover a separate workflow. These rules apply to direct imports, including files, folders and ZIPs. Keep test instructions out of runtime prompts. Follow [cleanup](#mandatory-cleanup-before-and-after-every-run) on every attempt. Use the [verification matrix](#3-verification-matrix) and copy the [run record](#run-record) into the report.

**A page passes only when every applicable check passes.** Report native editability, visual parity, assets, interactions and overflow separately. Use the [verdict rules](#verdicts-and-evidence) for limitations and missing evidence. A successful save, a high score or zero compiler warnings alone cannot establish acceptance.

## 1. Start clean and record the baseline

### Mandatory cleanup before and after every run

**Purge all pages, global classes and variables on the disposable local fixture after every run. Verify all three counts are zero before starting the next test.** A run means one import attempt. Each input format, failure, timeout, cancellation and retry has its own cleanup. Never rely on a batch-end purge.

| ID | Pass condition | Required evidence |
| --- | --- | --- |
| R01 Clean start | Confirm the disposable local site and database. Purge before the first attempt, then recheck for zero pages, zero global classes and zero variables before every attempt. | Fixture identity and three observed counts before setup. |
| R02 Clean finish | After preserving evidence, purge all pages, global classes and variables and read all three counts back as zero, including after the final attempt. | Three counts before cleanup, purge outcome, three independently read counts after cleanup and any errors. |

- Run cleanup only on the verified disposable fixture. Never purge a shared, customer, staging or production site. Stop if the target cannot be confirmed. Keep live packages unchanged.
- Create a fresh draft after R01. For collision, reuse or existing-content tests, seed only the declared fixtures after the zero check. Include those fixtures in R02.
- Capture the result and failure evidence outside the site before cleanup. After a timeout or cancellation, wait for any pending write to settle and inspect the saved state. Run R02 from a `finally` block or equivalent on every exit path. After an interruption, complete any outstanding cleanup before resuming.
- A successful purge command alone is insufficient. If verification fails or any count is nonzero, record the problem and stop the batch. Resolve it and recheck zero counts before proceeding. Keep the import verdict separate from the cleanup evidence so a failed import remains visible.

### Test setup

- [ ] Close the Bridge and verify it is unavailable. Use no agent, MCP, CLI conversion, pasted Bricks JSON or manual repair for acceptance. Use the actual toolbar dialog, browser compiler and WordPress save path.
- [ ] Freeze the Core, Pro, worker and builder builds. Record versions or hashes, WordPress and Bricks versions, browser, viewport settings and input hashes. Keep the source and its assets unchanged.
- [ ] Capture the source **before conversion** in an isolated, script-disabled browser. Keep the DOM, authored CSS, fonts, assets, resolved styles and element bounds. Measure desktop, intermediate and mobile layouts. The standard widths are 1440, 992 and 390 CSS pixels. Record missing resources and script-dependent content up front.
- [ ] Exercise individual HTML, multiple loose files, a saved-page folder and a ZIP. Compare folder and ZIP output for the same bundle. Confirm drop and browse work, real progress follows file preparation, conversion, upload, save and canvas verification, and a failed stage reports what happened without silently inserting a second copy.

## 2. Compile into editable Bricks data

Use one shared mapping for all inputs. Use browser measurements to detect gaps. Preserve authored behaviour across widths, including cascade order, specificity, inheritance, priority, breakpoints, states, custom properties, `var()`, `calc()`, `clamp()` and relative units. Do not freeze responsive values into measured desktop pixels.

### What the compiler must verify

1. **Inventory the source.** Record each element, its parent and order, original ID, attributes, classes and asset references. For each CSS declaration retain its selector, value, condition, priority and order. Preserve custom properties, including their scopes and fallbacks.
2. **Track each destination.** Associate the source item with the Bricks element, class, selector, breakpoint, state and control key that owns it. Record why a declaration is overridden, unsupported or retained as CSS. Keep tracking data outside the published markup. Do not add classes just to track a conversion.
3. **Read back the output.** Compare the emitted data with the control inventory for the installed Bricks version. Verify the setting exists on the correct owner and can express the source value in context. Repeat against saved data and the rendered result. An intended mapping alone proves nothing.
4. **Report differences.** Identify the source node, selector or attribute, expected destination, actual output and reason for each discrepancy. Flag dropped or duplicated nodes, misplaced attributes, unresolved variables, assets, orphaned references, unnecessary CSS and changed behaviour. Keep raw differences visible even when classified. A missing check stays unverified.

These are acceptance requirements. Where the compiler does not supply a check yet, collect independent evidence and record the missing automated coverage.

### Mapping checklist

| Source | Required destination and failure checks |
| --- | --- |
| Structure and text | Preserve semantic tags, hierarchy, order and significant whitespace. Use native elements for editable content. Keep styled words, lines, masks and counters as editable children of their semantic parent. Fail if a screenshot, raw HTML block or rich-text string conceals editable structure or styling. Check whitespace helpers for necessity. |
| Classes | Put shared styles on their corresponding reusable Bricks global classes. Reuse equivalent definitions. Resolve incompatible name collisions without overwriting existing styles or changing other pages. Preserve class references and document any required safe alias. **No extra Pixflow helper classes.** |
| CSS | Use the class’s native controls, including responsive, state and selector controls, wherever they can express the rule faithfully. Keep genuinely individual values on the element’s native controls. **Fail if any mappable declaration remains in `_cssCustom`** on an element, class or selector. Do not move it to page CSS or inline markup to escape the check. |
| Required CSS fallback | Keep only irreducible declarations as readable, indented, unminified CSS, scoped to the original owner. Prefer the corresponding class. Preserve ID-only scope and unique values when sharing them would alter other elements. Record the selector, property, value and reason. Review conditional rules, shorthands and competing states individually. A matching property name alone does not prove a control can express the whole value. |
| IDs and attributes | Preserve exact authored IDs in the element ID control (`_cssId`), separate from internal Bricks IDs. Preserve safe attributes on the correct node in dedicated controls or `_attributes`. Check case, empty attributes, anchors, label targets, ARIA references and script hooks after reload. Flag source duplicates, new duplicates, renamed IDs and missing or misplaced attributes. |
| Forms | Use native form controls. Preserve groups, labels, field types, names, options, checked values, validation, help text, links and submit placement. Use the corresponding field’s editable ID and attribute controls. Edits and removals must override imported metadata. Never invent a submission destination or send a live enquiry during a test. |
| Media and graphics | Preserve editable images, responsive picture sources, `srcset` descriptors, backgrounds, fonts, SVGs, video and canvas where supported. Resolve bundled URLs to durable assets. Check crops, aspect ratios, SVG sizing and local references. Nested SVG IDs stay inside the owning SVG. List these, field IDs and inert template content separately from element IDs. Never activate unsafe scripts or archived tracking frames to improve a score. |

### Nested headings and text

For `<h1><span>Text</span><span>Text 2</span></h1>`, require this Bricks structure.

```text
Div    (tag = custom, customTag = h1)
  Heading    (tag = custom, customTag = span, text = Text)
  Heading    (tag = custom, customTag = span, text = Text 2)
```

- Keep one semantic heading. The parent has children and no text value. Each authored span has its own controls, even without a class or ID. Apply the same principle to paragraphs and other text containers with Basic Text leaves. A plain heading can remain a single Heading.
- Recurse through intermediate wrappers. For `<span><i>Word</i></span>`, keep the span as a Div with custom tag `span` and give the editable word its original `i` tag. Preserve each node’s classes, attributes and ID on that node.
- Test adjacent spans, explicit spaces, mixed literal text, line breaks and inline styles. Do not invent a space between adjacent spans or drop an authored space. Keep links and icons independently editable.
- **Allowed in a text control** — Keep `text<br>text` and `text&nbsp;text` in a single editable value. Preserve line breaks and non-breaking spaces, including inside an editable child. Neither requires a separate element or a warning. Keep a break between two distinct elements in its original position. Preserve any ID, class or attributes on a break.
- **Fail** if a heading or text input hides editable children such as `<span>` or `<i>` in markup. Check the Structure tree and the saved DOM. Change one child in Bricks, save and reload. Verify the sibling, wrapper tag and original styling are unchanged. Cover both an empty canvas and insertion into existing content.

## 3. Verification matrix

Use these check IDs in every report. Run **C** on the compiled data, **S** on the actual insertion and **D** in the development test environment. Keep full-page screenshots, visual comparisons, interaction tests and test edits out of the customer import path.

**Current evidence sources.** The browser worker returns `compiled.summary.editableVerification` as `verification`. Its counters flag candidates for inspection. Capture `measurementSkipped`, the WordPress save receipt and the canvas acknowledgement separately. A zero counter with no source measurement cannot prove a match. A warning needs a recorded explanation and supporting evidence. Keep the original warning even if inspection resolves it. Where automation covers only part of a row, verify the rest independently or mark it unverified.

### C. Compiler output before insertion

| ID | Pass condition | Required evidence |
| --- | --- | --- |
| C01 Structure | Every source node has a destination or a justified disposition. Tags, hierarchy, order and meaningful whitespace survive. No lost, duplicated or orphaned content. | Source-to-output node map, excluded nodes with reasons and tree differences. |
| C02 Editable elements | Each supported element uses the appropriate native type. No image, raw HTML or rich-text substitute conceals editable content. | Source tag, Bricks type and control keys per node. List every fallback and its contents. |
| C03 Text | Nested text follows the rules above. Plain `<br>` and `&nbsp;` inside one run remain in the text control. Independent children retain their own controls. | Parent and child IDs, tags, text values and any embedded markup. |
| C04 CSS ownership | Each declaration belongs to the right class or individual element. Account for overrides, inheritance, state, scope, order and priority. No shared styles duplicated across elements. | Declaration map with source selector, condition, owner, key, value and disposition. |
| C05 Native CSS | Zero avoidable declarations in `_cssCustom`, page CSS or inline markup. Every necessary fallback is readable, scoped and justified. | Compare every residual declaration with the installed control inventory. Record why the control cannot express it, even when `nativeCssCandidates` is zero. |
| C06 Classes and variables | Reuse equivalent definitions. No extra Pixflow classes, needless duplicates, broken references or overwrites of unrelated definitions. | Before/after catalogue diff, bindings and collision decisions. Test reuse and conflicts with separate seeded cases. |
| C07 IDs | Preserve every authored ID on its original owner. No new duplicates or silent renames. Check anchors, labels, ARIA references and script hooks. | ID-to-owner map with `_cssId` values, reference targets and separate field, SVG and template inventories. |
| C08 Attributes | Preserve every supported safe attribute and its value on the correct node, including empty and boolean attributes. | Attribute-by-attribute comparison against dedicated controls and `_attributes`. Document filtered unsafe input separately. |
| C09 Forms | Field groups, order, labels, types, options, defaults, validation, help text, links and submit placement match the source. | Source-to-field map with field IDs, owners and submit location. |

### S. Insertion, save and open canvas

| ID | Pass condition | Required evidence |
| --- | --- | --- |
| S01 Delivery | The selected files resolve correctly. Progress reflects real stages. One action inserts exactly one copy in the intended draft. A failed stage is identified and leaves a known save state. | Input manifest, progress events, requests, draft ID, saved count, errors and retries. Check the saved state before retrying a timeout. |
| S02 Persistence | WordPress confirms the save. Recheck C01–C09 against independently read saved data, reconciling legitimate changes such as internal ID remapping and local media URLs. | Save receipt, saved element and class data, expected-to-saved differences for each applicable C check. |
| S03 Canvas | The open canvas and Structure panel contain the intended elements. Selecting visible content and its Structure row reaches the intended controls. | Canvas acknowledgement, expected and actual selected IDs, and control evidence for each distinct pattern. Record overlays that intercept clicks. |
| S04 Reload | The builder and saved frontend both reload with the correct content, hierarchy, styles and relationships. No missing children or inaccessible controls. | Before/after tree and DOM comparisons, linked IDs and rendered component bounds. |
| S05 Assets | All available source assets persist and load after reload, including fonts, backgrounds, responsive images and SVG references. No temporary or local filesystem dependency remains. | Source-to-saved asset map, load and decode results, selected image sources, fonts and broken references. Distinguish unavailable originals from import loss. |

### D. Development acceptance

Collect the unedited evidence first. Use the same browser, fonts, zoom, motion, scroll position and loading conditions for each pair. Wait for relevant fonts and assets to settle. A blank, partial or mismatched capture cannot establish parity. Preserve both originals and the diff. Never crop mismatches, hide overlays or average viewport scores.

| ID | Pass condition | Required evidence |
| --- | --- | --- |
| D01 Desktop | Full-page parity **>99.8%** at 1440 × 900. | Source and reloaded preview screenshots, dimensions, diff and raw matching/total pixel counts. |
| D02 Mobile | Full-page parity **>99.8%** at 390 × 844. | Separate mobile evidence using the same comparison method. |
| D03 Overflow | The saved page must have zero horizontal viewport overflow at both widths, even when the source overflows. An intentional internal scroller must stay inside the viewport. | Record `document.documentElement.scrollWidth - document.documentElement.clientWidth` in CSS pixels on both pages per width, plus any offending nodes. |
| D04 Responsive behaviour | Authored breakpoints, units and cascade still work at 1440, 992 and 390 CSS pixels. Inspect either side of relevant breakpoint changes. | Matched element bounds and computed styles alongside authored rules. Check wrapping, stacking and visibility. |
| D05 Components | All expected components work at both widths, including below the hero. Any broken form, missing image, clipped text or uneditable component fails independently of the page score. | Compare regions by source node, record geometry and content differences, and inspect a representative of each pattern plus every mismatch. |
| D06 Interactions | Relevant navigation, focus, links, inputs, validation, disclosures, sliders and supported animations behave as expected. | Record actions and expected/actual states per width. Test script-dependent behaviour separately in a safe environment. Never submit a live enquiry. |
| D07 Editing | After parity checks, edit representative text and a style in Bricks. Edit a nested child independently. For forms, change and clear an attribute and edit a field ID. Save and reload. Only intended changes persist. | Selected controls, save response and reloaded builder and frontend values. Verify unaffected siblings, class consumers and label associations. |
| D08 Performance | Record timings and investigate regressions, stalls or repeated work. Apply any performance budget agreed before testing. | Time from file selection to ready, click to usable canvas, stage durations, retries and comparison with a comparable baseline. Record the first measurement as a baseline when none exists. |
| D09 Input formats | Equivalent inputs preserve the same editable structure, behaviour and assets across the formats under test. | Compare the individual file, loose files, folder and ZIP cases where applicable. Keep each format’s original result and explain every difference. |

**Pixel comparison for D01 and D02.** Capture both pages at the same scale (one image pixel per CSS pixel) with horizontal scroll at zero. Compare the full document height at exactly the requested viewport width. Align the RGB captures at the top left, keep columns from zero to the viewport edge and pad the shorter image with white to the greater height. Never resize, trim a vertical region or mask a component. A capture narrower than the viewport cannot establish a pass. Keep both original images and report a second diagnostic score using the larger raw width and height with white padding. Off-screen pixels only affect that diagnostic. Always evaluate D03 separately.

A pixel matches when the largest absolute channel difference is at most 10. Divide matching pixels by all pixels. Compare before rounding. For a non-empty valid capture, `matchingPixels * 1000 > totalPixels * 998` must be true. Exactly 998,000 matches out of 1,000,000 fails. Record the method and both sets of pixel counts with the evidence.

### Verdicts and evidence

Decide applicability from the source and test scope before importing. Record a reason for each exclusion, such as a source with no form. A form missing from the output still requires C09. A skipped test, unavailable dependency or unsupported feature is never an exclusion.

| Verdict | When to use it |
| --- | --- |
| **Pass** | The expected result was verified and the evidence is attached. |
| **Fail** | An observed result breaks a rule, including a missing supported feature or an import timeout. |
| **Blocked** | A known limitation prevents a valid check, such as an unavailable source asset or a test harness that timed out while taking a screenshot. Record the blocker and next action. Do not downgrade an observed product failure. |
| **Unverified** | The check was omitted, only partly exercised or lacks conclusive evidence. Record what is missing. |

Evaluate R01, C01–C09, S01–S05, D01–D09 and R02. For each input, format and attempt, assign **Fail** if any applicable check fails, otherwise **Blocked** if any is blocked, otherwise **Unverified** if any required result is missing or unverified. Award **Pass** only when every applicable check passes. Preserve all row verdicts even when one failure determines the overall result. Apply the same rule to a batch, including missing cases. Report first-import results and reruns separately.

For example, a visually identical page with a mappable `padding` left in `_cssCustom` fails C05. A script-disabled capture of a carousel can support D01 and D02 while D06 remains unverified until someone exercises the controls.

## 4. Keep the tests honest

1. Run small feature regressions and the existing suite on the frozen build. Cover cascade, responsive layout, pseudo-elements, text fragments, whitespace, classes, IDs, attributes, forms, SVG, media and fonts.
2. Run the requested unseen set through the same toolbar. Record every first result before changing the compiler. Keep first imports, diagnostic runs and repaired reruns distinct. A retry never replaces the first result.
3. Reduce each failure to a small fixture. Demonstrate the failure, fix the shared compiler or verifier and rerun the fixture, affected pages and existing regressions. Verify the shared rule on another unseen example. Never special-case a domain, filename, page title, fixture selector or screenshot. Never weaken the test, raise tolerances or edit the source to make an import pass.
4. Preserve evidence outside distributable packages. Record the exact build used per case. Keep large captures and private inputs out of Git. If builds differ, say which cases actually ran on each build.

## Run record

Copy this block into the run report for each input, format and attempt. Include R01 and R02 in the overall verdict. Keep one result row for every applicable check and record exclusions separately.

```text
Case / format / source hash / first import or rerun
Shared rule / new variation / assertion / regression test path
Build hashes / WP / Bricks / Chrome / viewport settings
Disposable fixture identity / Bridge closed / no agent / declared seed data
R01 before setup (pages, global classes, variables) / zero counts verified
R02 before purge (pages, global classes, variables) / purge outcome / after purge (pages, global classes, variables)
Capture limitations / missing source assets / script dependencies
Draft ID / stage timings / retries / errors
Canvas selection / Structure selection / edit saved and reloaded
Nested text parents / individually editable children / embedded markup / sibling unchanged
IDs and attributes by owner / class reuse and collisions / extra classes
Native control gaps / remaining custom CSS and reasons / lost rules
Desktop and mobile scores / dimensions / overflow / component differences
Media after reload / forms / interaction results
Check ID / scope or viewport / expected / actual / verdict / automated or manual / evidence path
Exclusions and reasons / missing automation / blockers and next actions
Import verdict / cleanup verdict / overall verdict / regression fixture
```
