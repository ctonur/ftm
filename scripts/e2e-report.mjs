#!/usr/bin/env node
/**
 * End-to-end check of the citizen reporting + media upload workflow against the RUNNING stack
 * (Phases 4–5):  Keycloak PKCE login → API container → storage gateway (nginx) → MinIO.
 *
 *   1. categories            2. create draft (Idempotency-Key, replay)
 *   3. DIRECT presigned upload through the gateway: photo (single PUT) + 17 MiB video (multipart)
 *   4. fallback upload through the API  5. submit twice (idempotent)
 *   6. stored objects are byte-identical (EXIF kept), server-measured video duration
 *   7. thumbnail in the separate bucket (metadata stripped)  8. secure downloads + gateway rules
 *   9. reviewer decision     10. cancellation of a second draft (staging cleaned)
 *
 * Needs DEV_PORTS=1 (API on 127.0.0.1:API_HOST_PORT, MinIO on 127.0.0.1:MINIO_API_HOST_PORT).
 * Usage: set -a; . ./.env; set +a; node scripts/e2e-report.mjs     (or: npm run e2e:report)
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Client } from 'minio';
import sharp from 'sharp';
import { exchangeCode, loginWithPkce } from './lib/oidc-browserless.mjs';

const env = process.env;
const API_ORIGIN = `http://127.0.0.1:${env.API_HOST_PORT ?? 8080}`;
const API = `${API_ORIGIN}/api/v1`;
const KC = { baseUrl: `http://127.0.0.1:${env.KC_HOST_PORT ?? 8180}`, realm: 'trafik-gozu', clientId: 'trafik-gozu-mobile', redirectUri: 'trafikgozu://auth/callback' };
const minio = new Client({ endPoint: '127.0.0.1', port: Number(env.MINIO_API_HOST_PORT ?? 9000), useSSL: false, accessKey: env.MINIO_API_USER, secretKey: env.MINIO_API_PASSWORD });
const B = env.MINIO_EVIDENCE_BUCKET ?? 'tg-evidence';
const MiB = 1024 * 1024;

let pass = 0;
let fail = 0;
const created = [];
const ok = (m) => (pass++, console.log(`  ✓ ${m}`));
const bad = (m) => (fail++, console.log(`  ✗ ${m}`));
const check = (cond, m) => (cond ? ok(m) : bad(m));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function token(username, password) {
  const l = await loginWithPkce({ ...KC, username, password });
  if (!l.ok) throw new Error(`login ${username}: ${l.error}`);
  return (await exchangeCode({ ...KC, code: l.code, verifier: l.verifier })).body.access_token;
}

async function call(method, path, tok, body, headers = {}) {
  const res = await fetch(path.startsWith('http') ? path : `${API}${path}`, {
    method,
    headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(body && !(body instanceof Uint8Array) ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body instanceof Uint8Array ? body : body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** A real, decodable JPEG with camera EXIF + GPS (so the thumbnail job has something to strip). */
async function realJpeg(marker) {
  const w = 1600;
  const h = 1200;
  return sharp(randomBytes(w * h * 3), { raw: { width: w, height: h, channels: 3 } })
    .jpeg({ quality: 70 })
    .withExif({ IFD0: { Make: marker, DateTime: '2026:11:30 09:15:00' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '41/1 0/1 2952/100', GPSLongitudeRef: 'E', GPSLongitude: '28/1 58/1 4224/100' } })
    .toBuffer();
}

/** Minimal valid MP4 (ftyp + mdat + moov/mvhd at the END like phone recordings) of a given duration. */
function buildMp4(durationMs, payloadBytes) {
  const box = (type, body) => {
    const h = Buffer.alloc(8);
    h.writeUInt32BE(8 + body.length, 0);
    h.write(type, 4, 'latin1');
    return Buffer.concat([h, body]);
  };
  const ftyp = box('ftyp', Buffer.concat([Buffer.from('isom'), Buffer.from([0, 0, 2, 0]), Buffer.from('isommp41')]));
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(durationMs, 16);
  return Buffer.concat([ftyp, box('mdat', randomBytes(payloadBytes)), box('moov', box('mvhd', mvhd))]);
}

async function objectBytes(bucket, key) {
  const chunks = [];
  for await (const c of await minio.getObject(bucket, key)) chunks.push(c);
  return Buffer.concat(chunks);
}
const exists = (bucket, key) => minio.statObject(bucket, key).then(() => true, () => false);

/** authorize → PUT the bytes straight to the (presigned) storage URL(s) → complete. */
async function directUpload(tok, ev, bytes) {
  const a = await call('POST', ev.uploadsPath.replace('/api/v1', ''), tok);
  if (a.status !== 201) return { a, done: a };
  const auth = a.body.data;
  if (auth.mode === 'single') {
    const r = await fetch(auth.url, { method: 'PUT', headers: auth.headers, body: new Uint8Array(bytes) });
    if (r.status !== 200) throw new Error(`PUT ${r.status} ${await r.text()}`);
  } else {
    for (const p of auth.parts) {
      const start = (p.partNumber - 1) * auth.partSize;
      const r = await fetch(p.url, { method: 'PUT', body: new Uint8Array(bytes.subarray(start, start + p.sizeBytes)) });
      if (r.status !== 200) throw new Error(`part ${p.partNumber}: PUT ${r.status} ${await r.text()}`);
    }
  }
  return { a, done: await call('POST', auth.completePath.replace('/api/v1', ''), tok) };
}

