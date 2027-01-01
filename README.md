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
- **Widget nowych dashboardow Jira** (`dashboards:widget`): pokazuje wybrany burnup kazdemu, kto widzi dashboard, jesli wlasciciel zaznaczyl "Allow on dashboards" (Share); liczony z dostepem aplikacji, tylko sumy. Klasyczny gadzet usuniety (modul wycofywany 17.05.2027)
- **Wykres** w stylu raportow wersji Jira: linie schodkowe, wypelnione pole Done, przerywane Ideal i Forecast, znaczniki Today / Target,
  tooltip; kolory i tryb ciemny z tokenow Atlassian. Statyczna aplikacja w `<Frame>` (`static/chart`), budowana `npm run build`
  (esbuild; skrypt `prepare` buduje ja automatycznie przy `npm ci` w CI i przy deploy platformy); widok tabeli z danymi

Jak liczone (`src/lib/burnup.js`):
- status zadania w kazdym dniu z historii zmian (`/changelog/bulkfetch`, pole status) - linia = zadania, ktorych status
  w danym dniu nalezy do zestawu; ponowne otwarcie zdejmuje zadanie z Done
- Scope(t) = zadania utworzone do dnia t; wartosci miary sa biezace - do pierwszej migawki (FRG-48)
- **Migawki dzienne (FRG-48)**: `scheduledTrigger` raz dziennie -> kolejka `burnup-snapshots` -> konsument (900 s) liczy
  kazdy zapisany burnup z dostepem aplikacji i zapisuje ledger (`ledger:<id>:meta` + czesci < 180 KB): na zadanie okresy
  w zakresie, historia wartosci miary, os statusow. Od pierwszej migawki: zadania wyjete z zakresu zostaja w przeszlosci,
  dodane pozniej licza sie od dnia dodania, zmiana estymacji nie zmienia przeszlosci. Pierwsza migawka od razu po zapisie
  burnupa; zmiana zakresu / miary = nowa historia; wynik obciety (limit zadan / czasu) nie jest zapisywany; retencja 2 lata
- os: co dzien do 62 dni, co tydzien do roku, dalej co 14 dni; okno maks. 2 lata; limit 5000 zadan / 20 s
- burnupy w Forge storage (`burnup:<id>`); scopes: `read:jira-work`, `read:jira-user`, `storage:app`

Srodowiska: TEST -> Forge `development`, UAT -> `staging`, PROD -> `production`; wszystkie na jednej stronie Jira.
Testy logiki: `npm test` (node --test).

Zasady repo jak w kazdym komponencie platformy: PR do `main` z kluczem Story/Bug w tytule, squash merge,
wydanie sterowane zadaniem Release w Jira (FRG).
