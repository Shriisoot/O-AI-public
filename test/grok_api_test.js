#!/usr/bin/env node
// Run: node test/grok_api_test.js YOUR_API_KEY
// Tests Grok model discovery + chat completion
const https = require('https');

const apiKey = process.argv[2];
if (!apiKey) { console.error('Usage: node grok_api_test.js YOUR_GROK_API_KEY'); process.exit(1); }

function aiGetJson(hostname, path_, headers) {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname, path: path_, method: 'GET',
      headers: { 'Content-Type': 'application/json', ...headers }
    }, res => {
      const c = []; res.on('data', d => c.push(d));
      res.on('end', () => {
        const raw = Buffer.concat(c).toString();
        try { resolve({ status: res.statusCode, json: JSON.parse(raw), raw }); }
        catch(e) { resolve({ status: res.statusCode, json: null, raw }); }
      });
    });
    req.on('error', reject); req.end();
  });
}
function aiPostJson(hostname, path_, headers, body) {
  return new Promise((resolve, reject) => {
    const s = JSON.stringify(body);
    const req = https.request({ hostname, path: path_, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s), ...headers }
    }, res => {
      const c = []; res.on('data', d => c.push(d));
      res.on('end', () => {
        const raw = Buffer.concat(c).toString();
        try { resolve({ status: res.statusCode, json: JSON.parse(raw), raw }); }
        catch(e) { resolve({ status: res.statusCode, json: null, raw }); }
      });
    });
    req.on('error', reject); req.write(s); req.end();
  });
}

async function main() {
  console.log('\n=== STEP 1: Query /v1/models ===');
  const modRes = await aiGetJson('api.x.ai', '/v1/models', { 'Authorization': 'Bearer ' + apiKey });
  console.log('Status:', modRes.status);
  if (modRes.json && modRes.json.data) {
    const ids = modRes.json.data.map(m => m.id);
    console.log('Available models:', ids);

    // pick best
    const priority = ['grok-3-fast','grok-3','grok-3-mini-fast','grok-3-mini','grok-2-1212','grok-2','grok-beta','grok'];
    let chosen = null;
    for (const p of priority) {
      const match = modRes.json.data.find(m => (m.id||'').toLowerCase() === p || (m.id||'').toLowerCase().startsWith(p));
      if (match) { chosen = match.id; break; }
    }
    if (!chosen && ids.length > 0) chosen = ids[0];
    console.log('\nChosen model:', chosen);

    console.log('\n=== STEP 2: Test chat completion with', chosen, '===');
    const chatRes = await aiPostJson('api.x.ai', '/v1/chat/completions',
      { 'Authorization': 'Bearer ' + apiKey },
      { model: chosen, max_tokens: 64,
        messages: [{ role: 'system', content: 'You are a helpful assistant.' }, { role: 'user', content: 'Say "Grok API works!" and nothing else.' }] });
    console.log('Status:', chatRes.status);
    if (chatRes.status === 200) {
      const reply = chatRes.json && chatRes.json.choices && chatRes.json.choices[0] && chatRes.json.choices[0].message && chatRes.json.choices[0].message.content;
      console.log('Reply:', reply);
      console.log('\n✅ SUCCESS — Grok API is working with model:', chosen);
    } else {
      console.log('Error body:', chatRes.raw.substring(0, 400));
      console.log('\n❌ FAILED at chat completion step');
    }
  } else {
    console.log('Failed to list models. Raw:', modRes.raw.substring(0, 400));

    console.log('\n=== FALLBACK: Try known model names directly ===');
    const fallbacks = ['grok-3-fast', 'grok-3-mini-fast', 'grok-3-mini', 'grok-3'];
    for (const model of fallbacks) {
      const r = await aiPostJson('api.x.ai', '/v1/chat/completions',
        { 'Authorization': 'Bearer ' + apiKey },
        { model, max_tokens: 32, messages: [{ role:'user', content:'Say OK' }] });
      console.log(`  ${model}: HTTP ${r.status}`, r.status===200 ? '✅' : ('— ' + (r.raw||'').substring(0,100)));
      if (r.status === 200) { console.log('\n✅ Working model found:', model); break; }
    }
  }
}
main().catch(e => { console.error('Fatal:', e.message); process.exit(1); });
