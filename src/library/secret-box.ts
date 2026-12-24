import type { Secrets } from './mcp';

/** The part of vscode.SecretStorage that is used here. */
export interface SecretStore { get(key: string): Thenable<string | undefined>; store(key: string, value: string): Thenable<void>; delete(key: string): Thenable<void> }

/** `shared` are values saved before keys were kept per place; they also serve places that have none of their own. */
interface Saved { shared: Secrets; places: Record<string, Secrets> }
/** Never a variable name, so it cannot be mistaken for one in the older, flat form. */
const PLACES = '@places';
const placeOf = (root: string | undefined) => root ?? '~';
const keyOf = (server: string) => `library.mcp.${server}`;

/**
 * MCP keys in the editor's secret storage. Two projects can have the same server with different keys, so each
 * place (a project, or the user level) has its own values.
 */
export class SecretBox {
  constructor(private store: SecretStore) {}

  private async read(server: string): Promise<Saved> {
    try {
      const { [PLACES]: places, ...shared } = JSON.parse((await this.store.get(keyOf(server))) ?? '{}');
      return { shared, places: places ?? {} };
    } catch { return { shared: {}, places: {} }; }
  }

  async keep(server: string, s: Secrets, root: string | undefined): Promise<void> {
    const { shared, places } = await this.read(server);
    const at = placeOf(root);
    await this.store.store(keyOf(server), JSON.stringify({ ...shared, [PLACES]: { ...places, [at]: { ...places[at], ...s } } }));
  }

  /** The place's own values. A value from elsewhere fills a gap only when every place agrees on it; otherwise the user is asked. */
  async get(server: string, root: string | undefined): Promise<Secrets> {
    const { shared, places } = await this.read(server);
    const own = places[placeOf(root)] ?? {};
    const out: Secrets = {};
    const all = [shared, ...Object.values(places)];
    for (const name of new Set(all.flatMap((s) => Object.keys(s)))) {
      const values = new Set(all.flatMap((s) => (Object.hasOwn(s, name) ? [s[name]] : [])));
      if (Object.hasOwn(own, name)) out[name] = own[name];
      else if (values.size === 1) out[name] = [...values][0];
    }
    return out;
  }

  async forget(server: string): Promise<void> { await this.store.delete(keyOf(server)); }
}
