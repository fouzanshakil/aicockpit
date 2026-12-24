import { promises as fs } from 'fs';
import * as path from 'path';
import type { AgentItem, Scope, ScanContext } from '../core/types';
import { exists, listDir, makeFileItem, statSafe } from '../core/fsutil';
import { editJson } from '../library/io';
import { partSummary, pluginParts, readJson, type Json, type PluginPart } from './parts';

/*
 * Claude Code plugins: what is installed, and where each plugin is on. `enabledPlugins` in the settings files decides,
 * and the closest file that names a plugin wins: managed, then settings.local.json, settings.json, then the user's own.
 * Installing and removing is left to Claude Code itself (see cli.ts).
 */
export type Origin = 'marketplace' | 'skills-dir' | 'synced';
export type InstallScope = 'user' | 'project' | 'local' | 'managed';
export interface Install { scope: InstallScope; /** Set for project and local installs. */ project?: string; dir: string; version?: string }
export interface Plugin {
  /** name@marketplace, name@skills-dir or name@synced: the key in `enabledPlugins`. */
  id: string;
  name: string;
  /** The name in front of its skills and agents, which can differ from the name it is installed by. */
  prefix: string;
  from: string;
  origin: Origin;
  description?: string;
  installs: Install[];
  /** Runs straight from a marketplace folder on this computer, so no install is needed. */
  inPlace?: boolean;
  /** State when no settings file names it. */
  byDefault: boolean;
  /** A claude.ai plugin that the user's organization does not let them turn off. */
  required?: boolean;
  /** Ids of plugins that this one needs. */
  needs: string[];
}
export type Layer = 'managed' | 'local' | 'project' | 'user' | 'default';
export interface PluginState { on: boolean; /** The settings that decide. */ by: Layer; /** The copy that Claude Code loads here, if there is one. */ install?: Install }

