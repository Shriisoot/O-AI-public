// ════════════════════════════════════════════════════════════════════
// O-AI Tool Ecosystem — ManifestBuilder (IToolManifest)
// Spec: _SPEC_ToolEcosystem_M22.md (Tool Manifest). Parse / validate / generate a
// tool manifest. Permissions are DERIVED from capabilities + risk (least-privilege),
// so an imported tool never silently gains rights. Reuses the M22 field contract.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IToolManifest, MANIFEST_FIELDS, assertImplements } = require('./interfaces');

// capability/category → required permission (least-privilege, maps to permission-engine tiers).
const PERM_RULES = [
  [/port-scanning|network|packet|subdomain|dns|internet-scanning/i, 'network'],
  [/exploit|brute|crack|inject|post-exploit|payload/i, 'execute'],
  [/filesystem|disk|forensic|file/i, 'filesystem:write'],
  [/browser|scrap/i, 'browser'],
  [/desktop|input|gui/i, 'desktop:input'],
  [/database|sql/i, 'network'],
];

class ManifestBuilder {
  /** Generate a manifest from an analyzed tool + install info. */
  generate(tool = {}, install = {}) {
    const capabilities = tool.capabilities || [];
    const permissions = derivePermissions(capabilities, tool.categories || [], tool.riskHint);
    return {
      name: tool.name || 'unknown',
      version: install.version || tool.version || '0.0.0',
      description: tool.description || tool.summary || '',
      author: install.author || tool.author || null,
      homepage: tool.homepage || tool.repo || null,
      repository: tool.repo || null,
      license: tool.license || 'unknown',
      capabilities, permissions,
      runtime: tool.runtime || 'unknown',
      dependencies: tool.dependencies || [],
      requiredModels: tool.requiredModels || [],
      platforms: tool.platforms || ['windows', 'linux', 'macos'],
      categories: tool.categories || [],
      entryPoints: install.entryPoints || (install.command ? [{ id: 'default', command: install.command, args: install.args || [] }] : []),
      healthChecks: install.healthChecks || (install.command ? [{ id: 'version', command: install.command, args: ['--version'] }] : []),
      updateChannel: install.updateChannel || (tool.repo ? { type: 'git', source: tool.repo, channel: 'stable' } : { type: 'manual' }),
      risk: tool.riskHint || 'low',
      generatedAt: new Date().toISOString(),
    };
  }

  parse(input) { let m = input; if (typeof input === 'string') { try { m = JSON.parse(input); } catch (_) { return { ok: false, error: 'invalid JSON' }; } } return { ok: true, manifest: m }; }

  /** Validate a manifest has the required fields + coherent types. */
  validate(manifest) {
    const errors = [];
    if (!manifest || typeof manifest !== 'object') return { ok: false, errors: ['manifest must be an object'] };
    for (const f of MANIFEST_FIELDS) if (manifest[f] == null) errors.push('missing required field: ' + f);
    if (manifest.capabilities && !Array.isArray(manifest.capabilities)) errors.push('capabilities must be an array');
    if (manifest.permissions && !Array.isArray(manifest.permissions)) errors.push('permissions must be an array');
    if (manifest.entryPoints && !Array.isArray(manifest.entryPoints)) errors.push('entryPoints must be an array');
    if (manifest.version && !/^\d+\.\d+/.test(String(manifest.version))) errors.push('version should be semver-like');
    return { ok: errors.length === 0, errors };
  }
}

function derivePermissions(caps, cats, risk) {
  const hay = [...caps, ...cats].join(' ');
  const perms = new Set();
  for (const [rx, perm] of PERM_RULES) if (rx.test(hay)) perms.add(perm);
  if (perms.size === 0) perms.add('execute'); // any runnable tool needs execute at minimum
  if (risk === 'critical' || risk === 'high') perms.add('execute');
  return Array.from(perms);
}

assertImplements(ManifestBuilder.prototype, IToolManifest, 'ManifestBuilder');
module.exports = { ManifestBuilder, derivePermissions };