console.log('▶ login (Keycloak, Authorization Code + PKCE, mobile client)');
const citizen = await token('vatandas@trafikgozu.local', env.KC_TEST_CITIZEN_PASSWORD);
const reviewer = await token('inceleme@trafikgozu.local', env.KC_TEST_REVIEWER_PASSWORD);
ok('citizen and reviewer tokens obtained');

console.log('▶ 1. category catalogue');
const cats = await call('GET', '/categories');
check(cats.status === 200 && cats.body.data.length === 1 && cats.body.data[0].label === 'Yanlış Park', `GET /categories → only "Yanlış Park" (${cats.body?.data?.map((c) => c.code)})`);

console.log('▶ 2. create draft (idempotent)');
const marker = `E2E-${Date.now()}`;
const photo = await realJpeg(marker);
const video = buildMp4(21_000, 17 * MiB); // > 16 MiB part size → multipart
const photo2 = await realJpeg(`${marker}-fallback`);
const at = (s) => new Date(Date.now() - s * 1000).toISOString();
const meta = [
  { kind: 'photo', mimeType: 'image/jpeg', sizeBytes: photo.length, sha256: sha(photo), capturedAt: at(120), originalFilename: 'IMG_0001.JPG' },
  { kind: 'video', mimeType: 'video/mp4', sizeBytes: video.length, sha256: sha(video), capturedAt: at(100), durationSeconds: 21, originalFilename: 'VID_0002.MP4' },
  { kind: 'photo', mimeType: 'image/jpeg', sizeBytes: photo2.length, sha256: sha(photo2), capturedAt: at(90) },
];
const bytesOf = { [meta[0].sha256]: photo, [meta[1].sha256]: video, [meta[2].sha256]: photo2 };
const body = { category: 'illegal_parking', incidentAt: at(120), description: 'E2E: kaldırıma park', location: { latitude: 41.0082, longitude: 28.9784, accuracyM: 6 }, evidence: meta };
const key = randomUUID();
const c1 = await call('POST', '/reports', citizen, body, { 'idempotency-key': key });
const c2 = await call('POST', '/reports', citizen, body, { 'idempotency-key': key });
check(c1.status === 201 && c1.body.data.status === 'draft', `create → 201 draft (${c1.body?.data?.trackingCode})`);
check(c2.status === 200 && c2.body.data.id === c1.body.data.id, 'replay with same Idempotency-Key → 200, same report (no duplicate)');
const report = c1.body.data;
created.push(report.id);
const evOf = (m) => report.evidence.find((e) => e.sha256 === m.sha256);

console.log('▶ 3. direct upload to storage with presigned URLs');
const p1 = await directUpload(citizen, evOf(meta[0]), photo);
const u1 = p1.a.body.data;
check(p1.a.status === 201 && u1.mode === 'single' && /X-Amz-Signature=/.test(u1.url), 'photo: single presigned PUT URL issued');
check(!u1.url.includes(env.MINIO_API_PASSWORD) && !u1.url.includes(env.MINIO_PRESIGN_PASSWORD) && !JSON.stringify(p1.a.body).includes(env.MINIO_API_USER), 'no storage secret or API credential in the response');
check(Number(new URL(u1.url).searchParams.get('X-Amz-Expires')) <= 900, `URL is short-lived (${new URL(u1.url).searchParams.get('X-Amz-Expires')} s)`);
check(p1.done.status === 200 && p1.done.body.data.verified === true && p1.done.body.data.originalFilename === 'IMG_0001.JPG', 'photo uploaded directly, verified by the server');
const p2 = await directUpload(citizen, evOf(meta[1]), video);
const u2 = p2.a.body.data;
check(u2.mode === 'multipart' && u2.partCount === 2, `video: multipart (${u2.partCount} parts of ${u2.partSize / MiB} MiB)`);
check(p2.done.status === 200 && p2.done.body.data.verified === true && p2.done.body.data.durationSeconds === 21, `video (${(video.length / MiB).toFixed(1)} MiB) verified; server measured duration ${p2.done.body?.data?.durationSeconds} s`);

console.log('▶ 4. fallback upload through the API');
const fb = evOf(meta[2]);
const up = await call('PUT', `${API_ORIGIN}${fb.uploadPath}`, citizen, new Uint8Array(photo2), { 'content-type': 'image/jpeg' });
check(up.status === 200 && up.body.data.verified === true, 'API-proxied PUT is verified by the same pipeline');

console.log('▶ 5. submit (twice)');
const s1 = await call('POST', `/reports/${report.id}/submit`, citizen);
const s2 = await call('POST', `/reports/${report.id}/submit`, citizen);
check(s1.status === 200 && s1.body.data.status === 'submitted', `submit → submitted, tracking ${s1.body?.data?.trackingCode}`);
check(s2.status === 200 && s2.body.data.trackingCode === s1.body.data.trackingCode && s2.body.data.statusHistory.filter((h) => h.toStatus === 'submitted').length === 1, 'second submit → same result, one transition');

