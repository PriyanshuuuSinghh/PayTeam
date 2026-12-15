import "../src/config/env.js";
import { randomUUID } from "node:crypto";
import { getR2 } from "../src/config/r2.js";

const key = "payteam/dev-tests/" + randomUUID() + ".txt";
const content = "PayTeam synthetic R2 connectivity test.";
let context;
let uploadAttempted = false;
let stage = "Configuration";

try {
  context = await getR2({ requirePrivate: false });
  const { client, sdk, bucket } = context;
  const send = (command) => client.send(command, { abortSignal: AbortSignal.timeout(30000) });
  const object = { Bucket: bucket, Key: key };
  console.log("R2 configuration loaded.");

  stage = "Upload";
  uploadAttempted = true;
  await send(new sdk.PutObjectCommand({
    ...object,
    Body: content,
    ContentType: "text/plain",
    CacheControl: "private, no-store",
  }));
  console.log("Synthetic file uploaded.");

  stage = "Download";
  const response = await send(new sdk.GetObjectCommand(object));
  if (await response.Body.transformToString() !== content) throw new Error("Content mismatch");
  console.log("Downloaded content verified.");

  stage = "Presigned read";
  const { getSignedUrl } = await import("@aws-sdk/s3-request-presigner");
  const signedUrl = await getSignedUrl(client, new sdk.GetObjectCommand(object), { expiresIn: 300 });
  const signed = await fetch(signedUrl, { signal: AbortSignal.timeout(15000), redirect: "error" });
  if (!signed.ok || await signed.text() !== content) throw new Error("Signed read failed");
  console.log("Presigned read verified.");

  // A positive result proves public exposure; a negative result does not prove privacy.
  const publicUrl = process.env.CLOUDFLARE_R2_PUBLIC_URL?.trim();
  if (publicUrl) {
    stage = "Public URL exposure check";
    const base = new URL(publicUrl);
    if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) {
      throw new Error("Invalid public URL");
    }
    const url = new URL(key, base.href.replace(/\/?$/, "/"));
    const publicResponse = await fetch(url, {
      signal: AbortSignal.timeout(15000), redirect: "manual", cache: "no-store",
    });
    if (publicResponse.ok) {
      await publicResponse.body?.cancel();
      console.error("WARNING: configured public URL returned a successful unsigned response.");
      throw new Error("Possible public exposure");
    }
    await publicResponse.body?.cancel();
    console.log("Public URL returned HTTP " + publicResponse.status + "; privacy still requires dashboard verification.");
  } else {
    console.log("Public URL not configured; privacy still requires dashboard verification.");
  }
} catch (error) {
  console.error(stage + " failed:", error?.name || "Error");
  if (Number.isInteger(error?.$metadata?.httpStatusCode)) {
    console.error("HTTP status:", error.$metadata.httpStatusCode);
  }
  process.exitCode = 1;
} finally {
  if (context && uploadAttempted) {
    const { client, sdk, bucket } = context;
    try {
      await client.send(new sdk.DeleteObjectCommand({ Bucket: bucket, Key: key }),
        { abortSignal: AbortSignal.timeout(15000) });
      console.log("Synthetic test file deleted.");
    } catch (error) {
      console.error("Synthetic file cleanup failed:", error?.name || "Error");
      console.error("Synthetic object key:", key);
      process.exitCode = 1;
    }
  }
  context?.client.destroy();
}

if (!process.exitCode) console.log("R2 connectivity verified. KYC privacy approval is separate.");
