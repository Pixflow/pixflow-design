/**
 * Pixflow-owned CSS cascade and style-ownership evidence.
 *
 * This module knows CSS semantics and the public compatibility adapter, but it
 * does not know Bricks internals or call a native converter. It resolves the
 * safe subset that can be represented by one source global class and reports
 * the destination chosen for every authored declaration.
 */

import { resolvePixflowBricksCssMapping } from './html-to-bricks-compatibility.mjs';

export const PIXFLOW_HTML_STYLE_OWNERSHIP_SCHEMA = 'pixflow.html_to_bricks.style_ownership.v1';

export function parsePixflowStylesheetDeclarations(cssText = '', layerOrder = null) {
  return parseStylesheet(cssText, false, null, layerOrder).declarations.map((item) => ({ ...item }));
}

export function projectPixflowSourceMainSelectors(cssText) {
  const leadingMain = /^main(?=[\s.#:[>+~]|$)/i;
  const ranges = new Map();
  for (const item of parseStylesheet(cssText, true).declarations) {
    if (item.kind === 'declaration' && leadingMain.test(item.selector)) ranges.set(item.ruleStart, item.ruleBody - 1);
  }
  let projected = cssText;
  for (const [start, end] of [...ranges].sort(([a], [b]) => b - a)) {
    const selector = splitSelectorList(cssText.slice(start, end)).map(part => part.replace(leadingMain,
      ':is(main:where(:not(#brx-content)), :where([data-pixflow-source-main]))')).join(', ');
    projected = projected.slice(0, start) + selector + ' ' + projected.slice(end);
  }
  return projected;
}

export function prunePixflowInlineBackgroundPositionRules(cssText, positionedSelectors) {
  if (!positionedSelectors.size) return cssText;
  const ranges = new Map();
  for (const item of parseStylesheet(cssText, true).declarations) {
    if (item.kind !== 'declaration' || item.important || !positionedSelectors.has(item.selector)
      || !/^background-position(?:-[xy])?$/.test(item.property)) continue;
    const selectors = splitSelectorList(cssText.slice(item.ruleStart, item.ruleBody - 1));
    // Other selectors in a grouped rule may still need its position.
    if (selectors.length === 1) ranges.set(item.start, item.end);
  }
  let projected = cssText;
  for (const [start, end] of [...ranges].sort(([a], [b]) => b - a)) {
    projected = projected.slice(0, start) + projected.slice(end);
  }
  return projected;
}

export function parsePixflowDeclarationBlock(cssText) {
  return parseDeclarations(cssText).map(([property, value]) => [property, value]);
}

// Chrome serializes responsive utilities as .class { @media (...) { ... } }.
// Lift declaration-only conditionals before every cascade/ownership pass.
// Do not expand arbitrary nesting (&, combinators or custom property blocks).
export function projectPixflowNestedConditions(cssText) {
  if (!/@(?:media|supports|container)\b/i.test(cssText)) return cssText;
  const masked = cssText.replace(/\/\*[\s\S]*?\*\//g, comment => ' '.repeat(comment.length));
  let budget = cssText.length * 2;
  function rewrite(start, end, selector = '', depth = 0) {
    const original = () => cssText.slice(start, end);
    if (depth > 24) return original();
    let cursor = start;
    let blockStart = start;
    let output = '';
    const flush = stop => {
      const content = cssText.slice(blockStart, stop);
      if (selector && content.trim()) {
        budget -= selector.length + 2;
        output += selector + '{' + content + '}';
      } else output += content;
    };
    while (cursor < end) {
      const open = findNextOutside(masked, '{', cursor, end);
      if (open < 0) break;
      const close = findBlockClose(masked, open);
      if (close < 0 || close >= end) return original();
      let semi;
      while ((semi = findNextOutside(masked, ';', cursor, open)) >= 0) cursor = semi + 1;
      const header = masked.slice(cursor, open).trim();
      const outer = cssText.slice(cursor, open);
      if (selector) {
        if (!/^@(media|supports|container)\b/i.test(header)
          || findNextOutside(masked, '{', open + 1, close) >= 0) return original();
        flush(cursor);
        budget -= selector.length + 2;
        output += outer + '{' + selector + cssText.slice(open, close + 1) + '}';
      } else {
        const body = cssText.slice(open + 1, close);
        const nested = !header.startsWith('@') && /@(?:media|supports|container)\b/i.test(body)
          ? rewrite(open + 1, close, outer.trim(), depth + 1) : body;
        if (nested !== body) {
          output += cssText.slice(blockStart, cursor) + nested;
        } else {
          const grouping = /^@(layer|media|supports|container)\b/i.test(header);
          output += cssText.slice(blockStart, open + 1)
            + (grouping ? rewrite(open + 1, close, '', depth + 1) : body) + '}';
        }
      }
      if (budget < 0) return original();
      blockStart = cursor = close + 1;
    }
    if (selector && start === blockStart) return original();
    flush(end);
    return output;
  }
  const projected = rewrite(0, cssText.length);
  return budget < 0 ? cssText : projected;
}

export function projectPixflowInertScriptingMedia(cssText) {
  if (!/\(\s*scripting\s*:/i.test(cssText)) return cssText;
  const masked = cssText.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\r\n]/g, ' '));
  const rewrite = (start, end) => {
    let cursor = start;
    let output = '';
    while (cursor < end) {
      const open = findNextOutside(masked, '{', cursor, end);
      if (open < 0 || open >= end) break;
      const close = findBlockClose(masked, open);
      if (close < 0 || close >= end) break;
      const statement = findNextOutside(masked, ';', cursor, open);
      if (statement >= 0) {
        output += cssText.slice(cursor, statement + 1);
        cursor = statement + 1;
        continue;
      }
      const branch = /^\s*@media\s*\(\s*scripting\s*:\s*(none|enabled|initial-only)\s*\)\s*$/i.exec(masked.slice(cursor, open))?.[1].toLowerCase();
      if (branch === 'none') output += rewrite(open + 1, close);
      else if (!branch) output += cssText.slice(cursor, open + 1) + rewrite(open + 1, close) + '}';
      cursor = close + 1;
    }
    return output + cssText.slice(cursor, end);
  };
  return rewrite(0, cssText.length);
}

export function prunePixflowShadowedMediaLayout(cssText) {
  if (!/@media\b/i.test(cssText)) return cssText;
  const declarations = parseStylesheet(cssText, true).declarations;
  const importantViewports = new Map();
  // Each named layer has an independent cascade. Never prune across
  // layers, supports conditions, container queries or anonymous layers.
  const comparable = item => !item.condition || /^@layer\s+[\w.-]+$/i.test(item.condition);
  const keyFor = (item, property) => `${item.condition || ''}\u0000${item.selector}\u0000${property}`;
  const rootLengths = new Map();
  for (const item of declarations) {
    if (item.property?.startsWith('--') && item.selector !== ':host') {
      const root = /^(?:html|:root)$/i.test(item.selector) && !item.media && comparable(item);
      rootLengths.set(item.property, root && !rootLengths.has(item.property) ? item.value : '');
    }
    if (item.kind !== 'declaration' || !comparable(item) || !item.important) continue;
    for (const [property, value] of mediaLayoutLonghands(item)) {
      if (!canShadowMediaLayoutValue(property, value)) continue;
      const key = keyFor(item, property);
      const viewports = importantViewports.get(key) ?? [];
      viewports.push(item.media);
      importantViewports.set(key, viewports);
    }
  }
  const laterDefaults = new Map();
  const mediaRules = new Map();
  for (let index = declarations.length - 1; index >= 0; index--) {
    const item = declarations[index];
    if (item.kind !== 'declaration' || !comparable(item)) continue;
    const values = mediaLayoutLonghands(item);
    if (!values.length) continue;
    if (!item.media) {
      // Keep feature fallbacks and variable resolutions whose default might
      // be invalid at computed-value time.
      for (const [property, value] of values) {
        const token = /^(?:min-|max-)?(?:width|height)$/.test(property)
          && /^var\(\s*(--[\w-]+)\s*\)$/.exec(value);
        if (!canShadowMediaLayoutValue(property, token ? rootLengths.get(token[1]) || '' : value)) continue;
        const key = keyFor(item, property);
        laterDefaults.set(key, item.important || (laterDefaults.get(key) ?? false));
      }
      continue;
    }
    const surviving = values.filter(([property]) => {
      const key = keyFor(item, property);
      if (!item.important && importantViewports.get(key)?.some(media => containsMediaViewport(media, item.media))) {
        return false;
      }
      return !laterDefaults.has(key) || (item.important && !laterDefaults.get(key));
    });
    const replacement = surviving.length === values.length ? null : surviving.map(([property, value]) =>
      ` ${property}: ${value}${item.important ? ' !important' : ''};`).join('');
    const rule = mediaRules.get(item.ruleStart) || {
      start: item.ruleStart, body: item.ruleBody, end: item.ruleEnd, edits: new Map(),
    };
    if (replacement !== null) {
      const replacements = rule.edits.get(item.selector) || [];
      replacements.push({ start: item.start, end: item.end, replacement });
      rule.edits.set(item.selector, replacements);
    }
    mediaRules.set(rule.start, rule);
  }
  let output = cssText;
  for (const [start, rule] of [...mediaRules].sort(([a], [b]) => b - a)) {
    if (!rule.edits.size) continue;
    const originalBody = cssText.slice(rule.body, rule.end - 1);
    const groups = new Map();
    for (const selector of splitSelectorList(cssText.slice(start, rule.body - 1))) {
      let body = originalBody;
      for (const edit of rule.edits.get(selector) || []) {
        body = body.slice(0, edit.start - rule.body) + edit.replacement + body.slice(edit.end - rule.body);
      }
      if (!body.trim()) continue;
      const selectors = groups.get(body) || [];
      selectors.push(selector);
      groups.set(body, selectors);
    }
    const replacement = [...groups].map(([body, selectors]) => selectors.join(', ') + ' {' + body + '}').join('\n');
    output = output.slice(0, start) + replacement + output.slice(rule.end);
  }
  return output;
}

function containsMediaViewport(outer, inner) {
  if (!outer || outer === inner) return true;
  // Compare only simple ranges on the same axis and in the same units.
  // Compound queries can differ in orientation, feature or media type.
  const range = /^(?:(screen|all)\s+and\s+)?\(\s*(min|max)-width\s*:\s*(\d+(?:\.\d+)?)\s*(px|em|rem)\s*\)$/i;
  const wider = range.exec(outer.toLowerCase());
  const narrower = range.exec(inner.toLowerCase());
  if (!wider || !narrower || wider[2] !== narrower[2] || wider[4] !== narrower[4]) return false;
  if (wider[1] === 'screen' && narrower[1] !== 'screen') return false;
  return wider[2] === 'max' ? Number(wider[3]) >= Number(narrower[3]) : Number(wider[3]) <= Number(narrower[3]);
}

function mediaLayoutLonghands({ property, value }) {
  if (property === 'clip-path') return [[property, value]];
  if (/^(?:(?:(?:min|max)-)?(?:width|height)|(?:margin|padding)-(?:top|right|bottom|left)|grid-(?:template-)?(?:columns?|rows?))$/.test(property)) {
    return [[property, value]];
  }
  if (property !== 'margin' && property !== 'padding') return [];
  const sides = value.split(/\s+/);
  if (sides.length > 4 || sides.some(side => !isConventionalLayoutLength(property, side))) return [];
  const [top, right = top, bottom = top, left = right] = sides;
  return [['top', top], ['right', right], ['bottom', bottom], ['left', left]]
    .map(([side, length]) => [`${property}-${side}`, length]);
}

function canShadowMediaLayoutValue(property, value) {
  if (property === 'clip-path') return /^none$/i.test(value);
  if (property === 'grid-column' || property === 'grid-row') {
    return /^(?:auto|(?:-?[1-9]\d*|span\s+[1-9]\d*)(?:\s*\/\s*(?:auto|-?[1-9]\d*|span\s+[1-9]\d*))?)$/i.test(value);
  }
  if (property === 'grid-template-columns' || property === 'grid-template-rows') {
    const simpleTrack = /^(?:0|(?:\d+(?:\.\d+)?|\.\d+)(?:fr|px|rem|em|vh|vw|%)|auto|min-content|max-content)$/i;
    const repeat = /^repeat\(\s*[1-9]\d*,\s*(.+)\s*\)$/i.exec(value);
    const tracks = (repeat ? repeat[1] : value).trim();
    const range = /^minmax\(\s*([^,]+),\s*([^,]+)\)$/i.exec(tracks);
    return range
      ? range.slice(1).every(track => simpleTrack.test(track.trim()))
      : tracks.split(/\s+/).every(track => simpleTrack.test(track));
  }
  return isConventionalLayoutLength(property, value);
}

function isConventionalLayoutLength(property, value) {
  if (property.startsWith('margin') && value === 'auto') return true;
  if (!property.startsWith('margin') && value.startsWith('-')) return false;
  return /^(?:-?0|-?(?:\d+(?:\.\d+)?|\.\d+)(?:px|em|rem|vh|vw|svh|dvh|%))$/i.test(value);
}

// Only unconditional style rules can be copied to an unconditional Bricks
// control. Preserve nested conditionals at their original stylesheet owner.
export function topLevelStyleRules(cssText) {
  const css = String(cssText || '').replace(/\/\*[\s\S]*?\*\//g, ' ');
  const rules = [];
  for (let cursor = 0; cursor < css.length;) {
    const open = findNextOutside(css, '{', cursor);
    if (open < 0) break;
    const header = css.slice(cursor, open);
    const semicolon = findNextOutside(header, ';', 0);
    if (semicolon >= 0) { cursor += semicolon + 1; continue; }
    const end = findBlockClose(css, open);
    if (end < 0) break;
    if (!header.trimStart().startsWith('@')) rules.push(css.slice(cursor, end + 1));
    cursor = end + 1;
  }
  return rules.join('\n');
}

export function resolvePixflowSimpleClassCascade({ rules = [], usageByClass = new Map() } = {}) {
  const candidatesByClass = new Map();
  const decisions = [];

  for (const rule of arrayValue(rules)) {
    const selectors = splitSelectorList(rule?.selector);
    for (let selectorIndex = 0; selectorIndex < selectors.length; selectorIndex += 1) {
      const selector = selectors[selectorIndex];
      const simpleClass = simpleClassSelector(selector);
      if (!simpleClass) continue;
      const tag = simpleClass.tag;
      const className = firstString(simpleClass.className);
      const usedTags = arrayValue(usageByClass?.get?.(className)?.tags)
        .map((item) => firstString(item).toLowerCase())
        .filter(Boolean);
      const safelyLiftable = !tag || usedTags.length === 0 || usedTags.every((usedTag) => usedTag === tag);
      for (const [propertyValue, rawValue] of Object.entries(record(rule?.declarations))) {
        const property = firstString(propertyValue).toLowerCase();
        const parsed = parseImportant(rawValue);
        if (!property || !parsed.value || property.startsWith('--')) continue;
        const candidate = {
          className,
          tag,
          selector,
          ruleIndex: positiveInteger(rule?.index),
          property,
          value: parsed.value,
          rawValue: String(rawValue),
          important: parsed.important,
          specificity: tag ? [0, 1, 1] : [0, 1, 0],
          sourceOrder: (positiveInteger(rule?.index) * 1000) + selectorIndex,
          safelyLiftable,
        };
        const byProperty = candidatesByClass.get(className) || new Map();
        const incumbent = byProperty.get(property);
        if (!incumbent || compareCascade(candidate, incumbent) >= 0) {
          byProperty.set(property, candidate);
        }
        candidatesByClass.set(className, byProperty);
      }
    }
  }

  const declarationsByClass = new Map();
  for (const [className, byProperty] of candidatesByClass) {
    const declarations = {};
    for (const winner of byProperty.values()) {
      const destination = winner.important || !winner.safelyLiftable
        ? 'scoped_class_css'
        : 'global_class_native_candidate';
      decisions.push({ ...winner, destination });
      if (destination === 'global_class_native_candidate') declarations[winner.property] = winner.value;
    }
    declarationsByClass.set(className, declarations);
  }

  return { declarationsByClass, decisions };
}

export function indexPixflowNativeClassCascade(decisions, source = [], layerOrder = null) {
  // Native Bricks classes have no layer field. Order co-occurring classes
  // by the source layer when the original selector and value match exactly.
  const ranks = new Map();
  if (layerOrder?.size) {
    for (const rule of source) {
      if (rule.media || rule.important || rule.outerLayer || !rule.selector.startsWith('.')) continue;
      const rank = rule.condition ? layerOrder.get(rule.condition.replace(/^@layer\s+/i, '')) : layerOrder.size;
      if (rank === undefined) continue;
      const key = [rule.selector, rule.property, rule.value].join('\0');
      ranks.set(key, Math.max(rank, ranks.get(key) ?? 0));
    }
  }
  const byClass = new Map();
  for (const decision of decisions) {
    if (decision.destination !== 'global_class_native_candidate') continue;
    const rank = ranks.size ? ranks.get([decision.selector, decision.property, decision.value].join('\0')) : undefined;
    const candidate = rank === undefined ? decision : { ...decision, layerRank: rank };
    const declarations = byClass.get(decision.className) || new Map();
    // Native spacing controls group the shorthand and physical longhands.
    const properties = /^(?:padding|margin)$/.test(decision.property)
      ? ['top', 'right', 'bottom', 'left'].map(side => `${decision.property}-${side}`)
      : ranks.size && /^(padding|margin)-inline$/.test(decision.property) ? ['left', 'right'].map(side => decision.property.replace(/inline$/, side))
      : ranks.size && /^(padding|margin)-block$/.test(decision.property) ? ['top', 'bottom'].map(side => decision.property.replace(/block$/, side))
      : decision.property === 'gap' ? ['row-gap', 'column-gap'] : [decision.property];
    for (const property of properties) {
      const previous = declarations.get(property);
      if (!previous || compareCascade(candidate, previous) >= 0) declarations.set(property, candidate);
    }
    byClass.set(decision.className, declarations);
  }
  return byClass;
}

export function orderPixflowNativeClassCascade(classNames, index) {
  if (classNames.length < 2) return classNames;
  const declarationsByProperty = new Map();
  for (const className of classNames) {
    for (const [property, declaration] of index.get(className) || []) {
      const declarations = declarationsByProperty.get(property) || [];
      declarations.push(declaration);
      declarationsByProperty.set(property, declarations);
    }
  }
  const conflicts = [...declarationsByProperty.values()].filter(declarations => declarations.length > 1);
  // Bricks adds align-items: initial to the rule for display: grid.
  // Emit the display utility first so an explicit alignment still wins.
  const gridResets = (declarationsByProperty.get('display') || [])
    .filter(rule => /^(?:inline-)?grid$/.test(rule.value));
  const alignments = [...(declarationsByProperty.get('align-items') || []),
    ...(declarationsByProperty.get('place-items') || [])];
  if (!conflicts.length && !(gridResets.length && alignments.length)) return classNames;
  const predecessors = new Map(classNames.map(name => [name, new Set()]));
  for (const reset of gridResets) {
    for (const alignment of alignments) {
      if (alignment.className !== reset.className) predecessors.get(alignment.className).add(reset.className);
    }
  }
  for (const declarations of conflicts) {
    declarations.sort(compareCascade);
    for (let index = 1; index < declarations.length; index++) {
      predecessors.get(declarations[index].className).add(declarations[index - 1].className);
    }
  }
  const ordered = [];
  const emitted = new Set();
  while (ordered.length < classNames.length) {
    const next = classNames.find(name => !emitted.has(name)
      && [...predecessors.get(name)].every(predecessor => emitted.has(predecessor)));
    // When properties disagree, a single class order cannot represent the
    // entire cascade. Preserve the existing order until those rules can be
    // kept in their stylesheet together.
    if (!next) return classNames;
    emitted.add(next);
    ordered.push(next);
  }
  return ordered;
}

export function buildPixflowStyleOwnershipReport({
  cssText = '',
  elementNativeOwners = new Map(),
  localClassNames = new Set(),
  sourceHtml = '',
  globalClasses = [],
  sourceClassIdByName = new Map(),
  usageByClass = new Map(),
  cascadeDecisions = [],
  scopedClassNativeOwners = new Map(),
  nativeSelectorOwners = new Map(),
  pageSettings = {},
  compatibilityContext = {},
  resolvedUndefinedVariableNames = [],
  themeStylePayload = {},
} = {}) {
  const parsed = parseStylesheet(cssText);
  const sourceEvidence = buildSourceSelectorEvidence(sourceHtml, sourceClassIdByName, usageByClass, localClassNames);
  const classById = new Map(arrayValue(globalClasses)
    .map((item) => [firstString(item?.id), item])
    .filter(([id]) => id));
  const publicClassNameBySourceName = new Map();
  if (sourceClassIdByName?.entries) {
    for (const [sourceNameValue, classIdValue] of sourceClassIdByName.entries()) {
      const sourceName = firstString(sourceNameValue);
      const publicName = firstString(classById.get(firstString(classIdValue))?.name);
      if (sourceName && publicName && sourceName !== publicName) {
        publicClassNameBySourceName.set(sourceName, publicName);
      }
    }
  }
  const declaredVariables = new Set(parsed.declarations
    .filter((item) => item.property.startsWith('--'))
    .map((item) => item.property));
  const resolvedVariables = new Set(arrayValue(resolvedUndefinedVariableNames).map(firstString).filter(Boolean));
  const pageCss = firstString(record(pageSettings).customCss);
  const pageDeclarations = indexCssDeclarations(pageCss);
  const classDeclarations = new Map();
  const ownsClassCss = (classId, declaration, sourceClassName) => {
    const css = firstString(record(classById.get(classId)?.settings)._cssCustom);
    if (!css) return false;
    if (!classDeclarations.has(classId)) classDeclarations.set(classId, indexCssDeclarations(css));
    const rootSelector = replacePixflowCssClassSelector(declaration.selector, sourceClassName, '%root%');
    const candidates = [rootSelector, rootSelector.replace('%root%', ':where(%root%)'), declaration.selector];
    const index = classDeclarations.get(classId);
    if (candidates.some(selector => index.has(cssDeclarationKey(selector, declaration)))) return true;
    if (!publicClassNameBySourceName.size) return false;
    // An owner can be emitted as its safe class name while references
    // to other renamed classes still use both alternatives via :is().
    const expanded = expandPublicClassAliases(declaration.selector, publicClassNameBySourceName, sourceClassName);
    if (expanded !== declaration.selector && index.has(cssDeclarationKey(expanded, declaration))) return true;
    const relative = expandPublicClassAliases(rootSelector, publicClassNameBySourceName);
    return relative !== rootSelector && index.has(cssDeclarationKey(relative, declaration));
  };
  const ownsPageCss = declaration => pageCssOwnsDeclaration(pageDeclarations, declaration, publicClassNameBySourceName);
  const themeStyleSettings = record(record(themeStylePayload).settings);
  const themeStyleStylesheet = firstString(record(themeStyleSettings.css).stylesheet);
  const themeStyleDeclarations = new Map(arrayValue(record(record(themeStylePayload).ownership).declarations)
    .map((item) => [[
      firstString(item?.selector),
      firstString(item?.property).toLowerCase(),
      firstString(item?.value),
    ].join('\u0000'), item]));
  const cascadeWinnerKeys = new Set(arrayValue(cascadeDecisions).map((item) => [
    firstString(item?.selector),
    firstString(item?.property).toLowerCase(),
    firstString(item?.value),
  ].join('\u0000')));
  const cascadeWinnersByProperty = new Map(arrayValue(cascadeDecisions)
    .map(item => [[firstString(item?.className), firstString(item?.property).toLowerCase()].join('\u0000'), item]));
  const declarations = [];
  const ignoredDeclarations = [];

  for (const declaration of parsed.declarations) {
    const normalizedSelector = declaration.selector.trim().replace(/\s+/g, ' ');
    const nativeSelector = nativeSelectorOwners.get(normalizedSelector);
    const editableVariant = !declaration.media && !declaration.condition && !declaration.important
      && nativeSelector?.variantProperties?.has(declaration.property);
    if (!editableVariant && declaration.kind !== 'keyframes' && !selectorCanAffectSource(declaration.selector, sourceEvidence)) {
      ignoredDeclarations.push({
        selector: declaration.selector,
        property: declaration.property,
        value: declaration.value,
        sourceOrder: declaration.sourceOrder,
        reason: 'selector_does_not_match_frozen_source_dom',
      });
      continue;
    }
    const classNames = classNamesFromSelector(declaration.selector);
    const mapping = resolvePixflowBricksCssMapping(declaration.property, compatibilityContext);
    const state = simpleClassState(declaration.selector);
    const simpleClass = simpleClassSelector(declaration.selector);
    const relationship = selectorHasRelationship(declaration.selector);
    const pseudoElement = /::[A-Za-z0-9_-]+/.test(declaration.selector);
    const scopedClassId = scopedClassNativeOwners.get(normalizedSelector);
    const selectorSettings = record(arrayValue(classById.get(nativeSelector?.id)?.selectors)
      .find(item => item.selector === nativeSelector?.selector)?.settings);
    const nativeSelectorControl = ownedSettingsControl(selectorSettings, mapping, declaration, compatibilityContext);
    const scopedNativeControl = ownedSettingsControl(record(classById.get(scopedClassId)?.settings), mapping, declaration, compatibilityContext);
    let destination = '';
    let ownerId = '';
    let control = '';
    let fallbackReason = '';
    let emitted = false;
    let browserWinner = 'runtime_selector_preserved';

    const classWinner = simpleClass && cascadeWinnersByProperty.get([simpleClass.className, declaration.property].join('\u0000'));
    if (classWinner && !state && !declaration.media && !declaration.condition
      && (!classWinner.tag || classWinner.tag === simpleClass.tag || classWinner.safelyLiftable)) {
      const winnerKey = [declaration.selector, declaration.property, declaration.value].join('\u0000');
      if (!cascadeWinnerKeys.has(winnerKey)) {
        declarations.push({
          selector: declaration.selector,
          property: declaration.property,
          value: declaration.value,
          important: declaration.important,
          media: declaration.media,
          state: '',
          destination: 'overridden_source_declaration',
          ownerId: '',
          control: '',
          emitted: true,
          fallbackReason: 'overridden_by_higher_priority_source_declaration',
          unresolvedVariables: [],
          sourceOrder: declaration.sourceOrder,
          sourceRule: { selector: declaration.selector, sourceOrder: declaration.sourceOrder },
          browserWinner: 'overridden_source_declaration',
          confidence: 1,
        });
        continue;
      }
      browserWinner = 'author_cascade_winner';
    }

    if (declaration.kind === 'keyframes') {
      destination = 'page_css';
      fallbackReason = 'shared_keyframe_definition';
      emitted = pageCss.includes(declaration.name);
    } else if (declaration.property.startsWith('--')) {
      destination = 'variable_token_candidate';
      fallbackReason = 'custom_property_owned_by_token_phase';
      emitted = true;
    } else if (themeStyleDeclarations.has([declaration.selector, declaration.property, declaration.value].join('\u0000'))) {
      const foundationOwner = record(themeStyleDeclarations.get([declaration.selector, declaration.property, declaration.value].join('\u0000')));
      destination = firstString(foundationOwner.destination, 'theme_style_stylesheet');
      ownerId = firstString(record(themeStylePayload).id);
      control = [firstString(foundationOwner.group), firstString(foundationOwner.control)].filter(Boolean).join('.');
      fallbackReason = destination === 'theme_style_native_control'
        ? 'source_derived_page_foundation_native_control'
        : 'source_derived_page_foundation_scoped_stylesheet';
      emitted = destination === 'theme_style_native_control'
        ? Boolean(firstString(foundationOwner.group) && Object.prototype.hasOwnProperty.call(
          record(themeStyleSettings[firstString(foundationOwner.group)]),
          firstString(foundationOwner.control),
        ))
        : themeStyleStylesheet.includes(declaration.property);
    } else if (/^(?::root|html|body)(?:\b|\s|,)/i.test(declaration.selector)) {
      destination = 'page_css';
      fallbackReason = 'document_level_selector';
      emitted = ownsPageCss(declaration);
    } else if (elementNativeOwners.has(declaration.sourceOrder)) {
      const owner = elementNativeOwners.get(declaration.sourceOrder);
      destination = 'element_native_control';
      ownerId = owner.elementId;
      control = owner.control;
      emitted = true;
    } else if (nativeSelectorControl) {
      destination = 'global_class_native_control';
      ownerId = nativeSelector.id;
      control = 'selectors[' + nativeSelector.selector + '].' + nativeSelectorControl;
      emitted = true;
    } else if (scopedNativeControl) {
      destination = 'global_class_native_control';
      ownerId = scopedClassId;
      control = scopedNativeControl;
      emitted = true;
    } else if (simpleClass || state) {
      const className = firstString(simpleClass?.className, state?.className);
      const classId = firstString(sourceClassIdByName?.get?.(className));
      const settings = record(classById.get(classId)?.settings);
      const possibleControls = arrayValue(mapping.controls);
      const suffix = state ? `:${state.state}` : '';
      const nativeControlKey = possibleControls
        .flatMap((candidate) => {
          const exact = `${candidate}${suffix}`;
          const responsive = declaration.media
            ? Object.keys(settings).filter((key) => key.startsWith(`${exact}:`))
            : [];
          return [exact, ...responsive];
        })
        .find(candidate => controlCoversDeclaration(settings, candidate, declaration.property));
      if (!declaration.important && mapping.ownership === 'native_control' && nativeControlKey) {
        destination = 'global_class_native_control';
        ownerId = classId;
        control = nativeControlKey;
        emitted = true;
      } else {
        destination = 'scoped_class_css';
        ownerId = classId;
        fallbackReason = declaration.important
          ? 'important_cascade_requires_scoped_css'
          : (mapping.ownership === 'native_control' ? 'native_control_not_safe_for_selector' : mapping.reason);
        emitted = ownsClassCss(classId, declaration, className) || ownsPageCss(declaration);
      }
    } else if (classNames.length > 0) {
      destination = 'scoped_class_css';
      fallbackReason = pseudoElement
        ? 'pseudo_element_requires_scoped_css'
        : (relationship ? 'relationship_selector_requires_scoped_css' : 'compound_selector_requires_scoped_css');
      for (const className of classNames) {
        const classId = firstString(sourceClassIdByName?.get?.(className));
        if (!ownsClassCss(classId, declaration, className)) continue;
        ownerId = classId;
        emitted = true;
        break;
      }
      if (!emitted && ownsPageCss(declaration)) {
        destination = 'page_css';
        fallbackReason = 'selector_owner_pruned_page_scope_preserves_source_cascade';
        emitted = true;
      }
    } else {
      destination = 'page_css';
      fallbackReason = 'classless_selector_requires_page_scope';
      emitted = ownsPageCss(declaration);
    }

    const unresolvedVariables = [...String(declaration.value).matchAll(/var\((--[A-Za-z0-9_-]+)/g)]
      .map((match) => match[1])
      .filter((name) => !declaredVariables.has(name) && !resolvedVariables.has(name));
    declarations.push({
      selector: declaration.kind === 'keyframes' ? `@keyframes ${declaration.name}` : declaration.selector,
      property: declaration.kind === 'keyframes' ? '@keyframes' : declaration.property,
      value: declaration.value,
      important: declaration.important,
      media: declaration.media,
      ...(declaration.condition ? { condition: declaration.condition } : {}),
      ...(declaration.outerLayer ? { outerLayer: declaration.outerLayer } : {}),
      state: firstString(state?.state),
      destination,
      ownerId,
      control,
      emitted,
      fallbackReason,
      unresolvedVariables,
      sourceOrder: declaration.sourceOrder,
      sourceRule: { selector: declaration.selector, sourceOrder: declaration.sourceOrder },
      browserWinner,
      confidence: emitted ? (destination === 'global_class_native_control' ? 1 : 0.95) : 0,
    });
  }

  const silentLoss = declarations.filter((item) => !item.emitted && item.destination !== 'variable_token_candidate');
  const unresolved = declarations.filter((item) => item.unresolvedVariables.length > 0);
  const destinations = {
    theme_style_candidate: 0,
    theme_style_native_control: 0,
    theme_style_stylesheet: 0,
    global_class_native_control: 0,
    element_native_control: 0,
    variable_token_candidate: 0,
    scoped_class_css: 0,
    element_css: 0,
    page_css: 0,
    overridden_source_declaration: 0,
  };
  for (const item of declarations) destinations[item.destination] = (destinations[item.destination] || 0) + 1;
  const encoder = new TextEncoder();
  const customCssBytes = arrayValue(globalClasses)
    .reduce((sum, item) => sum + encoder.encode(firstString(record(item?.settings)._cssCustom)).byteLength, 0);
  const pageCssBytes = encoder.encode(pageCss).byteLength;

  return {
    schema: PIXFLOW_HTML_STYLE_OWNERSHIP_SCHEMA,
    version: 1,
    ok: silentLoss.length === 0 && unresolved.length === 0,
    declarationCount: declarations.length,
    ignoredDeclarationCount: ignoredDeclarations.length,
    unresolvedDeclarationCount: unresolved.length,
    silentLossCount: silentLoss.length,
    nativeControlDeclarationCount: (destinations.global_class_native_control || 0) + (destinations.element_native_control || 0),
    themeStyleNativeDeclarationCount: destinations.theme_style_native_control || 0,
    themeStyleStylesheetDeclarationCount: destinations.theme_style_stylesheet || 0,
    fallbackDeclarationCount: (destinations.scoped_class_css || 0)
      + (destinations.page_css || 0)
      + (destinations.theme_style_stylesheet || 0),
    scopedCustomCssBytes: customCssBytes,
    pageCssBytes,
    destinations,
    declarations,
    ignoredDeclarations,
    errors: [
      ...silentLoss.map((item) => ({
        code: 'style_declaration_not_emitted',
        severity: 'error',
        message: `${item.selector} ${item.property} has no verified output owner.`,
        selector: item.selector,
        property: item.property,
      })),
      ...unresolved.map((item) => ({
        code: 'style_value_has_undefined_variable',
        severity: 'error',
        message: `${item.selector} ${item.property} references ${item.unresolvedVariables.join(', ')}.`,
        selector: item.selector,
        property: item.property,
      })),
    ],
  };
}

function indexCssDeclarations(css) {
  return new Set(parseStylesheet(css).declarations.filter(item => item.kind === 'declaration')
    .map(item => cssDeclarationKey(item.selector, item)));
}

// One Bricks spacing control stores multiple sides. Top and bottom entries
// do not represent an inline shorthand that still needs its authored CSS.
function controlCoversDeclaration(settings, key, property) {
  if (!Object.hasOwn(settings, key)) return false;
  const spacing = /^(margin|padding)(?:-(block|inline|left|right|top|bottom))?$/.exec(property);
  if (!spacing || key.split(':')[0] !== '_' + spacing[1]) return true;
  const sides = record(settings[key]);
  const axis = spacing[2];
  const required = !axis ? ['top', 'right', 'bottom', 'left'] : axis === 'inline'
    ? ['left', 'right'] : axis === 'block' ? ['top', 'bottom'] : [axis];
  return required.every(side => Object.hasOwn(sides, side));
}

function ownedSettingsControl(settings, mapping, declaration, compatibilityContext) {
  if (declaration.important || declaration.condition || Object.keys(settings).length === 0) return '';
  let suffix = '';
  if (declaration.media) {
    const width = declaration.media.match(/^\(\s*max-width\s*:\s*(\d+(?:\.\d+)?)px\s*\)$/i)?.[1];
    const breakpoint = width && compatibilityContext.breakpoints?.find(item => !item.base && Number(item.width) === Number(width));
    if (!breakpoint || compatibilityContext.breakpointMode?.mobileFirst) return '';
    suffix = ':' + breakpoint.key;
  }
  if (declaration.property === 'font') {
    const typography = record(settings['_typography' + suffix]);
    return typography['font-family'] && typography['font-size'] ? '_typography' + suffix : '';
  }
  return mapping.controls.map(control => control + suffix).find(control => controlCoversDeclaration(settings, control, declaration.property)) || '';
}

function cssDeclarationKey(selector, { property, media, condition, important }) {
  const normalize = value => String(value || '').trim().replace(/\s+/g, ' ').replace(/\s*([,:>])\s*/g, '$1');
  return [normalize(selector), normalize(media), normalize(condition), property, Boolean(important)].join('\u0000');
}

function expandPublicClassAliases(source, publicClassNameBySourceName, ownerName = '') {
  let aliased = source;
  for (const sourceName of extractPixflowCssClassNames(source)) {
    const publicName = firstString(publicClassNameBySourceName?.get?.(sourceName));
    if (!publicName || publicName === sourceName) continue;
    aliased = replacePixflowCssClassSelector(
      aliased,
      sourceName,
      sourceName === ownerName ? '.' + encodePixflowCssIdentifier(publicName)
        : `:is(.${encodePixflowCssIdentifier(sourceName)},.${encodePixflowCssIdentifier(publicName)})`,
    );
  }
  return aliased;
}

function pageCssOwnsDeclaration(index, declaration, publicClassNameBySourceName) {
  const source = declaration.selector;
  const aliased = expandPublicClassAliases(source, publicClassNameBySourceName);
  for (const selector of new Set([source, aliased])) {
    const roots = ['#brx-content', '#brx-header', '#brx-footer'];
    const candidates = [selector, ...roots.flatMap(root => [`${root} ${selector}`, `:where(${root}) ${selector}`]),
      `:where(${roots.join(', ')}) ${selector}`];
    if (/^(?:html|body|main|:root)(?=\s|>|:lang\(|$)/i.test(selector)) {
      candidates.push(selector.replace(/^(?:html|body|main|:root)/i, '#brx-content'));
    }
    // Uploaded documents use an isolated foundation for body-wide rules.
    // Keep the original media, condition and importance in the lookup.
    if (selector === 'body') candidates.push('#brx-content.pixflow-generated-page');
    if (candidates.some(candidate => index.has(cssDeclarationKey(candidate, declaration)))) return true;
  }
  return false;
}

function buildSourceSelectorEvidence(sourceHtml, sourceClassIdByName, usageByClass, localClassNames) {
  const html = String(sourceHtml || '');
  const markup = html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  const tags = new Set([...markup.matchAll(/<([a-z][a-z0-9-]*)\b/gi)].map((match) => match[1].toLowerCase()));
  const ids = new Set([...markup.matchAll(/\bid\s*=\s*["']([^"']+)["']/gi)].map((match) => match[1]));
  const attributes = new Set([...markup.matchAll(/\s([a-z_:][-a-z0-9_:.]*)\s*(?:=|\s|>)/gi)].map((match) => match[1].toLowerCase()));
  const classes = new Set();
  if (sourceClassIdByName?.keys) {
    for (const name of sourceClassIdByName.keys()) classes.add(String(name));
  }
  // After structure compilation the lifecycle-pruned source-name map is the
  // authority. Fall back to parser usage only for isolated report callers
  // that do not provide that post-structure map.
  if (classes.size === 0 && usageByClass?.keys) {
    for (const name of usageByClass.keys()) classes.add(String(name));
  }
  for (const name of localClassNames) classes.add(name);
  return { htmlPresent: Boolean(html.trim()), tags, ids, attributes, classes };
}

function selectorCanAffectSource(selector, evidence) {
  if (!evidence.htmlPresent) return true;
  const value = String(selector || '').trim();
  const classNames = classNamesFromSelector(value);
  if (classNames.length > 0 && !classNames.every((name) => evidence.classes.has(name))) return false;
  const ids = [...value.matchAll(/#([A-Za-z0-9_-]+)/g)].map((match) => match[1]);
  if (ids.length > 0 && !ids.every((id) => evidence.ids.has(id))) return false;
  const attributes = [...value.matchAll(/\[\s*([A-Za-z_:][-A-Za-z0-9_:.]*)/g)].map((match) => match[1].toLowerCase());
  if (attributes.length > 0 && !attributes.every((name) => evidence.attributes.has(name))) return false;
  if (/^(?:\*|::?before|::?after|:root)(?:\b|$)/i.test(value)) return true;
  const tags = [...value.matchAll(/(?:^|[\s>+~,])([a-z][a-z0-9-]*)\b/gi)]
    .map((match) => match[1].toLowerCase())
    .filter((tag) => !['from', 'to'].includes(tag));
  if (tags.some((tag) => tag !== 'html' && tag !== 'body' && !evidence.tags.has(tag))) return false;
  if (classNames.length > 0 || ids.length > 0 || attributes.length > 0) return true;
  return tags.length === 0 || tags.every((tag) => tag === 'html' || tag === 'body' || evidence.tags.has(tag));
}

export function extractPixflowFontRules(cssText) {
  const faces = [];
  parseStylesheet(cssText, false, faces);
  return faces;
}

function parseStylesheet(cssText, retainRanges = false, fontRules = null, layerOrder = null) {
  // A layer's first appearance, including a statement before its first
  // declaration, fixes its priority. Repeating a sheet does not reorder it.
  const registerLayers = header => {
    const list = /^@layer\s+([\w.,\s-]+)$/i.exec(header)?.[1];
    if (!list) return;
    for (const name of list.split(',').map(item => item.trim().split('.')[0])) {
      if (name && !layerOrder.has(name)) layerOrder.set(name, layerOrder.size);
    }
  };
  const source = String(cssText || '').replace(/\/\*[\s\S]*?\*\//g,
    (comment) => retainRanges ? comment.replace(/[^\r\n]/g, ' ') : ' ');
  const declarations = [];
  let sourceOrder = 0;

  const visit = (text, context = {}, offset = 0) => {
    let cursor = 0;
    while (cursor < text.length) {
      while (cursor < text.length && /\s/.test(text[cursor])) cursor += 1;
      if (cursor >= text.length) break;
      const open = findNextOutside(text, '{', cursor);
      if (open < 0) break;
      const statementEnd = findNextOutside(text.slice(cursor, open), ';', 0);
      if (statementEnd >= 0) {
        if (layerOrder && !offset && text[cursor] === '@') registerLayers(text.slice(cursor, cursor + statementEnd).trim());
        cursor += statementEnd + 1;
        continue;
      }
      if (layerOrder && !offset && text[cursor] === '@') registerLayers(text.slice(cursor, open).trim());
      const close = findBlockClose(text, open);
      if (close < 0) break;
      const ruleStart = cursor;
      const header = text.slice(cursor, open).trim();
      const body = text.slice(open + 1, close);
      cursor = close + 1;
      if (!header) continue;
      const media = header.match(/^@media(?:\s+|(?=\())(.+)$/i);
      if (media) {
        visit(body, { ...context, media: media[1].trim() }, offset + open + 1);
        continue;
      }
      const keyframes = header.match(/^@(?:-[a-z]+-)?keyframes\s+([A-Za-z0-9_-]+)/i);
      if (keyframes) {
        declarations.push({
          kind: 'keyframes',
          name: keyframes[1],
          selector: header,
          property: '@keyframes',
          value: body.trim(),
          important: false,
          media: firstString(context.media),
          sourceOrder: sourceOrder += 1,
        });
        continue;
      }
      if (header.startsWith('@')) {
        if (fontRules && /^@font-face$/i.test(header)) {
          fontRules.push({ body, media: context.media || '' });
          continue;
        }
        // The direct declarations of a parent layer outrank its nested layers.
        const child = /^@layer\s+([\w.-]+)$/i.exec(header);
        const condition = child && /^@layer\s+[\w.-]+$/i.test(context.condition)
          ? context.condition + '.' + child[1] : header;
        const outerLayer = !child && /^@layer\s+[\w.-]+$/i.test(context.condition)
          ? context.condition : context.outerLayer;
        visit(body, { ...context, condition, outerLayer }, offset + open + 1);
        continue;
      }
      if (fontRules) continue;
      for (const selector of splitSelectorList(header)) {
        for (const [property, rawValue, start, end] of parseDeclarations(body)) {
          const parsed = parseImportant(rawValue);
          declarations.push({
            kind: 'declaration',
            selector,
            property: property.startsWith('--') ? property : property.toLowerCase(),
            value: parsed.value,
            important: parsed.important,
            media: firstString(context.media),
            ...(context.condition ? { condition: context.condition } : {}),
            ...(context.outerLayer ? { outerLayer: context.outerLayer } : {}),
            ...(retainRanges ? {
              start: offset + open + 1 + start, end: offset + open + 1 + end,
              ruleStart: offset + ruleStart, ruleBody: offset + open + 1, ruleEnd: offset + close + 1,
            } : {}),
            sourceOrder: sourceOrder += 1,
          });
        }
      }
    }
  };
  visit(source);
  return { declarations };
}

// Insert the whitespace users need in the Bricks code editor only at CSS
// structural boundaries. Strings, escapes, URLs and function arguments can
// themselves contain any of the punctuation used to delimit declarations.
export function formatBricksControlCss(source) {
  const lines = [];
  let start = 0;
  let indent = 0;
  let parentheses = 0;
  let quote = '';
  let customBlock = 0;
  const line = (text) => lines.push('  '.repeat(indent) + text);
  const declaration = (text) => text.replace(/^((?:--|[-a-z])[\w-]*)\s*:\s*/i, '$1: ');

  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === '\\') { i++; continue; }
    if (quote) {
      if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") { quote = char; continue; }
    if (source.startsWith('/*', i)) {
      const end = source.indexOf('*/', i + 2);
      if (end < 0) return source;
      i = end + 1;
      continue;
    }
    if (char === '(' || char === '[') { parentheses++; continue; }
    if (char === ')' || char === ']') { parentheses--; continue; }
    if (parentheses || !'{};'.includes(char)) continue;
    const text = source.slice(start, i).trim();
    if (char === '{' && (customBlock || /^--[\w-]+\s*:/.test(text))) { customBlock++; continue; }
    if (customBlock) {
      if (char === '}') customBlock--;
      continue;
    }
    if (char === '{') {
      line(text + ' {');
      indent++;
    } else if (char === ';') {
      if (text) line(declaration(text) + ';');
    } else {
      if (!indent) return source;
      if (text) line(declaration(text));
      indent--;
      line('}');
    }
    start = i + 1;
  }
  if (quote || indent || parentheses || customBlock) return source;
  const tail = source.slice(start).trim();
  if (tail) line(tail);
  return lines.join('\n');
}

function parseDeclarations(body) {
  const entries = [];
  const source = String(body || '');
  let start = 0;
  let current = '';
  let quote = '';
  let depth = 0;
  const flush = (end) => {
    const separator = findNextOutside(current, ':', 0);
    if (separator > 0) {
      const property = current.slice(0, separator).trim();
      const value = current.slice(separator + 1).trim();
      if (property && (value || /^--[\w-]+$/.test(property))) entries.push([property, value, start, end]);
    }
    current = '';
    start = end;
  };
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === '\\' && index + 1 < source.length) {
      current += char + source[++index];
      continue;
    }
    if (quote) {
      current += char;
      if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === '(' || char === '[') depth += 1;
    if (char === ')' || char === ']') depth = Math.max(0, depth - 1);
    if (char === '{' && depth === 0) {
      const end = findBlockClose(source, index);
      if (end < 0) break;
      // A nested rule is a separate CSS rule. Treating its selector as a
      // property can make the flat page foundation fail its scope check.
      if (/^\s*--[\w-]+\s*:/.test(current)) current += source.slice(index, end + 1);
      else {
        current = '';
        start = end + 1;
      }
      index = end;
      continue;
    }
    if (char === ';' && depth === 0) flush(index + 1);
    else current += char;
  }
  flush(source.length);
  return entries;
}

function compareCascade(left, right) {
  if (left.important !== right.important) return left.important ? 1 : -1;
  if (left.layerRank !== undefined && right.layerRank !== undefined && left.layerRank !== right.layerRank) {
    return left.layerRank - right.layerRank;
  }
  for (let index = 0; index < 3; index += 1) {
    if (left.specificity[index] !== right.specificity[index]) {
      return left.specificity[index] > right.specificity[index] ? 1 : -1;
    }
  }
  return left.sourceOrder === right.sourceOrder ? 0 : (left.sourceOrder > right.sourceOrder ? 1 : -1);
}

function parseImportant(value) {
  const text = String(value || '').trim();
  const priority = /\s*!\s*important\s*$/i;
  return {
    value: text.replace(priority, '').trim(),
    important: priority.test(text),
  };
}

function simpleClassSelector(selector) {
  const value = String(selector || '').trim();
  const classNames = extractPixflowCssClassNames(value);
  if (classNames.length !== 1) return null;
  const encoded = encodePixflowCssIdentifier(classNames[0]);
  const match = value.match(new RegExp(`^([a-z][a-z0-9-]*)?\\.${escapeRegExp(encoded)}$`, 'i'));
  return match ? { className: classNames[0], tag: (match[1] || '').toLowerCase() } : null;
}

function simpleClassState(selector) {
  const value = String(selector || '').trim();
  const classNames = extractPixflowCssClassNames(value);
  if (classNames.length !== 1) return null;
  const encoded = encodePixflowCssIdentifier(classNames[0]);
  const match = value.match(new RegExp(`^(?:[a-z][a-z0-9-]*)?\\.${escapeRegExp(encoded)}:(hover|focus|focus-visible|focus-within|active|visited|disabled|checked)$`, 'i'));
  return match ? { className: classNames[0], state: match[1].toLowerCase() } : null;
}

function selectorHasRelationship(selector) {
  const value = String(selector || '').trim();
  return /\s[>+~]\s/.test(value) || /\s+[.#a-z*[\]]/i.test(value);
}

function classNamesFromSelector(selector) {
  return extractPixflowCssClassNames(selector);
}

export function extractPixflowCssClassNames(selector) {
  const source = String(selector || '');
  const names = [];
  let index = 0;
  while (index < source.length) {
    if (source.startsWith('/*', index)) {
      const end = source.indexOf('*/', index + 2);
      index = end === -1 ? source.length : end + 2;
      continue;
    }
    if (source[index] === '"' || source[index] === "'") {
      index = readPixflowQuotedCssEnd(source, index);
      continue;
    }
    if (source[index] !== '.') {
      index += 1;
      continue;
    }
    const identifier = readPixflowCssIdentifier(source, index + 1);
    if (identifier.value) names.push(decodePixflowCssIdentifier(identifier.value));
    index = Math.max(index + 1, identifier.end);
  }
  return [...new Set(names.filter(Boolean))];
}

export function replacePixflowCssClassSelector(selector, className, replacement) {
  const source = String(selector || '');
  const expected = String(className || '');
  let output = '';
  let index = 0;
  while (index < source.length) {
    if (source[index] === '"' || source[index] === "'") {
      const stop = readPixflowQuotedCssEnd(source, index);
      output += source.slice(index, stop);
      index = stop;
      continue;
    }
    if (source[index] === '.') {
      const identifier = readPixflowCssIdentifier(source, index + 1);
      if (identifier.value && decodePixflowCssIdentifier(identifier.value) === expected) {
        output += replacement;
        index = identifier.end;
        continue;
      }
    }
    output += source[index];
    index += 1;
  }
  return output;
}

export function encodePixflowCssIdentifier(value) {
  return [...String(value || '')].map((character, index) => {
    if (/[A-Za-z0-9_-]/.test(character) && !(index === 0 && /[0-9]/.test(character))) return character;
    if (index === 0 && /[0-9]/.test(character)) return `\\${character.codePointAt(0).toString(16)} `;
    return `\\${character}`;
  }).join('');
}

function readPixflowCssIdentifier(source, start) {
  let index = start;
  while (index < source.length) {
    const character = source[index];
    if (character === '\\') {
      index += 1;
      if (index >= source.length) break;
      if (/[0-9a-f]/i.test(source[index])) {
        let digits = 0;
        while (index < source.length && /[0-9a-f]/i.test(source[index]) && digits < 6) {
          index += 1;
          digits += 1;
        }
        if (/\s/.test(source[index] || '')) index += 1;
      } else index += 1;
      continue;
    }
    if (/[A-Za-z0-9_-]/.test(character) || character.codePointAt(0) > 127) {
      index += 1;
      continue;
    }
    break;
  }
  return { value: source.slice(start, index), end: index };
}

function decodePixflowCssIdentifier(value) {
  return String(value || '').replace(/\\([0-9a-f]{1,6})(?:\s)?|\\(.)/gi, (full, hex, escaped) => (
    hex ? String.fromCodePoint(Number.parseInt(hex, 16)) : escaped
  ));
}

function readPixflowQuotedCssEnd(source, start) {
  const quote = source[start];
  let index = start + 1;
  while (index < source.length) {
    if (source[index] === '\\') {
      index += 2;
      continue;
    }
    index += 1;
    if (source[index - 1] === quote) break;
  }
  return index;
}

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitSelectorList(selector) {
  const source = String(selector || '');
  const result = [];
  let current = '';
  let quote = '';
  let depth = 0;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === '\\' && index + 1 < source.length) {
      current += char + source[++index];
      continue;
    }
    if (quote) {
      current += char;
      if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    if (char === '(' || char === '[') depth += 1;
    if (char === ')' || char === ']') depth = Math.max(0, depth - 1);
    if (char === ',' && depth === 0) {
      if (current.trim()) result.push(current.trim());
      current = '';
    } else current += char;
  }
  if (current.trim()) result.push(current.trim());
  return result;
}

function findNextOutside(text, target, start, end = text.length) {
  let quote = '';
  let depth = 0;
  for (let index = start; index < end; index += 1) {
    const char = text[index];
    if (char === '\\' && index + 1 < text.length) {
      index += 1;
      continue;
    }
    if (quote) {
      if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '(' || char === '[') depth += 1;
    if (char === ')' || char === ']') depth = Math.max(0, depth - 1);
    if (char === target && depth === 0) return index;
  }
  return -1;
}

function findBlockClose(text, open) {
  let depth = 0;
  let quote = '';
  for (let index = open; index < text.length; index += 1) {
    const char = text[index];
    if (char === '\\' && index + 1 < text.length) {
      index += 1;
      continue;
    }
    if (quote) {
      if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '{') depth += 1;
    if (char === '}' && --depth === 0) return index;
  }
  return -1;
}

function arrayValue(value) {
  return Array.isArray(value) ? value : [];
}

function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function positiveInteger(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : 0;
}
