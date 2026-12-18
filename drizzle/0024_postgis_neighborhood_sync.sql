-- Synchronisation garantie par la base, aussi quand un quartier est créé, déplacé ou supprimé hors de l'admin
-- (import OpenStreetMap, script, SQL manuel) : les annonces de la zone concernée (ancien et nouveau contour) sont réaffectées.
CREATE OR REPLACE FUNCTION wisal_neighborhoods_reassign_listings()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  zone geometry;
BEGIN
  IF TG_OP = 'INSERT' THEN
    zone := NEW.geom;
  ELSIF TG_OP = 'DELETE' THEN
    zone := OLD.geom;
  ELSE
    zone := ST_Union(OLD.geom, NEW.geom);
  END IF;
  UPDATE listings l
     SET neighborhood_id = wisal_neighborhood_for(l.lat, l.lng)
   WHERE l.lat IS NOT NULL AND l.lng IS NOT NULL
     AND l.location IS NOT NULL
     AND l.location::geometry && zone
     AND l.neighborhood_id IS DISTINCT FROM wisal_neighborhood_for(l.lat, l.lng);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER neighborhoods_reassign_listings
AFTER INSERT OR DELETE OR UPDATE OF geom ON neighborhoods
FOR EACH ROW EXECUTE FUNCTION wisal_neighborhoods_reassign_listings();
