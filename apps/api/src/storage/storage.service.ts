import { BadRequestException, Injectable } from '@nestjs/common';
import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHash } from 'node:crypto';
import { loadConfig } from '../config.js';

export const MAX_KYC_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

export interface DetectedFileType {
  ext: 'jpg' | 'png' | 'pdf';
  contentType: 'image/jpeg' | 'image/png' | 'application/pdf';
}

/**
 * Inspects actual magic bytes (ignoring file extension / MIME header)
 * to ensure only real JPG, PNG, or PDF files are accepted.
 */
export function detectAllowedKycFileType(buf: Buffer): DetectedFileType {
  if (buf.length === 0) {
    throw new BadRequestException('File is empty');
  }
  if (buf.length > MAX_KYC_FILE_BYTES) {
    throw new BadRequestException('File exceeds 10 MB maximum size');
  }

  // JPEG: FF D8 FF
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: 'jpg', contentType: 'image/jpeg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ext: 'png', contentType: 'image/png' };
  }

  // PDF: %PDF-
  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { ext: 'pdf', contentType: 'application/pdf' };
  }

  throw new BadRequestException('Unsupported file type. Only JPG, PNG, and PDF files are allowed.');
}

@Injectable()
export class StorageService {
  private readonly config = loadConfig();
  private readonly s3: S3Client;
  private bucketReady = false;

  constructor() {
    this.s3 = new S3Client({
      region: 'us-east-1',
      endpoint: this.config.minioEndpoint,
      forcePathStyle: true,
      credentials: {
        accessKeyId: this.config.minioAccessKey,
        secretAccessKey: this.config.minioSecretKey,
      },
    });
  }

  private async ensurePrivateBucket(): Promise<void> {
    if (this.bucketReady) return;
    try {
      await this.s3.send(new HeadBucketCommand({ Bucket: this.config.minioBucket }));
      this.bucketReady = true;
    } catch {
      await this.s3.send(new CreateBucketCommand({ Bucket: this.config.minioBucket }));
      this.bucketReady = true;
    }
  }

  async scanFileForViruses(buffer: Buffer): Promise<{ clean: boolean; engine: string }> {
    // Virus-scan hook (stub adapter until ClamAV / cloud AV scanner is attached)
    const eicar = 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE';
    if (buffer.includes(eicar)) {
      throw new BadRequestException('File rejected by virus scan');
    }
    return { clean: true, engine: 'stub-av-v1' };
  }

  async uploadPrivateKycDocument(
    key: string,
    buffer: Buffer,
  ): Promise<{ storageKey: string; sha256: string; contentType: string; ext: 'jpg' | 'png' | 'pdf' }> {
    const detected = detectAllowedKycFileType(buffer);
    await this.scanFileForViruses(buffer);
    const sha256 = createHash('sha256').update(buffer).digest('hex');

    await this.ensurePrivateBucket();
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.config.minioBucket,
        Key: key,
        Body: buffer,
        ContentType: detected.contentType,
      }),
    );

    return {
      storageKey: key,
      sha256,
      contentType: detected.contentType,
      ext: detected.ext,
    };
  }

  async getSignedViewUrl(key: string, expiresInSeconds = 300): Promise<string> {
    return getSignedUrl(
      this.s3,
      new GetObjectCommand({
        Bucket: this.config.minioBucket,
        Key: key,
      }),
      { expiresIn: expiresInSeconds },
    );
  }
}
