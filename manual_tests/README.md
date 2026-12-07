# Manuelle Tests — local-vault

Anleitung für Menschen am Gerät, ohne Entwicklerwissen. Ergänzt die automatischen Tests.

## Stand

Der verschlüsselte Speicher ist automatisch getestet (Verschlüsselung, Regeln, Präfix, Texte). Nur
auf einem Gerät prüfbar ist:

- Gerätschlüssel und Daten bleiben nach dem Neuladen erhalten (IndexedDB).
- Der Gerätschlüssel lässt sich in iOS Safari und als Home-Bildschirm-App speichern; nach 7 Tagen
  ohne Nutzung löscht Safari den Speicher (Daten und Schlüssel gehen zusammen verloren).
- Die Passwort-Ableitung dauert auf einem Handy etwa eine Sekunde.
- Nach 5 Minuten im Hintergrund verlangt die App wieder das Passwort (Neuladen).
- „Start anew“ (Standardtext; hat die App eigene Texte, deren `startAnewButton`): die zweistufige Rückfrage erscheint auf der Seite (Ja/Nein, kein Browser-Dialog), danach lädt die Seite neu und ist leer.

Die Testfälle stehen unten. Sie laufen in einer Beispiel-App, die das Paket einbindet; jede App, die
das Paket nutzt, wiederholt sie nach der Einbindung auf einem Gerät, nur mit erfundenen Daten.

## Testfälle

Jeder Fall: Voraussetzung, Schritte, Erwartung, Ergebnisfeld. Ergebnis mit Datum, Gerät/Browser und Kürzel eintragen.

### T1 Schlüssel überlebt das Neuladen

**Voraussetzung:** Die App ist geöffnet, ohne App-Sperre, mit einem gespeicherten Testwert.

**Schritte:**

1. Testwert in der App speichern (z. B. „Test 1“).
2. Seite neu laden (Pull-to-refresh bzw. F5).
3. Browser ganz schließen, neu öffnen, App aufrufen.

**Erwartung:** Nach jedem Schritt öffnet die App ohne Passwort und zeigt „Test 1“; keine Fehlermeldung.

**Ergebnis:** ☐ bestanden ☐ fehlgeschlagen — Datum: ______ Gerät/Browser: ______ Kürzel: ____
Notizen: ______________________________

### T2 iOS Safari und Home-Bildschirm-App

**Voraussetzung:** iPhone/iPad mit iOS Safari; App ist als Testseite erreichbar.

**Schritte:**

1. In Safari (Tab) die App öffnen, Testwert speichern, neu laden.
2. Über Teilen → „Zum Home-Bildschirm“ als App ablegen, öffnen, Testwert speichern.
3. App schließen (aus dem App-Wechsler wischen), neu öffnen.
4. Hinweis: Home-Bildschirm-App und Safari-Tab haben getrennten Speicher; das ist erwartet, kein Fehler.

**Erwartung:** In beiden Fällen bleibt der Wert erhalten und die App öffnet ohne Fehler. Nach 7 Tagen ohne Nutzung kann Safari alles löschen (Daten und Schlüssel zusammen): dann beginnt die App leer, ohne Fehlermeldung, oder zeigt „Start anew“.

**Ergebnis:** ☐ bestanden ☐ fehlgeschlagen — Datum: ______ Gerät/Browser: ______ Kürzel: ____
Notizen: ______________________________

### T3 Dauer der Passwort-Ableitung

**Voraussetzung:** App-Sperre ist ausgeschaltet; Handy als Messgerät, Stoppuhr bereit.

**Schritte:**

1. App-Sperre mit einem Testpasswort einschalten; Zeit von „Einschalten“ bis zur Bestätigung stoppen.
2. Sperren (Neuladen), Passwort eingeben; Zeit von „Entsperren“ bis zur geöffneten App stoppen.
3. Auf einem älteren und einem neuen Gerät wiederholen.

**Erwartung:** Etwa eine Sekunde; deutlich über 3 Sekunden oder eine eingefrorene Anzeige ist ein Fehler. Das Gerät und die gemessene Zeit eintragen.

**Ergebnis:** ☐ bestanden ☐ fehlgeschlagen — Datum: ______ Gerät/Browser: ______ Kürzel: ____
Notizen: ______________________________

### T4 Erneute Sperre nach 5 Minuten

**Voraussetzung:** App-Sperre ist eingeschaltet und entsperrt.

**Schritte:**

1. App in den Hintergrund legen (anderer Tab/App) und 4 Minuten warten, zurückkehren.
2. Erneut in den Hintergrund legen und 6 Minuten warten, zurückkehren.

**Erwartung:** Nach 4 Minuten ist die App noch offen. Nach 6 Minuten lädt die Seite neu und verlangt das Passwort; vorher Geöffnetes ist nicht mehr sichtbar.

