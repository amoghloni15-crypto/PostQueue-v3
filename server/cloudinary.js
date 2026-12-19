// server/cloudinary.js — PostQueue v2
// Unchanged from v1 — Cloudinary is global (single account for all profiles).

'use strict';

const cloudinary = require('cloudinary').v2;
const multer     = require('multer');
const path       = require('path');
const fs         = require('fs');

const UPLOAD_TMP = path.join(__dirname, '../data/tmp');
fs.mkdirSync(UPLOAD_TMP, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_TMP),
  filename:    (req, file, cb) => {
    const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}_${safe}`);
  },
});

const ALLOWED_MIME = ['video/mp4','video/quicktime','video/mov','video/x-msvideo'];
const MAX_SIZE     = 4 * 1024 * 1024 * 1024; // 4 GB

const upload = multer({
  storage,
  limits: { fileSize: MAX_SIZE },
  fileFilter: (req, file, cb) => {
    if (ALLOWED_MIME.includes(file.mimetype) || file.mimetype.startsWith('video/'))
      cb(null, true);
    else
      cb(new Error('Only video files are accepted (MP4, MOV)'));
  },
});

function configureCloudinary(creds = {}) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME || creds.cloudName,
    api_key:    process.env.CLOUDINARY_API_KEY    || creds.cloudApiKey,
    api_secret: process.env.CLOUDINARY_API_SECRET || creds.cloudApiSecret,
  });
}

async function uploadVideoToCloudinary(filePath, originalName) {
  const publicId = `postqueue/${Date.now()}_${path.parse(originalName).name}`
    .replace(/[^a-zA-Z0-9_/-]/g, '_');

  return new Promise((resolve, reject) => {
    cloudinary.uploader.upload(
      filePath,
      { resource_type: 'video', public_id: publicId, overwrite: false, chunk_size: 6_000_000 },
      (error, result) => {
        try { fs.unlinkSync(filePath); } catch (_) {}
        if (error) reject(error);
        else resolve(result);
      }
    );
  });
}

async function uploadUnsigned(filePath, cloudName, uploadPreset) {
  const { default: nodeFetch } = await import('node-fetch');
  const boundary  = '----CloudinaryBoundary' + Date.now().toString(16);
  const fileBuffer = fs.readFileSync(filePath);
  const fileName  = path.basename(filePath);

  const parts = [
    `--${boundary}\r\nContent-Disposition: form-data; name="upload_preset"\r\n\r\n${uploadPreset}`,
    `--${boundary}\r\nContent-Disposition: form-data; name="resource_type"\r\n\r\nvideo`,
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: video/mp4\r\n\r\n`,
  ];

  const prefix = Buffer.from(parts.join('\r\n'));
  const suffix = Buffer.from(`\r\n--${boundary}--\r\n`);
  const body   = Buffer.concat([prefix, fileBuffer, suffix]);

  try { fs.unlinkSync(filePath); } catch (_) {}

  const res  = await nodeFetch(
    `https://api.cloudinary.com/v1_1/${cloudName}/video/upload`,
    {
      method:  'POST',
      headers: {
        'Content-Type':   `multipart/form-data; boundary=${boundary}`,
        'Content-Length': body.length,
      },
      body,
    }
  );
  const data = await res.json();
  if (data.secure_url) return data;
  throw new Error(data.error?.message || 'Cloudinary unsigned upload failed');
}

module.exports = { upload, configureCloudinary, uploadVideoToCloudinary, uploadUnsigned };
