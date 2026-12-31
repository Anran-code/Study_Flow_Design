-- The migrator runs this file and 009 in one transaction. No parallel legacy store.
-- Calendar writes and cross-group confirmation now lock the same person row.
ALTER TABLE person
  ADD COLUMN calendar_version integer,
  ADD COLUMN windows jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN coverage jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN recovery_hash text;
UPDATE person p SET calendar_version=c.version, windows=c.windows, coverage=c.coverage
  FROM calendar c WHERE c.person_id=p.id;
UPDATE person p SET recovery_hash=r.code_hash FROM account_recovery r WHERE r.person_id=p.id;
DROP TABLE account_recovery, calendar;
CREATE VIEW calendar AS
  SELECT id AS person_id, calendar_version AS version, windows, coverage
    FROM person WHERE calendar_version IS NOT NULL;
-- Old fixture loaders create the account and its calendar separately.
CREATE FUNCTION init_calendar() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE person SET calendar_version=coalesce(NEW.version,0),
    windows=coalesce(NEW.windows,'[]'),coverage=coalesce(NEW.coverage,'[]')
    WHERE id=NEW.person_id AND calendar_version IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing account or duplicate calendar'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER calendar_init INSTEAD OF INSERT ON calendar
  FOR EACH ROW EXECUTE FUNCTION init_calendar();

-- A pending invitation has no role. Existing permission queries see active members only.
ALTER TABLE membership RENAME TO workspace_member;
ALTER TABLE workspace_member
  ALTER COLUMN role DROP NOT NULL,
  ADD COLUMN invite_id text UNIQUE,
  ADD COLUMN assignment_id text,
  ADD COLUMN inviter_id text REFERENCES person,
  ADD COLUMN invited_at timestamptz,
  ADD FOREIGN KEY(workspace_id,assignment_id) REFERENCES assignment(workspace_id,id),
  ADD CHECK ((role IS NOT NULL AND num_nonnulls(invite_id,assignment_id,inviter_id,invited_at)=0)
          OR (role IS NULL AND num_nonnulls(invite_id,assignment_id,inviter_id,invited_at)=4));
INSERT INTO workspace_member(workspace_id,person_id,invite_id,assignment_id,inviter_id,invited_at)
  SELECT workspace_id,invitee_id,id,assignment_id,inviter_id,created_at FROM workspace_invitation;
DROP TABLE workspace_invitation;
CREATE VIEW membership AS SELECT workspace_id,person_id,role FROM workspace_member
  WHERE role IS NOT NULL WITH LOCAL CHECK OPTION;
CREATE VIEW workspace_invitation AS
  SELECT invite_id AS id, workspace_id,assignment_id,inviter_id,person_id AS invitee_id,invited_at AS created_at
  FROM workspace_member WHERE role IS NULL WITH LOCAL CHECK OPTION;
ALTER VIEW workspace_invitation ALTER COLUMN created_at SET DEFAULT now();

-- Requirements, lifecycle events and retry bindings are owned by a single assignment.
ALTER TABLE assignment
  ADD COLUMN requirements jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(requirements)='object'),
  ADD COLUMN events jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(events)='array'),
  ADD COLUMN confirmations jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(confirmations)='object');
UPDATE assignment a SET requirements=x.items FROM (
  SELECT assignment_id,jsonb_object_agg(id,to_jsonb(r)-'assignment_id'-'id') AS items
    FROM requirement r GROUP BY assignment_id
) x WHERE x.assignment_id=a.id;
UPDATE assignment a SET events=x.items FROM (
  SELECT assignment_id,jsonb_agg(to_jsonb(e)-'assignment_id' ORDER BY id) AS items
    FROM work_event e GROUP BY assignment_id
) x WHERE x.assignment_id=a.id;
CREATE SEQUENCE assignment_event_seq OWNED BY assignment.events;
SELECT setval('assignment_event_seq',greatest(coalesce(max(id),0)+1,1),false) FROM work_event;
DROP TABLE work_event;
CREATE VIEW work_event AS SELECT e.id,a.id AS assignment_id,e.task_id,e.actor_id,e.action,e.reason,e.created_at
  FROM assignment a CROSS JOIN LATERAL jsonb_to_recordset(a.events)
  AS e(id bigint,task_id text,actor_id text,action text,reason text,created_at timestamptz);
CREATE FUNCTION append_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.id := nextval('assignment_event_seq');
  NEW.created_at := now();
  UPDATE assignment SET events=events || (to_jsonb(NEW)-'assignment_id') WHERE id=NEW.assignment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown assignment' USING ERRCODE='23503'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER work_event_append INSTEAD OF INSERT ON work_event FOR EACH ROW EXECUTE FUNCTION append_event();

-- Collections are small and always edited under the assignment lock. Keep file bytes
-- out of list responses; PostgreSQL TOAST stores large values out of line.
ALTER TABLE task ADD COLUMN requirement_ids text[] NOT NULL DEFAULT '{}';
ALTER TABLE evidence
  ADD COLUMN task_ids text[] NOT NULL DEFAULT '{}',
  ADD COLUMN requirement_ids text[] NOT NULL DEFAULT '{}',
  ADD COLUMN filename text CHECK (length(filename) BETWEEN 1 AND 255),
  ADD COLUMN content bytea CHECK (octet_length(content) BETWEEN 1 AND 20971520),
  ADD CHECK ((filename IS NULL)=(content IS NULL));
UPDATE task t SET requirement_ids=x.ids FROM (
  SELECT task_id, array_agg(requirement_id ORDER BY requirement_id) AS ids
    FROM task_requirement GROUP BY task_id) x WHERE x.task_id=t.id;
