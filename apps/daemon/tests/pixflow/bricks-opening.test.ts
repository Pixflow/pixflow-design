import { describe, expect, it, vi } from 'vitest';
import { openingScript } from '../../src/pixflow/bricks-opening.js';

const run = new Function('builder', 'args', 'return (async () => {' + openingScript + '})()');
const nodes = [
  {type:'section', role:'hero', style:{_padding:{top:'4rem'}}},
  {type:'container',parent:0},
  {type:'heading',parent:1,settings:{tag:'h1',text:'Plan your walking holiday'}},
  {type:'text-basic',parent:1,settings:{text:'Find your trip'}},
];
function canvas() {
  const content: {id:string; children:string[]}[] = [];
  const add = vi.fn(({parent}: {parent:string|number}) => {
    const item = {id:String(content.length+1),children:[]};
    content.find(other=>other.id===parent)?.children.push(item.id);
    content.push(item);
    return item;
  });
  return {state:{content},api:{$_addNewElement:add},createPageClass:vi.fn(()=> 'native-class-id')};
}
describe('prepared native opening', () => {
  it('writes supplied copy, native styling and sibling order, and refuses to replay over a page', async () => {
    const builder=canvas();
    await expect(run(builder,{nodes})).resolves.toEqual({openingId:'1',elementIds:['1','2','3','4']});
    expect(builder.api.$_addNewElement.mock.calls).toMatchObject([
      [{element:{settings:{_cssGlobalClasses:['native-class-id']}}}],
      [{parent:'1',index:0}], [{parent:'2',index:0,element:{settings:{tag:'h1',text:nodes[2]?.settings?.text}}}], [{parent:'2',index:1}],
    ]);
    await expect(run(builder,{nodes})).rejects.toThrow('empty page');
    expect(builder.api.$_addNewElement).toHaveBeenCalledTimes(4);
  });
  it('rejects a broken tree before creating any classes or elements', async () => {
    const builder=canvas();
    await expect(run(builder,{nodes:[...nodes,{type:'image',parent:12}]})).rejects.toThrow('parent');
    expect(builder.api.$_addNewElement).not.toHaveBeenCalled();
    expect(builder.createPageClass).not.toHaveBeenCalled();
  });
});
