# Local Data ES synchronization

The instance operator supplies a reviewed French Ministry of Sports Data ES dataset. No API credentials, network requests or scheduled jobs are used. Check the dataset's current license, attribution requirements and source date before importing or redistributing it.

From the repository root, convert a supported CSV export using the existing adapter:

```sh
python scripts/import_france_parks.py /path/to/data-es.csv --normalized-jsonl > /path/to/reviewed-parks.jsonl
```

Only use the resulting file if the converter exits successfully. The normalized format is UTF-8 JSON Lines, not the raw ministry schema. Each line contains a stable `data_es_id`, name, numeric latitude and longitude, country code, and optional `official_attributes` matching the backend contract. Do not include personal or unrelated source fields.

In the configured backend Python environment, from `backend/`, preview the changes:

```sh
python -m app.integrations.data_es_sync /path/to/reviewed-parks.jsonl
```

The preview validates the input, stages the import against the current database, prints counts and rolls back. It requires database write privileges and can consume PostgreSQL sequence values. It is not a read-only database audit. Review the counts and source data before explicitly committing:

```sh
python -m app.integrations.data_es_sync /path/to/reviewed-parks.jsonl --apply
```

The operator is responsible for selecting the correct migrated database and appropriate credentials. Apply commits batches of at most 200 records. An interrupted apply may leave earlier batches committed; rerun the same input after investigating the failure.

## Matching and review rules

- Exact stable source ID: refresh validated official attributes without replacing core park metadata, ownership, park IDs, or moderation state. Older dated records cannot replace newer data. Conflicting values carrying the same source date require review.
- Nearby existing records without an exact source ID match: skip rather than guess or merge. Pending submissions are preserved. `proximity_review` and `ambiguous_match` indicate that the operator must inspect the original records and resolve identity questions before importing them.
- Out-of-service indications: count for review. Existing listings are not automatically closed; new out-of-service records are not published.
- Missing records never cause deletions or closures. Visits, favorites and contributions remain attached to their original park IDs.
- Missing optional attribute values do not erase existing information.

The CLI reports sanitized aggregate counts rather than dumping source records or database credentials. It does not create a durable source-conflict moderation queue; unresolved matches must be reviewed by the operator. Run the existing public park correction workflow for appropriate listing changes.

Database migrations and backups remain operator responsibilities. The implementation and new regression fixtures require verification before production use.
