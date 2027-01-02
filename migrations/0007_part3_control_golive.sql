-- Part 3: Account types, Go-Live checklists, per-document KYC review, Developer-Merchant links & Sika Control

ALTER TYPE sika.document_type ADD VALUE IF NOT EXISTS 'form_3';
ALTER TYPE sika.document_type ADD VALUE IF NOT EXISTS 'form_20';
ALTER TYPE sika.document_type ADD VALUE IF NOT EXISTS 'certificate_of_incorporation';
ALTER TYPE sika.document_type ADD VALUE IF NOT EXISTS 'partnership_certificate';
ALTER TYPE sika.document_type ADD VALUE IF NOT EXISTS 'beneficial_ownership';
ALTER TYPE sika.document_type ADD VALUE IF NOT EXISTS 'sector_licence';
ALTER TYPE sika.document_type ADD VALUE IF NOT EXISTS 'partner_agreement';

ALTER TYPE sika.org_status ADD VALUE IF NOT EXISTS 'invited';

ALTER TYPE sika.business_type ADD VALUE IF NOT EXISTS 'starter';
ALTER TYPE sika.business_type ADD VALUE IF NOT EXISTS 'partnership';
ALTER TYPE sika.business_type ADD VALUE IF NOT EXISTS 'ngo';
ALTER TYPE sika.business_type ADD VALUE IF NOT EXISTS 'foreign_company';

ALTER TABLE sika.business_profiles
  ADD COLUMN IF NOT EXISTS business_tier text NOT NULL DEFAULT 'starter',
  ADD COLUMN IF NOT EXISTS gps_address text,
  ADD COLUMN IF NOT EXISTS partner_submerchant_kyc_policy text,
  ADD COLUMN IF NOT EXISTS name_match_flagged boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS duplicate_flagged boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS flag_notes text;

ALTER TABLE sika.kyc_documents
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS expiry_reminded_at timestamptz,
  ADD COLUMN IF NOT EXISTS requested_more_note text;

CREATE TABLE IF NOT EXISTS sika.developer_apps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES sika.organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text,
  webhook_url text,
  created_by uuid REFERENCES sika.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS developer_apps_org_idx ON sika.developer_apps(organization_id);

CREATE TABLE IF NOT EXISTS sika.developer_merchant_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  developer_org_id uuid NOT NULL REFERENCES sika.organizations(id) ON DELETE CASCADE,
  merchant_org_id uuid NOT NULL REFERENCES sika.organizations(id) ON DELETE CASCADE,
  invited_owner_email text,
  invited_owner_phone text,
  status text NOT NULL DEFAULT 'invited'
    CHECK (status IN ('invited', 'pending_kyc', 'pending_tech_review', 'active', 'revoked')),
  tech_reviewed_by uuid REFERENCES sika.users(id),
  tech_reviewed_at timestamptz,
  tech_review_notes text,
  created_by uuid REFERENCES sika.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (developer_org_id, merchant_org_id)
);
CREATE INDEX IF NOT EXISTS dev_merchant_links_dev_idx ON sika.developer_merchant_links(developer_org_id);
CREATE INDEX IF NOT EXISTS dev_merchant_links_merch_idx ON sika.developer_merchant_links(merchant_org_id);

GRANT SELECT, INSERT, UPDATE ON sika.developer_apps TO sika_app;
GRANT SELECT, INSERT, UPDATE ON sika.developer_merchant_links TO sika_app;
