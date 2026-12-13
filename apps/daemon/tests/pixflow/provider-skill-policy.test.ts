import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { turnSkills, applyOptionalHookPolicy, claudeSkillArgs, codexSkillConfig, codexPersonalSkillSettings, restrictOpenCodeSkills } from '../../src/pixflow/provider-skill-policy.js';

const scratch: string[] = [];
async function temporaryHome() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pixflow-test-'));
  scratch.push(root);
  return root;
}
afterEach(async () => {
  for (const root of scratch.splice(0)) await rm(root,{recursive:true,force:true});
});

describe('Pixflow per-turn personal skills', () => {
  it('enables only explicit current-turn requests', () => {
    expect(turnSkills('Make the design impeccable.')).toEqual([]);
    expect(turnSkills('Use Impeccable for this build.')).toEqual(['impeccable']);
    expect(turnSkills('Use impeccable typography.')).toEqual([]);
    expect(turnSkills('Please use the Impeccable skill for this build.')).toEqual(['impeccable']);
    expect(turnSkills('The draft says “please use the Impeccable skill”.')).toEqual([]);
    expect(turnSkills('Skip the local review, but use the team-style skill.')).toEqual(['team-style']);
    expect(turnSkills('## user\nUse the impeccable skill.\n\n## assistant\nDone.\n\n## user\nContinue.')).toEqual([]);
    expect(turnSkills('Do not use the Impeccable skill.')).toEqual([]);
    expect(turnSkills('Read https://site/impeccable and `/impeccable`.')).toEqual([]);
    expect(turnSkills('/impeccable please', ['skill:team-style'])).toEqual(['impeccable', 'team-style']);
  });
  it('respects an existing hook opt-out and does not change the parent environment', () => {
    const env = { EXAMPLE: 'unchanged' };
    expect(applyOptionalHookPolicy(env, [])).toEqual({...env, IMPECCABLE_HOOK_DISABLED:'1'});
    expect(applyOptionalHookPolicy(env, ['impeccable'])).toEqual(env);
    expect(applyOptionalHookPolicy({...env,IMPECCABLE_HOOK_DISABLED:'1'}, ['impeccable']).IMPECCABLE_HOOK_DISABLED).toBe('1');
    expect(env).toEqual({EXAMPLE:'unchanged'});
  });
  it('hides personal Claude skills without altering on-disk settings', async () => {
    const root = await temporaryHome();
    for (const name of ['team-style','impeccable']) {
      await mkdir(path.join(root,'skills',name),{recursive:true});
      await writeFile(path.join(root,'skills',name,'SKILL.md'), '---\nname: '+name+'\n---\n');
    }
    await writeFile(path.join(root,'settings.json'),'{"hooks":{}}');
    const args = await claudeSkillArgs({CLAUDE_CONFIG_DIR:root}, ['team-style']);
    expect(JSON.parse(args[1]!)).toEqual({skillOverrides:{impeccable:'off'}});
    expect(await readFile(path.join(root,'settings.json'),'utf8')).toBe('{"hooks":{}}');
  });
  it('filters the personal Impeccable companion agents only while the skill is inactive', async () => {
    const root=await temporaryHome();
    await mkdir(path.join(root,'agents'));
    for (const name of ['impeccable-finish-reviewer','my-permission-reviewer']) await writeFile(path.join(root,'agents',name+'.md'),name);
    const args = await claudeSkillArgs({CLAUDE_CONFIG_DIR:root},[]);
    expect(JSON.parse(args[1]!)).toEqual({permissions:{deny:['Agent(impeccable-finish-reviewer)']}});
    expect(await claudeSkillArgs({CLAUDE_CONFIG_DIR:root},['impeccable'])).toEqual([]);
  });
  it('recognises a Claude skill whose display name differs from its folder', async () => {
    const root = await temporaryHome();
    await mkdir(path.join(root,'skills','company-folder'),{recursive:true});
    await writeFile(path.join(root,'skills','company-folder','SKILL.md'),'---\nname: house-style\n---\n');
    expect(await claudeSkillArgs({CLAUDE_CONFIG_DIR:root},['house-style'])).toEqual([]);
  });
  it('adds OpenCode skill denials without granting other permissions or replacing MCP settings', async () => {
    const home = await temporaryHome();
    for (const name of ['personal-review','opt-in']) {
      const folder=path.join(home,'.agents','skills',name);
      await mkdir(folder,{recursive:true}); await writeFile(path.join(folder,'SKILL.md'),'---\nname: '+name+'\n---\n');
    }
    const original={mcp:{site:{enabled:true}},permission:{edit:'ask',skill:{'opt-in':'deny'}}};
    const env={USERPROFILE:home,OPENCODE_CONFIG_CONTENT:JSON.stringify(original)};
    await restrictOpenCodeSkills(env,['opt-in']);
    expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT)).toEqual({...original,permission:{edit:'ask',skill:{'opt-in':'deny','personal-review':'deny'}}});
  });
  it('falls back only for unsupported Codex RPC methods', async () => {
    const failed = async () => { throw Object.assign(new Error('Method not found'),{rpcCode:-32601}); };
    expect(await codexPersonalSkillSettings(failed,'cwd',[])).toEqual({});
    await expect(codexPersonalSkillSettings(async()=>{throw new Error('unexpected rejection')},'cwd',[])).rejects.toThrow('unexpected rejection');
  });
  it('keeps existing Codex restrictions, system and administrator skills', () => {
    const metadata = ['user','user','admin','system'].map((scope,i)=>({scope,name:'skill-'+i,path:'/home/'+i+'/SKILL.md',enabled:true}));
    const existing = [{name:'forbidden',enabled:false}];
    expect(codexSkillConfig(metadata,existing,['skill-0'])).toEqual([...existing,{path:'/home/1/SKILL.md',enabled:false}]);
  });
});
