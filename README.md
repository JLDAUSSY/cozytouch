# ❄️ Cozytouch Antigel & EDF Tempo (PWA)

Application web progressive (PWA) et moteur d'automatisation autonome pour radiateurs connectés **Atlantic / Thermor / Sauter (Cozytouch)** avec gestion **EDF Tempo**, persistance **Supabase** et alertes push **ntfy.sh**.

## 🎯 Règles implémentées

1. **Interrogation à 23h00 (heure de Paris, paramétrable tous les $n$ jours)** :
   * Lecture rapide des températures (sans allumer les radiateurs) pour : `1er Ch à la mée`, `1er Ch légende hirondelles`, `RdC Ch verger` et `RdC Cuisine`.
   * Stockage immédiat de la ligne dans le tableau **Supabase** (`temperature_logs`), consultable dans la PWA et exportable en **CSV**.
2. **Seuil ≤ 3 °C & Vérification EDF Tempo** :
   * Si l'API Tempo ne répond pas : **2 réessais à 5 minutes d'intervalle**. Si toujours sans réponse, attente jusqu'au lendemain ; après **2 jours consécutifs d'échec**, envoi d'une notification **ntfy**.
   * Si le jour **n'est pas Rouge** (Bleu ou Blanc) : allumage du/des radiateur(s) concerné(s) en mode **Éco** de **23h00 à 06h00** le lendemain, puis **extinction complète (`off`)**.
   * Si le jour **est Rouge** et qu'une pièce descend à **≤ 1 °C** : envoi d'une alerte **ntfy** proposant d'allumer manuellement depuis la PWA.

---

## 🛠️ Configuration Supabase (100 % gratuit)

1. Créez un projet gratuit sur [supabase.com](https://supabase.com).
2. Ouvrez **SQL Editor > New query**, collez le contenu de `supabase_schema.sql` et cliquez sur **Run**.
3. Récupérez dans **Project Settings > API** :
   * `SUPABASE_URL`
   * `SUPABASE_KEY` (la clé `service_role`)

---

## 🔔 Configuration ntfy (Notifications push légères)

1. Installez l'application gratuite **ntfy** sur votre smartphone (Android / iOS).
2. Dans l'appli, appuyez sur **+** et abonnez-vous à un nom de sujet secret (ex: `cozytouch-jld-8492`).
3. Renseignez ce même nom dans `NTFY_TOPIC` (sur Render ou dans les paramètres de la PWA).

---

## 🚀 Variables d'environnement sur Render

Dans votre service Render (**Environment**), ajoutez :

* `SUPABASE_URL` : URL de votre projet Supabase
* `SUPABASE_KEY` : Clé `service_role` Supabase
* `NTFY_TOPIC` : Votre sujet secret ntfy
* `PWA_URL` : L'URL de votre service Render (ex: `https://cozytouch-xxxx.onrender.com`)
* *(Optionnel)* `COZYTOUCH_EMAIL` et `COZYTOUCH_PASSWORD`

N'oubliez pas de créer un moniteur gratuit toutes les 10 min sur `https://votre-app.onrender.com/health` via **UptimeRobot** ou **cron-job.org** pour éviter que l'instance gratuite Render ne s'endorme.
