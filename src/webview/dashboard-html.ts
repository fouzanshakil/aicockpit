import type { AgentItem } from '../core/types';
import { GIT_LABEL, type GitStatus } from '../services/git-status';

export function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

export interface Row {
  tool: string; kind: string; scope: string; name: string; project: string; path: string;
  problems: number; modified: number; enabled: string; git: string;
}

export function toRows(items: AgentItem[]): Row[] {
  return items.map((i) => {
    const gs = i.meta.git as GitStatus | undefined;
    return {
      tool: i.tool, kind: i.kind, scope: i.scope, name: i.name, project: i.workspaceRoot ?? '(global)',
      path: i.path, problems: i.problems.length, modified: i.modified, enabled: i.enabled,
      git: gs ? GIT_LABEL[gs] : '',
    };
  });
}

/** JSON that is safe to embed inside a <script> element. */
export function embedJson(v: unknown): string {
  return JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/**
 * Self-contained dashboard page. Rows are embedded once as JSON and rendered with textContent only.
 * Later updates arrive as `{ type: 'rows', rows }` messages, so search, filters and sort survive a rescan.
 */
export function dashboardHtml(items: AgentItem[], nonce: string, cspSource: string): string {
  const data = embedJson(toRows(items));
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${esc(cspSource)} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:12px}
.cards{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}
.card{border:1px solid var(--vscode-panel-border);border-radius:4px;padding:8px 12px;min-width:90px}
.card b{display:block;font-size:1.4em}
input,select{background:var(--vscode-input-background);color:var(--vscode-input-foreground);border:1px solid var(--vscode-input-border,transparent);padding:4px;margin:0 6px 6px 0}
table{border-collapse:collapse;width:100%;margin-top:10px}
th,td{text-align:left;padding:4px 8px;border-bottom:1px solid var(--vscode-panel-border);font-size:12px}
th{cursor:pointer;user-select:none}
tr.row{cursor:pointer} tr.row:hover{background:var(--vscode-list-hoverBackground)}
.warn{color:var(--vscode-editorWarning-foreground)}
.off{opacity:.6}
.empty{padding:16px 0;color:var(--vscode-descriptionForeground)}
</style></head><body>
<h2>AICockpit</h2><div class="cards" id="cards"></div>
<div><input id="q" placeholder="Search name or path"><select id="tool"></select><select id="kind"></select><select id="scope"></select><select id="enabled"></select><select id="git"></select>
<label><input type="checkbox" id="problems"> Only with problems</label></div>
<table><thead><tr><th data-k="name">Name</th><th data-k="tool">Tool</th><th data-k="kind">Type</th><th data-k="scope">Scope</th><th data-k="enabled">State</th><th data-k="git">Git</th><th data-k="project">Project</th><th data-k="modified">Modified</th></tr></thead><tbody id="rows"></tbody></table>
<div class="empty" id="empty" hidden>No items match these filters.</div>
<script nonce="${nonce}">
const vscode=acquireVsCodeApi();let DATA=${data};
const $=id=>document.getElementById(id);
const FILTERS=[['tool','All tools'],['kind','All types'],['scope','All scopes'],['enabled','Any state'],['git','Any git status']];
const saved=vscode.getState()||{};let sort=saved.sort||{k:'name',dir:1};
function opts(){for(const [key,label] of FILTERS){const sel=$(key);const cur=sel.value||saved[key]||'';const v=[...new Set(DATA.map(r=>r[key]).filter(Boolean))].sort();
  sel.replaceChildren(new Option(label,''),...v.map(x=>new Option(x,x)));sel.value=v.includes(cur)?cur:'';}}
function cell(tr,t,cls){const td=document.createElement('td');td.textContent=t;if(cls)td.className=cls;tr.appendChild(td);}
function when(ms){if(!ms)return '';const d=new Date(ms);return d.toLocaleDateString()+' '+d.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});}
function save(){const s={q:$('q').value,problems:$('problems').checked,sort};for(const [k] of FILTERS)s[k]=$(k).value;vscode.setState(s);}
function render(){
  const q=$('q').value.toLowerCase();const onlyProblems=$('problems').checked;
  const rows=DATA.filter(r=>FILTERS.every(([k])=>!$(k).value||r[k]===$(k).value)&&(!onlyProblems||r.problems)&&(!q||(r.name+' '+r.path).toLowerCase().includes(q)));
  rows.sort((a,b)=>{const x=a[sort.k],y=b[sort.k];return (typeof x==='number'?x-y:String(x).localeCompare(String(y)))*sort.dir;});
  const cards=$('cards');cards.replaceChildren();
  const counts={};rows.forEach(r=>counts[r.kind]=(counts[r.kind]||0)+1);
  const probs=rows.filter(r=>r.problems).length;
  for(const [k,n] of [['total',rows.length],...Object.entries(counts),...(probs?[['with problems',probs]]:[])]){const d=document.createElement('div');d.className='card';const b=document.createElement('b');b.textContent=n;d.append(b,k);cards.appendChild(d);}
  const body=$('rows');body.replaceChildren();
  for(const r of rows){const tr=document.createElement('tr');tr.className='row'+(r.enabled==='off'?' off':'');tr.title=r.path;
    cell(tr,(r.problems?'⚠ ':'')+r.name,r.problems?'warn':'');cell(tr,r.tool);cell(tr,r.kind);cell(tr,r.scope);cell(tr,r.enabled);cell(tr,r.git);cell(tr,r.project);cell(tr,when(r.modified));
    tr.onclick=()=>vscode.postMessage({type:'open',path:r.path});body.appendChild(tr);}
  $('empty').hidden=rows.length>0;save();
}
document.querySelectorAll('th[data-k]').forEach(th=>th.addEventListener('click',()=>{const k=th.dataset.k;sort={k,dir:sort.k===k?-sort.dir:(k==='modified'?-1:1)};render();}));
window.addEventListener('message',e=>{const m=e.data;if(m&&m.type==='rows'&&Array.isArray(m.rows)){DATA=m.rows;opts();render();}});
$('q').value=saved.q||'';$('problems').checked=!!saved.problems;opts();
['q','tool','kind','scope','enabled','git','problems'].forEach(id=>$(id).addEventListener('input',render));render();
</script></body></html>`;
}
