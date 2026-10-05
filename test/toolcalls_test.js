// Models that answer with their own JSON tool call instead of O-AI's [[ACTION:…]] format.
// The user saw a raw {tool":calluser:…} blob in an Instagram reply — none of these may ever
// reach a chat bubble, a message or the voice. Run: node test/toolcalls_test.js
'use strict';
const fs = require('fs');
const path = require('path');
const { createSuite } = require('./framework');
const T = require('../core/calls/toolcalls');

const tags = (s) => T.parseToolCalls(s).tags.join(' ');
const clean = (s) => T.parseToolCalls(s).clean;

createSuite('toolcalls').run(async (s) => {
  // ── the shapes models actually emit ──
  s.eq('OpenAI-style name/arguments', tags('<tool_call>{"name":"call_user","arguments":{"message":"you asked me to call"}}</tool_call>'), '[[ACTION:call_me_now:you asked me to call]]');
  s.eq('bare JSON that IS the whole reply', tags('{"tool":"call_user","args":{"message":"hi"}}'), '[[ACTION:call_me_now:hi]]');
  s.eq('the exact blob the user saw', tags('{tool":calluser:.:arges:}'), "[[ACTION:call_me_now:Hi, it's O-AI — you asked me to call.]]");
  s.eq('```json fence', tags('```json\n{"name":"set_reminder","arguments":{"when":"in 20 minutes","text":"stretch"}}\n```'), '[[ACTION:remind:in 20 minutes|stretch]]');
  s.eq('<function_call>', tags('<function_call>{"name":"send_email","arguments":{"to":"a@b.com","subject":"Hi","body":"Yo"}}</function_call>'), '[[ACTION:mail:a@b.com|Hi|Yo]]');
  s.eq('single quotes / loose keys', tags("{tool: 'open_app', args: {app: 'Notepad'}}"), '[[ACTION:open:Notepad]]');
  s.eq('web search', tags('{"tool":"web_search","args":{"query":"https://example.com"}}'), '[[ACTION:fetch_url:https://example.com]]');
  s.eq('list reminders', tags('{"name":"list_reminders","arguments":{}}'), '[[ACTION:list_reminders]]');
  s.eq('instagram inbox', tags('{"name":"ig_messages","arguments":{}}'), '[[ACTION:ig_messages]]');
  s.eq('agent task', tags('{"name":"run_task","args":{"task":"tidy my desktop"}}'), '[[ACTION:agent_task:tidy my desktop]]');
  s.eq('save pdf (body comes from the previous step, not the tag)', tags('{"name":"save_pdf","args":{"title":"AI news"}}'), '[[ACTION:save_pdf:AI news]]');
  s.ok('reminder without a time still schedules something sane', /ACTION:remind:in 10 minutes\|Take a break/.test(tags('{"name":"remind","args":{"text":"Take a break"}}')));

  // ── the prose around them survives ──
  s.eq('prose kept, wrapper removed', clean('Okay! <tool_call>{"name":"call_user","arguments":{}}</tool_call> Calling now.'), 'Okay!  Calling now.');
  s.eq('nothing but a blob → empty', clean('{"tool":"call_user","args":{}}'), '');
  s.eq('text with no tool call is untouched', clean('Hi there, how can I help?'), 'Hi there, how can I help?');
  s.eq('ordinary JSON the user asked about is NOT eaten', clean('Your config is {"theme":"dark","size":3} — keep it.'), 'Your config is {"theme":"dark","size":3} — keep it.');
  s.eq('a code fence of real code is left alone', clean('```js\nconst x = {a:1};\n```'), '```js\nconst x = {a:1};\n```');
  s.eq('an unknown tool in a real tool channel is dropped, not shown', clean('<tool_call>{"name":"paint_house","arguments":{}}</tool_call>'), '');
  // ── anything that is not unmistakably a tool call is left EXACTLY as the model wrote it ──
  const keep = (label, text) => s.ok(label, clean(text) === text && !T.parseToolCalls(text).tags.length);
  keep('a tool call shown as an example is not executed', 'A call to send mail looks like {"name":"send_email","to":"bob@x.com","subject":"Hi","body":"t"}');
  keep('…not even in a ```json fence', 'Like this:\n```json\n{"name":"send_email","arguments":{"to":"bob@x.com"}}\n```\nThat is the shape.');
  keep('a package.json the user asked for survives', 'Sure:\n```json\n{ "name": "demo", "version": "1.0.0" }\n```\nSave that in the project root.');
  keep('ordinary data with a name field survives', 'Here: { "firstName": "Ada", "age": 36 } — done');
  keep('config JSON survives', 'Your config is {"theme":"dark","size":3} — keep it.');
  const code = 'Here you go:\n```python\ndef add(a, b):\n    total = a + b\n    return total\n```';
  s.ok('code indentation is never touched (every reply goes through this)', clean(code) === code);
  const yaml = 'steps:\n  - name: build\n    run: npm ci\n';
  s.ok('indented YAML / nested lists are never flattened', clean(yaml) === yaml);
  s.ok('a plain answer comes back byte-identical', clean('Hi there — two  spaces and a\n\n\nbig gap.') === 'Hi there — two  spaces and a\n\n\nbig gap.');
  s.ok('unbalanced junk cannot hang the parser', (() => { const t0 = Date.now(); clean('{'.repeat(400) + 'tool'); return Date.now() - t0 < 1000; })());
  s.eq('two calls in two wrappers', T.parseToolCalls('<tool_call>{"name":"list_reminders"}</tool_call><tool_call>{"name":"ig_messages"}</tool_call>').tags.length, 2);

  // ── it is wired in everywhere the user can see text ──
  const CA = require('../core/calls/call-agent');
  s.ok('calls + Instagram replies run it', CA.extractActions('{"tool":"call_user","args":{"message":"hi"}}').actions.map(a => a.type).join() === 'call_me_now');
  s.ok('…and the blob is never spoken', CA.extractActions('<tool_call>{"tool":"call_user","args":{}}</tool_call>Okay.').spoken === 'Okay.');
  const html = fs.readFileSync(path.join(__dirname, '..', 'src/index.html'), 'utf8');
  s.ok('the app chat runs it before rendering', /OAIToolCalls\.parseToolCalls\(reply\)/.test(html));
  s.ok('…and mid-stream, so no blob flashes on screen', /OAIToolCalls\.parseToolCalls\(ans\)\.clean/.test(html));
  s.ok('the shared module is loaded in the renderer', /<script src="\/core\/calls\/toolcalls\.js"><\/script>/.test(html));
  s.ok('tool calls that mean an action are executed, not just hidden', /if\(r\?\.ok&&reply&&reply\.includes\('\[\[ACTION:'\)\)/.test(html));
});
