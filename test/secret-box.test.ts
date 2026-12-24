import { describe, expect, it } from 'vitest';
import { SecretBox } from '../src/library/secret-box';

const box = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial));
  return { data, box: new SecretBox({ get: async (k) => data.get(k), store: async (k, v) => { data.set(k, v); }, delete: async (k) => { data.delete(k); } }) };
};

describe('saved MCP keys', () => {
  it('gives each project its own key back', async () => {
    const { box: b } = box();
    await b.keep('db', { DB_TOKEN: 'key-a' }, '/a');
    await b.keep('db', { DB_TOKEN: 'key-b' }, '/b');
    expect(await b.get('db', '/a')).toEqual({ DB_TOKEN: 'key-a' });
    expect(await b.get('db', '/b')).toEqual({ DB_TOKEN: 'key-b' });
    expect(await b.get('db', '/new')).toEqual({}); // two different keys, so the user is asked
    expect(await b.get('db', undefined)).toEqual({});
  });
  it('offers the only known key to a new project, and keeps the user level apart', async () => {
    const { box: b } = box();
    await b.keep('db', { DB_TOKEN: 'mine' }, undefined);
    expect(await b.get('db', '/new')).toEqual({ DB_TOKEN: 'mine' });
    await b.keep('db', { DB_TOKEN: 'newer' }, undefined);
    expect(await b.get('db', undefined)).toEqual({ DB_TOKEN: 'newer' });
  });
  it('reads keys saved by an earlier version', async () => {
    const { box: b, data } = box({ 'library.mcp.db': '{"DB_TOKEN":"old"}' });
    expect(await b.get('db', '/a')).toEqual({ DB_TOKEN: 'old' });
    await b.keep('db', { DB_TOKEN: 'key-b' }, '/b');
    expect(await b.get('db', '/b')).toEqual({ DB_TOKEN: 'key-b' });
    expect(await b.get('db', '/a')).toEqual({});
    await b.forget('db');
    expect(data.size).toBe(0);
  });
});
