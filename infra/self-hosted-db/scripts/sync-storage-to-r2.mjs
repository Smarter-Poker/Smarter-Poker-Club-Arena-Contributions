#!/usr/bin/env node
/**
 * Supabase Storage -> Cloudflare R2 Sync, SHA-256 Parity & Cache-Control Enforcer.
 *
 * Safety invariants:
 * - Defaults strictly to `--dry-run` (zero network or storage mutations).
 * - Requires `--execute` AND all source/target S3 environment variables to run live.
 * - Enforces `Cache-Control: public, max-age=31536000, immutable` on every uploaded object.
 * - Verifies SHA-256 content digest parity between source and destination objects.
 */

import { createHash, createHmac } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

export const DEFAULT_BUCKETS = Object.freeze([
  'avatars',
  'club-assets',
  'hand-replays',
  'media-uploads',
  'tournament-banners',
]);

export function parseArgs(argv) {
  const opts = {
    execute: false,
    dryRun: true,
    json: false,
    verifyOnly: false,
    buckets: [...DEFAULT_BUCKETS],
    cacheControl: IMMUTABLE_CACHE_CONTROL,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--execute') {
      opts.execute = true;
      opts.dryRun = false;
    } else if (arg === '--dry-run') {
      opts.execute = false;
      opts.dryRun = true;
    } else if (arg === '--verify-only') {
      opts.verifyOnly = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--buckets' && argv[i + 1]) {
      opts.buckets = argv[++i]
        .split(',')
        .map((b) => b.trim())
        .filter(Boolean);
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }
  return opts;
}

export function computeSha256Hex(bufferOrString) {
  return createHash('sha256').update(bufferOrString).digest('hex');
}

function hmacSha256(key, data) {
  return createHmac('sha256', key).update(data).digest();
}

