// ════════════════════════════════════════════════════════════════════
// O-AI Co-Work — deterministic file templates (M24 fix)
// When Co-Work is asked to "make an app / write files" and no model is loaded (or
// the model's output can't be parsed), we still produce REAL, working files rather
// than failing. The model path (in main.js) generates richer, task-specific output;
// this is the guaranteed floor so a session always creates something usable.
// ════════════════════════════════════════════════════════════════════
'use strict';

const CALC_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Calculator</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f172a;font-family:system-ui,Segoe UI,sans-serif}
  .calc{width:320px;background:#1e293b;border-radius:16px;padding:20px;box-shadow:0 20px 60px rgba(0,0,0,.5)}
  .disp{background:#0f172a;color:#e2e8f0;font-size:34px;text-align:right;padding:18px 16px;border-radius:10px;min-height:66px;word-break:break-all;margin-bottom:14px}
  .keys{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}
  button{border:0;border-radius:10px;padding:18px 0;font-size:18px;cursor:pointer;background:#334155;color:#e2e8f0;transition:filter .1s}
  button:hover{filter:brightness(1.18)}
  .op{background:#f59e0b;color:#111}.eq{background:#22c55e;color:#04120a}.span2{grid-column:span 2}
</style>
</head>
<body>
  <div class="calc">
    <div class="disp" id="d">0</div>
    <div class="keys">
      <button onclick="clr()">C</button><button onclick="del()">&larr;</button><button class="op" onclick="op('%')">%</button><button class="op" onclick="op('/')">&divide;</button>
      <button onclick="n('7')">7</button><button onclick="n('8')">8</button><button onclick="n('9')">9</button><button class="op" onclick="op('*')">&times;</button>
      <button onclick="n('4')">4</button><button onclick="n('5')">5</button><button onclick="n('6')">6</button><button class="op" onclick="op('-')">&minus;</button>
      <button onclick="n('1')">1</button><button onclick="n('2')">2</button><button onclick="n('3')">3</button><button class="op" onclick="op('+')">+</button>
      <button class="span2" onclick="n('0')">0</button><button onclick="n('.')">.</button><button class="eq" onclick="eq()">=</button>
    </div>
  </div>
<script>
  let cur='0', prev=null, o=null, fresh=false;
  const d=document.getElementById('d');
  function upd(){ d.textContent=cur; }
  function n(x){ if(fresh){cur='0';fresh=false;} if(x==='.'&&cur.includes('.'))return; cur=(cur==='0'&&x!=='.')?x:cur+x; upd(); }
  function op(x){ if(o&&!fresh)eq(); prev=parseFloat(cur); o=x; fresh=true; }
  function eq(){ if(o===null||prev===null)return; const b=parseFloat(cur); let r=0;
    if(o==='+')r=prev+b; else if(o==='-')r=prev-b; else if(o==='*')r=prev*b; else if(o==='/')r=(b===0?NaN:prev/b); else if(o==='%')r=prev%b;
    cur=String(Math.round(r*1e10)/1e10); o=null; prev=null; fresh=true; upd(); }
  function clr(){ cur='0'; prev=null; o=null; fresh=false; upd(); }
  function del(){ cur=cur.length>1?cur.slice(0,-1):'0'; upd(); }
  document.addEventListener('keydown',e=>{ const k=e.key;
    if(/[0-9.]/.test(k))n(k);
    else if(['+','-','*','/','%'].includes(k))op(k);
    else if(k==='Enter'||k==='=')eq();
    else if(k==='Escape')clr();
    else if(k==='Backspace')del(); });
</script>
</body>
</html>
`;

const CALC_README = `# Calculator

A simple, keyboard-friendly calculator web app built by O-AI Co-Work.

## Use
Open \`index.html\` in any web browser. Click the buttons, or use your keyboard:
digits and \`.\`, the operators \`+ - * / %\`, **Enter** for equals, **Esc** to clear, **Backspace** to delete.

## Files
- \`index.html\` — the whole app (HTML + CSS + JS in one file)
- \`README.md\` — this file
`;

function slug(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'app'; }

/** Detect whether a goal is asking to create files/an app (vs. run commands). */
function isFileGoal(goal) {
  return /\b(make|create|build|generate|write|code|app|application|website|web ?page|page|script|readme|calculator|calc|game|program|component|landing|html|css)\b/i.test(String(goal || ''));
}

/** Deterministic files for a goal. Always includes a README. */
function fallbackFiles(goal) {
  const g = String(goal || '');
  if (/\bcalc(ulator)?\b/i.test(g)) {
    return [
      { path: 'calculator/index.html', content: CALC_HTML },
      { path: 'calculator/README.md', content: CALC_README },
    ];
  }
  const name = slug(g.replace(/\b(make|create|build|a|an|the|app|application|with|and|readme|on|my|desktop|save|it)\b/gi, ' '));
  return [
    { path: name + '/index.html', content: '<!DOCTYPE html>\n<html lang="en">\n<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + name + '</title></head>\n<body style="font-family:system-ui;margin:40px;background:#0f172a;color:#e2e8f0"><h1>' + name + '</h1><p>Scaffolded by O-AI Co-Work.</p></body>\n</html>\n' },
    { path: name + '/README.md', content: '# ' + name + '\n\nCreated by O-AI Co-Work.\n\n**Goal:** ' + g + '\n' },
  ];
}

module.exports = { fallbackFiles, isFileGoal, CALC_HTML, CALC_README };
