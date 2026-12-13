import { open, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

const skillId = /^[a-z0-9][a-z0-9_-]{0,79}$/i;

/** Only inspect the user's current message and composer tags, never history or generated guidance. */
export function turnSkills(prompt: unknown, tags?: unknown): string[] {
  const names = new Set<string>();
  if (Array.isArray(tags)) for (const tag of tags) {
    const id = typeof tag === 'string' ? tag.replace(/^skill:/i, '') : '';
    if (skillId.test(id)) names.add(id.toLowerCase());
  }
  if (typeof prompt === 'string' && !/^## (?:user|assistant|system)\s*$/im.test(prompt)) {
    const plain = prompt.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60[^\x60]*\x60|https?:\/\/\S+|^>.*$|“[^”]*”|\x22[^\x22]*\x22/gm, ' ');
    for (const clause of plain.split(/[,.!?;\n]+|\bbut\b/i)) {
      if (/\b(?:without|avoid|skip|disable|ignore|never|not|don['’]t)\b/i.test(clause)) continue;
      for (const match of clause.matchAll(/(?:^|\s)[/$]([a-z][a-z0-9_-]*)(?=\s|,|$)|\b(?:use|using|enable|apply|with)\s+(?:the\s+)?([a-z][a-z0-9_-]*)\s+skill\b|\b(?:use|apply|invoke)\s+(impeccable)(?=\s+(?:for|on|to)\b|\s*$)/gi)) {
        const id = match[1] ?? match[2] ?? match[3];
        if (id && skillId.test(id)) names.add(id.toLowerCase());
      }
    }
  }
  return [...names].sort();
}

export function skillGuidance(names: string[]): string {
  return 'Use relevant Pixflow site skills. Personal CLI skills are opt-in for each turn. ' +
    (names.length ? 'Requested this turn: '+names.join(', ')+'.' : 'No personal CLI skill was requested this turn.');
}

/** Impeccable registers standalone user hooks separately from its skill. Its own opt-out
 * silences those hooks without changing provider settings or suppressing unrelated hooks. */
export function applyOptionalHookPolicy(env: NodeJS.ProcessEnv, names: string[]): NodeJS.ProcessEnv {
  return names.includes('impeccable') ? { ...env } : { ...env, IMPECCABLE_HOOK_DISABLED: '1' };
}

// Some providers address a user skill by its directory and others by its frontmatter name.
async function skillAlias(directory: string): Promise<string | undefined> {
  const file = await open(path.join(directory, 'SKILL.md'),'r').catch(() => undefined);
  if (!file) return;
  try {
    const header = Buffer.alloc(2048);
    const {bytesRead} = await file.read(header, 0, header.length, 0);
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(header.toString('utf8',0,bytesRead))?.[1];
    return frontmatter?.match(/^name:\s*["']?([a-z0-9][a-z0-9_-]{0,79})["']?\s*$/im)?.[1]?.toLowerCase();
  } finally { await file.close(); }
}

async function personalSkillNames(directory: string, names: string[], commands = false, prefix = '', matchAliases = false): Promise<string[]> {
  const entries = await readdir(directory, {withFileTypes:true}).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EACCES' || error.code === 'EPERM') return [];
    throw error;
  });
  const groups = await Promise.all(entries.map(async entry => {
    if (entry.name.startsWith('.')) return [];
    if (commands && entry.isDirectory()) return personalSkillNames(path.join(directory,entry.name),names,true,prefix+entry.name+':');

    if (commands && entry.name.endsWith('.md')) return [prefix+entry.name.slice(0,-3)];
    if (!commands && (entry.isDirectory() || entry.isSymbolicLink())) {
      if (entry.name === 'synced' && entry.isDirectory()) return personalSkillNames(path.join(directory,entry.name),names,false,'',matchAliases);
      const alias = names.length || matchAliases ? await skillAlias(path.join(directory,entry.name)) : undefined;
      if ((alias && names.includes(alias)) || names.includes(entry.name.toLowerCase())) return [];
      return matchAliases && alias ? [entry.name,alias] : [entry.name];
    }
    return [];
  }));
  return groups.flat();
}

export async function claudeSkillArgs(env: NodeJS.ProcessEnv, names: string[]): Promise<string[]> {
  const root = env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude');
  const [skills, commands, companions] = await Promise.all([
    personalSkillNames(path.join(root,'skills'),names),
    personalSkillNames(path.join(root,'commands'),names,true),
    names.includes('impeccable') ? Promise.resolve<string[]>([]) : personalSkillNames(path.join(root,'agents'),names,true),
  ]);
  const hidden = [...new Set([...skills,...commands])].filter(name => !names.includes(name.toLowerCase())).sort();
  const helperNames = ['impeccable-asset-producer','impeccable-documenter','impeccable-finish-reviewer','impeccable-manual-edit-applier'];
  const deny = helperNames.filter(name=>companions.includes(name)).map(name=>'Agent('+name+')');
  if (!hidden.length && !deny.length) return [];
  return ['--settings',JSON.stringify({
    ...(hidden.length ? {skillOverrides:Object.fromEntries(hidden.map(name=>[name,'off']))} : {}),
    ...(deny.length ? {permissions:{deny}} : {}),
  })];
}

// OpenCode's per-skill rules merge into the process configuration. Emit only exact
// denials; omitting an explicitly requested name preserves its existing permissions.
export async function restrictOpenCodeSkills(env: NodeJS.ProcessEnv, names: string[]): Promise<void> {
  const home = env.USERPROFILE || env.HOME || homedir();
  const roots = [path.join(home,'.agents','skills'),path.join(home,'.claude','skills'),
    path.join(env.XDG_CONFIG_HOME || path.join(home,'.config'),'opencode','skills')];
  if (env.OPENCODE_CONFIG_DIR) roots.push(path.join(env.OPENCODE_CONFIG_DIR,'skills'));
  const groups = await Promise.all(roots.map(root=>personalSkillNames(root,names,false,'',true)));
  const hidden = [...new Set(groups.flat())].filter(id=>skillId.test(id) && !names.includes(id.toLowerCase()));
  if (!hidden.length) return;
  const content = JSON.parse(env.OPENCODE_CONFIG_CONTENT || '{}');
  const asRules = (rules: unknown): Record<string,unknown> => typeof rules === 'string' ? {'*':rules} :
    rules && typeof rules === 'object' && !Array.isArray(rules) ? {...rules} : {};
  const permission = asRules(content.permission);
  const skills = asRules(permission.skill);
  for (const id of hidden) skills[id] = 'deny';
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({...content,permission:{...permission,skill:skills}});
}

type Skill = {scope:string; name:string; enabled:boolean; path:string};
export function codexSkillConfig(skills: Skill[], existing: unknown[], names: string[]) {
  const hidden = skills.filter(skill => skill.scope === 'user' && skill.enabled && !names.includes(skill.name.toLowerCase()));
  return [...existing,...hidden.map(skill=>({path:skill.path,enabled:false}))];
}

/** Read effective settings alongside user-scoped skills so applying a turn filter
 * retains existing provider denials, including managed policies. Both RPCs are local. */
export async function codexPersonalSkillSettings(
  call: (method: string, params: Record<string,unknown>) => Promise<any>,
  cwd: string, names?: string[],
): Promise<Record<string,unknown>> {
  if (!names) return {};
  try {
    const [inventory, effective] = await Promise.all([
      call('skills/list', {cwds:[cwd]}),
      call('config/read', {cwd, includeLayers:false}),
    ]);
    const existing = effective.config?.skills?.config ?? [];
    const skills = inventory.data.flatMap((row: {skills:Skill[]}) => row.skills);
    const merged = codexSkillConfig(skills,existing,names);
    return merged.length > existing.length ? {'skills.config':merged} : {};
  } catch (error) {
    if ((error as {rpcCode?:number}).rpcCode === -32601) return {};
    throw error;
  }
}
