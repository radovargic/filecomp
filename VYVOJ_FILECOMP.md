# FileComp – história vývoja

Porovnávač dvoch textových súborov (v duchu Beyond Compare) s úplnou históriou úprav.
Vyvíja sa v tomto priečinku (`00_APPS/FILECOMP`) a potom sa pushuje na GitHub:
https://github.com/radovargic/filecomp (verejný, vetva `main`), web na GitHub Pages: https://radovargic.github.io/filecomp/ (repozitár založený 14. 12. 2026).
Push na `main` hneď nasadí web.
Postup rovnaký ako pri MDhist (`00_APPS/MDHIST`): statická webová stránka bez knižníc, UI po anglicky.

## Zadanie (14. 12. 2026, pôvodné slová)

> webová, má dva panely a porovnáva dva ľubovoľné textové súbory a vyznačuje rovnaké časti, pokúša sa párovať
> existujúce časti a vyznačuje v nich zmeny. Predstavujem si to niečo ako Beyond Compare. … v prostredí môžem
> aj presúvať/kopírovať riadky/časti z jednej verzie do druhej, alebo z druhej do prvej … A všetky manipulácie
> sú plne historizované, takže sa vždy viem vracať späť nech spravím čokoľvek. A to kým všetko neskončím a
> neodídem preč. A že plnú históriu úprav si viem pre istotu zachovať ako separátny súbor tiež.

Doplnené počas vývoja: súbory sa do panelov dostanú aj pretiahnutím (drop) na daný panel.

## v1.0 (14. 12. 2026)

- **Porovnanie** (`js/diff.js`): Myersov diff riadkov v lineárnej pamäti (delenie v strede ako diff-match-patch);
  v bloku zmien párovanie podobných riadkov dynamickým programovaním (Diceov koeficient dvojíc znakov, prah 0,4);
  zmeny v riadku po slovách; detekcia presunov – súvislý blok začínajúci rovnakým riadkom, môže obsahovať aj
  upravené riadky (podobnosť ≥ 0,6), a samostatné presunuté+upravené riadky.
  Testy: minimálnosť diffu proti LCS na náhodných dátach, konzistencia riadkov a blokov; 20 000 riadkov ~20 ms.
- **História** (`js/history.js`): strom krokov, každý krok = náhrada `{p, d, i}` na strane L/R, zmena mena/EOL
  alebo výmena strán. Undo/redo (redo ide po vetve, z ktorej sa prišlo), skok na ľubovoľný krok cez spoločného
  predka, overenie konzistencie (`verify`). Formát `.fchist` (JSON, version 1).
- **UI** (`js/app.js`): dva panely v jednej mriežke (synchronné posúvanie, zalamovanie dlhých riadkov),
  šrafované medzery, fialové presuny s odkazom na protiľahlý riadok, prehľadová lišta, režim „Only differences“.
  Úpravy: kopírovanie bloku →/←, výber riadkov (klik/Shift/ťahanie po číslach), Copy/Insert/Move na druhú stranu,
  posun ↑↓, mazanie, editácia riadku dvojklikom, vpisovanie do medzery, úprava celej strany v dialógu, výmena strán.
- **Súbory**: drop na ľavú/pravú polovicu (zvýrazní sa cieľový panel), dva súbory naraz, Open…, Save
  (Chrome/Edge zapíše späť do pôvodného súboru cez File System Access API, inak stiahnutie), zachová LF/CRLF.
- **Relácia** sa po každom kroku ukladá do IndexedDB (aj handle súborov) – zatvorenie karty nič nestratí.
- Spúšťač `FileComp.command` (python http.server na 127.0.0.1:8790, pevný port kvôli IndexedDB).

## v1.1 (15. 12. 2026)

Oprava prehľadovej lišty vpravo: pri vypnutom *Only differences* sa značky zmien v dlhom súbore kreslili navrchu, hoci boli na konci.
Príčina: bloky riadkov majú `content-visibility: auto`, preto sú pre riadky `offsetParent` a `offsetTop` sa počítal od začiatku bloku, nie súboru; v nevykreslených blokoch bol navyše 0.
Poloha sa teraz meria cez `getBoundingClientRect`, v nevykreslených blokoch sa odhadne z polohy a výšky bloku a lišta sa prepočíta, keď prehliadač blok vykreslí (`contentvisibilityautostatechange`).

## v1.2 (15. 12. 2026)

*Only differences* skryje všetky rovnaké riadky (doteraz nechávalo 3 riadky kontextu okolo každého rozdielu, takže v krátkych súboroch ako Example nezmizlo takmer nič).
Kontext sa dá zapnúť výberom vedľa tlačidla (0 / 1 / 3 / 5 riadkov, predvolene 0); výber sa ukazuje len pri zapnutom režime a pamätá sa v `opts.ctx`.

## Nápady na ďalej

- Ťahanie vybraných riadkov myšou na druhú stranu (drag & drop riadkov).
- Natívny macOS obal ako pri MDhist (otvorenie dvojice súborov z Findera, ukladanie priamo na disk aj v Safari).
- Porovnanie po znakoch pre dlhé riadky bez medzier; voľba citlivosti párovania.
- Porovnanie priečinkov.
- Pomenovanie krokov histórie (štítky), export rozdielov (patch / HTML report).
