#!/usr/bin/env node
/**
 * Fail-closed Hetzner Cloud HA PostgreSQL provisioning CLI.
 *
 * Targets Hetzner Cloud Ashburn, VA (`ash`) attached to the existing private
 * network `smarter-poker-internal` (`10.0.0.0/16`).
 *
 * Safety invariants:
 * - Defaults strictly to `--dry-run` (zero API calls).
 * - Requires BOTH `--execute` AND `HCLOUD_TOKEN` environment variable to call
 *   the Hetzner Cloud API.
 * - Blocks public TCP port 5432 completely across all firewall definitions.
 * - Allows database/pooling/consensus ports (5432, 5000, 5001, 6543, 8008,
 *   2379, 2380) ONLY inside `10.0.0.0/16`.
 * - Allows public HTTPS (443) ONLY on the stateless API/Caddy gateway firewall.
 */

import { pathToFileURL } from 'node:url';

export const DEFAULT_CONFIG = Object.freeze({
  location: 'ash',
  networkName: 'smarter-poker-internal',
  networkCidr: '10.0.0.0/16',
  dbServerType: 'ccx53',
  witnessServerType: 'cpx11',
  image: 'ubuntu-24.04',
  volumeSizeGb: 1000,
  opsAdminCidr: '${OPS_ADMIN_CIDR}',
});

const HCLOUD_API_BASE = 'https://api.hetzner.cloud/v1';

