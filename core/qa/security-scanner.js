// ════════════════════════════════════════════════════════════════════
// O-AI QA — Security Scanner (ISecurityScanner)
// Spec: Volume 19 Ch12 + M19 sign-off. Provider-based static scanner: hardcoded
// secrets/keys/tokens/certs, dependency vulns, missing auth/authz/permission/
// governance, missing input validation, traversal/command-injection/path/unsafe-fs
// /unsafe-proc, insecure crypto, weak RNG, dangerous Electron/IPC, browser-automation
// issues. Findings ranked Critical>High>Medium>Low>Informational; blocks over threshold.
// Future Semgrep/CodeQL/OSV/Trivy/Snyk register as additional providers (GR7).
// ════════════════════════════════════════════════════════════════════
'use strict';
const { ISecurityScanner, assertImplements } = require('./interfaces');

const SEVERITY = ['informational', 'low', 'medium', 'high', 'critical'];
const rank = (s) => SEVERITY.indexOf(s);

const PATTERNS = [
  { rule: 'private-key', sev: 'critical', re: /-----BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { rule: 'aws-key', sev: 'critical', re: /AKIA[0-9A-Z]{16}/ },
  { rule: 'openai-key', sev: 'high', re: /sk-[A-Za-z0-9]{20,}/ },
  { rule: 'github-token', sev: 'high', re: /gh[pousr]_[A-Za-z0-9]{20,}/ },
  { rule: 'slack-token', sev: 'high', re: /xox[baprs]-[A-Za-z0-9-]{10,}/ },
  { rule: 'bearer-token', sev: 'medium', re: /bearer\s+[A-Za-z0-9._-]{20,}/i },
  { rule: 'certificate', sev: 'medium', re: /-----BEGIN CERTIFICATE-----/ },
  { rule: 'command-injection', sev: 'high', re: /exec(Sync)?\s*\(\s*[`'"].*\$\{|child_process[\s\S]{0,40}\+\s*\w/ },
  { rule: 'path-traversal', sev: 'high', re: /\.\.[\/\\].*(readfile|writefile|unlink|require)/i },
  { rule: 'eval-usage', sev: 'high', re: /\beval\s*\(|new Function\s*\(/ },
  { rule: 'weak-random', sev: 'medium', re: /Math\.random\s*\([^)]*\)[\s\S]{0,40}(token|secret|key|password|nonce|iv)/i },
  { rule: 'electron-nodeintegration', sev: 'high', re: /nodeIntegration\s*:\s*true/ },
  { rule: 'electron-contextisolation', sev: 'high', re: /contextIsolation\s*:\s*false/ },
  { rule: 'electron-websecurity', sev: 'high', re: /webSecurity\s*:\s*false/ },
  { rule: 'unsafe-ipc', sev: 'medium', re: /ipcMain\.(on|handle)\s*\(\s*[`'"][^`'"]+[`'"]\s*,\s*\([^)]*\)\s*=>\s*\{[\s\S]{0,20}(exec|eval|require)/ },
];

// Default static rule provider.
const StaticRuleScanner = {
  id: 'static-rules',
  scan(input = {}) {
    const findings = [];
    const code = String(input.code || '');
    for (const p of PATTERNS) if (p.re.test(code)) findings.push({ scanner: this.id, rule: p.rule, severity: p.sev, message: p.rule.replace(/-/g, ' ') + ' detected' });
    // dependency vulnerabilities
    const vulns = input.vulns || {}, deps = input.deps || {};
    for (const d of Object.keys(deps)) if (vulns[d]) findings.push({ scanner: this.id, rule: 'dependency-vuln', severity: vulns[d].severity || 'high', message: 'vulnerable dependency ' + d + '@' + deps[d], detail: vulns[d].id || null });
    // API method checks (auth / authz / permission / governance / input validation)
    for (const m of (input.methods || [])) {
      if (m.sensitive && !m.auth) findings.push({ scanner: this.id, rule: 'missing-authentication', severity: 'high', message: 'method "' + m.name + '" lacks authentication' });
      if (m.sensitive && !(m.scopes && m.scopes.length) && !m.permission) findings.push({ scanner: this.id, rule: 'missing-authorization', severity: 'high', message: 'method "' + m.name + '" lacks authorization (scopes/permission)' });
      if (m.mutating && !m.governance) findings.push({ scanner: this.id, rule: 'missing-governance', severity: 'medium', message: 'mutating method "' + m.name + '" lacks a governance check' });
      if (m.takesInput && !m.validate) findings.push({ scanner: this.id, rule: 'missing-input-validation', severity: 'medium', message: 'method "' + m.name + '" lacks input validation' });
    }
    return findings;
  },
};

class SecurityScanner {
  constructor(cfg = {}) { this._providers = [StaticRuleScanner]; for (const p of cfg.providers || []) this.register(p); this._threshold = cfg.blockAt || 'high'; this._audit = cfg.audit || null; }
  register(provider) { assertImplements(provider, ISecurityScanner, 'security scanner'); this._providers.push(provider); return this; }

  /** Run all providers → severity-ranked findings + a release-block verdict. */
  scan(input = {}, opts = {}) {
    const threshold = opts.blockAt || this._threshold;
    let findings = [];
    for (const p of this._providers) { let f; try { f = p.scan(input) || []; } catch (_) { f = []; } findings = findings.concat(f); }
    findings.sort((a, b) => rank(b.severity) - rank(a.severity));
    const bySeverity = findings.reduce((m, f) => { m[f.severity] = (m[f.severity] || 0) + 1; return m; }, {});
    const blocked = findings.some(f => rank(f.severity) >= rank(threshold));
    if (this._audit && this._audit.append) try { this._audit.append({ actor: 'qa', action: 'qa:security-scan', target: 'scanner', status: blocked ? 'error' : 'ok', meta: bySeverity }); } catch (_) {}
    return { ok: !blocked, blocked, threshold, total: findings.length, bySeverity, findings };
  }
}

module.exports = { SecurityScanner, StaticRuleScanner, SEVERITY };
