ALTER TABLE plan_slot ADD CHECK (isfinite(start_at) AND isfinite(end_at));
CREATE FUNCTION check_slot_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM revision r JOIN task t ON t.assignment_id=r.assignment_id WHERE r.id=NEW.revision_id AND t.id=NEW.task_id) THEN
  RAISE EXCEPTION 'Slot task must belong to revision assignment' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER slot_scope BEFORE INSERT ON plan_slot FOR EACH ROW EXECUTE FUNCTION check_slot_scope();
CREATE FUNCTION check_reservation_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM plan_slot s JOIN revision r ON r.id=s.revision_id WHERE s.id=NEW.slot_id AND r.assignment_id=NEW.assignment_id) THEN
  RAISE EXCEPTION 'Reservation must belong to slot assignment' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reservation_scope BEFORE INSERT OR UPDATE ON reservation FOR EACH ROW EXECUTE FUNCTION check_reservation_scope();
