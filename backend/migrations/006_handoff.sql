CREATE TABLE account_recovery (
 person_id text PRIMARY KEY REFERENCES person, code_hash text NOT NULL
);
ALTER TABLE assignment ADD COLUMN lifecycle text NOT NULL DEFAULT 'ACTIVE'
 CHECK (lifecycle IN ('ACTIVE','COMPLETED','ARCHIVED'));
ALTER TABLE assignment ADD COLUMN completed_by text REFERENCES person;
ALTER TABLE assignment ADD COLUMN completed_at timestamptz;
CREATE TABLE work_event (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 assignment_id text NOT NULL REFERENCES assignment,
 task_id text, actor_id text NOT NULL REFERENCES person,
 action text NOT NULL, reason text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX work_events_by_task ON work_event(assignment_id,task_id,id);