**Ergebnis:** ☐ bestanden ☐ fehlgeschlagen — Datum: ______ Gerät/Browser: ______ Kürzel: ____
Notizen: ______________________________

### T5 „Start anew“ mit Rückfrage (zweistufig auf der Seite)

**Voraussetzung:** Gesperrte App (Passwort „vergessen“) mit Testdaten.

**Schritte:**

1. Auf dem Sperrbildschirm „Start anew“ tippen (Standardtext; hat die App eigene Texte, deren `startAnewButton`).
2. Auf der Seite erscheint die Frage mit zwei Schaltflächen (Standardtexte „Yes, discard it“ und „No, keep it“); „No, keep it“ tippen.
3. Erneut „Start anew“ tippen und „Yes, discard it“ tippen.

**Erwartung:** „No, keep it“ ändert nichts (Sperrbildschirm mit dem Button „Start anew“ bleibt, Daten unberührt). „Yes, discard it“: Seite lädt neu, App ist leer und ohne Passwort offen, Testdaten und Blobs sind weg. Dasselbe vom Fehlerbildschirm eines unlesbaren Slots aus prüfen, falls erreichbar. Bei fehlendem `crypto.subtle`/IndexedDB und bei einem vorübergehenden Startfehler erscheint die Karte gerade nicht (siehe T13, T14).

**Ergebnis:** ☐ bestanden ☐ fehlgeschlagen — Datum: ______ Gerät/Browser: ______ Kürzel: ____
Notizen: ______________________________

### T6 Users-Modus: Einrichtung und Login

**Voraussetzung:** App mit `mode: 'users'`, frischer Speicher (Seitendaten gelöscht).

**Schritte:**

1. Erster Start: Einrichtung erscheint; Benutzer „anna“ und Passphrase anlegen (zuerst mit zu kurzer Passphrase, dann mit abweichender Wiederholung, dann korrekt).
2. Neu laden: Login erscheint, Benutzer „anna“ ist vorbelegt.
3. Falsche Passphrase eingeben, dann die richtige.
4. Zweiten Benutzer anlegen (die App muss das anbieten), abmelden, mit ihm anmelden.

**Erwartung:** Kurze/abweichende Passphrase wird mit Meldung abgelehnt (Feld wird als fehlerhaft angesagt). Falsche Passphrase: „Wrong user or passphrase.“ (Standardtext `wrongLogin`, bei eigenen Texten deren Wortlaut), Feld leer; richtige öffnet die App. Beide Benutzer sehen dieselben Daten.

**Ergebnis:** ☐ bestanden ☐ fehlgeschlagen — Datum: ______ Gerät/Browser: ______ Kürzel: ____
Notizen: ______________________________

### T7 Speicher voll bei großen Blobs

**Voraussetzung:** Beispiel-App kann große Dateien als Blob speichern; Anzeige von `storageEstimate()` verfügbar.

**Schritte:**

1. Wiederholt Dateien von etwa 50 MB speichern, bis der Speicher voll ist (auf dem Handy mit wenig freiem Platz).
2. Fehlermeldung lesen.
3. Die App neu laden und die zuletzt erfolgreich gespeicherten Dateien öffnen.
4. `sweepBlobs()` ausführen (oder die App neu starten) und den Speicher vergleichen.

**Erwartung:** Der volle Speicher erscheint als verständliche Fehlermeldung (`isQuotaError`), nie still. Der fehlgeschlagene Blob ist nicht sichtbar, der alte Inhalt bleibt lesbar, frühere Dateien öffnen. Nach dem Sweep werden verwaiste Blöcke freigegeben. Gerät, Browser und erreichte Größe eintragen.

**Ergebnis:** ☐ bestanden ☐ fehlgeschlagen — Datum: ______ Gerät/Browser: ______ Kürzel: ____
Notizen: ______________________________

### T8 IndexedDB Version 1 → 2 mit zweitem Tab

**Voraussetzung:** Ein Browser mit einer App-Version, die noch die alte Paketversion (Datenbank Version 1) nutzt und Testdaten enthält; zweiter Tab derselben App offen.

**Schritte:**

1. Tab A mit der alten Version laden, Testdaten speichern, Tab A offen lassen.
2. Neue App-Version in Tab B laden (löst das Upgrade aus).
3. Tab A schließen; Tab B neu laden.
4. Alles in einem Tab wiederholen (Tab zu, dann neue Version laden).

**Erwartung:** Mit offenem alten Tab meldet die neue Version „blockiert“ (Text `vaultBlocked`) statt ewig zu warten; nach dem Schließen des alten Tabs öffnet sie, Schlüssel und Testdaten sind erhalten. Die alte Version lässt sich danach nicht mehr öffnen (bekannte Einschränkung).

