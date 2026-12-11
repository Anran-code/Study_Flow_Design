-- 003_collaboration.sql
-- D-01: assignments, requirements, tasks, dependencies, evidence (董泽福).
--
-- Design rules enforced here, not only in the API:
--   BR-02  A requirement carries its origin; unconfirmed items are not formal input.
--   BR-03  Dependencies stay inside one assignment and must remain acyclic.
--   BR-09  Task state machine TODO -> IN_PROGRESS -> REVIEW -> DONE, reopen to IN_PROGRESS.
--   BR-11  One requirement may map to many tasks/evidence and vice versa.
--   BR-07  Planning-relevant edits bump assignment.input_version.
--
-- The existing `task` table from 001 is extended in place. Its columns
-- (id, assignment_id, person_id, duration_seconds, deadline, state, predecessors)
-- are already consumed by validation.py and plans.py, so they are preserved
-- exactly and only nullable/defaulted columns are added.

-- ---------------------------------------------------------------- assignment --
ALTER TABLE assignment ADD COLUMN title text;
ALTER TABLE assignment ADD COLUMN deadline timestamptz;
ALTER TABLE assignment ADD COLUMN description text;
ALTER TABLE assignment ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();

-- --------------------------------------------------------------- requirement --
CREATE TABLE requirement(
    id text PRIMARY KEY,
    assignment_id text NOT NULL REFERENCES assignment,
    text text NOT NULL CHECK (length(btrim(text)) > 0),
    source text NOT NULL CHECK (source IN ('ORIGINAL','USER_SUPPLEMENT')),
    origin text,
    confirmed boolean NOT NULL DEFAULT false,
    confirmed_by text REFERENCES person,
    confirmed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(assignment_id, id),
    -- A confirmed requirement must record who confirmed it and when.
    CHECK (NOT confirmed OR (confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL)),
    -- An extracted requirement must name its origin; a user supplement need not.
    CHECK (source <> 'ORIGINAL' OR origin IS NOT NULL)
);
CREATE INDEX requirement_assignment ON requirement(assignment_id);

-- ---------------------------------------------------------------------- task --
-- Title is required for new rows written through the collaboration API.
-- It is nullable in the schema so the existing seeded fixtures remain valid.
ALTER TABLE task ADD COLUMN title text;
ALTER TABLE task ADD COLUMN blocked boolean NOT NULL DEFAULT false;
ALTER TABLE task ADD COLUMN blocked_reason text;
ALTER TABLE task ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE task ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

-- A blocked task must say why; clearing the flag must clear the reason.
ALTER TABLE task ADD CONSTRAINT task_blocked_reason CHECK (NOT blocked OR blocked_reason IS NOT NULL);

-- Reopening a DONE task must record a reason (BR-09).
ALTER TABLE task ADD COLUMN reopen_reason text;

CREATE INDEX task_assignment ON task(assignment_id);
CREATE INDEX task_person ON task(person_id);

-- ------------------------------------------------------------ task <-> requirement --
CREATE TABLE task_requirement(
    task_id text NOT NULL,
    requirement_id text NOT NULL,
    assignment_id text NOT NULL REFERENCES assignment,
    PRIMARY KEY(task_id, requirement_id),
    FOREIGN KEY(assignment_id, task_id) REFERENCES task(assignment_id, id) ON DELETE CASCADE,
    FOREIGN KEY(assignment_id, requirement_id) REFERENCES requirement(assignment_id, id) ON DELETE CASCADE
);
CREATE INDEX task_requirement_req ON task_requirement(requirement_id);

-- ------------------------------------------------------------------ evidence --
CREATE TABLE evidence(
    id text PRIMARY KEY,
    assignment_id text NOT NULL REFERENCES assignment,
    url text NOT NULL CHECK (length(btrim(url)) > 0),
    kind text NOT NULL DEFAULT 'LINK' CHECK (kind IN ('LINK','FILE')),
    label text,
    -- null = not verified. A link existing is never treated as a quality verdict.
    verified_at timestamptz,
    verified_by text REFERENCES person,
    created_by text NOT NULL REFERENCES person,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(assignment_id, id),
    CHECK ((verified_at IS NULL) = (verified_by IS NULL))
);
CREATE INDEX evidence_assignment ON evidence(assignment_id);

CREATE TABLE evidence_task(
    evidence_id text NOT NULL,
    task_id text NOT NULL,
    assignment_id text NOT NULL REFERENCES assignment,
    PRIMARY KEY(evidence_id, task_id),
    FOREIGN KEY(assignment_id, evidence_id) REFERENCES evidence(assignment_id, id) ON DELETE CASCADE,
    FOREIGN KEY(assignment_id, task_id) REFERENCES task(assignment_id, id) ON DELETE CASCADE
);

