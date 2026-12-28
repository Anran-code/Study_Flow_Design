-- The identity binding belongs to an assignment (including failed attempts).
-- Use a JSON tuple as key, never concatenate client-controlled identifiers.
UPDATE assignment a SET confirmations=x.items FROM (
  SELECT c.assignment_id,jsonb_object_agg(jsonb_build_array(c.actor_id,c.key)::text,
         jsonb_build_object('payload',c.payload,'receipt',c.receipt)) AS items
    FROM confirmation c JOIN assignment a ON (a.id,a.workspace_id)=(c.assignment_id,c.workspace_id)
    GROUP BY c.assignment_id
) x WHERE x.assignment_id=a.id;
DO $$ BEGIN
  IF (SELECT count(*) FROM confirmation)<>(SELECT count(*) FROM assignment a,jsonb_each(a.confirmations))
  THEN RAISE EXCEPTION 'Unexpected confirmation scope'; END IF;
END $$;
DROP TABLE confirmation;
CREATE VIEW confirmation AS
  SELECT x.key::jsonb->>0 AS actor_id,a.workspace_id,a.id AS assignment_id,x.key::jsonb->>1 AS key,
         x.value->'payload' AS payload, nullif(x.value->'receipt','null'::jsonb) AS receipt
  FROM assignment a CROSS JOIN LATERAL jsonb_each(a.confirmations) x;

-- One lifecycle row. Run, draft and published IDs remain distinct public handles.
-- Manual/demo drafts can exist without a queue job; failed jobs have no draft.
CREATE TABLE plan (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  assignment_id text NOT NULL REFERENCES assignment,
  basis_token text NOT NULL,
  run_id text UNIQUE,actor_id text REFERENCES person,workspace_id text,
  client_request_id text, request jsonb, basis jsonb,
  run_status text CHECK(run_status IN ('QUEUED','RUNNING','COMPLETED','FAILED','TIMED_OUT','CANCELLED')),
  accepted_at timestamptz,deadline_at timestamptz,started_at timestamptz,finished_at timestamptz,
  claim_token text,heartbeat_at timestamptz,outcome jsonb,error jsonb,diagnostics jsonb NOT NULL DEFAULT '{}',
  proposal_id text UNIQUE,input_version integer,base_revision_id text,calendar_versions jsonb,
  blocks jsonb,boundary jsonb,draft_status text NOT NULL DEFAULT 'PENDING'
    CHECK(draft_status IN ('PENDING','APPLIED','STALE','WITHDRAWN')),
  revision_id text UNIQUE,number integer,previous_id text,confirmed_by text REFERENCES person,
  confirmed_at timestamptz,summary jsonb,
  event_id text UNIQUE,recipients jsonb,delivered_at timestamptz,
  -- Retrying a dispatched event must not erase or re-date the original inbox entry.
  published_at timestamptz,
  -- A single billable call per run. Sum reserved or settled charges instead of maintaining a second ledger.
  ai_day date,currency text,reserved numeric CHECK(reserved>=0),actual numeric CHECK(actual>=0),
  ai_status text CHECK(ai_status IN ('RESERVED','SETTLED','UNKNOWN')),
  provider_request_id text,usage jsonb,ai_created_at timestamptz,
  CHECK(run_id IS NOT NULL OR proposal_id IS NOT NULL),
  CHECK(run_id IS NULL OR num_nonnulls(actor_id,workspace_id,client_request_id,request,basis,run_status,accepted_at,deadline_at)=8),
  CHECK(proposal_id IS NULL OR num_nonnulls(input_version,calendar_versions,blocks,boundary,draft_status)=5),
  CHECK(revision_id IS NULL OR num_nonnulls(proposal_id,number,confirmed_by,confirmed_at,summary)=5),
  CHECK(event_id IS NULL OR (revision_id IS NOT NULL AND jsonb_typeof(recipients)='array' AND recipients IS NOT NULL)),
  CHECK(ai_day IS NULL OR num_nonnulls(run_id,currency,reserved,ai_status,ai_created_at)=5),
  UNIQUE(assignment_id,revision_id), UNIQUE(assignment_id,number),
  UNIQUE(actor_id,workspace_id,assignment_id,client_request_id),
  FOREIGN KEY(workspace_id,assignment_id) REFERENCES assignment(workspace_id,id),
  FOREIGN KEY(assignment_id,previous_id) REFERENCES plan(assignment_id,revision_id),
  FOREIGN KEY(assignment_id,base_revision_id) REFERENCES plan(assignment_id,revision_id)
);
CREATE UNIQUE INDEX plan_basis ON plan(basis_token) WHERE run_id IS NOT NULL;
CREATE UNIQUE INDEX plan_active ON plan(actor_id,assignment_id) WHERE run_status IN ('QUEUED','RUNNING');
CREATE INDEX plan_queue ON plan(accepted_at) WHERE run_status='QUEUED';
CREATE INDEX plan_budget ON plan(ai_day) WHERE ai_day IS NOT NULL;
CREATE INDEX pending_notifications ON plan(event_id) WHERE event_id IS NOT NULL AND delivered_at IS NULL;

