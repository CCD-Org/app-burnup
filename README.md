# app-burnup

Aplikacja **Atlassian Forge** zespolu **FRG**, budowana i wydawana przez platforme CI/CD (Story FRG-8).

**Burnup chart** - burnupy zapisywane i udostepniane jak filtry Jira.

- **Apps > Burnups** (`jira:globalPage`): "My burnups" i "Shared with me"; tworzenie, edycja, podglad, kopia, usuwanie
- **Udostepnianie**: prywatny (domyslnie), uzytkownicy, grupy, projekty (kto moze przegladac projekt), wszyscy.
  Zmieniac i usuwac moze tylko wlasciciel; inni moga skopiowac. Dane zawsze `asUser` - kazdy widzi tylko swoje zadania
- **Zakres**: wszystko pod wskazanym zadaniem (Epic, Initiative...) poziom po poziomie, opcjonalnie z sub-taskami
  i dodatkowym filtrem JQL; albo dowolny JQL
- **Miara**: liczba zadan, Story points (pierwsze wypelnione z "Story point estimate" / "Story Points") albo pole liczbowe;
  wartosc dla zadan bez estymacji do ustawienia (np. 1)
- **Linie**: Scope; Done = wybrane statusy zakonczenia; dodatkowe linie z zestawow statusow (np. "Delivered" =
  Ready for UAT Deployment, In UAT Test, Ready for PROD, Done); Ideal (do daty docelowej); Forecast (tempo Done z 4 tygodni)
- **Widget nowych dashboardow Jira** (`dashboards:widget`): pokazuje wybrany burnup tym widzom dashboardu, ktorym burnup
  jest udostepniony (FRG-58: ustawienia Share to jedyna bariera - w aplikacji i na kazdym dashboardzie); dzienne sumy
  liczone z dostepem aplikacji (same agregaty, bez kluczy i tytulow zadan)
- **Wykres** w stylu raportow wersji Jira: linie schodkowe, wypelnione pole Done, przerywane Ideal i Forecast, znaczniki Today / Target,
  tooltip; kolory i tryb ciemny z tokenow Atlassian. Statyczna aplikacja w `<Frame>` (`static/chart`), budowana `npm run build`
  (esbuild; skrypt `prepare` buduje ja automatycznie przy `npm ci` w CI i przy deploy platformy); widok tabeli z danymi

Jak liczone (`src/lib/burnup.js`):
- status zadania w kazdym dniu z historii zmian (`/changelog/bulkfetch`, pole status) - linia = zadania, ktorych status
  w danym dniu nalezy do zestawu; ponowne otwarcie zdejmuje zadanie z Done
- Scope(t) = zadania utworzone do dnia t; wartosci miary sa biezace - do pierwszej migawki (FRG-48)
- **Dzienne sumy (FRG-48, `src/lib/history.js`, `src/lib/job.js`)** - zaprojektowane pod darmowy limit Forge:
  - strona aplikacji liczy wykres **w przegladarce** (`requestJira` jako uzytkownik - bez kosztu funkcji); resolvery tylko
    czytaja / zapisuja burnupy; lista z indeksu (`index:*`), nie z odczytu kazdego burnupa
  - `hist:<id>` (~1 KB, spakowane): sumy linii na dzien (Scope, linie statusow, Done) jako schodki - dni bez zmian nie sa
    zapisywane; starsze niz 62 dni co tydzien, retencja 2 lata. Dni od pierwszej migawki biora zapisane sumy (zadania wyjete
    z zakresu zostaja w przeszlosci, zmiana estymacji nie zmienia przeszlosci); wczesniejsze - z historii zadan
  - `scheduledTrigger` raz dziennie -> kolejka `burnup-snapshots` -> konsument (900 s): biezace zadania **bez changelogu**
    (tylko dzisiejsze statusy) -> dzisiejsze sumy; `members:<id>` (klucz=wartosc) i `changes:<id>:<miesiac>` (dodane /
    usuniete / przeszacowane, pod FRG-49) zapisywane tylko przy zmianie. Pierwsza migawka (po zapisie, zmianie zakresu /
    miary / statusow / linii) raz odtwarza przeszlosc z changelogu. Wynik obciety (limit zadan / czasu) nie jest zapisywany
  - widget dashboardu rysuje z `hist:<id>` (zero wywolan Jira na wyswietlenie); gdy sumy starsze niz godzina, kolejkuje
    szybkie odswiezenie: jedno `approximate-count` zmian od ostatniej migawki (w zakresie JQL lub w projektach zakresu) -
    brak zmian = tylko czas; zmiany = dzisiejsze sumy od nowa
- **Pojemnosc**: `npm run capacity [-- --budget 1 --only small,medium]` - model zuzycia (kod aplikacji na syntetycznej Jira
  i liczacym KVS) vs darmowy limit; `test/capacity.test.mjs` pilnuje w CI: small w limicie, medium < $0.10/mies.