**Ergebnis:** ☐ bestanden ☐ fehlgeschlagen — Datum: ______ Gerät/Browser: ______ Kürzel: ____
Notizen: ______________________________

### T9 Zwei Tabs: `onExternalChange`

**Voraussetzung:** App mit `onExternalChange`-Hinweis (z. B. Meldung und `close()`), Users-Modus oder App-Sperre; Browser mit `BroadcastChannel`.

**Schritte:**

1. Dieselbe App in Tab A und Tab B öffnen und entsperren.
2. In Tab B ein Passwort ändern (oder Benutzer hinzufügen/entfernen); Tab A beobachten.
3. In Tab B „Start anew“ ausführen; Tab A beobachten.
4. Tab A in den Hintergrund legen (nicht schließen), in Tab B etwas ändern, danach Tab A öffnen: der Hinweis ist schon da. Dann in Tab B die App neu starten, ohne dass Tab A schon geöffnet ist: einen dritten Tab C erst nach der Änderung in Tab B öffnen und prüfen, dass er den neuen Stand ohne Hinweis liest.

**Erwartung:** Tab A meldet die Änderung beziehungsweise das Neubeginnen (die Instanz schließt sich nicht von selbst; die App zeigt den Hinweis, schließt und lädt neu). Tab B (der Absender) bekommt keine eigene Meldung. Ein Tab im Hintergrund hört weiter und zeigt den Hinweis; nur ein noch nicht gestarteter Tab (Tab C) hört frühere Änderungen nicht und liest beim Start den neuen Stand.

**Ergebnis:** ☐ bestanden ☐ fehlgeschlagen — Datum: ______ Gerät/Browser: ______ Kürzel: ____
Notizen: ______________________________

### T10 Fehlerbanner und Sperr-Einstellungen (Oberfläche)

**Voraussetzung:** Offene App mit `LockSettings`; Bildschirmleser (VoiceOver/TalkBack) bereit, dazu einmal Dunkelmodus.

**Schritte:**

1. Mit eingeschalteter App-Sperre eine zu kurze neue Passphrase eingeben und „Passwort ändern“ tippen, nachdem zuvor eine Änderung gelungen war.
2. Einen Speicherfehler auslösen (z. B. Speicher voll), sodass das Fehlerbanner erscheint.
3. Gleiches im Dunkelmodus ansehen.

**Erwartung:** Die Erfolgsmeldung verschwindet, sobald die Ablehnung erscheint (nie beide zugleich). Der Bildschirmleser liest jede Fehlerzeile einmal vor, nicht doppelt. Fehlertext ist in Hell und Dunkel gut lesbar, erkennbar am roten Balken; fehlerhafte Felder werden als „ungültig“ angesagt.

**Ergebnis:** ☐ bestanden ☐ fehlgeschlagen — Datum: ______ Gerät/Browser: ______ Kürzel: ____
Notizen: ______________________________

### T11 `close()` sperrt ohne Neuladen

**Voraussetzung:** App mit einer Schaltfläche oder einem Aufruf für `close()`, App-Sperre an oder Users-Modus; ein gespeicherter Testwert.

**Schritte:**

1. Neuen Testwert eingeben und sofort `close()` auslösen (ohne vorher zu warten).
2. Ohne die Seite neu zu laden versuchen, etwas zu lesen oder zu speichern.
3. Mit Passwort (`unlock`) beziehungsweise Benutzer und Passphrase (`loginUser`) wieder öffnen.

**Erwartung:** Nach `close()` schlagen Lesen und Schreiben mit einem Fehler fehl, es erscheinen keine Daten. Der Wert aus Schritt 1 ist nach dem Öffnen vorhanden (nichts ging verloren). Die Seite wurde nicht neu geladen; ein falsches Passwort wird abgelehnt.

**Ergebnis:** ☐ bestanden ☐ fehlgeschlagen — Datum: ______ Gerät/Browser: ______ Kürzel: ____
Notizen: ______________________________

### T12 `sweepBlobs()` räumt nur Verwaistes ab

**Voraussetzung:** App mit großen Blobs (T7), ein gültiger Blob gespeichert; ein zweiter Blob, dessen Schreiben mitten im Vorgang abgebrochen wurde (Tab während des Schreibens schließen).

**Schritte:**

1. Belegten Speicher notieren (z. B. über die Speicheranzeige der App).
2. `sweepBlobs()` beim Start aufrufen, bei nur einem offenen Tab.
3. Speicher erneut ansehen und beide Blobs lesen.

