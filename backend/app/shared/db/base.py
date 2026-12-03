from sqlalchemy.orm import declarative_base

DOMAIN_SCHEMAS = frozenset({"admin", "auth", "friends", "guardians", "location", "meetups", "rides", "skateparks", "users"})
SQLITE_SCHEMA_MAP = dict.fromkeys(DOMAIN_SCHEMAS)

Base = declarative_base()
