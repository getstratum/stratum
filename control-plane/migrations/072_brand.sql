-- 072_brand.sql
--
-- An organization's brand (ADR-0031): colors, logos and a few messages,
-- kept by the console and applied by it, the portal and Stratum
-- Enterprise.
--
-- - org_brands: one row per organization that has started one. draft: what
--   Marca is editing (lib/brand.js says its shape). published_version: the
--   version in use; NULL, Stratum's own look.
-- - org_brand_versions: every published version, kept so an earlier one
--   can be published again.
-- - org_brand_assets: the images, by their SHA-256. PNG, WebP or JPEG only
--   (the console checks the bytes); small by design.
--
-- Idempotent.

BEGIN;

CREATE TABLE IF NOT EXISTS org_brands (
  org_id            UUID        PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  draft             JSONB       NOT NULL DEFAULT '{}'::jsonb,
  draft_updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  draft_updated_by  TEXT,
  published_version INTEGER
);

CREATE TABLE IF NOT EXISTS org_brand_versions (
  org_id       UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  number       INTEGER     NOT NULL,
  spec         JSONB       NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_by TEXT,
  note         TEXT        NOT NULL DEFAULT '',
  PRIMARY KEY (org_id, number)
);

CREATE TABLE IF NOT EXISTS org_brand_assets (
  org_id     UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  sha256     TEXT        NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  mime       TEXT        NOT NULL CHECK (mime IN ('image/png', 'image/webp', 'image/jpeg')),
  bytes      BYTEA       NOT NULL,
  width      INTEGER     NOT NULL,
  height     INTEGER     NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by TEXT,
  PRIMARY KEY (org_id, sha256)
);

COMMIT;
