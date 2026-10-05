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
  s.eq('bare JSON with nested args', tags('Sure! {"tool":"call_user","args":{"message":"hi"}}'), '[[ACTION:call_me_now:hi]]');
  s.eq('the exact blob the user saw', tags('{tool":calluser:.:arges:}'), "[[ACTION:call_me_now:Hi, it's O-AI — you asked me to call.]]");
  s.eq('```json fence', tags('```json\n{"name":"set_reminder","arguments":{"when":"in 20 minutes","text":"stretch"}}\n```'), '[[ACTION:remind:in 20 minutes|stretch]]');
  s.eq('<function_call>', tags('<function_call>{"name":"send_email","arguments":{"to":"a@b.com","subject":"Hi","body":"Yo"}}</function_call>'), '[[ACTION:mail:a@b.com|Hi|Yo]]');
  s.eq('single quotes / loose keys', tags("{tool: 'open_app', args: {app: 'Notepad'}}"), '[[ACTION:open:Notepad]]');
  s.eq('web search', tags('{"tool":"web_search","args":{"query":"https://example.com"}}'), '[[ACTION:fetch_url:https://example.com]]');
  s.eq('list reminders', tags('{"name":"list_reminders","arguments":{}}'), '[[ACTION:list_reminders]]');
  s.eq('instagram inbox', tags('{"name":"ig_messages","arguments":{}}'), '[[ACTION:ig_messages]]');
  s.eq('agent task', tags('{"name":"run_task","args":{"task":"tidy my desktop"}}'), '[[ACTION:agent_task:tidy my desktop]]');
  s.eq('save pdf', tags('{"name":"save_pdf","args":{"title":"AI news","text":"body"}}'), '[[ACTION:save_pdf:AI news|body]]');
  s.ok('reminder without a time still schedules something sane', /ACTION:remind:in 10 minutes\|Take a break/.test(tags('{"name":"remind","args":{"text":"Take a break"}}')));

  // ── the prose around them survives ──
  s.eq('prose kept, blob removed', clean('Okay! <tool_call>{"name":"call_user","arguments":{}}</tool_call> Calling now.'), 'Okay! Calling now.');
  s.eq('nothing but a blob → empty', clean('{"tool":"call_user","args":{}}'), '');
  s.eq('text with no tool call is untouched', clean('Hi there, how can I help?'), 'Hi there, how can I help?');
  s.eq('ordinary JSON the user asked about is NOT eaten', clean('Your config is {"theme":"dark","size":3} — keep it.'), 'Your config is {"theme":"dark","size":3} — keep it.');
  s.eq('a code fence of real code is left alone', clean('```js\nconst x = {a:1};\n```'), '```js\nconst x = {a:1};\n```');
  s.ok('a tool we do not have is dropped, not shown', clean('ok {"tool":"paint_house","args":{}} done') === 'ok done' && !tags('ok {"tool":"paint_house","args":{}} done'));
  s.ok('unbalanced junk cannot hang the parser', (() => { const t0 = Date.now(); clean('{'.repeat(400) + 'tool'); return Date.now() - t0 < 1000; })());
  s.eq('several calls in one reply', T.parseToolCalls('{"name":"list_reminders"} and {"name":"ig_messages"}').tags.length, 2);

  // ── it is wired in everywhere the user can see text ──
  const CA = require('../core/calls/call-agent');
  s.ok('calls + Instagram replies run it', CA.extractActions('{"tool":"call_user","args":{"message":"hi"}}').actions.map(a => a.type).join() === 'call_me_now');
  s.ok('…and the blob is never spoken', CA.extractActions('Okay. {"tool":"call_user","args":{}}').spoken === 'Okay.');
  const html = fs.readFileSync(path.join(__dirname, '..', 'src/index.html'), 'utf8');
  s.ok('the app chat runs it before rendering', /OAIToolCalls\.parseToolCalls\(reply\)/.test(html));
  s.ok('…and mid-stream, so no blob flashes on screen', /OAIToolCalls\.parseToolCalls\(ans\)\.clean/.test(html));
  s.ok('the shared module is loaded in the renderer', /<script src="\/core\/calls\/toolcalls\.js"><\/script>/.test(html));
  s.ok('tool calls that mean an action are executed, not just hidden', /if\(r\?\.ok&&reply&&reply\.includes\('\[\[ACTION:'\)\)/.test(html));
});
