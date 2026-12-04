"""Load the precise original routine definitions from the maintained database history."""
from pathlib import Path
import re
import sys

migrations = Path(sys.argv[1]) / 'supabase/migrations'
functions_by_version = {'20260907195229': ['public.fn_union_club_statement_of_account'],
 '20261030051934': ['public.fn_accounting_credit_document_on_insert',
                    'public.fn_generate_credit_invoice',
                    'public.fn_generate_scope_credit_invoices',
                    'public.fn_generate_all_credit_invoices'],
 '20261114235606': ['public.fn_ca_accounting_day',
                    'public.fn_ca_accounting_day_start',
                    'public.ca_club_data_union_weeks'],
 '20261115011424': ['smarter_private.union_statement_figure',
                    'smarter_private.union_statement_amount',
                    'smarter_private.union_statement_instant',
                    'smarter_private.union_statement_week',
                    'smarter_private.union_weekly_invoice_body']}

for version, names in functions_by_version.items():
    source, = migrations.glob(version + '_*.sql')
    for name in names:
        pattern = r'CREATE (?:OR REPLACE )?FUNCTION ' + re.escape(name) + r'\(.*?\$function\$;'
        match = re.search(pattern, source.read_text(), re.S | re.I)
        if not match:
            raise ValueError(f'Missing {name} in {source.name}')
        print(match.group())