export function parseArgs(argv) {
  const opts = {
    execute: false,
    dryRun: true,
    json: false,
    witnessOnly: false,
    location: DEFAULT_CONFIG.location,
    networkName: DEFAULT_CONFIG.networkName,
    networkCidr: DEFAULT_CONFIG.networkCidr,
    dbServerType: DEFAULT_CONFIG.dbServerType,
    witnessServerType: DEFAULT_CONFIG.witnessServerType,
    volumeSizeGb: DEFAULT_CONFIG.volumeSizeGb,
    opsAdminCidr: process.env.OPS_ADMIN_CIDR || DEFAULT_CONFIG.opsAdminCidr,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--execute') {
      opts.execute = true;
      opts.dryRun = false;
    } else if (arg === '--dry-run') {
      opts.execute = false;
      opts.dryRun = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--witness-only') {
      opts.witnessOnly = true;
    } else if (arg === '--db-type' && argv[i + 1]) {
      opts.dbServerType = argv[++i];
    } else if (arg === '--witness-type' && argv[i + 1]) {
      opts.witnessServerType = argv[++i];
    } else if (arg === '--location' && argv[i + 1]) {
      opts.location = argv[++i];
    } else if (arg === '--network' && argv[i + 1]) {
      opts.networkName = argv[++i];
    } else if (arg === '--cidr' && argv[i + 1]) {
      opts.networkCidr = argv[++i];
    } else if (arg === '--volume-size-gb' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (!Number.isFinite(parsed) || parsed < 100) {
        throw new Error(`Invalid --volume-size-gb value: ${argv[i]}`);
      }
      opts.volumeSizeGb = parsed;
    } else if (arg === '--ops-admin-cidr' && argv[i + 1]) {
      opts.opsAdminCidr = argv[++i];
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  return opts;
}

export function buildProvisionPlan(opts = DEFAULT_CONFIG) {
  const cidr = opts.networkCidr || DEFAULT_CONFIG.networkCidr;
  const location = opts.location || DEFAULT_CONFIG.location;
  const networkName = opts.networkName || DEFAULT_CONFIG.networkName;
  const dbServerType = opts.dbServerType || DEFAULT_CONFIG.dbServerType;
  const witnessServerType = opts.witnessServerType || DEFAULT_CONFIG.witnessServerType;
  const volumeSizeGb = opts.volumeSizeGb || DEFAULT_CONFIG.volumeSizeGb;
  const opsAdminCidr = opts.opsAdminCidr || DEFAULT_CONFIG.opsAdminCidr;
  const witnessOnly = Boolean(opts.witnessOnly);

  if (witnessOnly) {
    const witnessFirewalls = [
      {
        name: 'sp-db-witness-wg-fw',
        description:
          'Path A Hetzner Ashburn Witness firewall: WireGuard UDP 51820 mesh + private VLAN only, zero public DB ports',
        publicPort5432Blocked: true,
        rules: [
          {
            direction: 'in',
            protocol: 'udp',
            port: '51820',
            source_ips: ['0.0.0.0/0', '::/0'],
            description: 'WireGuard encrypted mesh (OVHcloud Vint Hill <-> Hetzner Ashburn)',
          },
          {
            direction: 'in',
            protocol: 'tcp',
            port: '2379-2380',
            source_ips: [cidr, '10.10.0.0/24'],
            description: 'etcd3 Raft quorum (private VLAN and WireGuard mesh only)',
          },
          {
            direction: 'in',
            protocol: 'tcp',
            port: '9100',
            source_ips: [cidr, '10.10.0.0/24'],
            description: 'Prometheus node_exporter (private VLAN and WireGuard mesh only)',
          },
          {
            direction: 'in',
            protocol: 'tcp',
            port: '22',
            source_ips: [opsAdminCidr],
            description: 'Ops SSH (restricted admin CIDR only, never 0.0.0.0/0)',
          },
        ],
      },
    ];

    const witnessServers = [
      {
        name: 'sp-db-witness',
        server_type: witnessServerType,
        ram_gb: witnessServerType === 'cpx11' ? 2 : witnessServerType === 'cx23' ? 4 : null,
        image: DEFAULT_CONFIG.image,
        location,
        private_ip: '10.0.10.13',
        wireguard_ip: '10.10.0.3',
        network: networkName,
        firewall: 'sp-db-witness-wg-fw',
        placement_group: 'sp-db-ha-spread',
        labels: {
          env: 'prod',
          role: 'patroni-witness-prometheus',
          cluster: 'smarter-poker-pg17-ha',
          topology: 'path-a-ovh-baremetal',
        },
      },
    ];

    return {
      provider: 'hetzner-cloud',
      topology: 'path-a-ovh-baremetal-hetzner-witness',
      witnessOnly: true,
      location,
      network: {
        name: networkName,
        cidr,
        existingRequired: true,
      },
      placementGroup: {
        name: 'sp-db-ha-spread',
        type: 'spread',
      },
      firewalls: witnessFirewalls,
      volumes: [],
      servers: witnessServers,
    };
  }

  const firewalls = [
    {
      name: 'sp-db-nodes-fw',
      description: 'Database & Patroni witness firewall: blocks public 5432, private VLAN only',
      publicPort5432Blocked: true,
      rules: [
        {
          direction: 'in',
          protocol: 'tcp',
          port: '5432',
          source_ips: [cidr],
          description: 'PostgreSQL 17 direct (private VLAN only)',
        },
        {
          direction: 'in',
          protocol: 'tcp',
          port: '5000',
          source_ips: [cidr],
          description: 'HAProxy Patroni RW primary endpoint (private VLAN only)',
        },
        {
          direction: 'in',
          protocol: 'tcp',
          port: '5001',
          source_ips: [cidr],
          description: 'HAProxy Patroni RO hot-standby endpoint (private VLAN only)',
        },
        {
          direction: 'in',
          protocol: 'tcp',
          port: '6543',
          source_ips: [cidr],
          description: 'PgBouncer transaction pooler (private VLAN only)',
        },
        {
          direction: 'in',
          protocol: 'tcp',
          port: '8008',
          source_ips: [cidr],
          description: 'Patroni REST API health checks (private VLAN only)',
        },
        {
          direction: 'in',
          protocol: 'tcp',
          port: '2379-2380',
          source_ips: [cidr],
          description: 'etcd3 Raft quorum (private VLAN only)',
        },
        {
          direction: 'in',
          protocol: 'tcp',
          port: '9100',
          source_ips: [cidr],
          description: 'Prometheus node_exporter (private VLAN only)',
        },
        {
          direction: 'in',
          protocol: 'tcp',
          port: '9187',
          source_ips: [cidr],
          description: 'Prometheus postgres_exporter (private VLAN only)',
        },
        {
          direction: 'in',
          protocol: 'tcp',
          port: '22',
          source_ips: [opsAdminCidr],
          description: 'Ops SSH (restricted admin CIDR only, never 0.0.0.0/0)',
        },
      ],
    },
    {
      name: 'sp-api-gateway-fw',
      description: 'Stateless API/Caddy gateway firewall: public 443 only, zero public DB ports',
      publicPort5432Blocked: true,
      rules: [
        {
          direction: 'in',
          protocol: 'tcp',
          port: '443',
          source_ips: ['0.0.0.0/0', '::/0'],
          description: 'Caddy TLS gateway for sb.smarter.poker',
        },
        {
          direction: 'in',
          protocol: 'tcp',
          port: '80',
          source_ips: ['0.0.0.0/0', '::/0'],
          description: 'Caddy ACME HTTP-01 challenge and HTTPS redirect',
        },
        {
          direction: 'in',
          protocol: 'tcp',
          port: '22',
          source_ips: [opsAdminCidr],
          description: 'Ops SSH (restricted admin CIDR only)',
        },
      ],
    },
  ];

  const volumes = [
    {
      name: 'sp-db-primary-pgdata',
      size: volumeSizeGb,
      location,
      format: 'ext4',
      automount: false,
      attachTo: 'sp-db-primary',
      labels: { env: 'prod', role: 'db-primary', managed_by: 'phase5-iac' },
    },
    {
      name: 'sp-db-standby-pgdata',
      size: volumeSizeGb,
      location,
      format: 'ext4',
      automount: false,
      attachTo: 'sp-db-standby',
      labels: { env: 'prod', role: 'db-standby', managed_by: 'phase5-iac' },
    },
  ];

  const servers = [
    {
      name: 'sp-db-primary',
      server_type: dbServerType,
      ram_gb: dbServerType === 'ccx53' ? 128 : null,
      image: DEFAULT_CONFIG.image,
      location,
      private_ip: '10.0.10.11',
      network: networkName,
      firewall: 'sp-db-nodes-fw',
      placement_group: 'sp-db-ha-spread',
      labels: { env: 'prod', role: 'pg17-primary', cluster: 'smarter-poker-pg17-ha' },
    },
    {
      name: 'sp-db-standby',
      server_type: dbServerType,
      ram_gb: dbServerType === 'ccx53' ? 128 : null,
      image: DEFAULT_CONFIG.image,
      location,
      private_ip: '10.0.10.12',
      network: networkName,
      firewall: 'sp-db-nodes-fw',
      placement_group: 'sp-db-ha-spread',
      labels: { env: 'prod', role: 'pg17-standby', cluster: 'smarter-poker-pg17-ha' },
    },
    {
      name: 'sp-db-witness',
      server_type: witnessServerType,
      ram_gb: witnessServerType === 'cpx11' ? 2 : witnessServerType === 'cx23' ? 4 : null,
      image: DEFAULT_CONFIG.image,
      location,
      private_ip: '10.0.10.13',
      network: networkName,
      firewall: 'sp-db-nodes-fw',
      placement_group: 'sp-db-ha-spread',
      labels: { env: 'prod', role: 'patroni-witness-prometheus', cluster: 'smarter-poker-pg17-ha' },
    },
  ];

  return {
    provider: 'hetzner-cloud',
    location,
    network: {
      name: networkName,
      cidr,
      existingRequired: true,
    },
    placementGroup: {
      name: 'sp-db-ha-spread',
      type: 'spread',
    },
    firewalls,
    volumes,
    servers,
  };
}

export function validatePlan(plan) {
  const errors = [];
  if (plan.location !== 'ash') {
    errors.push(`Expected Hetzner Ashburn location 'ash', got '${plan.location}'`);
  }
  if (plan.network.name !== 'smarter-poker-internal') {
    errors.push(`Expected private network 'smarter-poker-internal', got '${plan.network.name}'`);
  }
  for (const fw of plan.firewalls) {
    for (const rule of fw.rules) {
      const isPublic = rule.source_ips.includes('0.0.0.0/0') || rule.source_ips.includes('::/0');
      if (isPublic && ['5432', '5000', '5001', '6543', '8008', '2379-2380'].includes(rule.port)) {
        errors.push(`Firewall ${fw.name} exposes internal DB port ${rule.port} to public internet`);
      }
      if (isPublic && rule.port === '22') {
        errors.push(`Firewall ${fw.name} exposes SSH port 22 to public internet`);
      }
    }
  }
  return errors;
}

async function hcloudRequest(token, method, path, body) {
  const res = await fetch(`${HCLOUD_API_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Hetzner API ${method} ${path} failed (${res.status}): ${text}`);
  }
  return text ? JSON.parse(text) : {};
}