INSERT INTO plan(assignment_id,basis_token,run_id,actor_id,workspace_id,client_request_id,
 request,basis,run_status,accepted_at,deadline_at,started_at,finished_at,claim_token,
 heartbeat_at,outcome,error,diagnostics,proposal_id,input_version,base_revision_id,
 calendar_versions,blocks,boundary,draft_status,revision_id,number,previous_id,
 confirmed_by,confirmed_at,summary,event_id,recipients,delivered_at,published_at,
 ai_day,currency,reserved,actual,ai_status,provider_request_id,usage,ai_created_at)
SELECT coalesce(p.assignment_id,r.assignment_id),coalesce(p.basis_token,r.basis_token),
 r.id,r.actor_id,r.workspace_id,r.client_request_id,r.request,r.basis,r.status,r.accepted_at,
 r.deadline_at,r.started_at,r.finished_at,r.claim_token,r.heartbeat_at,
 CASE WHEN p.id IS NULL THEN r.outcome ELSE r.outcome-'candidateBlocks' END,
 r.error,coalesce(r.diagnostics,'{}'),p.id,p.input_version,p.base_revision_id,
 -- An in-flight legacy run has no proposal yet. Give it the same initial state
 -- as a fresh run so a worker can publish its first draft after the upgrade.
 p.calendar_versions,p.blocks,p.boundary,coalesce(p.status,'PENDING'),v.id,v.number,v.previous_id,v.confirmed_by,
 v.confirmed_at,v.summary,o.id,o.recipients,o.delivered_at,
 (SELECT min(n.created_at) FROM notification n WHERE n.event_id=o.id),
 ai.day,d.currency,ai.reserved,ai.actual,ai.status,ai.provider_request_id,ai.usage,ai.created_at
FROM planning_run r FULL JOIN proposal p ON p.id=r.proposal_id
LEFT JOIN revision v ON v.proposal_id=p.id
LEFT JOIN outbox o ON o.revision_id=v.id
LEFT JOIN planning_ai_call ai ON ai.run_id=r.id
LEFT JOIN planning_ai_daily d ON d.day=ai.day;

-- All recipients of a publication were written by the same transaction. Verify
-- the projected inbox exactly, including timestamps, before removing the originals.
CREATE VIEW published_inbox AS
 SELECT p.event_id,n.person_id,p.revision_id,p.published_at AS created_at
 FROM plan p CROSS JOIN LATERAL jsonb_array_elements_text(p.recipients) AS n(person_id)
 WHERE p.event_id IS NOT NULL AND p.published_at IS NOT NULL;
