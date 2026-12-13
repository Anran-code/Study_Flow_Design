-- 003 is reserved for Dong's collaboration branch; this migration needs only 001/002.
CREATE TABLE planning_run (
 id text PRIMARY KEY,
 actor_id text NOT NULL REFERENCES person,
 workspace_id text NOT NULL REFERENCES workspace,
 assignment_id text NOT NULL REFERENCES assignment,
 client_request_id text NOT NULL,
 request jsonb NOT NULL,
 basis jsonb NOT NULL,
 basis_token text NOT NULL UNIQUE,
 status text NOT NULL CHECK(status IN ('QUEUED','RUNNING','COMPLETED','FAILED','TIMED_OUT','CANCELLED')),
 accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 deadline_at timestamptz NOT NULL,
 started_at timestamptz,
 finished_at timestamptz,
 claim_token text,
 heartbeat_at timestamptz,
 outcome jsonb,
 error jsonb,
 diagnostics jsonb NOT NULL DEFAULT '{}',
 proposal_id text UNIQUE REFERENCES proposal,
 UNIQUE(actor_id,workspace_id,assignment_id,client_request_id)
);
CREATE UNIQUE INDEX planning_one_active ON planning_run(actor_id,assignment_id) WHERE status IN ('QUEUED','RUNNING');
CREATE INDEX planning_queue ON planning_run(accepted_at) WHERE status='QUEUED';
CREATE TABLE planning_ai_daily(day date PRIMARY KEY, currency text NOT NULL, charged numeric NOT NULL DEFAULT 0 CHECK(charged>=0));
CREATE TABLE planning_ai_call (
 run_id text PRIMARY KEY REFERENCES planning_run,
 day date NOT NULL REFERENCES planning_ai_daily,
 reserved numeric NOT NULL,
 actual numeric,
 status text NOT NULL CHECK(status IN ('RESERVED','SETTLED','UNKNOWN')),
 provider_request_id text,
 usage jsonb,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION immutable_generated_proposal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM planning_run WHERE proposal_id=OLD.id) AND
    (to_jsonb(NEW)-'status') IS DISTINCT FROM (to_jsonb(OLD)-'status') THEN
  RAISE EXCEPTION 'Generated proposal content is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER generated_proposal_guard BEFORE UPDATE ON proposal
 FOR EACH ROW EXECUTE FUNCTION immutable_generated_proposal();
