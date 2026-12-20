-- Retour arrière de 0050_audit_append_only : retire le verrou « ajout seul » du journal d'audit (aucune donnée touchée).
DROP TRIGGER IF EXISTS audit_logs_append_only ON audit_logs;
DROP FUNCTION IF EXISTS audit_logs_append_only();
