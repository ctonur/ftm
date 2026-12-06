import { createHash } from 'node:crypto';
import { PassThrough, Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client, CopyDestinationOptions, CopySourceOptions } from 'minio';

export class SizeLimitExceededError extends Error {
  constructor(public readonly limit: number) {
    super(`Upload exceeds ${limit} bytes`);
  }
}

export interface StoredObject {
  sha256: string;
  sizeBytes: number;
  versionId: string | null;
}

export interface ObjectInfo {
  size: number;
  etag: string;
}

export interface UploadedPart {
  part: number;
  size: number;
  etag: string;
}

/** minio-js keeps listParts protected; the S3 call itself is public API. */
type ClientWithParts = Client & { listParts(bucket: string, key: string, uploadId: string): Promise<UploadedPart[]> };

function clientFor(url: string, accessKey: string, secretKey: string, region: string): Client {
  const u = new URL(url);
  return new Client({
    endPoint: u.hostname,
    port: Number(u.port || (u.protocol === 'https:' ? 443 : 80)),
    useSSL: u.protocol === 'https:',
    accessKey,
    secretKey,
    // A fixed region makes presigning a purely local computation (no network round trip).
    region,
  });
}

/**
 * Evidence object storage (MinIO / any S3-compatible store), ADR-0010 + ADR-0011.
 *
 * Buckets:
 *   - evidence  (versioned)   verified ORIGINALS – written only by the API (server-side copy or stream)
 *   - uploads   (staging)     where devices PUT bytes via presigned URLs; expired by lifecycle rule
 *   - derived                 thumbnails/previews – never mixed with originals
 *
 * Two credentials: the API user for server-side operations, and a separate presign user whose
 * MinIO policy only allows PUT into `uploads` and GET from `evidence`/`derived`. URLs given to
 * devices are signed with the latter and for the device-facing gateway host – the permanent
 * credentials never leave the server.
 */
@Injectable()
export class EvidenceStorageService implements OnModuleInit {
  private readonly logger = new Logger(EvidenceStorageService.name);
  private readonly client: ClientWithParts;
  private readonly presigner: Client;
  readonly bucket: string;
  readonly uploadsBucket: string;
  readonly derivedBucket: string;

  constructor(config: ConfigService) {
    const region = config.get<string>('STORAGE_REGION') ?? 'us-east-1';
    this.bucket = config.getOrThrow<string>('STORAGE_BUCKET');
    this.uploadsBucket = config.get<string>('STORAGE_UPLOADS_BUCKET') ?? `${this.bucket}-uploads`;
    this.derivedBucket = config.get<string>('STORAGE_DERIVED_BUCKET') ?? `${this.bucket}-derived`;
    this.client = clientFor(
      config.getOrThrow<string>('STORAGE_ENDPOINT'),
      config.getOrThrow<string>('STORAGE_ACCESS_KEY'),
      config.getOrThrow<string>('STORAGE_SECRET_KEY'),
      region,
    ) as ClientWithParts;
    this.presigner = clientFor(
      config.getOrThrow<string>('STORAGE_PUBLIC_ENDPOINT'),
      config.getOrThrow<string>('STORAGE_PRESIGN_ACCESS_KEY'),
      config.getOrThrow<string>('STORAGE_PRESIGN_SECRET_KEY'),
      region,
    );
  }

  async onModuleInit(): Promise<void> {
    // Do not crash the API if storage is temporarily down; health reports it.
    const ok = await this.isHealthy();
    if (!ok) this.logger.warn(`Evidence buckets are not reachable at startup`);
  }

