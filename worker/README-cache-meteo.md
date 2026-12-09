# Cache météo partagé (Cloudflare Worker + Workers KV)

Garde les réponses Open-Meteo (climat, vent, pluies) et les resservira à tous les postes,
sans consommer le quota gratuit. Offre gratuite Cloudflare : 100 000 requêtes/jour,
1 Go de stockage KV (≈ 400 sites, séries compressées), sans carte bancaire.

## Installation (tableau de bord Cloudflare, ~5 min)

1. **Stockage** — Menu *Storage & Databases → Workers KV* → *Create* → nom `cache-meteo`.
2. **Worker** — Menu *Workers & Pages* → *Create* → *Worker* → modèle *Hello World* → nom `cache-meteo` → *Deploy*.
3. **Code** — *Edit code* → tout remplacer par le contenu de `cache-meteo.js` → *Deploy*.
4. **Liaison** — onglet *Settings → Bindings* → *Add* → *KV namespace* → nom de variable `KV`, espace `cache-meteo` → enregistrer.
5. **Vérifier** — ouvrir l'adresse du Worker (`https://cache-meteo.<compte>.workers.dev`) : la page doit afficher `{"service":"cache-meteo","stockage":"KV"}`.
6. **Site** — bouton *Cache météo partagé* (icône cylindre, en haut à droite) → coller l'adresse → *Enregistrer*. À faire une fois par appareil.

Variante R2 (10 Go) : même chose avec un compartiment R2 et une liaison nommée `R2`.
L'activation de R2 peut demander un moyen de paiement, même dans l'offre gratuite.

Le Worker n'accepte que les hôtes `*.open-meteo.com` et ne répond qu'au site
(`atelier-diagnostic.github.io`) depuis un navigateur.
