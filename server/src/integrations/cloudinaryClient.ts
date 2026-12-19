import { v2 as cloudinary } from 'cloudinary';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { config } from '../config/env';

export interface CloudinaryUploadResult {
  secureUrl: string;
  publicId: string;
  thumbnailUrl?: string;
  duration?: number;
  width?: number;
  height?: number;
  bytes?: number;
}

export interface CloudinaryClient {
  isConfigured(): boolean;
  uploadVideo(filePath: string, originalName: string): Promise<CloudinaryUploadResult>;
  deleteAsset(publicId: string): Promise<boolean>;
}

class LiveCloudinaryClient implements CloudinaryClient {
  isConfigured(): boolean {
    return Boolean(
      config.cloudinary.cloudName &&
        ((config.cloudinary.apiKey && config.cloudinary.apiSecret) ||
          config.cloudinary.uploadPreset)
    );
  }

  async uploadVideo(filePath: string, originalName: string): Promise<CloudinaryUploadResult> {
    if (!this.isConfigured()) {
      throw new Error('Cloudinary credentials not configured');
    }

    if (config.cloudinary.apiKey && config.cloudinary.apiSecret) {
      cloudinary.config({
        cloud_name: config.cloudinary.cloudName,
        api_key: config.cloudinary.apiKey,
        api_secret: config.cloudinary.apiSecret,
      });

      const publicId = `postqueue/${Date.now()}_${path.parse(originalName).name}`.replace(
        /[^a-zA-Z0-9_/-]/g,
        '_'
      );

      const res = await cloudinary.uploader.upload(filePath, {
        resource_type: 'video',
        public_id: publicId,
        overwrite: false,
        chunk_size: 6_000_000,
      });

      const thumbUrl = cloudinary.url(res.public_id, {
        resource_type: 'video',
        format: 'jpg',
        transformation: [{ width: 400, crop: 'scale' }],
      });

      return {
        secureUrl: res.secure_url,
        publicId: res.public_id,
        thumbnailUrl: thumbUrl,
        duration: typeof res.duration === 'number' ? res.duration : undefined,
        width: typeof res.width === 'number' ? res.width : undefined,
        height: typeof res.height === 'number' ? res.height : undefined,
        bytes: typeof res.bytes === 'number' ? res.bytes : undefined,
      };
    }

    // Unsigned fallback
    const fileBuf = fs.readFileSync(filePath);
    const form = new FormData();
    form.append('upload_preset', config.cloudinary.uploadPreset);
    form.append('resource_type', 'video');
    form.append('file', new Blob([fileBuf]), path.basename(filePath));

    const res = await fetch(
      `https://api.cloudinary.com/v1_1/${config.cloudinary.cloudName}/video/upload`,
      { method: 'POST', body: form }
    );
    const data = (await res.json()) as Record<string, unknown>;
    if (!data.secure_url) {
      const errObj = data.error as Record<string, unknown> | undefined;
      throw new Error(
        (errObj?.message as string) || 'Cloudinary unsigned upload failed'
      );
    }
    return {
      secureUrl: String(data.secure_url),
      publicId: String(data.public_id || ''),
      duration: typeof data.duration === 'number' ? data.duration : undefined,
      width: typeof data.width === 'number' ? data.width : undefined,
      height: typeof data.height === 'number' ? data.height : undefined,
      bytes: typeof data.bytes === 'number' ? data.bytes : undefined,
    };
  }

  async deleteAsset(publicId: string): Promise<boolean> {
    if (!publicId || !config.cloudinary.apiKey || !config.cloudinary.apiSecret) {
      return false;
    }
    cloudinary.config({
      cloud_name: config.cloudinary.cloudName,
      api_key: config.cloudinary.apiKey,
      api_secret: config.cloudinary.apiSecret,
    });
    const res = await cloudinary.uploader.destroy(publicId, { resource_type: 'video' });
    return res.result === 'ok' || res.result === 'not found';
  }
}

let activeCloudinaryClient: CloudinaryClient = new LiveCloudinaryClient();

export function getCloudinaryClient(): CloudinaryClient {
  return activeCloudinaryClient;
}

export function setCloudinaryClient(client: CloudinaryClient): void {
  activeCloudinaryClient = client;
}

export function computeFileSha256(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  return hash.digest('hex');
}