export function buildSignedS3Headers({
  method,
  url,
  region,
  accessKeyId,
  secretAccessKey,
  payloadHash,
  extraHeaders = {},
  now = new Date(),
}) {
  const parsed = new URL(url);
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const headers = {
    host: parsed.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    ...extraHeaders,
  };

  const sortedKeys = Object.keys(headers)
    .map((k) => k.toLowerCase())
    .sort();
  const canonicalHeaders = sortedKeys
    .map((k) => `${k}:${String(headers[k] ?? headers[Object.keys(headers).find((orig) => orig.toLowerCase() === k)]).trim()}\n`)
    .join('');
  const signedHeaders = sortedKeys.join(';');

  const canonicalQuery = [...parsed.searchParams.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const canonicalRequest = [
    method.toUpperCase(),
    parsed.pathname,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    computeSha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  return {
    ...headers,
    Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

export function buildSyncPlan(opts) {
  return {
    mode: opts.dryRun ? 'dry-run' : 'execute',
    verifyOnly: opts.verifyOnly,
    sourceEndpointEnv: 'SUPABASE_STORAGE_S3_ENDPOINT',
    targetEndpointEnv: 'R2_S3_ENDPOINT',
    buckets: opts.buckets,
    cacheControlHeader: opts.cacheControl,
    parityAlgorithm: 'SHA-256',
    steps: [
      'List all objects per bucket via S3 ListObjectsV2 pagination from Supabase Storage.',
      'Stream each object and compute SHA-256 content digest.',
      `Upload missing or mismatched objects to Cloudflare R2 with Cache-Control: ${opts.cacheControl} and x-amz-meta-sha256 metadata.`,
      'Re-read destination object digest and fail closed on any SHA-256 parity mismatch.',
    ],
  };
}

function requireEnv(name) {
  const val = process.env[name];
  if (!val || val.trim() === '') {
    throw new Error(`FAIL-CLOSED: Missing required environment variable ${name}`);
  }
  return val.trim();
}

async function listBucketKeys(endpoint, bucket, region, accessKeyId, secretAccessKey) {
  const keys = [];
  let continuationToken = '';
  for (;;) {
    const query = continuationToken
      ? `?list-type=2&continuation-token=${encodeURIComponent(continuationToken)}`
      : '?list-type=2';
    const url = `${endpoint.replace(/\/$/, '')}/${encodeURIComponent(bucket)}${query}`;
    const emptyHash = computeSha256Hex('');
    const headers = buildSignedS3Headers({
      method: 'GET',
      url,
      region,
      accessKeyId,
      secretAccessKey,
      payloadHash: emptyHash,
    });
    const res = await fetch(url, { method: 'GET', headers });
    if (!res.ok) {
      throw new Error(`Failed to list bucket ${bucket}: HTTP ${res.status}`);
    }
    const xml = await res.text();
    for (const match of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) {
      keys.push(match[1]);
    }
    const nextMatch = xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/);
    if (!nextMatch) break;
    continuationToken = nextMatch[1];
  }
  return keys;
}

async function executeSync(opts) {
  const srcEndpoint = requireEnv('SUPABASE_STORAGE_S3_ENDPOINT');
  const srcKey = requireEnv('SUPABASE_STORAGE_ACCESS_KEY_ID');
  const srcSecret = requireEnv('SUPABASE_STORAGE_SECRET_ACCESS_KEY');
  const srcRegion = process.env.SUPABASE_STORAGE_S3_REGION || 'us-east-1';

  const dstEndpoint = requireEnv('R2_S3_ENDPOINT');
  const dstKey = requireEnv('R2_ACCESS_KEY_ID');
  const dstSecret = requireEnv('R2_SECRET_ACCESS_KEY');
  const dstRegion = process.env.R2_REGION || 'auto';

  const summary = { checked: 0, uploaded: 0, verified: 0, mismatches: 0 };

  for (const bucket of opts.buckets) {
    const keys = await listBucketKeys(srcEndpoint, bucket, srcRegion, srcKey, srcSecret);
    for (const key of keys) {
      summary.checked += 1;
      const encodedKey = key.split('/').map(encodeURIComponent).join('/');
      const srcUrl = `${srcEndpoint.replace(/\/$/, '')}/${encodeURIComponent(bucket)}/${encodedKey}`;
      const dstUrl = `${dstEndpoint.replace(/\/$/, '')}/${encodeURIComponent(bucket)}/${encodedKey}`;

      const srcRes = await fetch(srcUrl, {
        method: 'GET',
        headers: buildSignedS3Headers({
          method: 'GET',
          url: srcUrl,
          region: srcRegion,
          accessKeyId: srcKey,
          secretAccessKey: srcSecret,
          payloadHash: computeSha256Hex(''),
        }),
      });
      if (!srcRes.ok) {
        throw new Error(`Source fetch failed for ${bucket}/${key}: HTTP ${srcRes.status}`);
      }
      const body = Buffer.from(await srcRes.arrayBuffer());
      const srcSha256 = computeSha256Hex(body);
      const contentType = srcRes.headers.get('content-type') || 'application/octet-stream';

      if (!opts.verifyOnly) {
        const putRes = await fetch(dstUrl, {
          method: 'PUT',
          headers: buildSignedS3Headers({
            method: 'PUT',
            url: dstUrl,
            region: dstRegion,
            accessKeyId: dstKey,
            secretAccessKey: dstSecret,
            payloadHash: srcSha256,
            extraHeaders: {
              'cache-control': opts.cacheControl,
              'content-type': contentType,
              'x-amz-meta-sha256': srcSha256,
            },
          }),
          body,
        });
        if (!putRes.ok) {
          throw new Error(`R2 upload failed for ${bucket}/${key}: HTTP ${putRes.status}`);
        }
        summary.uploaded += 1;
      }

      const verifyRes = await fetch(dstUrl, {
        method: 'GET',
        headers: buildSignedS3Headers({
          method: 'GET',
          url: dstUrl,
          region: dstRegion,
          accessKeyId: dstKey,
          secretAccessKey: dstSecret,
          payloadHash: computeSha256Hex(''),
        }),
      });
      if (!verifyRes.ok) {
        summary.mismatches += 1;
        continue;
      }
      const dstBody = Buffer.from(await verifyRes.arrayBuffer());
      const dstSha256 = computeSha256Hex(dstBody);
      if (dstSha256 !== srcSha256) {
        summary.mismatches += 1;
      } else {
        summary.verified += 1;
      }
    }
  }

  if (summary.mismatches > 0) {
    throw new Error(`SHA-256 parity check failed with ${summary.mismatches} mismatched objects.`);
  }
  return summary;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`Usage: node infra/self-hosted-db/scripts/sync-storage-to-r2.mjs [options]
  --dry-run        Print sync & SHA-256 parity plan only (default)
  --execute        Execute live Supabase Storage -> Cloudflare R2 sync
  --verify-only    Verify SHA-256 parity without uploading
  --buckets a,b    Comma-separated bucket list
  --json           Emit JSON output`);
    process.exit(0);
  }

  const plan = buildSyncPlan(opts);
  if (opts.dryRun) {
    if (opts.json) {
      console.log(JSON.stringify(plan, null, 2));
    } else {
      console.log('[DRY-RUN] Supabase Storage -> Cloudflare R2 Sync Plan');
      console.log(`  Buckets: ${plan.buckets.join(', ')}`);
      console.log(`  Cache-Control: ${plan.cacheControlHeader}`);
      console.log(`  Parity Check: ${plan.parityAlgorithm}`);
      console.log('  Pass --execute with S3/R2 env vars to run live.');
    }
    process.exit(0);
  }

  const summary = await executeSync(opts);
  console.log(JSON.stringify({ mode: 'execute', status: 'ok', summary }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`R2 sync error: ${err.message}`);
    process.exit(1);
  });
}