const samePath = (a: string, b: string) => (process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const isOn = (v: unknown) => v !== false;

function managedDir(ctx: ScanContext): string {
  return ctx.managedDir ?? (process.platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : process.platform === 'win32' ? 'C:\\Program Files\\ClaudeCode' : '/etc/claude-code');
}
async function enabledIn(...files: string[]): Promise<Json> {
  let out: Json = {};
  for (const f of files) { const v = (await readJson(f))?.enabledPlugins; if (isObj(v)) out = { ...out, ...v }; }
  return out;
}
const localFile = (root: string) => path.join(root, '.claude', 'settings.local.json');

export class PluginSet {
  plugins: Plugin[] = [];
  managed: Json = {};
  user: Json = {};
  local = new Map<string, Json>();
  shared = new Map<string, Json>();
  private partsOf = new Map<string, Promise<PluginPart[]>>();
  constructor(readonly entries: Map<string, Json> = new Map()) {}

  get(id: string) { return this.plugins.find((p) => p.id === id); }

  /** The copy that a session in `root` would load: the project's own install first, then the user's. */
  installFor(p: Plugin, root?: string): Install | undefined {
    const own = root ? p.installs.filter((i) => i.project && samePath(i.project, root)) : [];
    return own.find((i) => i.scope === 'local') ?? own[0] ?? p.installs.find((i) => !i.project) ?? (p.inPlace ? p.installs[0] : undefined);
  }

  state(p: Plugin, root?: string, skipLocal = false): PluginState {
    const install = this.installFor(p, root);
    if (p.required) return { on: true, by: 'managed', install };
    const layers: [Layer, Json | undefined][] = [['managed', this.managed], ['local', root && !skipLocal ? this.local.get(root) : undefined], ['project', root ? this.shared.get(root) : undefined], ['user', this.user]];
    const hit = layers.find(([, v]) => v && p.id in v);
    return hit ? { on: isOn(hit[1]![p.id]), by: hit[0], install } : { on: p.byDefault, by: 'default', install };
  }
  /** On in the settings and present on this computer. */
  loads(p: Plugin, root?: string): boolean { const s = this.state(p, root); return s.on && !!s.install; }

  parts(p: Plugin, install: Install): Promise<PluginPart[]> {
    const key = `${p.id}\0${install.dir}`;
    let hit = this.partsOf.get(key);
    if (!hit) this.partsOf.set(key, hit = readJson(path.join(install.dir, '.claude-plugin', 'plugin.json')).then((m) => pluginParts(install.dir, isObj(m) ? m : undefined, this.entries.get(p.id))).catch(() => []));
    return hit;
  }

  /** Whether a plugin can be used in a place at all: a plugin saved in one project stays there. */
  fits(p: Plugin, root?: string): boolean { return p.origin !== 'skills-dir' || !!this.installFor(p, root); }

  /** Projects that install the plugin or name it in their settings. */
  namedIn(p: Plugin, root: string): boolean {
    return p.id in (this.local.get(root) ?? {}) || p.id in (this.shared.get(root) ?? {}) || p.installs.some((i) => i.project && samePath(i.project, root));
  }
}

/** Reads what is installed and all settings that turn plugins on or off. Never runs anything. */
export async function readPlugins(roots: string[], ctx: ScanContext): Promise<PluginSet> {
  const base = process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR || path.join(ctx.claudeDir, 'plugins');
  const set = new PluginSet();
  const mdir = managedDir(ctx);
  const drops = (await listDir(path.join(mdir, 'managed-settings.d'))).map((e) => e.name).filter((n) => n.endsWith('.json') && !n.startsWith('.')).sort();
  set.managed = await enabledIn(path.join(mdir, 'managed-settings.json'), ...drops.map((n) => path.join(mdir, 'managed-settings.d', n)));
  set.user = await enabledIn(path.join(ctx.claudeDir, 'settings.json'));
  for (const r of roots) {
    set.local.set(r, await enabledIn(localFile(r)));
    set.shared.set(r, await enabledIn(path.join(r, '.claude', 'settings.json')));
  }

  const byId = new Map<string, Plugin>();
  const describe = async (p: Plugin) => {
    const dir = p.installs[0]?.dir;
    const m = dir ? await readJson(path.join(dir, '.claude-plugin', 'plugin.json')) : undefined;
    const e = set.entries.get(p.id);
    if (typeof m?.name === 'string') p.prefix = m.name;
    p.description = [m?.description, e?.description].find((d) => typeof d === 'string');
    if (p.origin !== 'marketplace') p.byDefault = m?.defaultEnabled !== false;
    for (const d of Array.isArray(m?.dependencies) ? m.dependencies : []) {
      const name = typeof d === 'string' ? d : d?.name;
      if (typeof name === 'string') p.needs.push(name.includes('@') ? name : `${name}@${d?.marketplace ?? p.from}`);
    }
  };
  const make = (id: string, origin: Origin): Plugin => {
    const at = id.lastIndexOf('@');
    const name = at > 0 ? id.slice(0, at) : id;
    const p: Plugin = { id, name, prefix: name, from: at > 0 ? id.slice(at + 1) : '', origin, installs: [], byDefault: false, needs: [] };
    byId.set(id, p);
    return p;
  };

  // Marketplaces: the catalogs, for descriptions and for plugins that run straight from a local folder.
  const known = await readJson(path.join(base, 'known_marketplaces.json'));
  const catalogs = new Map<string, { root: string; local: boolean; entries: Map<string, Json>; pluginRoot: string }>();
  for (const [name, k] of Object.entries<any>(isObj(known) ? known : {})) {
    if (typeof k?.installLocation !== 'string') continue;
    const isFile = k.installLocation.endsWith('.json');
    const file = isFile ? k.installLocation : path.join(k.installLocation, '.claude-plugin', 'marketplace.json');
    const dir = path.dirname(file);
    const j = await readJson(file);
    const entries = new Map<string, Json>((Array.isArray(j?.plugins) ? j.plugins : []).filter(isObj).map((e: Json) => [String(e.name), e]));
    catalogs.set(name, { root: path.basename(dir) === '.claude-plugin' ? path.dirname(dir) : dir, local: ['directory', 'file'].includes(k.source?.source), entries, pluginRoot: String(j?.metadata?.pluginRoot ?? '') });
  }

  const records = (await readJson(path.join(base, 'installed_plugins.json')))?.plugins;
  const named = [set.managed, set.user, ...set.local.values(), ...set.shared.values()].flatMap((v) => Object.keys(v).filter((id) => isOn(v[id])));
  const ids = new Set([...Object.keys(isObj(records) ? records : {}), ...named].filter((id) => id.lastIndexOf('@') > 0 && !/@(inline|skills-dir|synced|builtin)$/.test(id)));
  for (const id of ids) {
    const p = make(id, 'marketplace');
    const raw = isObj(records) ? records[id] : undefined;
    for (const r of Array.isArray(raw) ? raw : isObj(raw) ? [raw] : []) {
      if (typeof r?.installPath !== 'string') continue;
      const scope: InstallScope = ['project', 'local', 'managed'].includes(r.scope) ? r.scope : 'user';
      p.installs.push({ scope, dir: r.installPath, version: r.version, project: scope === 'project' || scope === 'local' ? String(r.projectPath ?? '') : undefined });
    }
    const cat = catalogs.get(p.from);
    const entry = cat?.entries.get(p.name);
    if (entry) set.entries.set(id, entry);
    if (cat?.local && typeof entry?.source === 'string') {
      const dir = path.resolve(cat.root, entry.source.startsWith('./') ? '' : cat.pluginRoot, entry.source);
      if ((await statSafe(dir))?.isDirectory()) {
        p.inPlace = true;
        if (p.installs.length) p.installs.forEach((i) => { i.dir = dir; }); else p.installs.push({ scope: 'user', dir });
      }
    }
    await describe(p);
  }

  // Plugin folders saved next to the skills.
  for (const root of [undefined, ...roots.filter((r) => path.join(r, '.claude') !== ctx.claudeDir)]) {
    const dir = path.join(root ? path.join(root, '.claude') : ctx.claudeDir, 'skills');
    for (const e of await listDir(dir)) {
      const at = path.join(dir, e.name);
      const m = await readJson(path.join(at, '.claude-plugin', 'plugin.json'));
      if (typeof m?.name !== 'string') continue;
      const id = `${m.name}@skills-dir`;
      const p = byId.get(id) ?? make(id, 'skills-dir');
      p.installs.push({ scope: root ? 'project' : 'user', project: root, dir: at, version: m.version });
    }
  }

  // Plugins that Claude Code downloaded from the user's claude.ai account; the newest folder is the account in use.
  const synced = path.join(ctx.claudeDir, 'plugins', 'synced');
  const buckets = (await Promise.all((await listDir(synced)).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map(async (e) => ({ dir: path.join(synced, e.name), at: (await statSafe(path.join(synced, e.name)))?.mtimeMs ?? 0 })))).sort((a, b) => b.at - a.at);
  for (const e of buckets.length ? await listDir(buckets[0].dir) : []) {
    const at = path.join(buckets[0].dir, e.name);
    const m = e.isDirectory() && !e.name.startsWith('.') ? await readJson(path.join(at, '.claude-plugin', 'plugin.json')) : undefined;
    if (typeof m?.name !== 'string') continue;
    const p = make(`${m.name}@synced`, 'synced');
    p.installs.push({ scope: 'user', dir: at, version: m.version });
    p.required = (await readJson(`${at}.meta.json`))?.installation_preference === 'required' || undefined;
  }
  for (const p of byId.values()) if (p.origin !== 'marketplace') await describe(p);
  set.plugins = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return set;
}

/** What the views need to know about a plugin row. */
export interface PluginMeta {
  id: string; prefix: string; from: string; origin: Origin; version?: string; by: Layer; parts: PluginPart[];
  /** The scope of the install that belongs to this row; missing when the row only turns a plugin on or off. */
  installed?: InstallScope;
  /** On in the settings, but there is nothing here to load. */
  missing?: boolean;
  /** Only used in projects that are not shown. */
  elsewhere?: string[];
}
export const pluginOf = (i: AgentItem): PluginMeta | undefined => (i.kind === 'plugin' ? i.meta.plugin as PluginMeta | undefined : undefined);

/** One row per plugin at the user level, and one in every project that installs it or decides about it. */
export async function pluginItems(set: PluginSet, roots: string[], ctx: ScanContext): Promise<AgentItem[]> {
  const out: AgentItem[] = [];
  const row = async (p: Plugin, root: string | undefined, elsewhere?: string[]) => {
    const s = set.state(p, root);
    const install = s.install ?? (elsewhere ? p.installs[0] : undefined);
    const mine = root ? install?.project && samePath(install.project, root) : install && !install.project;
    const parts = install ? await set.parts(p, install) : [];
    const missing = s.on && !install;
    const settings = root ? (s.by === 'local' ? localFile(root) : path.join(root, '.claude', 'settings.json')) : path.join(ctx.claudeDir, 'settings.json');
    let file = settings;
    if (install) for (const f of ['.claude-plugin/plugin.json', 'README.md', 'SKILL.md']) if (await exists(path.join(install.dir, f))) { file = path.join(install.dir, f); break; }
    const gone = install && !(await exists(install.dir));
    const scope: Scope = !root ? (install?.scope === 'managed' || s.by === 'managed' ? 'managed' : 'user') : mine ? install!.scope as Scope : s.by === 'project' ? 'project' : 'local';
    const meta: PluginMeta = { id: p.id, prefix: p.prefix, from: p.from, origin: p.origin, version: install?.version, by: s.by, parts, installed: mine && p.origin === 'marketplace' && !gone ? install!.scope : undefined, missing: missing || undefined, elsewhere };
    const item = await makeFileItem({
      tool: 'claude-code', kind: 'plugin', scope, file, name: p.name, workspaceRoot: root,
      description: p.description, enabled: elsewhere ? 'unknown' : s.on ? 'on' : 'off', meta: { plugin: meta },
      problems: missing ? ['Turned on in the settings, but not installed here, so Claude Code does not load it'] : gone ? [`Its files are missing: ${install.dir}`] : [],
    });
    item.id = `claude-code:plugin:${p.id}:${root ?? ''}`;
    out.push(item);
  };
  for (const p of set.plugins) {
    const here = roots.filter((r) => set.namedIn(p, r) && (p.origin !== 'skills-dir' || set.installFor(p, r)));
    const atUser = p.installs.some((i) => !i.project) || p.id in set.user || p.id in set.managed;
    if (atUser) await row(p, undefined);
    else if (!here.length) await row(p, undefined, p.installs.map((i) => i.project ?? ''));
    for (const r of here) await row(p, r);
  }
  return out;
}

/** Shown beside a plugin: where it comes from and what it holds. */
export function pluginNote(m: PluginMeta): string {
  const from = m.origin === 'skills-dir' ? 'from the skills folder' : m.origin === 'synced' ? 'from claude.ai' : m.from;
  return [m.missing ? 'not installed here' : partSummary(m.parts), m.elsewhere ? 'used in projects not shown' : '', from].filter(Boolean).join(' · ');
}

/** Settings that decide above the user, so a switch would do nothing. */
export const isLocked = (set: PluginSet, p: Plugin) => !!p.required || p.id in set.managed;

/** True when the plugin has to be installed before it can be turned on in this place. */
export const needsInstall = (set: PluginSet, p: Plugin, root?: string) => p.origin === 'marketplace' && !set.installFor(p, root);

/**
 * Turns a plugin on or off for one project (in settings.local.json, private to the user) or for all projects (in the
 * user's settings.json). In a project the entry is dropped again when the wider settings already say the same.
 */
export async function setPlugin(set: PluginSet, id: string, on: boolean, root: string | undefined, env: { claudeDir: string; backupDir: string }): Promise<void> {
  const p = set.get(id);
  if (!p) throw new Error(`the plugin ${id} was not found.`);
  if (isLocked(set, p)) throw new Error(`your organization's settings decide about "${p.name}", so it cannot be changed here.`);
  if (on && !set.fits(p, root)) throw new Error(`"${p.name}" is saved in another project's .claude/skills folder and only works there.`);
  if (on && needsInstall(set, p, root)) throw new Error(`"${p.name}" is not installed here yet.`);
  const file = root ? localFile(root) : path.join(env.claudeDir, 'settings.json');
  const changed = [p];
  if (on) {
    for (let k = 0; k < changed.length; k++) {
      for (const need of changed[k].needs) {
        const dep = set.get(need);
        if (!dep || !set.installFor(dep, root)) throw new Error(`"${p.name}" needs the plugin ${need}, which is not installed here.`);
        if (!changed.includes(dep) && !set.state(dep, root).on) changed.push(dep);
      }
    }
    const blocked = changed.find((d) => isLocked(set, d));
    if (blocked) throw new Error(`"${p.name}" needs "${blocked.name}", which your organization's settings turn off.`);
  } else {
    const users = set.plugins.filter((o) => o.needs.includes(id) && set.loads(o, root));
    if (users.length) throw new Error(`${users.map((u) => `"${u.name}"`).join(', ')} needs "${p.name}". Turn that off first.`);
  }
  await editJson(file, env.backupDir, () => changed.map((c) => ({ path: ['enabledPlugins', c.id], value: root && set.state(c, root, true).on === on ? undefined : on })));
}

/** Why a plugin is on or off in a place, in a few words. */
export function placeNote(set: PluginSet, p: Plugin, root?: string): string {
  const s = set.state(p, root);
  if (s.by === 'managed') return 'set by your organization';
  if (s.on && !s.install) return 'turned on, but not installed here';
  if (!root) return '';
  if (s.by === 'project') return `${s.on ? 'on' : 'off'} for everyone in this project`;
  if (s.by === 'local') return !s.on && set.state(p, root, true).on ? 'turned off here' : '';
  return s.on ? 'follows All projects' : '';
}
