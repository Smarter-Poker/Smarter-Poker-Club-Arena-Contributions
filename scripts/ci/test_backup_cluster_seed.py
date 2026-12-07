"""Exercise the real seed selection SQL without production or PostgreSQL access."""
import contextlib
import csv
import importlib.util
import io
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch


class CashClusterSeed(unittest.TestCase):
    def test_required_human_created_clusters_survive_without_human_profiles(self):
        source = Path(__file__).resolve().parents[2] / 'server/standby/seed-extract.py'
        spec = importlib.util.spec_from_file_location('seed_cluster_regression', source)
        seed = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(seed)
        human, horse, cluster = ('00000000-0000-0000-0000-%012d' % i for i in (1, 2, 3))
        with sqlite3.connect(':memory:', check_same_thread=False) as db, tempfile.TemporaryDirectory() as folder:
            db.executescript("""
                attach ':memory:' as public;
                attach ':memory:' as auth;
                create table public.profiles(id text, is_horse boolean, display_name text);
                create table public.cash_games(id text, created_by text);
                create table public.tables(id text, cluster_id text, tournament_id text, status text);
                create table auth.users(id text, aud text, role text, created_at text, email text);
            """)
            db.executemany('insert into public.profiles values(?,?,?)',
                           [(human, False, 'Private Human Name'), (horse, True, 'Horse')])
            db.execute('insert into public.cash_games values(?,?)', (cluster, human))
            db.execute("insert into public.tables values('cash-table',?,null,'running')", (cluster,))
            db.executemany('insert into auth.users values(?,?,?,?,?)',
                           [(human, 'authenticated', 'authenticated', '2026-11-08', 'private@example.invalid'),
                            (horse, 'authenticated', 'authenticated', '2026-11-08', 'horse@example.invalid')])

            def query(sql):
                if 'pg_total_relation_size' in sql:
                    return [['public', table, '1', '20000'] for table in ('profiles', 'cash_games', 'tables')]
                if 'from pg_constraint' in sql:
                    return [['public', 'cash_games', 'created_by']]
                if 'information_schema.columns' in sql:
                    return []
                return [[str(value) for value in row] for row in db.execute(sql)]

            def export(sql, path):
                cursor = db.execute(sql)
                with open(path, 'w', newline='') as output:
                    writer = csv.writer(output)
                    writer.writerow([column[0] for column in cursor.description])
                    writer.writerows(cursor.fetchall())

            def export_together(exports):
                for sql, path in exports:
                    export(sql, path)

            with patch.object(seed, 'OUT', folder), patch.object(seed, 'q', side_effect=query), \
                 patch.object(seed, 'copy_out', side_effect=export), \
                 patch.object(seed, 'copy_out_together', side_effect=export_together), \
                 contextlib.redirect_stdout(io.StringIO()):
                seed.main()

            def rows(name):
                path = Path(folder, name + '.csv')
                if not path.exists():
                    return []
                with path.open(newline='') as data:
                    return list(csv.DictReader(data))

            references = {row['cluster_id'] for row in rows('public.tables') if row['cluster_id']}
            parents = {row['id'] for row in rows('public.cash_games')}
            self.assertEqual(references, {cluster})
            self.assertTrue(references <= parents, 'exported cash tables must retain their cluster parents')
            self.assertEqual({row['id'] for row in rows('public.profiles')}, {horse})
            self.assertEqual({row['id'] for row in rows('auth.users')}, {horse})
            for path in Path(folder).glob('*.csv'):
                self.assertNotIn('Private Human Name', path.read_text())
                self.assertNotIn('private@example.invalid', path.read_text())

    def test_cash_table_created_during_export_keeps_its_cluster_parent(self):
        """Run 42567430772: nine cash tables and their new cash_games parents were
        created at 05:43:13Z, after the parents were read and before the tables
        were read. The copy then held tables whose cluster_id had no parent."""
        source = Path(__file__).resolve().parents[2] / 'server/standby/seed-extract.py'
        spec = importlib.util.spec_from_file_location('seed_cluster_race_regression', source)
        seed = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(seed)
        old, new = '00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000012'
        with sqlite3.connect(':memory:', check_same_thread=False) as db, tempfile.TemporaryDirectory() as folder:
            db.executescript("""
                attach ':memory:' as public;
                attach ':memory:' as auth;
                create table public.profiles(id text, is_horse boolean);
                create table public.cash_games(id text);
                create table public.tables(id text, cluster_id text, tournament_id text, status text);
                create table auth.users(id text, aud text, role text, created_at text);
            """)
            db.execute('insert into public.cash_games values(?)', (old,))
            db.execute("insert into public.tables values('old-table',?,null,'running')", (old,))
            created = []

            def query(sql):
                if 'pg_total_relation_size' in sql:
                    return [['public', table, '1', '20000'] for table in ('profiles', 'cash_games', 'tables')]
                if 'from pg_constraint' in sql or 'information_schema.columns' in sql:
                    return []
                return [[str(value) for value in row] for row in db.execute(sql)]

            parents_read = threading.Event()

            def export(sql, path):
                name = Path(path).name
                if name == 'public.tables.csv':
                    # As in production, a concurrent reader reaches tables only
                    # after the parents were read (bounded for a sequential one).
                    parents_read.wait(1)
                cursor = db.execute(sql)
                with open(path, 'w', newline='') as output:
                    writer = csv.writer(output)
                    writer.writerow([column[0] for column in cursor.description])
                    writer.writerows(cursor.fetchall())
                if name == 'public.cash_games.csv':
                    # Production opens a new board (parent and table together)
                    # while the export is in flight.
                    created.append(True)
                    db.execute('insert into public.cash_games values(?)', (new,))
                    db.execute("insert into public.tables values('new-table',?,null,'waiting')", (new,))
                    parents_read.set()

            def export_together(exports):
                for sql, path in exports:
                    export(sql, path)

            with patch.object(seed, 'OUT', folder), patch.object(seed, 'q', side_effect=query), \
                 patch.object(seed, 'copy_out', side_effect=export), \
                 patch.object(seed, 'copy_out_together', side_effect=export_together), \
                 contextlib.redirect_stdout(io.StringIO()):
                seed.main()

            def rows(name):
                with Path(folder, name + '.csv').open(newline='') as data:
                    return list(csv.DictReader(data))

            references = {row['cluster_id'] for row in rows('public.tables') if row['cluster_id']}
            parents = {row['id'] for row in rows('public.cash_games')}
            self.assertTrue(created)
            self.assertIn(old, references)
            self.assertTrue(references <= parents,
                            'every exported cash table cluster_id must have its cash_games parent: %s'
                            % sorted(references - parents))

    def test_cash_table_and_cluster_deleted_during_export_use_one_repeatable_read_snapshot(self):
        """Run 47613776403 (2026-12-06): reading public.tables and public.cash_games
        in separate autocommit snapshots allowed a concurrent cash-game deletion
        between the two reads to leave an orphan cluster_id in public.tables.csv."""
        source = Path(__file__).resolve().parents[2] / 'server/standby/seed-extract.py'
        spec = importlib.util.spec_from_file_location('seed_cluster_delete_race', source)
        seed = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(seed)
        stable, ephemeral, horse = ('00000000-0000-0000-0000-%012d' % i for i in (21, 22, 23))
        together_calls = []
        with sqlite3.connect(':memory:', check_same_thread=False) as db, tempfile.TemporaryDirectory() as folder:
            db.executescript("""
                attach ':memory:' as public;
                attach ':memory:' as auth;
                create table public.profiles(id text, is_horse boolean);
                create table public.cash_games(id text);
                create table public.tables(id text, cluster_id text, tournament_id text, status text);
                create table public.table_seats(id text, table_id text, user_id text, left_at text);
                create table auth.users(id text, aud text, role text, created_at text);
            """)
            db.execute('insert into public.profiles values(?,?)', (horse, True))
            db.executemany('insert into public.cash_games values(?)', [(stable,), (ephemeral,)])
            db.executemany("insert into public.tables values(?,?,null,'waiting')",
                           [('stable-table', stable), ('ephemeral-table', ephemeral)])
            db.execute("insert into public.table_seats values('seat-1','ephemeral-table',?,null)", (horse,))
            db.execute("insert into auth.users values(?,'authenticated','authenticated','2026-12-06')", (horse,))

            def query(sql):
                if 'pg_total_relation_size' in sql:
                    return [['public', table, '2', '20000'] for table in ('profiles', 'cash_games', 'tables', 'table_seats')]
                if 'from pg_constraint' in sql or 'information_schema.columns' in sql:
                    return []
                return [[str(value) for value in row] for row in db.execute(sql)]

            def export(sql, path, conn=db):
                cursor = conn.execute(sql)
                with open(path, 'w', newline='') as output:
                    writer = csv.writer(output)
                    writer.writerow([column[0] for column in cursor.description])
                    writer.writerows(cursor.fetchall())

            def export_together(exports):
                together_calls.append([Path(path).name for _, path in exports])
                # Materialize a frozen snapshot before concurrent teardown mutates live tables,
                # mirroring PostgreSQL BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY.
                snap = sqlite3.connect(':memory:')
                snap.executescript("""
                    attach ':memory:' as public;
                    create table public.profiles(id text, is_horse boolean);
                    create table public.cash_games(id text);
                    create table public.tables(id text, cluster_id text, tournament_id text, status text);
                    create table public.table_seats(id text, table_id text, user_id text, left_at text);
                """)
                snap.execute('insert into public.profiles values(?, ?)', (horse, True))
                snap.executemany('insert into public.cash_games values(?)', db.execute('select * from public.cash_games').fetchall())
                snap.executemany('insert into public.tables values(?,?,?,?)', db.execute('select * from public.tables').fetchall())
                snap.executemany('insert into public.table_seats values(?,?,?,?)', db.execute('select * from public.table_seats').fetchall())
                for i, (sql, path) in enumerate(exports):
                    export(sql, path, conn=snap)
                    if i == 0:
                        # Concurrent teardown deletes the ephemeral board in live DB right after tables copy.
                        db.execute("delete from public.table_seats where table_id = 'ephemeral-table'")
                        db.execute("delete from public.tables where id = 'ephemeral-table'")
                        db.execute('delete from public.cash_games where id = ?', (ephemeral,))
                snap.close()

            with patch.object(seed, 'OUT', folder), patch.object(seed, 'q', side_effect=query), \
                 patch.object(seed, 'copy_out', side_effect=export), \
                 patch.object(seed, 'copy_out_together', side_effect=export_together), \
                 contextlib.redirect_stdout(io.StringIO()):
                seed.main()

            self.assertEqual(together_calls, [['public.tables.csv', 'public.cash_games.csv', 'public.table_seats.csv']])
            manifest = json.loads(Path(folder, 'manifest.json').read_text())
            self.assertEqual(manifest['cashClusterParents'],
                             {'tables': 2, 'cashGames': 2, 'tableSeats': 1, 'referencedClusters': 2})

    def test_orphan_cash_cluster_or_seat_in_exported_csv_is_refused_before_manifest(self):
        source = Path(__file__).resolve().parents[2] / 'server/standby/seed-extract.py'
        spec = importlib.util.spec_from_file_location('seed_cluster_proof_refusal', source)
        seed = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(seed)
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, 'public.tables.csv').write_text('id,cluster_id\nt1,c-missing\n')
            Path(folder, 'public.cash_games.csv').write_text('id\nc-present\n')
            with self.assertRaisesRegex(seed.SeedConservationError, 'no copied public.cash_games parent'):
                seed.cash_cluster_parents(folder)
            Path(folder, 'public.cash_games.csv').write_text('id\nc-missing\n')
            Path(folder, 'public.table_seats.csv').write_text('id,table_id\ns1,t-missing\n')
            with self.assertRaisesRegex(seed.SeedConservationError, 'no copied public.tables parent'):
                seed.cash_cluster_parents(folder)


