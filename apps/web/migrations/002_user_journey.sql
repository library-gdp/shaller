-- Only the original personal-link schema enters this migration. The runner
-- recognises databases built with PR #24's replacement 001 separately.
LOCK TABLE study, member, meeting, session, delivery IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (
        SELECT FROM study s
        WHERE NOT EXISTS (SELECT FROM member m WHERE m.study_id = s.id AND m.id = s.admin_id AND m.status = 'active')
           OR NOT EXISTS (SELECT FROM meeting r WHERE r.study_id = s.id AND r.closed_at IS NULL)
    ) THEN
        RAISE EXCEPTION 'Migration requires an active administrator and one open meeting per study';
    END IF;
END;
$$;

-- Preserve historical deadline decisions and schedule values for operators.
-- No personal, invitation or provisioning credentials belong in the archive.
CREATE TABLE legacy_study_schedule AS
    SELECT id AS study_id, end_min, lead_min, minimum FROM study;
ALTER TABLE legacy_study_schedule ADD PRIMARY KEY (study_id);
CREATE TABLE legacy_meeting_schedule AS
    SELECT id AS meeting_id, ends, deadline, end_min, lead_min, minimum, deadline_count, decision
    FROM meeting;
ALTER TABLE legacy_meeting_schedule ADD PRIMARY KEY (meeting_id);

DROP TRIGGER version ON study;
ALTER TABLE study
    DROP COLUMN create_key, DROP COLUMN invite_hash,
    ADD COLUMN invite_code text UNIQUE,
    DROP COLUMN end_min, DROP COLUMN lead_min, DROP COLUMN minimum,
    DROP CONSTRAINT study_start_min_check,
    ADD CHECK (start_min BETWEEN 0 AND 1439),
    ALTER COLUMN enabled SET DEFAULT true,
    ALTER COLUMN n SET DEFAULT 3,
    ALTER COLUMN m SET DEFAULT 1;
CREATE TRIGGER version BEFORE UPDATE ON study FOR EACH ROW EXECUTE FUNCTION version_row('admin_id','zone');

-- Dropping decision also removes the old check on closed meetings.
ALTER TABLE meeting
    DROP COLUMN ends, DROP COLUMN deadline, DROP COLUMN end_min,
    DROP COLUMN lead_min, DROP COLUMN minimum, DROP COLUMN deadline_count, DROP COLUMN decision,
    DROP CONSTRAINT meeting_start_min_check,
    ADD CHECK (start_min BETWEEN 0 AND 1439),
    ADD CHECK ((closed_at IS NULL AND num_nonnulls(enabled,n,m,rule_epoch) = 0)
        OR (closed_at IS NOT NULL AND num_nonnulls(enabled,n,m,rule_epoch) = 4));

-- Revoke old devices and dependent deliveries, retaining inbox and preferences.
DELETE FROM session;
DROP TRIGGER version ON member;
ALTER TABLE member DROP COLUMN personal_hash, ADD COLUMN login_id text, ADD COLUMN password_hash bytea;
-- IDs are globally unique, including historical memberships. Empty bytea is
-- never a valid scrypt encoding (48 bytes). Only recovery can enable login.
UPDATE member
    SET login_id = 'legacy-' || id, password_hash = CASE WHEN status = 'active' THEN ''::bytea END;
ALTER TABLE member
    ALTER COLUMN login_id SET NOT NULL,
    ADD UNIQUE (login_id),
    ADD CHECK (login_id <> '' AND login_id !~ '[[:space:]]'),
    ADD CHECK ((status = 'active') = (password_hash IS NOT NULL));
CREATE TRIGGER version BEFORE UPDATE ON member FOR EACH ROW EXECUTE FUNCTION version_row('study_id','login_id');

CREATE TABLE account_recovery (
    member_id bigint PRIMARY KEY REFERENCES member ON DELETE RESTRICT,
    link_hash bytea UNIQUE,
    reset_hash bytea UNIQUE,
    expires_at bigint NOT NULL,
    CHECK (num_nonnulls(link_hash,reset_hash) = 1)
);
