import assert from "node:assert/strict";
import test from "node:test";
import {
  findKycSelfiePreviewAsset,
  getKycSelfiePreviewUrl,
} from "../src/myapp/admin/components/kycSelfiePreview.js";

test("preview uses the sole active selfie for the selected case", () => {
  const details = {
    application: { case_id: 10 },
    media: [
      { id: 4, asset_type: "selfie", status: "rejected" },
      { id: 3, asset_type: "shop_image", status: "uploaded" },
      { id: 2, asset_type: "selfie", status: "verified" },
    ],
  };
  assert.equal(findKycSelfiePreviewAsset(details, "10"), 2);
  assert.equal(findKycSelfiePreviewAsset(details, "11"), null);
  assert.equal(findKycSelfiePreviewAsset({ ...details, media: [] }, 10), null);
  assert.equal(
    findKycSelfiePreviewAsset(
      {
        ...details,
        media: [
          ...details.media,
          { id: 5, asset_type: "selfie", status: "uploaded" },
        ],
      },
      10,
    ),
    null,
  );
});

test("the secure response must match the requested case, asset, and image type", () => {
  const doc = {
    caseId: 10,
    assetId: 2,
    assetType: "selfie",
    mimeType: "image/jpeg",
    documentUrl: "https://assets.fixture.test/signed-image",
  };
  assert.equal(getKycSelfiePreviewUrl(doc, "10", "2"), doc.documentUrl);
  assert.equal(getKycSelfiePreviewUrl(doc, 11, 2), null);
  assert.equal(getKycSelfiePreviewUrl(doc, 10, 3), null);
  assert.equal(
    getKycSelfiePreviewUrl({ ...doc, mimeType: "video/mp4" }, 10, 2),
    null,
  );
  assert.equal(
    getKycSelfiePreviewUrl(
      { ...doc, documentUrl: "http://assets.fixture.test" },
      10,
      2,
    ),
    null,
  );
});
