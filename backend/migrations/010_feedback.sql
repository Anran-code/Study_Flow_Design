-- Also compatible with the compact schema. Existing rows have no new commitments.
ALTER TABLE assignment ADD COLUMN scheduling_preferences jsonb NOT NULL DEFAULT '{}';
ALTER TABLE task ADD COLUMN progress_report jsonb;
ALTER TABLE task ADD COLUMN state_changed_at timestamptz;
ALTER TABLE task ADD COLUMN previous_state text;
