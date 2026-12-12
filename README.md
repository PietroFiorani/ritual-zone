# Ritual Zone (WebApp / PWA)

WebApp per i fattorini di **Ritual Parma** per verificare zona di consegna, rimborso e calcolo serata (giri, km stradali, mance, consumo carburante e netto).

- **App online:** https://pietrofiorani.github.io/ritual-zone/
- **Installazione su iPhone:** apri il link in **Safari → Condividi → Aggiungi a schermata Home**.
- **Installazione su Android:** apri il link in **Chrome → Menu (⋮) → Aggiungi a schermata Home / Installa app**.

---

## Come ottenere e configurare la tua Google API Key

Ogni utente inserisce la propria chiave nelle **Impostazioni (⚙️)** dell'app: la chiave viene salvata **solo localmente sul dispositivo** (`localStorage`) e non viene mai inviata ad altri server.

### 1. Crea il progetto e abilita le API
1. Vai su [Google Cloud Console](https://console.cloud.google.com/google/maps-apis/credentials?utm_campaign=gmp_git_agentskills_v1) e accedi con il tuo account Google.
2. Crea un nuovo progetto (es. `Ritual Zone`) e collega un account di fatturazione.
   > **Nota sui costi:** l'app usa solo chiamate di livello **Essentials** (*Autocomplete* con Session Token, *Place Details* `id`/`formattedAddress`/`location` e *Routes* `distanceMeters`), che includono **10.000 chiamate gratis al mese** per SKU ([listino ufficiale](https://mapsplatform.google.com/pricing/?utm_campaign=gmp_git_agentskills_v1)).
3. Nel menu **API e servizi → Libreria**, abilita queste 3 API:
   - **Maps JavaScript API**
   - **Places API (New)**
   - **Routes API**

### 2. Crea e proteggi la chiave
1. Vai in **API e servizi → Credenziali → + Crea credenziali → Chiave API**.
2. Apri la chiave appena creata e imposta le restrizioni ([guida ufficiale](https://docs.cloud.google.com/api-keys/docs/add-restrictions-api-keys?utm_campaign=gmp_git_agentskills_v1)):
   - **Restrizioni applicazioni:** seleziona **Siti web (referrer HTTP)** e aggiungi:
     ```text
     https://pietrofiorani.github.io/ritual-zone/*
     ```
   - **Restrizioni API:** seleziona **Limita chiave** e spunta solo:
     - `Maps JavaScript API`
     - `Places API (New)`
     - `Routes API`
3. Salva le modifiche (attendi 1–2 minuti che la modifica si propaghi).

### 3. Imposta un tetto giornaliero di sicurezza (consigliato)
Per avere la certezza di restare sempre a **0 €**:
1. In **API e servizi → API abilitate**, apri **Places API (New)** → scheda **Quote e limiti di sistema**.
2. Imposta un limite giornaliero (es. **250 richieste/giorno**: 250 × 30 = 7.500/mese max, sotto le 10.000 gratuite).
3. Ripeti la stessa operazione per **Routes API**.

### 4. Inserisci la chiave nell'app
1. Apri https://pietrofiorani.github.io/ritual-zone/.
2. Tocca l'icona **Impostazioni (⚙️)** in alto a destra.
3. Incolla la chiave nel campo **Google Maps JavaScript API Key** e premi **Salva**.

---

## Solo per test rapidi senza billing (Maps Demo Key)
Se vuoi solo provare l'app prima di configurare Google Cloud, puoi generare una **Maps Demo Key** temporanea da [mapsplatform.google.com/maps-demo-key](https://mapsplatform.google.com/maps-demo-key?utm_campaign=gmp_git_agentskills_v1) (ha un limite giornaliero fisso e non va usata per i turni quotidiani).

---

*Uso soggetto ai [Google Maps Platform Terms of Service](https://cloud.google.com/maps-platform/terms?utm_campaign=gmp_git_agentskills_v1).*