class ConservedChildFollowsItsParent(unittest.TestCase):
    """2026-11-26: production ca_promo_principal_custody reached 25,601 rows, one
    step over ROW_CAP. It has no person reference, so the extractor dropped it
    whole while its parent grants (person-filtered to Horses) were still copied.
    The conservation trigger then refused every maintenance thaw on the Backup
    Engine and no candidate could be certified."""
    GRANTS, CUSTODY = 'ca_promo_play_through_grants', 'ca_promo_principal_custody'

    def run_seed(self, module_name, custody, sizes=None, foreign_key=True):
        source = Path(__file__).resolve().parents[2] / 'server/standby/seed-extract.py'
        spec = importlib.util.spec_from_file_location(module_name, source)
        seed = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(seed)
        human, horse = '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002'
        sizes = {self.GRANTS: ('22672', '16130048'), self.CUSTODY: (str(seed.ROW_CAP + 601), '4505600'),
                 'profiles': ('2', '20000'), **(sizes or {})}
        together = []
        with sqlite3.connect(':memory:', check_same_thread=False) as db, tempfile.TemporaryDirectory() as folder:
            db.executescript("""
                attach ':memory:' as public;
                attach ':memory:' as auth;
                create table public.profiles(id text, is_horse boolean);
                create table public.ca_promo_play_through_grants(id text, user_id text, remaining text);
                create table public.ca_promo_principal_custody(grant_id text, kind text, entity_id text, amount text);
                create table auth.users(id text, aud text, role text, created_at text);
            """)
            db.executemany('insert into public.profiles values(?,?)', [(human, False), (horse, True)])
            db.executemany('insert into public.ca_promo_play_through_grants values(?,?,?)',
                           [('horse-open', horse, '50.5'), ('horse-closed', horse, '0'), ('human-open', human, '70')])
            db.executemany('insert into public.ca_promo_principal_custody values(?,?,?,?)', custody)

            def query(sql):
                if 'pg_total_relation_size' in sql:
                    return [['public', table, *size] for table, size in sizes.items()]
                if 'confkey' in sql:
                    return [['public', self.CUSTODY, 'grant_id', 'public', self.GRANTS, 'id']] if foreign_key else []
                if 'from pg_constraint' in sql:
                    return [['public', self.GRANTS, 'user_id']]
                if 'information_schema.columns' in sql:
                    return []
                return [[str(value) for value in row] for row in db.execute(sql)]

            def export(sql, path):
                cursor = db.execute(sql)
                with open(path, 'w', newline='') as output:
                    writer = csv.writer(output)
                    writer.writerow([column[0] for column in cursor.description])
                    writer.writerows(cursor.fetchall())

            def export_together(exports):
                together.append([Path(path).name for _, path in exports])
                for sql, path in exports:
                    export(sql, path)

            with patch.object(seed, 'OUT', folder), patch.object(seed, 'q', side_effect=query), \
                 patch.object(seed, 'copy_out', side_effect=export), \
                 patch.object(seed, 'copy_out_together', side_effect=export_together, create=True), \
                 contextlib.redirect_stdout(io.StringIO()):
                try:
                    seed.main()
                    failure = None
                except Exception as exc:  # the caller asserts the exact refusal
                    failure = exc

            def rows(name):
                path = Path(folder, 'public.' + name + '.csv')
                if not path.exists():
                    return None
                with path.open(newline='') as data:
                    return list(csv.DictReader(data))

            manifest_path = Path(folder, 'manifest.json')
            manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else None
            return seed, failure, manifest, rows(self.GRANTS), rows(self.CUSTODY), together

    CONSERVED = [('horse-open', 'player_wallet', '00000000-0000-0000-0000-000000000002', '20.5'),
                 ('horse-open', 'table_stack', 'a-table', '30'),
                 ('horse-closed', 'player_wallet', '00000000-0000-0000-0000-000000000002', '0'),
                 ('human-open', 'player_wallet', '00000000-0000-0000-0000-000000000001', '70')]

    def test_a_child_over_the_row_cap_is_exported_for_exactly_its_copied_parents(self):
        seed, failure, manifest, grants, custody, together = self.run_seed('seed_follows_parent', self.CONSERVED)
        self.assertIsNone(failure)
        self.assertEqual({row['id'] for row in grants}, {'horse-open', 'horse-closed'})
        self.assertIsNotNone(custody, 'the custody table was dropped from the seed while its grants were copied')
        self.assertEqual(sorted((row['grant_id'], row['kind'], row['amount']) for row in custody),
                         [('horse-closed', 'player_wallet', '0'), ('horse-open', 'player_wallet', '20.5'),
                          ('horse-open', 'table_stack', '30')])
        # One snapshot for the pair: a hand played between two reads would
        # otherwise move principal and break the copy.
        self.assertEqual(together, [['public.%s.csv' % self.GRANTS, 'public.%s.csv' % self.CUSTODY]])
        copied = {entry['table']: entry for entry in manifest['copied']}
        self.assertEqual(copied['public.' + self.CUSTODY]['rows'], 3)
        self.assertEqual(copied['public.' + self.CUSTODY]['followsParent'], 'public.' + self.GRANTS)
        self.assertEqual(copied['public.' + self.GRANTS]['rows'], 2)
        self.assertEqual([entry for entry in manifest['skipped'] if self.CUSTODY in entry['table']], [])
        self.assertEqual(manifest['conserved'], [{'parent': 'public.' + self.GRANTS, 'child': 'public.' + self.CUSTODY,
                                                  'parentRows': 2, 'childRows': 3}])
        self.assertFalse(any(row['user_id'].endswith('0001') for row in grants))
        self.assertFalse(any('human' in row['grant_id'] for row in custody))
        self.assertFalse(any(row['entity_id'].endswith('0001') for row in custody))

    def test_a_copy_that_does_not_conserve_is_refused_before_any_manifest_exists(self):
        short = [row if row[1] != 'table_stack' else (*row[:3], '29.99') for row in self.CONSERVED]
        missing = [row for row in self.CONSERVED if row[0] != 'horse-open']
        for name, custody in (('short', short), ('missing', missing)):
            with self.subTest(name):
                seed, failure, manifest, _, _, _ = self.run_seed('seed_conservation_' + name, custody)
                self.assertIsInstance(failure, seed.SeedConservationError)
                self.assertRegex(str(failure), r'remaining is not conserved by public\.%s\.amount: 1 of 2 copied parent rows'
                                 % self.CUSTODY)
                self.assertIn('horse-open', str(failure))
                self.assertIsNone(manifest)

    def test_a_child_too_large_in_bytes_cannot_leave_its_parent_alone_in_the_seed(self):
        # The fault's own shape: grants copied, custody absent.
        seed, failure, manifest, grants, custody, _ = self.run_seed(
            'seed_conservation_bytes', self.CONSERVED, sizes={self.CUSTODY: ('25601', str(20 * 1024 * 1024 + 1))})
        self.assertIsInstance(failure, seed.SeedConservationError)
        self.assertEqual(len(grants), 2)
        self.assertIsNone(custody)
        self.assertIsNone(manifest)

    def test_a_conserved_pair_without_its_foreign_key_is_refused(self):
        seed, failure, manifest, _, _, _ = self.run_seed('seed_conservation_fk', self.CONSERVED, foreign_key=False)
        self.assertIsInstance(failure, seed.SeedConservationError)
        self.assertIn('exactly one single-column foreign key', str(failure))
        self.assertIsNone(manifest)

    def test_the_proof_refuses_a_child_exported_without_its_parent(self):
        source = Path(__file__).resolve().parents[2] / 'server/standby/seed-extract.py'
        spec = importlib.util.spec_from_file_location('seed_conservation_orphan', source)
        seed = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(seed)
        (parent, value, child, amount), = [pair for pair in seed.CONSERVED if pair[2][1] == self.CUSTODY]
        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(seed.conservation(folder, parent, value, child, amount, 'grant_id', 'id')['parentRows'], 0)
            Path(folder, 'public.%s.csv' % self.CUSTODY).write_text('grant_id,kind,entity_id,amount\ng,event,e,1\n')
            with self.assertRaisesRegex(seed.SeedConservationError, 'without its parent'):
                seed.conservation(folder, parent, value, child, amount, 'grant_id', 'id')
            Path(folder, 'public.%s.csv' % self.GRANTS).write_text('id,user_id,remaining\nother,h,0\n')
            with self.assertRaisesRegex(seed.SeedConservationError, '1 child keys have no copied parent'):
                seed.conservation(folder, parent, value, child, amount, 'grant_id', 'id')