UPDATE evidence e SET task_ids=x.ids FROM (
  SELECT evidence_id, array_agg(task_id ORDER BY task_id) AS ids
    FROM evidence_task GROUP BY evidence_id) x WHERE x.evidence_id=e.id;
UPDATE evidence e SET requirement_ids=x.ids FROM (
  SELECT evidence_id, array_agg(requirement_id ORDER BY requirement_id) AS ids
    FROM evidence_requirement GROUP BY evidence_id) x WHERE x.evidence_id=e.id;
UPDATE evidence e SET filename=f.filename,content=f.content FROM evidence_file f WHERE f.evidence_id=e.id;
DROP TABLE evidence_file, evidence_task, evidence_requirement, task_requirement, requirement;
CREATE VIEW task_requirement AS
  SELECT id AS task_id,unnest(requirement_ids) AS requirement_id,assignment_id FROM task;
CREATE VIEW evidence_requirement AS
  SELECT id AS evidence_id,unnest(requirement_ids) AS requirement_id,assignment_id FROM evidence;
CREATE VIEW evidence_task AS
  SELECT id AS evidence_id,unnest(task_ids) AS task_id,assignment_id FROM evidence;
CREATE VIEW requirement AS
  SELECT x.key AS id,a.id AS assignment_id,r.*
  FROM assignment a CROSS JOIN LATERAL jsonb_each(a.requirements) x
  CROSS JOIN LATERAL jsonb_to_record(x.value)
    AS r(text text,source text,origin text,confirmed boolean,confirmed_by text,confirmed_at timestamptz,created_at timestamptz);

CREATE FUNCTION edit_requirement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF EXISTS (SELECT FROM task WHERE assignment_id=OLD.assignment_id AND OLD.id=ANY(requirement_ids))
      OR EXISTS (SELECT FROM evidence WHERE assignment_id=OLD.assignment_id AND OLD.id=ANY(requirement_ids))
    THEN RAISE EXCEPTION 'Requirement is referenced' USING ERRCODE='23503'; END IF;
    UPDATE assignment SET requirements=requirements-OLD.id WHERE id=OLD.assignment_id;
    RETURN OLD;
  END IF;
  IF TG_OP='INSERT' THEN
    NEW.created_at:=coalesce(NEW.created_at,now());
    NEW.confirmed:=coalesce(NEW.confirmed,false);
  ELSIF (NEW.id,NEW.assignment_id) IS DISTINCT FROM (OLD.id,OLD.assignment_id) THEN
    RAISE EXCEPTION 'Cannot move a requirement' USING ERRCODE='23514';
  END IF;
  IF NEW.id IS NULL OR nullif(btrim(NEW.text),'') IS NULL OR NEW.source IS NULL
     OR NEW.source NOT IN ('ORIGINAL','USER_SUPPLEMENT')
     OR (NEW.source='ORIGINAL' AND NEW.origin IS NULL)
     OR NEW.confirmed IS NULL OR (NEW.confirmed AND (NEW.confirmed_at IS NULL OR NEW.confirmed_by IS NULL))
     OR (NEW.confirmed_by IS NOT NULL AND NOT EXISTS(SELECT FROM person WHERE id=NEW.confirmed_by))
  THEN RAISE EXCEPTION 'Invalid requirement' USING ERRCODE='23514'; END IF;
  UPDATE assignment SET requirements=jsonb_set(requirements,ARRAY[NEW.id],to_jsonb(NEW)-'assignment_id'-'id')
    WHERE id=NEW.assignment_id AND (TG_OP='UPDATE' OR NOT requirements ? NEW.id);
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown assignment or duplicate requirement' USING ERRCODE='23505'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER requirement_write INSTEAD OF INSERT OR UPDATE OR DELETE ON requirement
  FOR EACH ROW EXECUTE FUNCTION edit_requirement();

-- Enforce same-assignment links even for direct SQL writes.
CREATE FUNCTION check_links() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE catalog jsonb;
BEGIN
  SELECT requirements INTO STRICT catalog FROM assignment WHERE id=NEW.assignment_id FOR UPDATE;
  IF NOT catalog ?& NEW.requirement_ids OR
     cardinality(NEW.requirement_ids)<>(SELECT count(DISTINCT v) FROM unnest(NEW.requirement_ids) v)
  THEN RAISE EXCEPTION 'Invalid requirement link' USING ERRCODE='23503'; END IF;
  IF TG_TABLE_NAME='evidence' THEN
    IF cardinality(NEW.task_ids)<>(SELECT count(*) FROM task
        WHERE assignment_id=NEW.assignment_id AND id=ANY(NEW.task_ids))
    THEN RAISE EXCEPTION 'Invalid task link' USING ERRCODE='23503'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER task_links BEFORE INSERT OR UPDATE OF assignment_id,requirement_ids ON task
  FOR EACH ROW EXECUTE FUNCTION check_links();
CREATE TRIGGER evidence_links BEFORE INSERT OR UPDATE OF assignment_id,requirement_ids,task_ids ON evidence
  FOR EACH ROW EXECUTE FUNCTION check_links();
CREATE FUNCTION guard_linked_task() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT FROM evidence WHERE assignment_id=OLD.assignment_id AND OLD.id=ANY(task_ids))
  THEN RAISE EXCEPTION 'Task has evidence' USING ERRCODE='23503'; END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER guard_linked_task BEFORE DELETE ON task FOR EACH ROW EXECUTE FUNCTION guard_linked_task();
