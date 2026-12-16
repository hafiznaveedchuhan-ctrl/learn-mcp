-- 0009: search by meaning (step 08): pgvector, the company's sales-policy
-- documents and passages, and a one-sentence description per product.
--
-- Protected exactly like every other business table:
--   - the company (org_id) is in every key, and the passage -> document
--     foreign key carries it, so a passage can never point at another
--     company's document (the 0004 pattern);
--   - ENABLE + FORCE row-level security with the same tenant_isolation policy
--     as 0007 (forTenant() in src/tenant.ts sets app.tenant_id per transaction);
--   - the connector gets only the privileges the tools need, and TRUNCATE is
--     revoked from both roles (row-level security does not apply to TRUNCATE).
--
-- Embeddings are NOT made here: a migration is SQL only and cannot call
-- Workers AI. The embed script (Phase C) and add_policy_document (Phase E)
-- embed the text first and then insert it.

-- a) The extension. Neon installs it per DATABASE, so this file runs in every
--    tenant database (migrate-all does neondb and stockroom_enterprise; the
--    test setup does both test databases). Schema public, written out, so it
--    never depends on the search_path. IF NOT EXISTS keeps the live branches
--    safe; the test reset drops schema public, which drops the extension too,
--    so it is recreated on every test run.
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;

-- b) One row per company document. document_id is a short readable slug
--    ("discounts", "returns", "credit-terms"): it is what the model cites.
CREATE TABLE public.policy_documents (
  org_id      text        NOT NULL CHECK (org_id <> ''),
  document_id text        NOT NULL CHECK (document_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  title       text        NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  version     integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

-- c) One row per numbered rule of a document.
--    - No ON DELETE CASCADE: no tool deletes a document; a "replace" deletes
--      the document's PASSAGES and inserts new ones (Phase E).
--    - embedding is NOT NULL: a passage without a vector can't be searched,
--      so it must not exist.
--    - vector(1024) refuses any other length, and pgvector refuses NaN and
--      Infinity: the database's half of "1,024 finite numbers" (src/embed.ts,
--      Phase C, is the other half).
--    - The limits are a backstop for add_policy_document's stricter ones.
CREATE TABLE public.policy_passages (
  org_id      text         NOT NULL,
  document_id text         NOT NULL,
  line        integer      NOT NULL CHECK (line BETWEEN 1 AND 500),
  content     text         NOT NULL CHECK (char_length(btrim(content)) BETWEEN 1 AND 1000),
  embedding   vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES public.policy_documents (org_id, document_id)
);

-- d) Product descriptions. Both columns are NULLABLE on purpose:
--    - description: products of companies seeded before 0009 (and products
--      added later without a sentence) have none; NOT NULL would make this
--      ALTER fail on every existing row.
--    - description_embedding: no embedding can exist when this runs; the
--      embed script fills it. find_products (Phase D) searches only rows that
--      have one, so a product without it is simply not findable by meaning.
--    ADD COLUMN without a default changes metadata only (no table rewrite),
--    and the 0007 policy on products already covers the new columns.
ALTER TABLE public.products
  ADD COLUMN description           text CHECK (description IS NULL OR char_length(btrim(description)) BETWEEN 1 AND 300),
  ADD COLUMN description_embedding vector(1024);

-- e) One plain sentence per SAMPLE product, written onto demo-company only.
--    scripts/seed.ts copies them to a real company (and backfills a company
--    seeded before 0009). A migration never rewrites a real company's rows.
--    set_config(..., true) lasts only until this migration's COMMIT (the
--    runner wraps each file in BEGIN/COMMIT), so nothing leaks further.
SELECT set_config('app.tenant_id', 'demo-company', true);

UPDATE public.products p
   SET description = d.description
  FROM (VALUES
    ('Basmati Rice 5kg',      'Long-grain aged basmati rice in a 5 kg bag, for biryani, pulao and everyday plain rice.'),
    ('Cooking Oil 5L',        'Refined vegetable cooking oil in a 5 litre can, for frying and everyday cooking.'),
    ('Black Tea 950g',        'Strong loose black tea in a 950 g pack, brewed for doodh patti and family chai.'),
    ('Mango Juice 1L x12',    'A case of twelve 1 litre cartons of mango fruit drink, served chilled.'),
    ('Dishwash Liquid 750ml', 'Lemon dishwashing liquid in a 750 ml bottle that cuts grease on pots and plates.'),
    ('Laundry Powder 2kg',    'Washing powder for clothes in a 2 kg pack, for machine and hand washing.'),
    ('Hand Soap x6',          'A pack of six bars of mild hand and bath soap for daily washing.'),
    ('Shampoo 400ml',         'Hair shampoo in a 400 ml bottle for everyday cleaning of all hair types.'),
    ('Chickpeas 1kg',         'Dried white chickpeas (kabuli chana) in a 1 kg bag, for chana masala and chaat.'),
    ('Bottled Water 1.5L x6', 'A pack of six 1.5 litre bottles of purified drinking water.'),
    ('Saffron 10g',           'Pure saffron threads in a 10 g tin, a premium spice for colour and aroma in rice and desserts.')
  ) AS d (name, description)
 WHERE p.org_id = 'demo-company'
   AND p.name = d.name;

-- Guard: a typo in a name above would leave a product blank SILENTLY. Fail
-- the whole migration loudly instead (the runner then rolls it back).
DO $$
DECLARE
  described integer;
BEGIN
  SELECT count(*) INTO described
    FROM public.products
   WHERE org_id = 'demo-company' AND description IS NOT NULL;
  IF described <> 11 THEN
    RAISE EXCEPTION 'expected 11 demo products with a description, found %', described;
  END IF;
END
$$;

-- f) Row-level security: byte-for-byte the 0007 policy.
ALTER TABLE public.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.policy_documents FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.policy_passages FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- g) Privileges for the connector: exactly what the tools need.
--    - policy_documents: read, and upsert (add_policy_document bumps the
--      version). No DELETE: no tool removes a document.
--    - policy_passages: read, insert and delete (a replace deletes the old
--      passages and inserts the new ones in one transaction). No UPDATE: a
--      passage is never edited in place.
--    - products: NO new grant. The connector keeps SELECT (0005). Descriptions
--      and their embeddings are written by the owner's scripts, never a tool.
--    - No sequence grants: these tables have no identity columns.
GRANT SELECT, INSERT, UPDATE ON public.policy_documents TO stockroom_connector;
GRANT SELECT, INSERT, DELETE ON public.policy_passages  TO stockroom_connector;

-- Row-level security does not apply to TRUNCATE, so NEITHER role may do it.
REVOKE TRUNCATE ON public.policy_documents, public.policy_passages
  FROM PUBLIC, stockroom_connector, CURRENT_USER;
