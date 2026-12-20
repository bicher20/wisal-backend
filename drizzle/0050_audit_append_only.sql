-- Journal d'audit en ajout seul (#65) : modification et suppression refusées par la base, sauf la purge de rétention
-- (src/modules/maintenance/maintenance.service.ts) qui s'annonce par le paramètre de transaction wisal.audit_purge.
CREATE OR REPLACE FUNCTION audit_logs_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('wisal.audit_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Journal d''audit en ajout seul : % refusé', TG_OP USING ERRCODE = 'insufficient_privilege';
END
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS audit_logs_append_only ON audit_logs;--> statement-breakpoint
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION audit_logs_append_only();