class IntegrityCasesAndProfitSlicesConserved(unittest.TestCase):
    """Wave L: ca_promo_integrity_cases/custody/releases and
    ca_promo_profit_earning_sources/slices must never leak human UUIDs or
    evidence JSONB, must export parent+child in one repeatable-read snapshot,
    and must refuse conservation mismatches before writing manifest.json."""

    def _load_seed(self, name):
        source = Path(__file__).resolve().parents[2] / 'server/standby/seed-extract.py'
        spec = importlib.util.spec_from_file_location(name, source)
        seed = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(seed)
        return seed

    def test_integrity_cases_and_profit_slices_filter_humans_and_export_jointly(self):
        seed = self._load_seed('seed_wave_l_conserved')
        human = '00000000-0000-0000-0000-000000000001'
        horse_a = '00000000-0000-0000-0000-000000000002'
        horse_b = '00000000-0000-0000-0000-000000000003'
        together = []
        with sqlite3.connect(':memory:', check_same_thread=False) as db, tempfile.TemporaryDirectory() as folder:
            db.executescript("""
                attach ':memory:' as public;
                attach ':memory:' as auth;
                create table public.profiles(id text, is_horse boolean);
                create table public.ca_promo_integrity_cases(id text, source_user_id text, recipient_id text, amount text, evidence text);
                create table public.ca_promo_integrity_custody(case_id text, user_id text, amount text);
                create table public.ca_promo_integrity_releases(case_id text, reviewed_by text, released_amount text);
                create table public.ca_promo_profit_earning_sources(source_id text, user_id text, amount text);
                create table public.ca_promo_profit_earning_source_slices(source_id text, earning_receipt_id text, amount text);
                create table auth.users(id text, aud text, role text, created_at text);
            """)
            db.executemany('insert into public.profiles values(?,?)',
                           [(human, False), (horse_a, True), (horse_b, True)])
            db.executemany('insert into auth.users values(?,?,?,?)',
                           [(horse_a, 'authenticated', 'authenticated', '2026-12-06'),
                            (horse_b, 'authenticated', 'authenticated', '2026-12-06')])
            # One pure-horse integrity case (partially retired: 60 held <= 100 original),
            # one mixed human->horse case, one pure-human case.
            db.executemany('insert into public.ca_promo_integrity_cases values(?,?,?,?,?)', [
                ('case-horse', horse_a, horse_b, '100.00', '{"note":"horse-only"}'),
                ('case-mixed', human, horse_b, '50.00', '{"pii":"SECRET_HUMAN_EVIDENCE_MIXED"}'),
                ('case-human', human, human, '80.00', '{"pii":"SECRET_HUMAN_EVIDENCE_HUMAN"}'),
            ])
            db.executemany('insert into public.ca_promo_integrity_custody values(?,?,?)', [
                ('case-horse', horse_b, '60.00'),
                ('case-mixed', horse_b, '50.00'),
                ('case-human', human, '80.00'),
            ])
            db.executemany('insert into public.ca_promo_integrity_releases values(?,?,?)', [
                ('case-horse', horse_a, '40.00'),
                ('case-human', human, '10.00'),
            ])
            # Profit earning sources + slices (slices intentionally exceed ROW_CAP).
            db.executemany('insert into public.ca_promo_profit_earning_sources values(?,?,?)', [
                ('src-horse', horse_a, '45.00'),
                ('src-human', human, '90.00'),
            ])
            db.executemany('insert into public.ca_promo_profit_earning_source_slices values(?,?,?)', [
                ('src-horse', 'rec-1', '20.00'),
                ('src-horse', 'rec-2', '25.00'),
                ('src-human', 'rec-3', '90.00'),
            ])

            sizes = {
                'profiles': ('3', '20000'),
                'ca_promo_integrity_cases': ('3', '20000'),
                'ca_promo_integrity_custody': (str(seed.ROW_CAP + 50), '20000'),
                'ca_promo_integrity_releases': ('2', '20000'),
                'ca_promo_profit_earning_sources': ('2', '20000'),
                'ca_promo_profit_earning_source_slices': (str(seed.ROW_CAP + 100), '20000'),
            }

            def query(sql):
                if 'pg_total_relation_size' in sql:
                    return [['public', table, *size] for table, size in sizes.items()]
                if 'confkey' in sql:
                    # Only profit_earning_source_slices has a declared pg_constraint FK;
                    # ca_promo_integrity_custody has no FK in migration 20261116161707.
                    return [['public', 'ca_promo_profit_earning_source_slices', 'source_id',
                             'public', 'ca_promo_profit_earning_sources', 'source_id']]
                if 'from pg_constraint' in sql:
                    return []
                if 'information_schema.columns' in sql:
                    # Confirm the regex itself includes source_user_id, recipient_id, reviewed_by.
                    self.assertIn('source_user_id', sql)
                    self.assertIn('recipient_id', sql)
                    self.assertIn('reviewed_by', sql)
                    return [
                        ['public', 'ca_promo_integrity_cases', 'source_user_id'],
                        ['public', 'ca_promo_integrity_cases', 'recipient_id'],
                        ['public', 'ca_promo_integrity_custody', 'user_id'],
                        ['public', 'ca_promo_integrity_releases', 'reviewed_by'],
                        ['public', 'ca_promo_profit_earning_sources', 'user_id'],
                    ]
                return [[str(value) for value in row] for row in db.execute(sql)]

            def export(sql, path):
                cursor = db.execute(sql)
                with open(path, 'w', newline='') as output:
                    writer = csv.writer(output)
                    writer.writerow([column[0] for column in cursor.description])
                    writer.writerows(cursor.fetchall())

            def export_together(exports):
                together.append([Path(path).name for _, path in exports])
                for sql, path in exports:
                    export(sql, path)

            with patch.object(seed, 'OUT', folder), patch.object(seed, 'q', side_effect=query), \
                 patch.object(seed, 'copy_out', side_effect=export), \
                 patch.object(seed, 'copy_out_together', side_effect=export_together), \
                 contextlib.redirect_stdout(io.StringIO()):
                seed.main()

            def rows(name):
                with Path(folder, 'public.' + name + '.csv').open(newline='') as data:
                    return list(csv.DictReader(data))

            self.assertEqual([r['id'] for r in rows('ca_promo_integrity_cases')], ['case-horse'])
            self.assertEqual([r['case_id'] for r in rows('ca_promo_integrity_custody')], ['case-horse'])
            self.assertEqual([r['case_id'] for r in rows('ca_promo_integrity_releases')], ['case-horse'])
            self.assertEqual([r['source_id'] for r in rows('ca_promo_profit_earning_sources')], ['src-horse'])
            self.assertEqual(sorted(r['earning_receipt_id'] for r in rows('ca_promo_profit_earning_source_slices')),
                             ['rec-1', 'rec-2'])
            self.assertIn(['public.ca_promo_integrity_cases.csv', 'public.ca_promo_integrity_custody.csv'], together)
            self.assertIn(['public.ca_promo_profit_earning_sources.csv', 'public.ca_promo_profit_earning_source_slices.csv'], together)
            for path in Path(folder).glob('*.csv'):
                text = path.read_text()
                self.assertNotIn(human, text)
                self.assertNotIn('SECRET_HUMAN_EVIDENCE', text)

    def test_conservation_refuses_integrity_overhold_and_profit_slice_mismatch(self):
        seed = self._load_seed('seed_wave_l_conserved_refuse')
        with tempfile.TemporaryDirectory() as folder:
            # Integrity custody exceeding case.amount must be refused.
            Path(folder, 'public.ca_promo_integrity_cases.csv').write_text('id,amount\nc1,100.00\n')
            Path(folder, 'public.ca_promo_integrity_custody.csv').write_text('case_id,amount\nc1,100.01\n')
            with self.assertRaisesRegex(seed.SeedConservationError, 'not conserved'):
                seed.conservation(
                    folder,
                    ('public', 'ca_promo_integrity_cases'),
                    'amount',
                    ('public', 'ca_promo_integrity_custody'),
                    'amount',
                    'case_id',
                    'id',
                )
            # Integrity custody orphan without parent case must be refused.
            Path(folder, 'public.ca_promo_integrity_custody.csv').write_text('case_id,amount\nc-orphan,10.00\n')
            with self.assertRaisesRegex(seed.SeedConservationError, '1 child keys have no copied parent'):
                seed.conservation(
                    folder,
                    ('public', 'ca_promo_integrity_cases'),
                    'amount',
                    ('public', 'ca_promo_integrity_custody'),
                    'amount',
                    'case_id',
                    'id',
                )
            # Profit earning source slices not summing to source.amount must be refused.
            Path(folder, 'public.ca_promo_profit_earning_sources.csv').write_text('source_id,amount\ns1,45.00\n')
            Path(folder, 'public.ca_promo_profit_earning_source_slices.csv').write_text('source_id,amount\ns1,44.99\n')
            with self.assertRaisesRegex(seed.SeedConservationError, 'not conserved'):
                seed.conservation(
                    folder,
                    ('public', 'ca_promo_profit_earning_sources'),
                    'amount',
                    ('public', 'ca_promo_profit_earning_source_slices'),
                    'amount',
                    'source_id',
                    'source_id',
                )


