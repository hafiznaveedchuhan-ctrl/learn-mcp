-- 0010: record WHICH MODEL made every vector (step 08, Phase C, decision D1).
--
-- A question and the passages it is compared with must be embedded by the
-- same model: each model puts text on its own private map, and a distance
-- between two maps means nothing (book field guide F4). Nothing errors when
-- they are mixed: the search just returns wrong passages, or abstains. So the
-- model is stored with the vectors, and the search tools (Phase D) compare
-- only vectors made by the model they embed the question with.
--
-- 0009 is applied and is never edited, so this is a new file.

-- One model per DOCUMENT: the embed script and add_policy_document embed all
-- of a document's passages in one run, with one model, so it is stored once
-- on the document rather than on every passage. NOT NULL, because a document
-- without a known model can't be searched safely. No document exists yet on
-- any branch (nothing has been embedded), so adding NOT NULL is safe; if one
-- did, this migration would fail loudly and roll back instead of guessing.
ALTER TABLE public.policy_documents
  ADD COLUMN embedding_model text;
ALTER TABLE public.policy_documents
  ALTER COLUMN embedding_model SET NOT NULL;
ALTER TABLE public.policy_documents
  ADD CONSTRAINT policy_documents_embedding_model_shape
  CHECK (embedding_model ~ '^[a-z0-9@/._-]{1,100}$');

-- Products: the model of description_embedding. The two columns are set and
-- cleared together, never one without the other.
ALTER TABLE public.products
  ADD COLUMN description_embedding_model text;
ALTER TABLE public.products
  ADD CONSTRAINT products_embedding_has_model
  CHECK ((description_embedding IS NULL) = (description_embedding_model IS NULL));
ALTER TABLE public.products
  ADD CONSTRAINT products_embedding_model_shape
  CHECK (description_embedding_model IS NULL OR description_embedding_model ~ '^[a-z0-9@/._-]{1,100}$');

-- No grant changes: privileges are per table (0009 already gave the connector
-- INSERT and UPDATE on policy_documents; products stays SELECT-only), and the
-- tenant_isolation policies cover new columns because they work per row.
