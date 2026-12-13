/** Prepared script for the existing page-bound bricks.run transport. All copy and styling come from the caller. */
export const openingScript = `
if (builder.state.content.length || builder.state.templateType === 'header' || builder.state.templateType === 'footer')
  throw new Error('Opening requires an empty page. Inspect the current canvas before editing.');
const nodes = args.nodes;
const types = ['section','container','block','div','heading','text-basic','button','text-link','image'];
if (!Array.isArray(nodes) || !nodes.length || !nodes.some(n => n?.type === 'heading' && n.settings?.tag === 'h1' && n.settings?.text?.trim()))
  throw new Error('Supply a real H1 for the opening.');
for (const [i,n] of nodes.entries()) {
  if (!n || !types.includes(n.type) || (i === 0 ? n.type !== 'section' || n.parent != null : !Number.isInteger(n.parent) || n.parent < 0 || n.parent >= i))
    throw new Error('Start with one section. Each child needs the index of an earlier parent.');
  if (n.style && (!n.role || !/^[a-z][a-z0-9_-]*$/i.test(n.role))) throw new Error('Name each styled role.');
}
const ids = [];
for (const [i,n] of nodes.entries()) {
  const parent = i ? builder.state.content.find(el => el.id === ids[n.parent]) : null;
  if (i && !parent) throw new Error('Parent is no longer on the canvas.');
  const settings = {...n.settings};
  if (n.style) settings._cssGlobalClasses = [...(settings._cssGlobalClasses || []), builder.createPageClass(n.role, n.style)];
  const added = await builder.api.$_addNewElement({element:{name:n.type,settings},parent:parent?.id || 0,index:parent?.children.length || 0,nestableChildrenSkip:true});
  ids.push(added.id);
}
return {openingId:ids[0],elementIds:ids};
`;

export const openingInstructions = 'When asked to build a full page on an empty canvas, your first deliverable is the styled hero alone. Dispatch it before writing any code, classes or content for later sections. Use pixflow_call with tool "bricks.run", codeFile "pixflow-opening.js" (already prepared), arguments {args:{nodes:[...]}}. Supply the actual hero directly in that call. Each node is {type,parent?,role?,style?,settings?}. Start with a section. Children use the zero-based index of their parent. style contains native Bricks class controls; settings contains content such as {tag:"h1",text:"..."}. Pixflow allocates collision-free page classes. The top of BRICKS-CONTEXT.md lists matching site colour roles for the brief; use those directly when available. Defer media discovery for later sections until the opening is on canvas. After the receipt, build each remaining section with builder.addTree({type,settings,children:[...]}, optionalParentId) when available, returning native IDs in tree order. This inserts the whole subtree synchronously; use builder.step for visible progress between sections or ordinary native calls on older builders. Reuse receipt IDs and the confirmed palette. For a native form, put fields and showLabels on the form element itself. For required markers use requiredAsterisk:true with disableRequiredAsteriskInPlaceholder:true, or omit requiredAsterisk if labels already say required: Bricks renders labels from element settings. Its class styles fieldMargin (group gutters on both axes) and fieldPadding (inside inputs). Review the exact preview URL returned by bricks.save with bricks.preview or bricks.layout at desktop and mobile widths, including representative lower content. Group fixes for observed defects, then recheck the affected views. Stop when the layout and interactions meet the brief. For a different opening structure use the native tools directly, still dispatching the opening first.';