async function executePlan(plan, token) {
  const networksResp = await hcloudRequest(
    token,
    'GET',
    `/networks?name=${encodeURIComponent(plan.network.name)}`
  );
  const network = (networksResp.networks || [])[0];
  if (!network) {
    throw new Error(
      `Required existing private network '${plan.network.name}' was not found in Hetzner Cloud.`
    );
  }

  const pgResp = await hcloudRequest(
    token,
    'GET',
    `/placement_groups?name=${encodeURIComponent(plan.placementGroup.name)}`
  );
  let placementGroup = (pgResp.placement_groups || [])[0];
  if (!placementGroup) {
    const created = await hcloudRequest(token, 'POST', '/placement_groups', {
      name: plan.placementGroup.name,
      type: plan.placementGroup.type,
    });
    placementGroup = created.placement_group;
  }

  const firewallIds = new Map();
  for (const fw of plan.firewalls) {
    const existing = await hcloudRequest(
      token,
      'GET',
      `/firewalls?name=${encodeURIComponent(fw.name)}`
    );
    let record = (existing.firewalls || [])[0];
    if (!record) {
      const created = await hcloudRequest(token, 'POST', '/firewalls', {
        name: fw.name,
        rules: fw.rules,
      });
      record = created.firewall;
    }
    firewallIds.set(fw.name, record.id);
  }

  const serverIds = new Map();
  for (const srv of plan.servers) {
    const existing = await hcloudRequest(
      token,
      'GET',
      `/servers?name=${encodeURIComponent(srv.name)}`
    );
    let record = (existing.servers || [])[0];
    if (!record) {
      const created = await hcloudRequest(token, 'POST', '/servers', {
        name: srv.name,
        server_type: srv.server_type,
        image: srv.image,
        location: srv.location,
        placement_group: placementGroup.id,
        networks: [network.id],
        firewalls: [{ firewall: firewallIds.get(srv.firewall) }],
        labels: srv.labels,
        start_after_create: true,
      });
      record = created.server;
    }
    serverIds.set(srv.name, record.id);
  }

  for (const vol of plan.volumes) {
    const existing = await hcloudRequest(
      token,
      'GET',
      `/volumes?name=${encodeURIComponent(vol.name)}`
    );
    if ((existing.volumes || []).length === 0) {
      await hcloudRequest(token, 'POST', '/volumes', {
        name: vol.name,
        size: vol.size,
        location: vol.location,
        format: vol.format,
        automount: vol.automount,
        server: serverIds.get(vol.attachTo),
        labels: vol.labels,
      });
    }
  }
}

