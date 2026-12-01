# tests/repo-code-imports-only-inside-the-repository.law.test.ts

Every tracked file under server/src, server/scripts and scripts/ imports by a package name or a relative path that stays inside the checkout; never an absolute path, a file: URL or a relative path that climbs out (a Horse replay that imported another lane's checkout by absolute path graded the wrong code and read 0 fixed / 0 newly wrong). Record: docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, Process P5.
