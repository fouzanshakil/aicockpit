import { describe, expect, it } from 'vitest';
import { mcpFiles } from '../src/core/tools';
import { fromStyle } from '../src/library/mcp-format';
import { hashMcp, hasSecretText, renderMcp, sanitizeMcp } from '../src/library/mcp';

const style = (id: string) => [...mcpFiles('/p', { home: '/h', claudeDir: '/h/.claude' }), ...mcpFiles(undefined, { home: '/h', claudeDir: '/h/.claude' })].find((f) => f.id === id)!.style;
const leaks = (cfg: any, secret: string) => JSON.stringify(sanitizeMcp('srv', cfg).config).includes(secret);

describe('sanitizeMcp', () => {
  it.each([
    ['env token', { env: { API_KEY: 'short' } }, 'short'],
    ['env with a plain name', { env: { FOO: 'Zx81kq02Lm' } }, 'Zx81kq02Lm'],
    ['database URL', { env: { DATABASE_URL: 'postgres://u:hunter2@h/db' } }, 'hunter2'],
    ['bearer header', { url: 'https://x', headers: { Authorization: 'Bearer abc123' } }, 'abc123'],
    ['custom header', { url: 'https://x', headers: { 'X-Thing': 'q9w8e7r6' } }, 'q9w8e7r6'],
    ['url query', { url: 'https://x/mcp?api_key=abc&v=1' }, 'abc'],
    ['url login', { url: 'https://me:pw123@x/mcp' }, 'pw123'],
    ['url path key', { url: 'https://x/s/a1b2c3d4e5f6a7b8c9d0e1f2a3/mcp' }, 'a1b2c3d4e5f6a7b8c9d0e1f2a3'],
    ['flag value', { command: 'x', args: ['--api-key', 'abc'] }, '"abc"'],
    ['flag=value', { command: 'x', args: ['--token=abcd'] }, 'abcd'],
    ['KEY=value', { command: 'docker', args: ['run', '-e', 'GH_TOKEN=abcd'] }, 'abcd'],
    ['header argument', { command: 'npx', args: ['mcp-remote', 'https://x', '--header', 'Authorization: Bearer zzz9'] }, 'zzz9'],
    ['connection string', { command: 'x', args: ['postgresql://u:hunter2@h/db'] }, 'hunter2'],
    ['bare token', { command: 'x', args: ['sk-ant-abcdefgh1234'] }, 'sk-ant'],
    ['shell line', { command: 'FOO=1 TOKEN=abcdefgh1 npx x' }, 'abcdefgh1'],
    ['env password in letters', { env: { DB_PASS: 'letmein' } }, 'letmein'],
    ['passphrase', { env: { PASSPHRASE: 'opensesame' } }, 'opensesame'],
    ['--pass', { command: 'x', args: ['--pass', 'hunter2xyz'] }, 'hunter2xyz'],
    ['--pat', { command: 'x', args: ['--pat', 'abc123def456'] }, 'abc123def456'],
    ['docker -e with a known name', { command: 'docker', args: ['run', '-e', 'PGPASS=abc12345'] }, 'abc12345'],
    ['docker -e with any name', { command: 'docker', args: ['run', '-e', 'FOO=Zx81kq02Lm'] }, 'Zx81kq02Lm'],
    ['docker --env=', { command: 'docker', args: ['run', '--env=DB_PASS=letmein'] }, 'letmein'],
    ['database settings', { command: 'x', args: ['Server=db;Uid=me;Pwd=s3cr3tvalue'] }, 's3cr3tvalue'],
    ['database settings after a flag', { command: 'x', args: ['--connection-string', 'Server=db;Uid=me;Pwd=s3cr3tvalue'] }, 's3cr3tvalue'],
    ['--user login', { command: 'curl', args: ['-u', 'me:hunter2'] }, 'hunter2'],
    ['unknown field', { url: 'https://x', oauth: { clientSecret: 'cs-1' } }, 'cs-1'],
  ])('takes out: %s', (_n, cfg, secret) => {
    expect(leaks(cfg, secret)).toBe(false);
    const { config, secrets } = sanitizeMcp('srv', cfg);
    const back = renderMcp(config, style('claude-shared'), secrets).config;
    delete back.type;
    expect(back).toEqual(cfg);
    expect(hashMcp('srv', config)).toBe(hashMcp('srv', cfg));
  });

  it('keeps harmless values and references', () => {
    const cfg = {
      command: 'npx', args: ['--user', '1000:1000', '-e', 'LOG=debug', '--path', 'compass', '-p', 'pkg', '-y', '@scope/some-long-package-name-here@1.2.3', '--port', '3000', '/Users/me/dir', '${TOKEN}'],
      env: { NODE_ENV: 'production', PORT: '3000', URL: 'https://api.example.com/v1', KEY: '${KEY}', DIR: '/tmp/x' },
      headers: { Authorization: 'Bearer ${KEY}', Accept: 'application/json' },
    };
    expect(sanitizeMcp('srv', cfg)).toEqual({ config: cfg, secrets: {} });
  });

  it('translates references for Cursor and adds the type Claude Code needs', () => {
    const c = { url: 'https://x', headers: { A: 'Bearer ${T}' } };
    expect(renderMcp(c, style('cursor')).config.headers.A).toBe('Bearer ${env:T}');
    expect(renderMcp(c, style('claude-shared')).config.type).toBe('http');
  });

  it.each(['claude-shared', 'cursor', 'vscode', 'copilot-cli', 'codex', 'gemini', 'antigravity', 'windsurf', 'cline', 'roo', 'kiro', 'junie', 'zed', 'opencode', 'amp'])('survives a round trip through %s', (id) => {
    const local = { command: 'npx', args: ['-y', 'x'], env: { T: '${T}', MODE: 'fast' } };
    const remote = { type: 'http', url: 'https://x/mcp', headers: { Authorization: 'Bearer ${T}' } };
    for (const c of [local, remote, { type: 'sse', url: 'https://x/sse' }]) {
      if (style(id).httpOnly && 'type' in c && c.type === 'sse') continue;
      const { config, unsupported } = renderMcp(c, style(id));
      if (unsupported.length) { expect(unsupported).toEqual(['T']); continue; }
      expect(hashMcp('s', fromStyle(config, style(id))!)).toBe(hashMcp('s', c));
      const filled = renderMcp(c, style(id), { T: 'v' });
      expect(filled.unsupported).toEqual([]);
      expect(JSON.stringify(filled.config)).not.toContain('T}');
    }
  });

  it('writes what each tool documents', () => {
    const local = { command: 'npx', args: ['x'], env: { T: '${T}' } };
    const remote = { type: 'http', url: 'https://x', headers: { Authorization: 'Bearer ${T}' } };
    expect(renderMcp(local, style('codex')).config).toEqual({ command: 'npx', args: ['x'], env_vars: ['T'] });
    expect(renderMcp(remote, style('codex')).config).toEqual({ url: 'https://x', bearer_token_env_var: 'T' });
    expect(renderMcp(local, style('opencode')).config).toEqual({ type: 'local', command: ['npx', 'x'], environment: { T: '{env:T}' } });
    expect(renderMcp({ ...remote, headers: {} }, style('gemini')).config).toEqual({ httpUrl: 'https://x', headers: {} });
    expect(renderMcp(remote, style('gemini')).unsupported).toEqual(['T']);
    expect(renderMcp(remote, style('zed')).unsupported).toEqual(['T']);
  });

  it('sees keys in hook commands but not in ordinary ones', () => {
    expect(hasSecretText('npx prettier --write "$FILE"')).toBe(false);
    expect(hasSecretText('PASSWORD=$PW ./deploy.sh --bypass')).toBe(false);
    expect(hasSecretText('curl -H "Authorization: Bearer $TOKEN" https://x')).toBe(false);
    expect(hasSecretText('SLACK_TOKEN=xoxb-123456789 notify')).toBe(true);
  });
});
