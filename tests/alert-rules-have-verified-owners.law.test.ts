/**
 * LAW: 100% of active alerts in infra/monitoring/alert-rules.yml have a
 *      verified owner entry in infra/monitoring/alert-owners.json, and every
 *      listed sourcePaths entry exists on disk.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Every firing Prometheus alert must map deterministically to its owning repo,
 * authoritative source paths, verification command, and incident class so
 * triage and automated remediation never guess ownership or drift into stale
 * file paths.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import YAML from 'yaml';

const ROOT = join(__dirname, '..');
const RULES_PATH = join(ROOT, 'infra/monitoring/alert-rules.yml');
const OWNERS_PATH = join(ROOT, 'infra/monitoring/alert-owners.json');

interface AlertOwnerEntry {
  ownerRepo?: unknown;
  sourcePaths?: unknown;
  verificationCommand?: unknown;
  incidentClass?: unknown;
}

interface AlertOwnersRegistry {
  schemaVersion?: unknown;
  alerts?: Record<string, AlertOwnerEntry>;
}

function loadActiveAlertNames(): string[] {
  const doc = YAML.parse(readFileSync(RULES_PATH, 'utf8')) as {
    groups?: { rules?: { alert?: string }[] }[];
  };
  const names = new Set<string>();
  for (const g of doc.groups ?? []) {
    for (const r of g.rules ?? []) {
      if (typeof r.alert === 'string' && r.alert.trim().length > 0) {
        names.add(r.alert.trim());
      }
    }
  }
  return [...names].sort();
}

describe('every active alert in infra/monitoring/alert-rules.yml has a verified owner', () => {
  const activeAlerts = loadActiveAlertNames();
  const registry = JSON.parse(readFileSync(OWNERS_PATH, 'utf8')) as AlertOwnersRegistry;
  const owners = registry.alerts ?? {};

  it('covers 100% of active alerts in alert-rules.yml with no unmapped or stale entries', () => {
    expect(activeAlerts.length).toBeGreaterThan(20);
    expect(registry.schemaVersion).toBe(1);

    const missing = activeAlerts.filter(
      (name) => !Object.prototype.hasOwnProperty.call(owners, name)
    );
    expect(missing, `alerts missing from alert-owners.json: ${missing.join(', ')}`).toEqual([]);

    const activeSet = new Set(activeAlerts);
    const stale = Object.keys(owners)
      .filter((name) => !activeSet.has(name))
      .sort();
    expect(
      stale,
      `stale alerts in alert-owners.json not in alert-rules.yml: ${stale.join(', ')}`
    ).toEqual([]);
  });

  it('declares valid ownerRepo, sourcePaths, verificationCommand, and incidentClass for every alert', () => {
    const errors: string[] = [];
    for (const name of activeAlerts) {
      const entry = owners[name];
      if (!entry || typeof entry !== 'object') {
        errors.push(`${name}: entry missing or not an object`);
        continue;
      }
      if (typeof entry.ownerRepo !== 'string' || !entry.ownerRepo.includes('/')) {
        errors.push(`${name}: ownerRepo must be "org/repo"`);
      }
      if (
        typeof entry.verificationCommand !== 'string' ||
        entry.verificationCommand.trim().length === 0
      ) {
        errors.push(`${name}: verificationCommand must be a non-empty string`);
      }
      if (typeof entry.incidentClass !== 'string' || entry.incidentClass.trim().length === 0) {
        errors.push(`${name}: incidentClass must be a non-empty string`);
      }
      if (!Array.isArray(entry.sourcePaths) || entry.sourcePaths.length === 0) {
        errors.push(`${name}: sourcePaths must be a non-empty array`);
        continue;
      }
      for (const p of entry.sourcePaths) {
        if (typeof p !== 'string' || p.trim().length === 0 || p.startsWith('/')) {
          errors.push(`${name}: invalid relative sourcePath ${JSON.stringify(p)}`);
          continue;
        }
        if (!existsSync(join(ROOT, p))) {
          errors.push(`${name}: sourcePath does not exist on disk: ${p}`);
        }
      }
    }
    expect(errors, `invalid alert owner entries:\n  ${errors.join('\n  ')}`).toEqual([]);
  });
});
