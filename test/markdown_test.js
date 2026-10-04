// Chat markdown (src/ui/markdown.js). Run: node test/markdown_test.js
'use strict';
const { createSuite } = require('./framework');
const MD = require('../src/ui/markdown');
const R = MD.render;

createSuite('markdown').run(async (s) => {
  // ── XSS: nothing executable may ever come out ──
  const evil = [
    '<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '[x](javascript:alert(1))', '[x](JaVaScRiPt:alert(1))',
    '[x](data:text/html,<script>alert(1)</script>)', '[x](vbscript:msgbox(1))', '[a" onmouseover="alert(1)](https://ok.com)',
    '```\n</code></pre><script>alert(1)</script>\n```', '<a href="javascript:alert(1)">x</a>', '**<b onclick=alert(1)>x</b>**',
    '`<img src=x onerror=1>`', '| a | b |\n|---|---|\n| <img src=x onerror=1> | x |', '> <iframe src=javascript:alert(1)>',
    '- <svg onload=alert(1)>', '# <style>body{display:none}</style>', 'https://x.com/"onmouseover="alert(1)',
  ];
  for (const e of evil) {
    const h = R(e);
    const bad = /<(script|img|iframe|svg|style|b )/i.test(h) || /\son\w+\s*=/i.test(h.replace(/&[a-z#0-9]+;/gi, '')) && /<[^>]*\son\w+=/i.test(h) || /href="(?!https?:|mailto:)/i.test(h);
    s.ok('XSS neutralised: ' + e.slice(0, 40), !bad);
  }
  s.ok('raw < is escaped', R('a < b > c').includes('a &lt; b &gt; c'));
  s.ok('ampersand escaped once', R('Tom & Jerry').includes('Tom &amp; Jerry') && !R('Tom & Jerry').includes('&amp;amp;'));
  s.ok('existing entity text is escaped literally', R('&lt;').includes('&amp;lt;'));
  s.ok('javascript link → plain text', R('[click](javascript:alert(1))') === '<p>click</p>');
  s.ok('placeholder chars in input cannot forge links', !/undefined/.test(R('\u00010\u0001 and \u00000\u0000')));

  // ── features ──
  s.ok('bold', R('a **b** c').includes('<strong>b</strong>'));
  s.ok('italic *x*', R('a *b* c').includes('<em>b</em>'));
  s.ok('italic _x_', R('a _b_ c').includes('<em>b</em>'));
  s.ok('strike', R('~~gone~~').includes('<del>gone</del>'));
  s.ok('snake_case not italic', !R('use snake_case_words here').includes('<em>'));
  s.ok('2*3*4 not italic', !R('2*3*4 = 24').includes('<em>'));
  s.ok('inline code', R('run `npm test` now').includes('<code>npm test</code>'));
  s.ok('code span not re-formatted', R('`**x**`').includes('<code>**x**</code>'));
  s.ok('headings capped to h3-h5', R('# Big').startsWith('<h3>') && R('### Small').startsWith('<h5>') && R('###### x').startsWith('<h5>'));
  s.ok('hr', R('---') === '<hr>');
  s.ok('blockquote', R('> quoted').startsWith('<blockquote><p>quoted'));
  const ul = R('- one\n- two\n- three');
  s.ok('unordered list', ul === '<ul><li>one</li><li>two</li><li>three</li></ul>');
  s.ok('ordered list', R('1. a\n2. b') === '<ol><li>a</li><li>b</li></ol>');
  s.ok('ordered list start', R('3. c\n4. d').startsWith('<ol start="3">'));
  const nested = R('- parent\n  - child\n  - child2\n- next');
  s.ok('nested list', nested === '<ul><li>parent<ul><li>child</li><li>child2</li></ul></li><li>next</li></ul>');
  s.ok('list with blank line continues', R('- a\n\n- b') === '<ul><li>a</li><li>b</li></ul>');
  s.ok('**bold** line is not a list', R('**Note:** hi').startsWith('<p><strong>'));
  s.ok('paragraphs + <br>', R('l1\nl2\n\nl3') === '<p>l1<br>l2</p><p>l3</p>');
  const link = R('see [docs](https://example.com/a?b=1&c=2)');
  s.ok('safe link with target/rel', /<a href="https:\/\/example\.com\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">docs<\/a>/.test(link));
  s.ok('mailto link', R('[mail](mailto:a@b.co)').includes('href="mailto:a@b.co"'));
  s.ok('bare URL autolinked, trailing period excluded', /<a href="https:\/\/o-ai\.studio\/x"[^>]*>https:\/\/o-ai\.studio\/x<\/a>\./.test(R('go https://o-ai.studio/x.')));
  const code = R('```js\nconst a = 1 < 2;\n```');
  s.ok('fenced code with lang + copy button', code.includes('class="md-code"') && code.includes('<span class="md-lang">js</span>') && code.includes('data-md-copy') && code.includes('const a = 1 &lt; 2;'));
  s.ok('code block content not formatted', R('```\n**not bold** _x_\n```').includes('**not bold** _x_'));
  s.ok('unclosed fence (streaming) still renders as code', R('Here:\n```py\nprint(1)').includes('<pre><code class="lang-py">print(1)</code></pre>'));
  s.ok('~~~ fences', R('~~~\nx\n~~~').includes('<pre><code>x</code></pre>'));
  s.ok('hostile lang label cannot inject an attribute', !/<[^>]*onerror/i.test(R('```js"onerror=1\nx\n```')));
  s.ok('link with parens (wikipedia style)', R('[wiki](https://en.wikipedia.org/wiki/Foo_(bar))').includes('href="https://en.wikipedia.org/wiki/Foo_(bar)"'));
  s.ok('shallower item after nested list returns to parent', R('- a\n    - b\n- c') === '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>');
  const tbl = R('| Name | Size |\n|:---|---:|\n| Nemotron | 550B |');
  s.ok('table', tbl.includes('<table>') && tbl.includes('<th style="text-align:left">Name</th>') && tbl.includes('<td style="text-align:right">550B</td>'));
  s.ok('empty input', R('') === '' && R(null) === '');

  // ── reasoning ──
  const sr = MD.splitReasoning;
  s.eq('closed think', sr('<think>hmm</think>Hello'), { thinking: 'hmm', answer: 'Hello', open: false });
  s.eq('open think while streaming', sr('Hi <think>still go'), { thinking: 'still go', answer: 'Hi ', open: true });
  s.eq('orphan close', sr('secret</think>Answer'), { thinking: 'secret', answer: 'Answer', open: false });
  s.eq('uppercase + thinking tag', sr('<THINKING>a</THINKING>b'), { thinking: 'a', answer: 'b', open: false });
  s.eq('multiple', sr('<think>a</think>x<think>b</think>y'), { thinking: 'a\n\nb', answer: 'xy', open: false });
  s.eq('none', sr('plain'), { thinking: '', answer: 'plain', open: false });

  // ── speech ──
  const sp = MD.stripForSpeech('<think>no</think># Title\n**Bold** and `code` see [docs](https://x.com) or https://y.com\n```js\nx()\n```\n- item');
  s.ok('speech drops reasoning', !/\bno\b/.test(sp));
  s.ok('speech drops markdown symbols', !/[#*`\[\]]/.test(sp));
  s.ok('speech keeps link text, not URL', sp.includes('docs') && !sp.includes('https'));
  s.ok('speech replaces code block', sp.includes('code shown on screen'));

  // ── perf: called on every streamed token ──
  const big = ('Here is **bold** text with `code`, a [link](https://example.com) and a list:\n- one\n- two\n\n```js\nconst x = 1;\n```\n\n').repeat(175);
  const t0 = Date.now(); for (let k = 0; k < 5; k++) R(big); const per = (Date.now() - t0) / 5;
  s.ok('20KB renders fast (' + per.toFixed(1) + 'ms, input ' + big.length + ' chars)', big.length > 19000 && per < 30);
  const pathological = '*'.repeat(5000) + '_'.repeat(5000) + '`'.repeat(3000) + '['.repeat(3000);
  const t1 = Date.now(); R(pathological); s.ok('pathological input does not hang', Date.now() - t1 < 200);
});
