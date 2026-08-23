-- =====================================================================
-- MIGRATION V32: BARCODE/LABEL PRINTING PER BRANCH (additive, safe)
-- Adds the barcode/label printer connection (a JSON blob: transport type +
-- connection fields + label size + print density + alignment + barcode
-- type — see src/lib/settings.js's emptyLabelPrinterConfig) to the
-- branches table, as its OWN column separate from printer_config
-- (migration_v14) — the label printer is commonly a physically different
-- device from the receipt printer and must be configurable independently
-- without disturbing the existing receipt-printer setup.
--
-- Stored as `text`, not `jsonb`, for the same reason migration_v14 used
-- `text` for printer_config: the offline SQLite layer
-- (electron/db/queryEngine.js) binds column values directly without any
-- JSON-aware handling, so both the local and remote (Supabase) sides use
-- the same plain-text-column shape — JSON.stringify()/JSON.parse() happens
-- at the edges in src/lib/settings.js, not in the database.
-- =====================================================================

alter table public.branches add column if not exists label_printer_config text;
