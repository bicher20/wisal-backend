import json
P = {
 "Main": dict(title="Piste A — Atlas", lettre="A", nom="Atlas",
  intention="Institutionnel et rassurant : la plateforme de référence, sobre comme une banque, précise comme un cabinet.",
  fonts="family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Serif:wght@500;600",
  head="'IBM Plex Serif', Georgia, serif", body="'IBM Plex Sans', system-ui, sans-serif",
  bg="#F7F5F0", ink="#14213D", muted="#4A5568", line="#DDD8CC", card="#FFFFFF",
  p1="#14213D", p2="#2F7F74", p3="#C9A227", soft="#E6F0EE",
  sw=[("#14213D","Encre","Titres, menu"),("#2F7F74","Céladon","Actions, liens"),("#C9A227","Laiton","Badges premium"),("#F7F5F0","Papier","Fond"),("#DDD8CC","Pierre","Filets")],
  mark='<svg width="{s}" height="{s}" viewBox="0 0 48 48" aria-hidden="true"><circle cx="18" cy="24" r="11" fill="none" stroke="{c1}" stroke-width="4"/><circle cx="30" cy="24" r="11" fill="none" stroke="{c2}" stroke-width="4"/></svg>',
  wordcase="lower", tracking="-0.01em", radius="6px", why="Deux anneaux qui se croisent : le praticien et la solution, reliés. Lecture immédiate, aucun cliché dentaire."),
 "PisteB": dict(title="Piste B — Zellige", lettre="B", nom="Zellige",
  intention="Marocaine et chaleureuse, sans folklore : une géométrie du zellige réduite à un seul signe, des tons de terre et d'indigo.",
  fonts="family=Fraunces:opsz,wght@9..144,500;9..144,600&family=Source+Sans+3:wght@400;500;600",
  head="'Fraunces', Georgia, serif", body="'Source Sans 3', system-ui, sans-serif",
  bg="#F4EEE5", ink="#1F2438", muted="#555A6B", line="#E0D5C4", card="#FFFDF9",
  p1="#23306B", p2="#A8482A", p3="#6B8F71", soft="#F3E2D9",
  sw=[("#23306B","Indigo","Titres, menu"),("#A8482A","Terre cuite","Actions, liens"),("#6B8F71","Olive","Succès, vérifié"),("#F4EEE5","Sable","Fond"),("#E0D5C4","Chaux","Filets")],
  mark='<svg width="{s}" height="{s}" viewBox="0 0 48 48" aria-hidden="true"><rect x="11" y="11" width="26" height="26" fill="none" stroke="{c1}" stroke-width="3.5"/><rect x="11" y="11" width="26" height="26" fill="none" stroke="{c2}" stroke-width="3.5" transform="rotate(45 24 24)"/><circle cx="24" cy="24" r="4" fill="{c2}"/></svg>',
  wordcase="none", tracking="0", radius="10px", why="L'étoile à huit branches du zellige, épurée : huit pointes pour huit métiers qui convergent vers un centre, Wisal."),
 "PisteC": dict(title="Piste C — Clinique", lettre="C", nom="Clinique",
  intention="Nette et moderne : un produit numérique avant tout, beaucoup de blanc, un vert profond et une touche vive pour l'action.",
  fonts="family=Instrument+Sans:wght@400;500;600&family=Instrument+Serif",
  head="'Instrument Sans', system-ui, sans-serif", body="'Instrument Sans', system-ui, sans-serif",
  bg="#FFFFFF", ink="#0E1A17", muted="#4B5A56", line="#E3E8E6", card="#F6F8F7",
  p1="#0F4C42", p2="#0F4C42", p3="#D4E157", soft="#EEF5F3",
  sw=[("#0F4C42","Vert profond","Marque, actions"),("#D4E157","Citron","Accent, mises en avant"),("#0E1A17","Graphite","Texte"),("#FFFFFF","Blanc","Fond"),("#E3E8E6","Brume","Filets")],
  mark='<svg width="{s}" height="{s}" viewBox="0 0 48 48" aria-hidden="true"><path d="M6 14 C6 34, 18 38, 18 26 C18 38, 30 38, 30 26 C30 38, 42 34, 42 14" fill="none" stroke="{c1}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="42" cy="12" r="3.5" fill="{c2}"/></svg>',
  wordcase="none", tracking="-0.03em", radius="14px", why="Un W tracé d'un seul trait, comme deux ponts : relier sans rupture. Le point citron marque l'arrivée."),
}
W,H=1280,860
def board(k,d):
    m=lambda s,c1,c2: d["mark"].format(s=s,c1=c1,c2=c2)
    darkc2 = d["p3"] if k=="PisteC" else ("#7FC4B8" if k=="Main" else "#E79A7C")
    word = "wisal" if d["wordcase"]=="lower" else "Wisal"
    wf = d["head"] if k!="PisteC" else d["body"]
    sws="".join(f'''<div style="display:flex;flex-direction:column;gap:6px;flex:1;min-width:0">
<div style="height:64px;border-radius:{d['radius']};background:{h};border:1px solid {d['line']}"></div>
<div style="font-size:13px;font-weight:600;color:{d['ink']}">{n}</div>
<div style="font-size:12px;color:{d['muted']}">{h} · {r}</div></div>''' for h,n,r in d["sw"])
    accent_btn_txt = "#FFFFFF"
    feat_bg = d["p3"]; feat_txt = "#1F2438" if k!="Main" else "#14213D"
    return f'''<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<title>{d['title']}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?{d['fonts']}&display=swap">
<style>
body{{margin:0}}
a{{color:{d['p2']}}}a:hover{{color:{d['ink']}}}
</style>
</helmet>
<div style="width:{W}px;height:{H}px;box-sizing:border-box;padding:56px 64px;background:{d['bg']};color:{d['ink']};font-family:{d['body']};display:flex;flex-direction:column;gap:36px">
<div style="display:flex;justify-content:space-between;align-items:flex-end;gap:40px">
<div style="display:flex;flex-direction:column;gap:10px;max-width:760px">
<div style="font-size:13px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:{d['p2']}">Piste {d['lettre']}</div>
<h1 style="margin:0;font-family:{d['head']};font-weight:600;font-size:52px;line-height:1.05;letter-spacing:{d['tracking']}">{d['nom']}</h1>
<p style="margin:0;font-size:17px;line-height:1.5;color:{d['muted']}">{d['intention']}</p>
</div>
<div style="font-size:13px;color:{d['muted']};text-align:right;line-height:1.6">Wisal · Identité visuelle<br>Proposition · décembre 2026</div>
</div>
<div style="display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:28px;flex:1;min-height:0">
<div style="grid-column:span 7;display:flex;flex-direction:column;gap:28px">
<div style="display:flex;gap:20px">
<div style="flex:1.4;background:{d['card']};border:1px solid {d['line']};border-radius:{d['radius']};padding:36px;display:flex;flex-direction:column;gap:18px;justify-content:center">
<div style="display:flex;align-items:center;gap:14px">{m(56,d['p1'],d['p2'])}<span style="font-family:{wf};font-weight:600;font-size:48px;letter-spacing:{d['tracking']};color:{d['ink']}">{word}</span></div>
<div style="font-size:15px;color:{d['muted']}">Tout le dentaire, connecté.</div>
</div>
<div style="flex:1;background:{d['p1']};border-radius:{d['radius']};padding:28px;display:flex;flex-direction:column;gap:22px;justify-content:center;align-items:flex-start">
<div style="display:flex;align-items:center;gap:10px">{m(40,'#FFFFFF',darkc2)}<span style="font-family:{wf};font-weight:600;font-size:32px;letter-spacing:{d['tracking']};color:#FFFFFF">{word}</span></div>
<div style="display:flex;gap:12px;align-items:center">
<div style="width:48px;height:48px;border-radius:12px;background:{d['bg']};display:flex;align-items:center;justify-content:center">{m(32,d['p1'],d['p2'])}</div>
<div style="width:32px;height:32px;border-radius:8px;background:{d['bg']};display:flex;align-items:center;justify-content:center">{m(22,d['p1'],d['p2'])}</div>
<span style="font-size:12px;color:#FFFFFF">Icône d'app, favicon</span>
</div>
</div>
</div>
<p style="margin:0;font-size:14px;line-height:1.55;color:{d['muted']}"><strong style="color:{d['ink']}">Le signe.</strong> {d['why']}</p>
<div style="display:flex;gap:14px">{sws}</div>
<div style="display:flex;flex-direction:column;gap:8px;border-top:1px solid {d['line']};padding-top:20px">
<div style="font-family:{d['head']};font-weight:600;font-size:34px;line-height:1.15;letter-spacing:{d['tracking']}">Trouvez le local idéal pour votre cabinet.</div>
<div style="font-size:16px;line-height:1.55;color:{d['muted']}">Annonces vérifiées, accompagnement à la cession, financement et équipement : un seul interlocuteur, partout au Maroc.</div>
<div style="font-size:12px;color:{d['muted']}">Titres : {d['head'].split(',')[0].strip(chr(39))} · Texte : {d['body'].split(',')[0].strip(chr(39))}</div>
</div>
</div>
<div style="grid-column:span 5;display:flex;flex-direction:column;gap:20px">
<div style="background:{d['card']};border:1px solid {d['line']};border-radius:{d['radius']};overflow:hidden;display:flex;flex-direction:column">
<div style="height:170px;background:{d['soft']};position:relative;display:flex;align-items:flex-end;padding:14px;box-sizing:border-box">
<svg width="100%" height="100%" viewBox="0 0 300 170" preserveAspectRatio="none" style="position:absolute;inset:0" aria-hidden="true"><rect x="40" y="40" width="90" height="130" fill="{d['line']}"/><rect x="150" y="70" width="120" height="100" fill="{d['line']}" opacity="0.7"/><rect x="58" y="62" width="22" height="30" fill="{d['card']}"/><rect x="90" y="62" width="22" height="30" fill="{d['card']}"/><rect x="170" y="92" width="80" height="26" fill="{d['card']}"/></svg>
<span style="position:relative;font-size:12px;font-weight:600;padding:5px 10px;border-radius:999px;background:{feat_bg};color:{feat_txt}">À la une</span>
</div>
<div style="padding:20px;display:flex;flex-direction:column;gap:10px">
<div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span style="font-size:12px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:{d['p2']}">Immo · Location</span>
<span style="font-size:12px;font-weight:600;color:{d['p2']};display:flex;align-items:center;gap:4px"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M5 12l4 4 10-10"/></svg>Vérifié</span></div>
<div style="font-size:19px;font-weight:600;line-height:1.3">Plateau médical de 120 m², idéal cabinet dentaire</div>
<div style="font-size:14px;color:{d['muted']}">Maârif, Casablanca · 2ᵉ étage, ascenseur · 3 salles possibles</div>
<div style="display:flex;justify-content:space-between;align-items:center;padding-top:6px">
<span style="font-family:{d['head']};font-size:22px;font-weight:600">18 000 MAD<span style="font-family:{d['body']};font-size:13px;font-weight:400;color:{d['muted']}"> / mois</span></span>
</div>
<div style="display:flex;gap:10px;padding-top:4px">
<button type="button" style="flex:1;min-height:44px;border:0;border-radius:{d['radius']};background:{d['p2']};color:{accent_btn_txt};font:600 15px {d['body']}">Contacter</button>
<button type="button" style="flex:1;min-height:44px;border:1px solid {d['line']};border-radius:{d['radius']};background:transparent;color:{d['ink']};font:600 15px {d['body']}">Enregistrer</button>
</div>
</div>
</div>
<div style="background:{d['card']};border:1px solid {d['line']};border-radius:{d['radius']};padding:18px 20px;display:flex;flex-direction:column;gap:12px">
<div style="font-size:13px;font-weight:600;color:{d['muted']}">Les 12 rubriques</div>
<div style="display:flex;flex-wrap:wrap;gap:8px">
<span style="font-size:13px;padding:6px 12px;border-radius:999px;background:{d['p1']};color:#FFFFFF">Immo</span>
<span style="font-size:13px;padding:6px 12px;border-radius:999px;border:1px solid {d['line']}">Transfer</span>
<span style="font-size:13px;padding:6px 12px;border-radius:999px;border:1px solid {d['line']}">Finance</span>
<span style="font-size:13px;padding:6px 12px;border-radius:999px;border:1px solid {d['line']}">Equip</span>
<span style="font-size:13px;padding:6px 12px;border-radius:999px;border:1px solid {d['line']}">Career</span>
<span style="font-size:13px;padding:6px 12px;border-radius:999px;border:1px solid {d['line']}">Academy</span>
<span style="font-size:13px;padding:6px 12px;border-radius:999px;border:1px solid {d['line']}">Design</span>
<span style="font-size:13px;padding:6px 12px;border-radius:999px;border:1px solid {d['line']}">Build</span>
<span style="font-size:13px;padding:6px 12px;border-radius:999px;border:1px solid {d['line']}">Supply</span>
<span style="font-size:13px;padding:6px 12px;border-radius:999px;border:1px solid {d['line']}">Campus</span>
<span style="font-size:13px;padding:6px 12px;border-radius:999px;border:1px solid {d['line']}">Lab</span>
<span style="font-size:13px;padding:6px 12px;border-radius:999px;border:1px solid {d['line']}">Media</span>
</div>
</div>
</div>
</div>
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":{W},"height":{H}}}}}'>
class Component extends DCLogic {{
renderVals() {{
return {{}};
}}
}}
</script>
</body>
</html>
'''
for k,d in P.items():
    open(f"project/{k}.dc.html","w").write(board(k,d))
canvas={"v":3,"createdOnFiles":{"v":1,"at":"2026-12-17T13:05:00Z"},"title":"Wisal — Pistes d'identité visuelle","launch":{"view":"canvas"},"pages":[],
 "boards":{"Main.dc.html":{"x":0,"y":0,"w":W,"h":H,"title":"Piste A — Atlas"},
  "PisteB.dc.html":{"x":W+80,"y":0,"w":W,"h":H,"title":"Piste B — Zellige"},
  "PisteC.dc.html":{"x":2*(W+80),"y":0,"w":W,"h":H,"title":"Piste C — Clinique"}},
 "order":["Main.dc.html","PisteB.dc.html","PisteC.dc.html"],
 "notes":{"titre":{"x":0,"y":-300,"text":"Wisal — 3 pistes d'identité visuelle","kind":"title1","maxW":3*W+160}},"designSystems":[]}
json.dump(canvas,open("project/canvas.json","w"),ensure_ascii=False,indent=1)
