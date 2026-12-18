-- Affectation automatique des annonces à un quartier (PostGIS).
-- Un point sur la frontière appartient au quartier (ST_Covers) ; en cas de chevauchement, le plus petit quartier gagne, puis l'identifiant.
CREATE OR REPLACE FUNCTION wisal_neighborhood_for(p_lat double precision, p_lng double precision)
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT n.id
  FROM neighborhoods n
  WHERE p_lat BETWEEN -90 AND 90
    AND p_lng BETWEEN -180 AND 180
    AND ST_Covers(n.geom, ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326))
  ORDER BY ST_Area(n.geom) ASC, n.id ASC
  LIMIT 1
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION wisal_listings_assign_neighborhood()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.lat IS NULL OR NEW.lng IS NULL THEN
    NEW.neighborhood_id := NULL;
  ELSE
    NEW.neighborhood_id := wisal_neighborhood_for(NEW.lat, NEW.lng);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER listings_assign_neighborhood
BEFORE INSERT OR UPDATE OF lat, lng ON listings
FOR EACH ROW EXECUTE FUNCTION wisal_listings_assign_neighborhood();
--> statement-breakpoint
-- Contrôle : un contour de quartier doit être valide et non vide.
ALTER TABLE neighborhoods ADD CONSTRAINT neighborhoods_geom_valid CHECK (ST_IsValid(geom) AND NOT ST_IsEmpty(geom));