- **Poziomy hierarchii (FRG-59)**: edytor czyta hierarchie typow z Jira (`/issuetype`, `hierarchyLevel`: -1 sub-task,
  0 poziom story, 1 Epic, 2+ poziomy Premium np. Initiative) i pozwala wybrac liczone poziomy (domyslnie poziom story).
  Zakres pod zadaniem idzie przez pole `parent` do najnizszego liczonego poziomu (bez szukania ponizej); dla JQL poziomy
  filtruja wynik. Burnupy zapisane wczesniej licza wszystkie poziomy, dopoki wlasciciel nie zapisze ich z wyborem poziomow
- **Czas: zalogowany vs planowany (FRG-62)**: pod wykresem suma zalogowanej pracy (dni, domyslnie 8 h/dzien) zadania
  glownego i wszystkiego ponizej (takze Epiki - praca tam tez zuzywa budzet; bez sub-taskow w zakresie - czas
  zagregowany zgloszen, wiec praca na sub-taskach nie ginie i nie liczy sie podwojnie). Opcjonalne pole planowanego
  kosztu (dni): wartosc z zadania glownego, a gdy pusta - suma ponizej; % budzetu i "Over budget". Sumy zapisywane z
  dzienna migawka (widget, panel, Confluence), w Excelu i PowerPoincie; zmiana pola nie zeruje historii (`src/lib/time.js`)
- **Panel w widoku zgloszenia (FRG-61)**: `jira:issueContext` (panel Apps > Burnup; nic nie jest wywolywane przed kliknieciem "Show burnup" - issueGlance jest wycofywany i sie nie pokazywal) na zgloszeniu, ktore sledzi burnup (zadanie glowne
  zakresu). Widoczny tylko tam: warunek `jiraExpression` czyta app property `burnup-issues` ({KLUCZ: [id burnupow]}),
  zapisywana razem z indeksem - nic nie jest zapisywane w zgloszeniach, bez nowych scope'ow. Wykres z dziennych sum jak
  widget; tylko burnupy udostepnione widzowi, pozostale policzone ("not shared with you")
- **Makro Confluence (FRG-56)**: ta sama aplikacja z Confluence jako opcjonalnym produktem (`app.compatibility`).
  Forge storage jest osobny dla Jira i Confluence, wiec strona Jira trzyma kopie tego, co pokazuje makro, w Jira app
  properties (`/rest/forge/1/app/properties`, tylko asApp): nazwa, wlasciciel, udostepnienie, okres, dzienne sumy,
  ostatni baseline, notatki - bez kluczy zadan (`src/lib/mirror.js`). Kopia po kazdej zmianie i migawce; indeks dla
  wyboru w makrze raz dziennie i przy zmianach. Makro: wybor burnupa, "Live" albo "As of a date"; widz sprawdzany
  wobec udostepnienia jako aplikacja (grupy, uprawnienie Browse do udostepnionych projektow); anonimowi nic nie widza
- **Prosto domyslnie (FRG-60)**: edytor pokazuje tylko zadanie glowne, miare (zadania / story points), date docelowa
  i opcjonalna nazwe (pusta = klucz + tytul zadania). Reszta w "Advanced settings" z domyslnymi: poziom story, statusy
  z kategorii Done, bez linii statusow, cala historia; otwiera sie sama, gdy burnup ma inne ustawienia. Strona burnupa:
  4 kluczowe liczby (Done %, Remaining, Likely done by, szansa na termin), reszta pod "Show details"
- **MVP pod Marketplace (FRG-49..57)**:
  - dziennik zmian zakresu (FRG-49): `changes:<id>:<miesiac>` z dziennego joba; klucze z serwera, podsumowania w przegladarce
    jako uzytkownik (`/issue/bulkfetch`) - zmian zadan niewidocznych dla niego nie wypisujemy
  - baselines (FRG-50, do 5) i notatki (FRG-51, do 50) w samym burnupie (`src/lib/plan.js`) - zmienia tylko wlasciciel
  - Monte Carlo (FRG-52, `src/lib/forecast.js`): 2000 symulacji z 12 tygodni przepustowosci, deterministyczne; 50/85/95%
  - eksport Excel (FRG-55): przycisk w ramce wykresu, arkusze w `static/chart/src/sheets.js`, zapis bez bibliotek (`xlsx.js`)
  - eksport PowerPoint (FRG-54): `static/chart/src/pptx.js` - slajd z natywnym, edytowalnym wykresem (dane w osadzonym
    skoroszycie, os dat, Done jako obszar) i slajd z kluczowymi liczbami i notatkami; tylko dane wykresu, bez klucza zadan
  - licencja (FRG-57): `app.licensing.enabled`; `license.active === false` -> resolvery i widget odmawiaja, dzienny job
    pomija strone; brak obiektu licencji (development, free) = pelny dostep. Szkic listingu: `docs/marketplace-listing.md`
- os: co dzien do 62 dni, co tydzien do roku, dalej co 14 dni; okno maks. 2 lata; limit 5000 zadan / 20 s
- burnupy w Forge storage (`burnup:<id>`); scopes: `read:jira-work`, `read:jira-user`, `storage:app`

Srodowiska: TEST -> Forge `development`, UAT -> `staging`, PROD -> `production`; wszystkie na jednej stronie Jira.
Testy logiki: `npm test` (node --test).

Zasady repo jak w kazdym komponencie platformy: PR do `main` z kluczem Story/Bug w tytule, squash merge,
wydanie sterowane zadaniem Release w Jira (FRG).