-- Reject inconsistent legacy records rather than silently choosing one side.
DO $$ BEGIN
 IF EXISTS((TABLE notification EXCEPT ALL TABLE published_inbox)
            UNION ALL (TABLE published_inbox EXCEPT ALL TABLE notification))
 THEN RAISE EXCEPTION 'Inconsistent legacy inbox; migration rolled back'; END IF;
 IF EXISTS(SELECT FROM planning_run r JOIN proposal p ON p.id=r.proposal_id
           WHERE (p.assignment_id,p.basis_token,p.blocks) IS DISTINCT FROM
                 (r.assignment_id,r.basis_token,r.outcome->'candidateBlocks'))
 OR EXISTS(SELECT FROM planning_ai_daily d WHERE charged IS DISTINCT FROM
            (SELECT coalesce(sum(coalesce(actual,reserved)),0) FROM plan WHERE ai_day=d.day))
 THEN RAISE EXCEPTION 'Legacy planning records disagree; migration rolled back'; END IF;
END $$;

-- The slot is stored once. Only current allocations participate in the GiST exclusion.
DROP TRIGGER immutable_slot ON plan_slot;
DROP TRIGGER slot_scope ON plan_slot;
DROP FUNCTION check_slot_scope();
ALTER TABLE plan_slot ADD COLUMN assignment_id text, ADD COLUMN active boolean NOT NULL DEFAULT false;
UPDATE plan_slot s SET assignment_id=p.assignment_id,
  active=EXISTS(SELECT FROM reservation z WHERE z.slot_id=s.id)
  FROM plan p WHERE p.revision_id=s.revision_id;
ALTER TABLE plan_slot ALTER COLUMN assignment_id SET NOT NULL,
  DROP CONSTRAINT plan_slot_revision_id_fkey,
  ADD FOREIGN KEY(assignment_id,revision_id) REFERENCES plan(assignment_id,revision_id),
  ADD FOREIGN KEY(assignment_id,task_id) REFERENCES task(assignment_id,id),
  ADD EXCLUDE USING gist(person_id WITH =,tstzrange(start_at,end_at,'[)') WITH &&) WHERE(active);
CREATE INDEX live_slots ON plan_slot(assignment_id) WHERE active;
ALTER TABLE assignment DROP CONSTRAINT assignment_id_current_revision_id_fkey,
  ADD FOREIGN KEY(id,current_revision_id) REFERENCES plan(assignment_id,revision_id);
DROP TABLE reservation;
DROP FUNCTION check_reservation_scope();
ALTER TABLE plan_slot DROP CONSTRAINT plan_slot_id_person_id_start_at_end_at_key;
DROP TABLE planning_ai_call,planning_ai_daily,planning_run;
DROP TRIGGER generated_proposal_guard ON proposal;
DROP FUNCTION immutable_generated_proposal();
ALTER TABLE proposal DROP CONSTRAINT proposal_assignment_id_base_revision_id_fkey;
DROP TABLE notification,outbox,revision,proposal;
DROP FUNCTION immutable_history();

CREATE VIEW planning_run AS
 SELECT run_id AS id,actor_id,workspace_id,assignment_id,client_request_id,request,basis,basis_token,
   run_status AS status,accepted_at,deadline_at,started_at,finished_at,claim_token,heartbeat_at,
   CASE WHEN proposal_id IS NULL THEN outcome
        ELSE outcome || jsonb_build_object('candidateBlocks',blocks) END AS outcome,
   error,diagnostics,proposal_id FROM plan WHERE run_id IS NOT NULL;
CREATE VIEW proposal AS
 SELECT proposal_id AS id,assignment_id,basis_token,input_version,base_revision_id,calendar_versions,
        blocks,boundary,draft_status AS status FROM plan WHERE proposal_id IS NOT NULL;
CREATE VIEW revision AS
 SELECT revision_id AS id,assignment_id,number,proposal_id,previous_id,confirmed_by,confirmed_at,summary
   FROM plan WHERE revision_id IS NOT NULL;