class SeedCapacityEarlyWarning(unittest.TestCase):
    """Wave M: emit a stdout WARNING and record manifest.json capacityWarnings
    whenever any copied required or CONSERVED table reaches >=75% of BYTE_CAP,
    ROW_CAP, or ROW_CAP * 4 (filtered cap)."""

    def _run_capacity_case(self, module_name, sizes):
        source = Path(__file__).resolve().parents[2] / 'server/standby/seed-extract.py'
        spec = importlib.util.spec_from_file_location(module_name, source)
        seed = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(seed)
        horse = '00000000-0000-0000-0000-000000000002'
        cluster = '00000000-0000-0000-0000-000000000003'
        stdout_buf = io.StringIO()
        with sqlite3.connect(':memory:', check_same_thread=False) as db, tempfile.TemporaryDirectory() as folder:
            db.executescript("""
                attach ':memory:' as public;
                attach ':memory:' as auth;
                create table public.profiles(id text, is_horse boolean);
                create table public.clubs(id text, name text);
                create table public.cash_games(id text);
                create table public.tables(id text, cluster_id text, tournament_id text, status text);
                create table public.ca_promo_play_through_grants(id text, user_id text, remaining text);
                create table public.ca_promo_principal_custody(grant_id text, amount text);
                create table auth.users(id text, aud text, role text, created_at text);
            """)
            db.execute('insert into public.profiles values(?,?)', (horse, True))
            db.execute("insert into public.clubs values('club-1','Test Club')")
            db.execute('insert into public.cash_games values(?)', (cluster,))
            db.execute("insert into public.tables values('tbl-1',?,null,'running')", (cluster,))
            db.execute('insert into public.ca_promo_play_through_grants values(?,?,?)', ('g-1', horse, '10'))
            db.execute('insert into public.ca_promo_principal_custody values(?,?)', ('g-1', '10'))
            db.execute("insert into auth.users values(?,'authenticated','authenticated','2026-12-06')", (horse,))

            def query(sql):
                if 'pg_total_relation_size' in sql:
                    return [['public', table, str(est), str(nbytes)] for table, (est, nbytes) in sizes.items()]
                if 'confkey' in sql:
                    return [['public', 'ca_promo_principal_custody', 'grant_id',
                             'public', 'ca_promo_play_through_grants', 'id']]
                if 'from pg_constraint' in sql:
                    return [['public', 'ca_promo_play_through_grants', 'user_id']]
                if 'information_schema.columns' in sql:
                    return []
                return [[str(value) for value in row] for row in db.execute(sql)]

            def export(sql, path):
                cursor = db.execute(sql)
                with open(path, 'w', newline='') as output:
                    writer = csv.writer(output)
                    writer.writerow([column[0] for column in cursor.description])
                    writer.writerows(cursor.fetchall())

            def export_together(exports):
                for sql, path in exports:
                    export(sql, path)

            with patch.object(seed, 'OUT', folder), patch.object(seed, 'q', side_effect=query), \
                 patch.object(seed, 'copy_out', side_effect=export), \
                 patch.object(seed, 'copy_out_together', side_effect=export_together), \
                 contextlib.redirect_stdout(stdout_buf):
                seed.main()

            manifest = json.loads(Path(folder, 'manifest.json').read_text())
            return seed, manifest, stdout_buf.getvalue()

    def test_under_75_percent_produces_empty_capacity_warnings_and_no_warning_line(self):
        sizes = {
            'profiles': (500, 1024 * 1024),
            'clubs': (100, 512 * 1024),
            'cash_games': (1000, 2 * 1024 * 1024),
            'tables': (1000, 2 * 1024 * 1024),
            'ca_promo_play_through_grants': (5000, 4 * 1024 * 1024),
            'ca_promo_principal_custody': (5000, 4 * 1024 * 1024),
        }
        _, manifest, stdout = self._run_capacity_case('seed_capacity_under_75', sizes)
        self.assertIn('extractedAt', manifest)
        self.assertIn('copied', manifest)
        self.assertIn('skipped', manifest)
        self.assertEqual(manifest['capacityWarnings'], [])
        self.assertNotIn('WARNING: seed capacity >=75%', stdout)

    def test_at_or_above_75_percent_records_manifest_warning_and_prints_stdout_warning(self):
        byte_warn = int(20 * 1024 * 1024 * 0.80)  # 80% of BYTE_CAP (still below 100% hard cap)
        row_warn = int(25000 * 0.76)  # 76% of ROW_CAP
        sizes = {
            'profiles': (500, 1024 * 1024),
            'clubs': (row_warn, 512 * 1024),
            'cash_games': (1000, byte_warn),
            'tables': (1000, 2 * 1024 * 1024),
            'ca_promo_play_through_grants': (19500, int(20 * 1024 * 1024 * 0.75)),
            'ca_promo_principal_custody': (1000, 2 * 1024 * 1024),
        }
        seed, manifest, stdout = self._run_capacity_case('seed_capacity_over_75', sizes)
        warnings = manifest['capacityWarnings']
        self.assertTrue(len(warnings) >= 3, f'expected >=3 warnings, got {warnings}')
        by_key = {(w['table'], w['metric']): w for w in warnings}

        self.assertIn(('public.clubs', 'rows'), by_key)
        self.assertEqual(by_key[('public.clubs', 'rows')]['cap'], seed.ROW_CAP)
        self.assertGreaterEqual(by_key[('public.clubs', 'rows')]['ratio'], 0.75)

        self.assertIn(('public.cash_games', 'bytes'), by_key)
        self.assertEqual(by_key[('public.cash_games', 'bytes')]['cap'], seed.BYTE_CAP)
        self.assertAlmostEqual(by_key[('public.cash_games', 'bytes')]['ratio'], 0.8, places=3)

        self.assertIn(('public.ca_promo_play_through_grants', 'bytes'), by_key)
        self.assertIn(('public.ca_promo_play_through_grants', 'rows'), by_key)

        self.assertIn('WARNING: seed capacity >=75% for public.cash_games (bytes)', stdout)
        self.assertIn('WARNING: seed capacity >=75% for public.clubs (rows)', stdout)
        self.assertIn('WARNING: seed capacity >=75% for public.ca_promo_play_through_grants (bytes)', stdout)

        # Also prove filtered_rows >= 75% of ROW_CAP * 4 triggers check_capacity_warnings
        filtered_warnings = seed.check_capacity_warnings(
            [{'table': 'public.club_members', 'rows': int(seed.ROW_CAP * 4 * 0.80)}],
            {('public', 'club_members'): (1000, 1024 * 1024)},
        )
        self.assertEqual(len(filtered_warnings), 1)
        self.assertEqual(filtered_warnings[0]['table'], 'public.club_members')
        self.assertEqual(filtered_warnings[0]['metric'], 'filtered_rows')
        self.assertEqual(filtered_warnings[0]['cap'], seed.ROW_CAP * 4)
        self.assertAlmostEqual(filtered_warnings[0]['ratio'], 0.8, places=3)


if __name__ == '__main__':
    unittest.main()
