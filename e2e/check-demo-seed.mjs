#!/usr/bin/env node
/**
 * Contrôle des données d'exemple (démo client) : au moins 3 exemples publiés par catégorie dans chaque rubrique.
 * Lit la base de l'environnement (DB, socket /tmp). Jeton DEMO_SEED_OK en fin de sortie si tout est conforme.
 *   DB=wisal_demo node check-demo-seed.mjs
 */
import { execFileSync } from 'node:child_process';

const DB = process.env.DB;
if (!DB) {
  console.error('Variable DB requise.');
  process.exit(2);
}
const q = (sql) =>
  execFileSync('psql', ['-h', '/tmp', '-U', 'postgres', '-d', DB, '-AtF', '|', '-c', sql], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('|'));
const MIN = 3;
const failures = [];
function expectGroups(label, rows, keys) {
  const m = new Map(rows.map(([k, n]) => [k, Number(n)]));
  for (const k of keys) {
    const n = m.get(k) ?? 0;
    const line = `${label} › ${k} : ${n}`;
    if (n < MIN) failures.push(line);
    console.log(`${n >= MIN ? 'ok ' : 'KO '} ${line}`);
  }
}

const live = `is_example and status = 'published' and expires_at > now()`;
expectGroups('Immo transaction', q(`select transaction, count(*) from listings where rubric='immo' and ${live} group by 1`), ['rent', 'sale', 'lease_transfer', 'part_time']);
expectGroups('Immo type', q(`select category, count(*) from listings where rubric='immo' and ${live} group by 1`), ['bare_premises', 'medical_floor', 'equipped_cabinet', 'medical_center_unit', 'professional_apartment', 'villa']);
expectGroups('Cession', q(`select transaction, count(*) from listings where rubric='transfer' and ${live} group by 1`), ['full_sale', 'progressive_sale', 'collaboration', 'association', 'wanted']);
expectGroups('Emploi contrat', q(`select transaction, count(*) from listings where rubric='career' and ${live} group by 1`), ['cdi', 'cdd', 'replacement', 'shift', 'collaboration', 'internship']);
expectGroups('Emploi niveau', q(`select details->>'experienceLevel', count(*) from listings where rubric='career' and ${live} group by 1`), ['student', 'junior', 'experienced']);
expectGroups('Campus événements', q(`select kind, count(*) from campus_events where is_example and status='published' group by 1`), ['fair', 'open_day', 'congress', 'workshop', 'other']);
expectGroups('Campus guides', q(`select rubric::text, count(*) from cms_pages where is_example and type='guide' and status='published' group by 1`), ['campus', 'media']);
expectGroups('Formation format', q(`select format, count(*) from academy_courses where is_example and status='published' group by 1`), ['in_person', 'live_online', 'elearning']);
expectGroups('Financement objet', q(`select data->>'object', count(*) from leads where is_example and rubric='finance' group by 1`), ['premises', 'transfer', 'equipment', 'works', 'cash']);
expectGroups(
  'Équipement catégorie',
  q(`select coalesce(parent.slug, c.slug), count(*) from products p join equip_categories c on c.id = p.category_id left join equip_categories parent on parent.id = c.parent_id where p.is_example and p.status='published' group by 1`),
  ['fauteuils', 'radiologie', 'sterilisation', 'instruments-rotatifs', 'numerique', 'aspiration-compresseurs', 'mobilier'],
);
expectGroups('Équipement état', q(`select condition, count(*) from products where is_example and status='published' group by 1`), ['new', 'demo', 'refurbished', 'used']);
expectGroups('Fournitures catégorie', q(`select c.slug, count(*) from supply_products p join supply_categories c on c.id=p.category_id where p.is_example and p.status='active' group by 1`), ['exemple-hygiene-protection', 'exemple-restauration-collage', 'exemple-endodontie', 'exemple-empreintes']);
expectGroups('Fournitures promotions', q(`select 'codes', count(*) from supply_promo_codes where is_example`), ['codes']);
expectGroups(
  'Laboratoires par catégorie de travaux',
  q(`select cat, count(distinct organization_id) from lab_profiles lp, unnest(work_types) wt, lateral (select case when wt in ('couronne','bridge','inlay_onlay','facette','couronne_implant','pilier_personnalise','provisoire','inlay_core') then 'fixed' when wt in ('complete','partielle_metallique','partielle_flexible','partielle_resine','prothese_implant','reparation') then 'removable' when wt in ('gouttieres_alignement','contention','appareil_amovible') then 'ortho' when wt in ('guide_chirurgical','modele_imprime','conception_cao','wax_up') then 'digital' else 'appliances' end as cat) x where lp.is_example and lp.published group by 1`),
  ['fixed', 'removable', 'ortho', 'digital', 'appliances'],
);
expectGroups('Aménagement pros', q(`select r::text, count(*) from pro_profiles, unnest(rubrics) r where is_example and status='published' group by 1`), ['design', 'build']);
expectGroups('Aménagement galerie', q(`select rubric::text, count(*) from inspirations where is_example and status='published' group by 1`), ['design', 'build']);
expectGroups('Actualités catégorie', q(`select c.slug, count(*) from cms_pages p join media_article_meta m on m.page_id=p.id join media_categories c on c.id=m.category_id where p.is_example and p.type='article' and p.status='published' group by 1`), ['actualites', 'installation', 'gestion-du-cabinet', 'equipement', 'formation', 'reglementation']);
expectGroups('À la une', q(`select kind::text, count(*) from listing_promotions where is_example group by 1`), ['sponsored', 'editorial']);
const demo = q(`select count(*) from users where is_example and email like 'demo.%' and totp_enabled_at is not null`)[0][0];
console.log(`${Number(demo) >= 10 ? 'ok ' : 'KO '} comptes de démonstration (TOTP actif) : ${demo}`);
if (Number(demo) < 10) failures.push('comptes de démonstration');
const leak = q(`select count(*) from users where is_example and email not like '%@exemple.wisal.ma'`)[0][0];
if (Number(leak) !== 0) failures.push(`comptes d'exemple hors domaine réservé : ${leak}`);

if (failures.length) {
  console.error(`\n${failures.length} catégorie(s) sous le minimum :\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('\nDEMO_SEED_OK');