  async isHealthy(): Promise<boolean> {
    try {
      const all = await Promise.all([this.bucket, this.uploadsBucket, this.derivedBucket].map((b) => this.client.bucketExists(b)));
      return all.every(Boolean);
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------------ presigned URLs (device-facing)

  presignPut(stagingKey: string, ttlSeconds: number): Promise<string> {
    return this.presigner.presignedUrl('PUT', this.uploadsBucket, stagingKey, ttlSeconds);
  }

  presignPart(stagingKey: string, uploadId: string, partNumber: number, ttlSeconds: number): Promise<string> {
    return this.presigner.presignedUrl('PUT', this.uploadsBucket, stagingKey, ttlSeconds, { uploadId, partNumber: String(partNumber) });
  }

  /** Short-lived GET for a specific object VERSION, forced to download with a server-chosen name. */
  presignGet(
    target: 'evidence' | 'derived',
    key: string,
    ttlSeconds: number,
    opts: { versionId?: string | null; contentType: string; disposition: string },
  ): Promise<string> {
    const bucket = target === 'evidence' ? this.bucket : this.derivedBucket;
    return this.presigner.presignedUrl('GET', bucket, key, ttlSeconds, {
      ...(opts.versionId ? { versionId: opts.versionId } : {}),
      'response-content-type': opts.contentType,
      'response-content-disposition': opts.disposition,
      'response-cache-control': 'private, no-store',
    });
  }

  // ------------------------------------------------------------------ multipart (server-side control)

  initiateMultipart(stagingKey: string, contentType: string): Promise<string> {
    return this.client.initiateNewMultipartUpload(this.uploadsBucket, stagingKey, { 'Content-Type': contentType });
  }

  listParts(stagingKey: string, uploadId: string): Promise<UploadedPart[]> {
    return this.client.listParts(this.uploadsBucket, stagingKey, uploadId);
  }

  async completeMultipart(stagingKey: string, uploadId: string, parts: UploadedPart[]): Promise<void> {
    await this.client.completeMultipartUpload(
      this.uploadsBucket,
      stagingKey,
      uploadId,
      parts.map((p) => ({ part: p.part, etag: p.etag })),
    );
  }

  async abortMultipart(stagingKey: string, uploadId: string): Promise<void> {
    await this.client.abortMultipartUpload(this.uploadsBucket, stagingKey, uploadId);
  }

  // ------------------------------------------------------------------ staging objects

  /** null if the object does not exist (nothing uploaded yet). */
  async statStaging(stagingKey: string): Promise<ObjectInfo | null> {
    try {
      const s = await this.client.statObject(this.uploadsBucket, stagingKey);
      return { size: s.size, etag: s.etag };
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  getStaging(stagingKey: string): Promise<Readable> {
    return this.client.getObject(this.uploadsBucket, stagingKey);
  }

  async readStagingRange(stagingKey: string, offset: number, length: number): Promise<Buffer> {
    const stream = await this.client.getPartialObject(this.uploadsBucket, stagingKey, offset, length);
    const chunks: Buffer[] = [];
    for await (const c of stream) chunks.push(c as Buffer);
    return Buffer.concat(chunks);
  }

  async removeStaging(stagingKey: string): Promise<void> {
    await this.client.removeObject(this.uploadsBucket, stagingKey);
  }

  /**
   * Streams `source` into the STAGING bucket (API-proxied upload fallback), refusing more than
   * `maxBytes`. Returns hash/size of what was stored; verification happens afterwards like for
   * presigned uploads.
   */
  async putStagingStream(
    stagingKey: string,
    source: Readable,
    opts: { contentType: string; maxBytes: number; expectedSize?: number },
  ): Promise<StoredObject> {
    const hash = createHash('sha256');
    let size = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > opts.maxBytes) return cb(new SizeLimitExceededError(opts.maxBytes));
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    const body = new PassThrough();
    // A known size lets small files go up in a single PUT; large ones use multipart.
    const upload = this.client.putObject(this.uploadsBucket, stagingKey, body, opts.expectedSize, { 'Content-Type': opts.contentType });
    try {
      await Promise.all([pipeline(source, meter, body), upload]);
    } catch (err) {
      body.destroy();
      throw err;
    }
    const result = await upload;
    return { sha256: hash.digest('hex'), sizeBytes: size, versionId: result.versionId ?? null };
  }

  /**
   * Server-side copy of verified staging bytes into the evidence bucket. `etag` pins the exact
   * staging object that was hashed: if the client overwrote it after verification, MinIO refuses
   * the copy (412), so only verified bytes can ever become evidence.
   */
  async promoteToEvidence(
    stagingKey: string,
    evidenceKey: string,
    etag: string,
    contentType: string,
    metadata: Record<string, string>,
  ): Promise<{ versionId: string | null }> {
    const res = await this.client.copyObject(
      new CopySourceOptions({ Bucket: this.uploadsBucket, Object: stagingKey, MatchETag: etag }),
      new CopyDestinationOptions({
        Bucket: this.bucket,
        Object: evidenceKey,
        MetadataDirective: 'REPLACE',
        Headers: { 'Content-Type': contentType },
        UserMetadata: metadata,
      }),
    );
    return { versionId: (res as { VersionId?: string | null }).VersionId ?? null };
  }

  // ------------------------------------------------------------------ evidence + derived

  getEvidence(key: string, versionId?: string | null): Promise<Readable> {
    return this.client.getObject(this.bucket, key, versionId ? { versionId } : undefined);
  }

  async putDerived(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.putObject(this.derivedBucket, key, body, body.length, { 'Content-Type': contentType });
  }

  async removeDerived(key: string): Promise<void> {
    await this.client.removeObject(this.derivedBucket, key);
  }

  /** Adds a delete marker (versioned bucket – earlier versions are retained). */
  async remove(key: string): Promise<void> {
    await this.client.removeObject(this.bucket, key);
  }

  /** Test/ops helper: SHA-256 of the current object version. */
  async sha256Of(key: string): Promise<string> {
    const stream = await this.client.getObject(this.bucket, key);
    const hash = createHash('sha256');
    for await (const chunk of stream) hash.update(chunk as Buffer);
    return hash.digest('hex');
  }
}

export function isNotFound(err: unknown): boolean {
  const code = (err as { code?: string }).code;
  return code === 'NotFound' || code === 'NoSuchKey' || code === 'NoSuchUpload';
}

export function isPreconditionFailed(err: unknown): boolean {
  const code = (err as { code?: string }).code;
  return code === 'PreconditionFailed';
}
