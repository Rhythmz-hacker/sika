-- Migration 0012: Multi-role staff permissions, staff invites, and two-person super_admin approvals

CREATE TABLE IF NOT EXISTS sika.staff_roles (
  user_id    uuid NOT NULL REFERENCES sika.users(id) ON DELETE CASCADE,
  role       sika.platform_role NOT NULL CHECK (role <> 'none'),
  granted_by uuid REFERENCES sika.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role)
);

-- Backfill existing staff users
INSERT INTO sika.staff_roles (user_id, role)
SELECT id, platform_role
FROM sika.users
WHERE platform_role <> 'none'
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS sika.staff_invites (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES sika.users(id) ON DELETE CASCADE,
  email        citext NOT NULL,
  phone_e164   text NOT NULL,
  roles        sika.platform_role[] NOT NULL,
  token_hash   text NOT NULL UNIQUE,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'cancelled', 'expired')),
  reason       text NOT NULL,
  invited_by   uuid NOT NULL REFERENCES sika.users(id),
  expires_at   timestamptz NOT NULL,
  accepted_at  timestamptz,
  cancelled_at timestamptz,
  cancelled_by uuid REFERENCES sika.users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS staff_invites_user_idx ON sika.staff_invites (user_id, status);

CREATE TABLE IF NOT EXISTS sika.staff_role_change_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_user_id  uuid NOT NULL REFERENCES sika.users(id) ON DELETE CASCADE,
  requested_roles sika.platform_role[] NOT NULL,
  reason          text NOT NULL,
  requested_by    uuid NOT NULL REFERENCES sika.users(id),
  approved_by     uuid REFERENCES sika.users(id),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decision_reason text,
  decided_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (approved_by IS NULL OR approved_by <> requested_by)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON sika.staff_roles TO sika_app;
GRANT SELECT, INSERT, UPDATE ON sika.staff_invites, sika.staff_role_change_requests TO sika_app;
