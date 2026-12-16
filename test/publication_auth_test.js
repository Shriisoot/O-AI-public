'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSuite } = require('./framework');

createSuite('Public build admin configuration').run(async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oai-public-auth-'));
  const saved = { email: process.env.OAI_ADMIN_EMAIL, pass: process.env.OAI_ADMIN_PASS };
  function load(email, password, name) {
    if (email === undefined) delete process.env.OAI_ADMIN_EMAIL;
    else process.env.OAI_ADMIN_EMAIL = email;
    if (password === undefined) delete process.env.OAI_ADMIN_PASS;
    else process.env.OAI_ADMIN_PASS = password;
    delete require.cache[require.resolve('../auth')];
    const auth = require('../auth');
    auth.setUsersFile(path.join(dir, name + '.json'));
    return auth;
  }
  try {
    let auth = load(undefined, undefined, 'default');
    await auth.seedAdmin();
    t.ok('public build does not create a default admin', !fs.existsSync(path.join(dir, 'default.json')));
    await auth.register('person@example.com', 'fixture-password', 'fixture-password');
    t.ok('ordinary registration does not grant admin', !JSON.parse(fs.readFileSync(path.join(dir, 'default.json')))[0].isAdmin);

    auth = load(undefined, 'fixture-password', 'password-only');
    await auth.seedAdmin();
    t.ok('a password without an admin email cannot seed an account', !fs.existsSync(path.join(dir, 'password-only.json')));

    auth = load('  OWNER@EXAMPLE.COM  ', 'fixture-password', 'configured');
    await auth.seedAdmin();
    const user = JSON.parse(fs.readFileSync(path.join(dir, 'configured.json')))[0];
    t.ok('explicit local configuration seeds the normalized admin', user.email === 'owner@example.com' && user.isAdmin && user.tokens === -1);
    t.ok('configured password authenticates', (await auth.login('owner@example.com', 'fixture-password')).ok);
  } finally {
    if (saved.email === undefined) delete process.env.OAI_ADMIN_EMAIL;
    else process.env.OAI_ADMIN_EMAIL = saved.email;
    if (saved.pass === undefined) delete process.env.OAI_ADMIN_PASS;
    else process.env.OAI_ADMIN_PASS = saved.pass;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