CREATE VIEW planning_ai_call AS
 SELECT run_id,ai_day AS day,reserved,actual,ai_status AS status,provider_request_id,usage,ai_created_at AS created_at
   FROM plan WHERE ai_day IS NOT NULL;
CREATE VIEW planning_ai_daily AS
 SELECT ai_day AS day,min(currency) AS currency,sum(coalesce(actual,reserved)) AS charged
 FROM plan WHERE ai_day IS NOT NULL GROUP BY ai_day;
CREATE VIEW reservation AS
 SELECT id AS slot_id,assignment_id,person_id,start_at,end_at FROM plan_slot WHERE active;
CREATE VIEW outbox AS
 SELECT event_id AS id,revision_id,recipients,delivered_at FROM plan WHERE event_id IS NOT NULL;
ALTER VIEW published_inbox RENAME TO notification;

CREATE FUNCTION publish_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.confirmed_at:=coalesce(NEW.confirmed_at,now());
  UPDATE plan SET revision_id=NEW.id,number=NEW.number,previous_id=NEW.previous_id,
    confirmed_by=NEW.confirmed_by,confirmed_at=NEW.confirmed_at,summary=NEW.summary,draft_status='APPLIED'
    WHERE assignment_id=NEW.assignment_id AND proposal_id=NEW.proposal_id AND revision_id IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown or published proposal' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER revision_insert INSTEAD OF INSERT ON revision FOR EACH ROW EXECUTE FUNCTION publish_revision();

CREATE FUNCTION protect_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.revision_id IS NOT NULL THEN RAISE EXCEPTION 'Plan history is immutable'; END IF;
  IF OLD.run_id IS NOT NULL AND OLD.proposal_id IS NOT NULL AND
     (TG_OP='DELETE' OR (NEW.proposal_id,NEW.assignment_id,NEW.basis_token,NEW.input_version,
       NEW.base_revision_id,NEW.calendar_versions,NEW.blocks,NEW.boundary) IS DISTINCT FROM
       (OLD.proposal_id,OLD.assignment_id,OLD.basis_token,OLD.input_version,
       OLD.base_revision_id,OLD.calendar_versions,OLD.blocks,OLD.boundary)) THEN
    RAISE EXCEPTION 'Generated proposal content is immutable' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER frozen_plan BEFORE DELETE OR UPDATE OF run_id,revision_id,number,previous_id,confirmed_by,
  confirmed_at,summary,proposal_id,assignment_id,basis_token,input_version,base_revision_id,
  calendar_versions,blocks,boundary ON plan FOR EACH ROW EXECUTE FUNCTION protect_plan();

-- A confirmed slot's identity and time never change. Replanning releases only its occupancy.
CREATE FUNCTION slot_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.assignment_id IS NULL THEN
    SELECT assignment_id INTO STRICT NEW.assignment_id FROM plan WHERE revision_id=NEW.revision_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER slot_owner BEFORE INSERT ON plan_slot FOR EACH ROW EXECUTE FUNCTION slot_assignment();
CREATE FUNCTION protect_slot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Plan history is immutable';
END $$;
CREATE TRIGGER frozen_slot BEFORE DELETE OR UPDATE OF id,revision_id,task_id,person_id,start_at,end_at,assignment_id
  ON plan_slot FOR EACH ROW EXECUTE FUNCTION protect_slot();

-- External SQL clients activating an existing slot still hit the same exclusion constraint.
CREATE FUNCTION activate_slot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE plan_slot SET active=true WHERE NOT active AND id=NEW.slot_id
    AND assignment_id=NEW.assignment_id AND person_id=NEW.person_id
    AND start_at=NEW.start_at AND end_at=NEW.end_at;
  IF NOT FOUND THEN RAISE EXCEPTION 'Slot missing or already occupied' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER activate_slot_insert INSTEAD OF INSERT ON reservation
  FOR EACH ROW EXECUTE FUNCTION activate_slot();