**Erwartung:** Der gültige Blob ist unverändert lesbar. Der Speicher sinkt um die Reste des abgebrochenen Schreibens. Läuft gleichzeitig ein Schreibvorgang in einem anderen Tab, wird dessen Blob nicht beschädigt.

**Ergebnis:** ☐ bestanden ☐ fehlgeschlagen — Datum: ______ Gerät/Browser: ______ Kürzel: ____
Notizen: ______________________________

### T13 Gate: „Try again“ bei vorübergehendem Startfehler

**Voraussetzung:** App mit `VaultGate`; ein Startfehler mit `reason: 'transient'` ist nur schwer von Hand auszulösen (Schlüssel ändern sich während des Starts, etwa in einem zweiten Tab: dort Passwort ändern oder „Start anew“, während der erste Tab startet). Gelingt das nicht, den Fall in der App mit einem Testaufbau prüfen.

**Schritte:**

1. Den vorübergehenden Startfehler auslösen; die Fehlerkarte erscheint.
2. „Try again“ tippen (Standardtext; hat die App eigene Texte, deren `retry`).

**Erwartung:** Die Fehlerkarte zeigt „Try again“, aber weder „Start anew“ noch den Hinweistext zu verlorenen Daten. „Try again“ startet den Tresor neu (Sperrbildschirm oder offene App); es gehen keine Daten verloren.

**Ergebnis:** ☐ bestanden ☐ fehlgeschlagen — Datum: ______ Gerät/Browser: ______ Kürzel: ____
Notizen: ______________________________

### T14 Gate: keine „Start anew“-Karte ohne `crypto.subtle` oder IndexedDB

**Voraussetzung:** App über eine unsichere Adresse (http, nicht localhost) geöffnet, sodass `crypto.subtle` fehlt; oder eine Umgebung, in der das Objekt `indexedDB` ganz fehlt (selten; zum Beispiel per Entwicklerwerkzeug oder Testaufbau entfernt). Ein Browser, dessen IndexedDB nur einen Fehler meldet (zum Beispiel manche privaten Fenster), gehört nicht hierher: das Paket meldet `storageUnavailable` nur, wenn `indexedDB` fehlt oder die Anfrage ohne Fehlerobjekt scheitert.

**Schritte:**

1. Die App öffnen.

**Erwartung:** Die Fehlerkarte nennt den Grund (Verschlüsselung beziehungsweise IndexedDB nicht verfügbar). Es gibt weder „Start anew“ noch „Try again“ noch den Hinweistext zu unlesbaren Daten: die Daten sind nicht betroffen, ein Verwerfen würde nichts beheben. Meldet IndexedDB dagegen einen echten Fehler (kein `reason`), zeigt die Fehlerkarte den Text `storageUnreachable` samt Hinweis und „Start anew“ wie bei einem Daten- oder Schlüsselproblem; das ist so gewollt und hier nicht der Prüfgegenstand.

**Ergebnis:** ☐ bestanden ☐ fehlgeschlagen — Datum: ______ Gerät/Browser: ______ Kürzel: ____
Notizen: ______________________________

### T15 Gate: Ausweg bei `configuration` (neuere Version, falscher Modus)

**Voraussetzung:** Beispiel-App mit `VaultGate` und einigen gespeicherten Testwerten; Entwicklerwerkzeuge des Browsers verfügbar. Fehlerzustand herstellen: in IndexedDB `<prefix>-vault`, Speicher `vault`, den Eintrag so ändern, dass der Marker auf `…-vault-bundle:2` endet (oder die App im anderen `mode` starten).

**Schritte:**

1. Die App neu laden: die Fehlerkarte erscheint.
2. Ausweg A: Die Paketversion der App aktualisieren (bzw. den `mode` richtigstellen) und neu laden.
3. Ausweg B (Marker manipuliert oder hängengeblieben): in den Entwicklerwerkzeugen die IndexedDB `<prefix>-vault` und die localStorage-Einträge `<prefix>-…` löschen, neu laden.
4. Ausweg C (nur wenn die App eine eigene Schaltfläche mit `vault.startAnew()` hat): Schaltfläche nach Rückfrage tippen, Seite neu laden.

**Erwartung:** Die Fehlerkarte nennt die Meldung (neuere Version bzw. anderer Modus), ohne „Start anew“ und ohne „Try again“. Nach A öffnen die Daten wieder. Nach B oder C beginnt die App leer (Einrichtung bzw. offene App ohne Testwerte), ohne Fehlerkarte.

**Ergebnis:** ☐ bestanden ☐ fehlgeschlagen — Datum: ______ Gerät/Browser: ______ Kürzel: ____
Notizen: ______________________________

## Umgebung

Pro Durchlauf eintragen: Gerät, Betriebssystem, Browser und Version, Paketversion (Commit oder Tag), Beispiel-App.