console.log('▶ 6. stored originals are byte-identical');
const detail = (await call('GET', `/reports/${report.id}`, citizen)).body.data;
const ids = Object.fromEntries(detail.evidence.map((e) => [e.sha256, e.id]));
for (const [m, label] of [[meta[0], 'photo'], [meta[1], 'video (multipart)'], [meta[2], 'fallback photo']]) {
  const stored = await objectBytes(B, `reports/${report.id}/evidence/${ids[m.sha256]}`);
  check(stored.equals(bytesOf[m.sha256]), `${label}: stored object equals the original (sha ${sha(stored).slice(0, 12)}…)`);
}
const meta0 = await sharp(await objectBytes(B, `reports/${report.id}/evidence/${ids[meta[0].sha256]}`)).metadata();
check(meta0.exif?.includes(Buffer.from(marker)), 'EXIF (camera make) preserved in the original');

console.log('▶ 7. thumbnail (separate bucket, metadata stripped)');
let thumbReady = false;
for (let i = 0; i < 20 && !thumbReady; i++) {
  const d = (await call('GET', `/reports/${report.id}`, citizen)).body.data;
  thumbReady = d.evidence.find((e) => e.id === ids[meta[0].sha256]).processingStatus === 'ready';
  if (!thumbReady) await sleep(500);
}
check(thumbReady, 'photo processing status → ready');
const tk = `reports/${report.id}/evidence/${ids[meta[0].sha256]}/thumbnail.jpg`;
const thumb = await objectBytes(`${B}-derived`, tk);
const tm = await sharp(thumb).metadata();
check(tm.format === 'jpeg' && Math.max(tm.width, tm.height) === 480 && !tm.exif, `thumbnail ${tm.width}×${tm.height} in ${B}-derived, no EXIF/GPS`);
check(!(await exists(B, tk)), 'thumbnail is not stored next to the original');

console.log('▶ 8. secure downloads and gateway rules');
const dl = (await call('GET', `/reports/${report.id}/evidence/${ids[meta[0].sha256]}/download-url`, reviewer)).body?.data;
const got = dl && (await fetch(dl.url));
check(got?.status === 200 && sha(Buffer.from(await got.arrayBuffer())) === meta[0].sha256, 'reviewer downloads the original through a short-lived presigned URL');
const gw = new URL(dl.url).origin;
const st = async (url, init) => (await fetch(url, init)).status;
check((await st(`${gw}/${B}/${tk.replace('/thumbnail.jpg', '')}`)) === 403, 'unsigned request to the gateway → 403');
check((await st(dl.url, { method: 'PUT', body: 'x' })) === 403, 'download URL cannot be used to write → 403');
check((await st(`${gw}/${B}?list-type=2&X-Amz-Signature=${'a'.repeat(64)}`)) === 403, 'bucket listing through the gateway → 403');
const anon = await call('GET', `/reports/${report.id}/evidence/${ids[meta[0].sha256]}/download-url`);
check(anon.status === 401, 'anonymous download-url request → 401');

console.log('▶ 9. reviewer workflow');
const rv = await call('GET', `/reports/${report.id}`, reviewer);
check(rv.status === 200, 'reviewer can open the submitted report');
let v = rv.body?.data?.version;
for (const status of ['under_review', 'approved_for_review']) {
  const r = await call('PATCH', `/reports/${report.id}`, reviewer, { version: v, status });
  check(r.status === 200 && r.body.data.status === status, `reviewer → ${status}`);
  v = r.body?.data?.version;
}
const deny = await call('PATCH', `/reports/${report.id}`, citizen, { version: v, status: 'closed' });
check(deny.status === 403, 'citizen cannot change status (403)');

console.log('▶ 10. cancellation');
const d2 = await call('POST', '/reports', citizen, { ...body, evidence: [meta[0]] }, { 'idempotency-key': randomUUID() });
created.push(d2.body.data.id);
const ev2 = d2.body.data.evidence[0];
const auth2 = (await call('POST', ev2.uploadsPath.replace('/api/v1', ''), citizen)).body.data;
await fetch(auth2.url, { method: 'PUT', headers: auth2.headers, body: new Uint8Array(photo) }); // staged, never completed
const stagingKey = `uploads/${ev2.id}/${auth2.uploadId}`;
const stagedBefore = await exists(`${B}-uploads`, stagingKey);
const del = await call('DELETE', `/reports/${d2.body.data.id}`, citizen);
const gone = await call('GET', `/reports/${d2.body.data.id}`, citizen);
check(del.status === 204 && gone.status === 404, 'draft cancelled (204, then 404)');
check(stagedBefore && !(await exists(`${B}-uploads`, stagingKey)), 'staged bytes of the cancelled draft were discarded');

console.log(`\nRESULT ${pass} passed, ${fail} failed`);
console.log(`CREATED ${created.join(' ')}`);
process.exit(fail === 0 ? 0 : 1);
