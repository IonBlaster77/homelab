"""smoke.py <version>: the calls Django makes to sqlparse, printed for comparison."""
import sys

import sqlparse
from django.db.backends.postgresql.operations import DatabaseOperations

assert sqlparse.__version__ == sys.argv[1], sqlparse.__version__
sql = "-- note\nSELECT a, 'x;y' FROM t WHERE b IN (1,2) AND c = %s; UPDATE t SET a=1;\nCREATE INDEX i ON t (a);"
print(sqlparse.split(sql))
print(sqlparse.format(sql, reindent=True, keyword_case="upper"))
print(sqlparse.format(sql, strip_comments=True))
print(DatabaseOperations(None).prepare_sql_script(sql))
