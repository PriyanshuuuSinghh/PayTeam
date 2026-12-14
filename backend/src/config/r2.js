// No SDK is loaded until R2 is used; the legacy provider remains readable.
const REQUIRED = [
  "CLOUDFLARE_R2_ACCESS_KEY_ID",
  "CLOUDFLARE_R2_SECRET_ACCESS_KEY",
  "CLOUDFLARE_R2_ENDPOINT",
  "CLOUDFLARE_R2_BUCKET_NAME",
];

export function getKycStorageProvider(env = process.env) {
  const provider = env.KYC_STORAGE_PROVIDER?.trim() || "cloudinary";
  if (!["cloudinary", "r2"].includes(provider)) {
    throw new Error("KYC_STORAGE_PROVIDER must be cloudinary or r2");
  }
  return provider;
}

export function getR2Config(env = process.env, { requirePrivate = true } = {}) {
  const missing = REQUIRED.filter((name) => !env[name]?.trim());
  if (missing.length) throw new Error("Missing R2 settings: " + missing.join(", "));

  let endpoint;
  try {
    endpoint = new URL(env.CLOUDFLARE_R2_ENDPOINT.trim());
  } catch {
    throw new Error("Invalid Cloudflare R2 endpoint");
  }
  if (endpoint.protocol !== "https:" ||
      !/^[a-f0-9]{32}(?:\.(?:eu|fedramp))?\.r2\.cloudflarestorage\.com$/i.test(endpoint.hostname) ||
      endpoint.port || endpoint.pathname !== "/" || endpoint.username ||
      endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error("Invalid Cloudflare R2 endpoint");
  }

  const bucket = env.CLOUDFLARE_R2_BUCKET_NAME.trim();
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw new Error("Invalid Cloudflare R2 bucket name");
  }
  if (requirePrivate && env.CLOUDFLARE_R2_KYC_APPROVED !== "true") {
    throw new Error("R2 KYC storage requires verified private bucket and company approval");
  }

  return {
    endpoint: endpoint.origin,
    bucket,
    accessKeyId: env.CLOUDFLARE_R2_ACCESS_KEY_ID.trim(),
    secretAccessKey: env.CLOUDFLARE_R2_SECRET_ACCESS_KEY.trim(),
  };
}

let client;
export async function getR2(options) {
  const config = getR2Config(process.env, options);
  const sdk = await import("@aws-sdk/client-s3");
  if (!client) {
    client = new sdk.S3Client({
      region: "auto",
      endpoint: config.endpoint,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
  }
  return { client, sdk, bucket: config.bucket };
}

export async function uploadR2Object(key, file) {
  const { client, sdk, bucket } = await getR2();
  await client.send(new sdk.PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: file.buffer,
    ContentType: file.detectedMimeType,
    CacheControl: "private, no-store",
  }), { abortSignal: AbortSignal.timeout(30000) });
}

export async function deleteR2Object(key) {
  const { client, sdk, bucket } = await getR2();
  await client.send(new sdk.DeleteObjectCommand({ Bucket: bucket, Key: key }),
    { abortSignal: AbortSignal.timeout(15000) });
}

export async function signR2Object(key, expiresIn) {
  const { client, sdk, bucket } = await getR2();
  const { getSignedUrl } = await import("@aws-sdk/s3-request-presigner");
  return getSignedUrl(client, new sdk.GetObjectCommand({
    Bucket: bucket,
    Key: key,
  }), { expiresIn });
}
