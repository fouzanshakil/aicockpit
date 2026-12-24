import { describe, expect, it } from 'vitest';
import { dashboardHtml, esc } from '../src/webview/dashboard-html';
import type { AgentItem } from '../src/core/types';

const item = (name: string): AgentItem => ({ id: name, tool: 'cursor', alsoReadBy: [], kind: 'rule', scope: 'project', name, path: '/p/' + name, enabled: 'on', meta: {}, sizeBytes: 1, modified: 0, problems: [] });

describe('dashboard html', () => {
  it('escapes html and cannot be broken out of by item names', () => {
    expect(esc('<a href="x">&')).toBe('&lt;a href=&quot;x&quot;&gt;&amp;');
    const html = dashboardHtml([item('</script><img src=x onerror=alert(1)>')], 'n0nce', 'vscode-resource:');
    expect(html).not.toContain('</script><img');
    expect(html).toContain("script-src 'nonce-n0nce'");
  });
});

import { embedJson, toRows } from '../src/webview/dashboard-html';
describe('dashboard rows', () => {
  it('carries git status and state, and embeds safely', () => {
    const i = { ...item('a'), enabled: 'off' as const, meta: { git: 'hidden-local' } };
    const [row] = toRows([i]);
    expect(row.git).toBe('hidden (local only)');
    expect(row.enabled).toBe('off');
    expect(embedJson({ s: '</script>\u2028' })).not.toMatch(/<|\u2028/);
  });
  it('restores filters from saved state and listens for row updates', () => {
    const html = dashboardHtml([item('x')], 'n', 'vscode-resource:');
    expect(html).toContain('vscode.getState()');
    expect(html).toContain("m.type==='rows'");
  });
});
