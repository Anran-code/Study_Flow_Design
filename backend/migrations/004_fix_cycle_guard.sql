-- 004_fix_cycle_guard.sql
-- Replace the acyclic_guard function from 003 with a correct cycle test.
--
-- WHY
--   The 003 version pruned a walk before testing it:
--       WHERE NOT (e.dep = ANY(w.path))
--   That discards the closing edge of a cycle, so the later `root = node` test
--   could never match. A direct SQL UPDATE therefore committed A<->B, and the
--   database-level protection the design promised did not exist.
--
-- HOW IT WORKS NOW
--   The walk starts from every task as a path containing only that task. Each
--   step appends a dependency. A step that appends a node already present in
--   the path closes a cycle. Expansion stops on a closed branch or at a depth
--   bound, so a runaway loop cannot exhaust memory.
--
--   Seeding from tasks (not edges) matters: seeding from edges made the first
--   step look like [owner, dep] and a two-node path could match itself, which
--   rejected perfectly valid acyclic graphs.
--
-- Verified by scripts/probe_cycle_trigger.py: it must insert an acyclic chain,
-- then report cycle_blocked_by_database = True when closing the loop by SQL.

CREATE OR REPLACE FUNCTION acyclic_guard(target text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE cyclic boolean;
BEGIN
  WITH RECURSIVE deps(task_id, dep) AS (
    SELECT t.id, jsonb_array_elements_text(t.predecessors)::text
    FROM task t WHERE t.assignment_id = target
  ),
  walk(node, path, closed) AS (
    -- Seed: start a walk at each task, with only that task on the path.
    SELECT t.id, ARRAY[t.id], false
    FROM task t WHERE t.assignment_id = target
    UNION ALL
    SELECT d.dep,
           w.path || d.dep,
           (d.dep = ANY(w.path))   -- true: the dependency is already on the path
    FROM walk w
    JOIN deps d ON d.task_id = w.node
    WHERE NOT w.closed
      AND array_length(w.path, 1) < 1000
  )
  SELECT EXISTS (SELECT 1 FROM walk WHERE closed) INTO cyclic;

  IF cyclic THEN
    RAISE EXCEPTION 'Dependency graph must be acyclic' USING ERRCODE='23514';
  END IF;
END $$;
