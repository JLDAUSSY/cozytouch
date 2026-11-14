# ❄️ Cozytouch Antigel Intelligent (PWA)

Application web progressive (PWA) et moteur d'automatisation autonome pour radiateurs et systèmes de chauffage connectés **Atlantic / Thermor / Sauter (Cozytouch)**.

## 🎯 Fonctionnalités

1. **Cycle de vérification tous les 2 jours** (paramétrable : 1, 2 ou 3 jours).
2. **Détection du seuil de gel** : Si la température mesurée par un radiateur sélectionné est **inférieure à 4 °C** (seuil ajustable au demi-degré près).
3. **Chauffe nocturne différée** : Déclenchement automatique pendant la nuit qui suit (ex: à 03h00 du matin) pendant une durée de **$m$ heures** (réglable).
4. **Extinction sécurisée** : Remise automatique en mode Hors-gel / Éco une fois les $m$ heures écoulées.
5. **Sélection individuelle des radiateurs** : Liste cochable de vos radiateurs découverts via l'API Cozytouch avec leur température en temps réel.
6. **Actions manuelles rapides** : Relevé immédiat, test de chauffe minuté (5 min), ou arrêt forcé d'urgence.
7. **PWA Mobile** : S'installe directement sur l'écran d'accueil d'un smartphone Android ou iOS comme une vraie application sans passer par le Play Store.

---

## 🚀 Déploiement 100 % Gratuit (Cloud Render.com)

Pour faire tourner le serveur 24h/24 gratuitement sans laisser votre ordinateur allumé :

### Étape 1 : Mettre le code sur GitHub
1. Créez un dépôt privé ou public sur [GitHub](https://github.com).
2. Poussez ce dossier `cozytouch-pwa` sur votre dépôt GitHub.

### Étape 2 : Déployer sur Render.com
1. Connectez-vous sur [Render.com](https://render.com) (inscription gratuite).
2. Cliquez sur **New +** > **Web Service**.
3. Liez votre dépôt GitHub `cozytouch-pwa`.
4. Configurez :
   * **Runtime** : `Python 3`
   * **Build Command** : `pip install -r requirements.txt`
   * **Start Command** : `uvicorn app:app --host 0.0.0.0 --port $PORT`
   * **Instance Type** : `Free`
5. Cliquez sur **Create Web Service**. Au bout de 2 minutes, votre application est en ligne avec une adresse HTTPS (ex: `https://mon-cozytouch.onrender.com`).

### Étape 3 : Empêcher le serveur gratuit de s'endormir (24h/24)
Sur l'offre gratuite de Render, le serveur s'endort après 15 minutes d'inactivité. Pour qu'il surveille vos radiateurs en continu 24h/24 sans interruption :
1. Créez un compte gratuit sur [UptimeRobot](https://uptimerobot.com) ou [cron-job.org](https://cron-job.org).
2. Créez un nouveau moniteur :
   * **URL** : `https://mon-cozytouch.onrender.com/health`
   * **Intervalle** : Toutes les **10 minutes**
3. C'est tout ! Le serveur reste éveillé 24h/24 en tâche de fond gratuitement.

---

## 📱 Installation sur votre Smartphone (PWA)

1. Ouvrez l'adresse de votre application (ex: `https://mon-cozytouch.onrender.com`) dans **Google Chrome** sur Android (ou **Safari** sur iPhone).
2. Sur Android : Appuyez sur le menu (les 3 points en haut à droite) puis sur **« Installer l'application »** ou **« Ajouter à l'écran d'accueil »**.
3. Sur iPhone : Appuyez sur l'icône de partage puis **« Sur l'écran d'accueil »**.
4. L'application s'ouvre désormais en plein écran comme une application native !

---

## 💻 Test en Local sur votre machine

Si vous souhaitez le tester ou le faire tourner sur votre PC :

```bash
# 1. Installer les dépendances
pip install -r requirements.txt

# 2. Démarrer le serveur
python app.py
```

Ouvrez ensuite votre navigateur sur `http://localhost:8000`.
