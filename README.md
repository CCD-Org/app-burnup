# app-burnup

Aplikacja **Atlassian Forge** zespolu **FRG**, budowana i wydawana przez platforme CI/CD (Story FRG-8).

**Burnup chart** - uniwersalny wykres burnup dla dowolnego zakresu pracy wybranego przez JQL
(wersja, Epic, sprint, Release, filtr, kilka projektow naraz).

- **Gadzet dashboardu** Jira: konfiguracja (tytul, JQL, miara, daty) zapisana w gadzecie - mozna dodac wiele gadzetow
- **Strona projektu** (pasek boczny): JQL domyslnie = biezacy projekt, ustawienia tylko na czas ogladania
- **Miara**: liczba zadan, Original estimate (godziny) albo dowolne pole liczbowe (np. Story point estimate)
- **Linie**: Scope, Done, Ideal (do daty docelowej), Forecast (tempo z ostatnich 4 tygodni)
- **Podsumowanie**: zrobione / zakres, pozostalo, zmiana zakresu w oknie, tempo na tydzien, prognoza, On track / Behind target

Jak liczone (`src/lib/burnup.js`):
- Scope(t) = zadania utworzone do dnia t; Done(t) = zadania zakonczone do dnia t
  (data rozwiazania, a gdy jej brak - zmiana kategorii statusu na Done); otwarte ponownie = niezakonczone
- wartosci miary sa biezace (wyszukiwanie Jira nie zwraca historii estymacji); zadania usuniete z zakresu nie sa widoczne wstecz
- os: co dzien do 62 dni, co tydzien do roku, dalej co 14 dni; okno maks. 2 lata
- zapytania `asUser` - kazdy widzi tylko zadania, do ktorych ma dostep; jedyny scope: `read:jira-work`

Srodowiska: TEST -> Forge `development`, UAT -> `staging`, PROD -> `production`; wszystkie na jednej stronie Jira.
Testy logiki: `npm test` (node --test).

Zasady repo jak w kazdym komponencie platformy: PR do `main` z kluczem Story/Bug w tytule, squash merge,
wydanie sterowane zadaniem Release w Jira (FRG).