function printHelp() {
  console.log(`Usage: node infra/self-hosted-db/provision-hetzner-ha.mjs [options]

Options:
  --dry-run                Plan only, make zero API calls (default)
  --execute                Execute provisioning against Hetzner Cloud API (requires HCLOUD_TOKEN)
  --witness-only           Path A mode: plan ONLY sp-db-witness (cpx11) + WireGuard UDP 51820 firewall (zero DB VMs/volumes)
  --db-type <type>         Hetzner server type for primary/standby (default: ccx53)
  --witness-type <type>    Hetzner server type for witness (default: cpx11, alternative: cx23)
  --location <loc>         Hetzner location (default: ash)
  --network <name>         Existing private network name (default: smarter-poker-internal)
  --cidr <cidr>            Private VLAN CIDR (default: 10.0.0.0/16)
  --volume-size-gb <gb>    NVMe volume size per DB node in GB (default: 1000)
  --ops-admin-cidr <cidr>  Admin CIDR allowed for SSH port 22
  --json                   Emit machine-readable JSON plan
  -h, --help               Show help`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  const plan = buildProvisionPlan(opts);
  const validationErrors = validatePlan(plan);
  if (validationErrors.length > 0) {
    console.error('Provision plan validation failed:');
    for (const err of validationErrors) {
      console.error(`  - ${err}`);
    }
    process.exit(2);
  }

  if (opts.dryRun) {
    const output = {
      mode: 'dry-run',
      apiCallsMade: 0,
      plan,
    };
    if (opts.json) {
      console.log(JSON.stringify(output, null, 2));
    } else {
      console.log('[DRY-RUN] Hetzner Cloud HA PostgreSQL Provisioning Plan');
      console.log(`  Location: ${plan.location} (Ashburn, VA)`);
      console.log(`  Private Network: ${plan.network.name} (${plan.network.cidr})`);
      console.log(`  Servers: ${plan.servers.map((s) => `${s.name}:${s.server_type}@${s.private_ip}`).join(', ')}`);
      console.log(`  Volumes: ${plan.volumes.map((v) => `${v.name}:${v.size}GB->${v.attachTo}`).join(', ')}`);
      console.log(`  Firewalls: ${plan.firewalls.map((f) => `${f.name}(public5432Blocked=${f.publicPort5432Blocked})`).join(', ')}`);
      console.log('  Pass --execute with HCLOUD_TOKEN set to apply this plan.');
    }
    process.exit(0);
  }

  const token = process.env.HCLOUD_TOKEN;
  if (!token || token.trim() === '') {
    console.error('FAIL-CLOSED: --execute requires HCLOUD_TOKEN to be set in the environment.');
    process.exit(1);
  }

  if (opts.opsAdminCidr === '${OPS_ADMIN_CIDR}' || opts.opsAdminCidr === '0.0.0.0/0') {
    console.error('FAIL-CLOSED: --execute requires an explicit non-public OPS_ADMIN_CIDR.');
    process.exit(1);
  }

  await executePlan(plan, token.trim());
  console.log('[EXECUTE] Hetzner Cloud HA PostgreSQL provisioning completed.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`Provisioning error: ${err.message}`);
    process.exit(1);
  });
}