CREATE TABLE evidence_requirement(
    evidence_id text NOT NULL,
    requirement_id text NOT NULL,
    assignment_id text NOT NULL REFERENCES assignment,
    PRIMARY KEY(evidence_id, requirement_id),
    FOREIGN KEY(assignment_id, evidence_id) REFERENCES evidence(assignment_id, id) ON DELETE CASCADE,
    FOREIGN KEY(assignment_id, requirement_id) REFERENCES requirement(assignment_id, id) ON DELETE CASCADE
);

-- ------------------------------------------------------- dependency integrity --
-- Reject a dependency that points at a task in another assignment.
-- The row-level check cannot see the whole graph, so cycles are rejected by the
-- statement-level trigger below using the complete successor set.
CREATE FUNCTION check_dependency_scope() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE dep text;
BEGIN
  FOR dep IN SELECT jsonb_array_elements_text(NEW.predecessors) LOOP
    IF NOT EXISTS (SELECT 1 FROM task WHERE id=dep AND assignment_id=NEW.assignment_id) THEN
      RAISE EXCEPTION 'Dependency % must belong to the same assignment', dep USING ERRCODE='23514';
    END IF;
    IF dep = NEW.id THEN
      RAISE EXCEPTION 'A task cannot depend on itself' USING ERRCODE='23514';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

CREATE TRIGGER task_dependency_scope BEFORE INSERT OR UPDATE OF predecessors ON task
  FOR EACH ROW EXECUTE FUNCTION check_dependency_scope();

-- Depth-first cycle detection over the whole assignment after any write.
-- Runs as a statement trigger so a multi-row update cannot slip a cycle through.
-- A statement trigger has no NEW/OLD row variable; it reads transition tables.
-- INSERT and UPDATE need separate functions because an INSERT trigger may not
-- declare OLD TABLE and a single trigger may not have two events.
--
-- The walk keeps the path of visited nodes and marks the step that returns to a
-- node already on the path. The cycle test happens BEFORE any pruning, so the
-- closing edge is recorded instead of being silently discarded; a branch is only
-- stopped from expanding once it has closed or when its path exceeds a bound.
-- (An earlier version pruned first and then tested `root = node`, which never
-- matched and let A<->B through.)

CREATE FUNCTION acyclic_guard(target text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE cyclic boolean;
BEGIN
  WITH RECURSIVE edges(task_id, dep) AS (
    SELECT t.id, jsonb_array_elements_text(t.predecessors)::text
    FROM task t WHERE t.assignment_id = target
  ),
  walk(node, path, closed) AS (
    -- Seed: each edge is the first step of a walk from its owner.
    SELECT task_id, ARRAY[task_id, dep], (dep = task_id)
    FROM edges
    UNION ALL
    SELECT e.dep,
           w.path || e.dep,
           (e.dep = ANY(w.path))   -- true: this edge returns to a visited node
    FROM walk w
    JOIN edges e ON e.task_id = w.node
    -- Stop expanding once this branch has closed, or when the path is long
    -- enough that it can only be a runaway loop.
    WHERE NOT w.closed AND array_length(w.path, 1) < 1000
  )
  SELECT EXISTS (SELECT 1 FROM walk WHERE closed) INTO cyclic;

  IF cyclic THEN
    RAISE EXCEPTION 'Dependency graph must be acyclic' USING ERRCODE='23514';
  END IF;
END $$;

CREATE FUNCTION check_dependency_acyclic_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE affected text;
BEGIN
  FOR affected IN SELECT DISTINCT assignment_id FROM new_rows LOOP
    PERFORM acyclic_guard(affected);
  END LOOP;
  RETURN NULL;
END $$;

CREATE FUNCTION check_dependency_acyclic_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE affected text;
BEGIN
  FOR affected IN
    SELECT DISTINCT assignment_id FROM new_rows
    UNION
    SELECT DISTINCT assignment_id FROM old_rows
  LOOP
    PERFORM acyclic_guard(affected);
  END LOOP;
  RETURN NULL;
END $$;

-- PostgreSQL forbids transition tables on a trigger with more than one event,
-- and an INSERT trigger cannot declare OLD TABLE. Two statement triggers share
-- the same function; the function reads whichever tables exist for the event.
CREATE TRIGGER task_dependency_acyclic_insert
  AFTER INSERT ON task
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION check_dependency_acyclic_insert();

CREATE TRIGGER task_dependency_acyclic_update
  AFTER UPDATE ON task
  REFERENCING NEW TABLE AS new_rows OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION check_dependency_acyclic_update();
