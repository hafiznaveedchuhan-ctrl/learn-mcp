-- Run once per clean database as the migration owner. Never grant this role to the owner for runtime access.
BEGIN;
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='inventory_runtime') THEN
 CREATE ROLE inventory_runtime NOLOGIN NOBYPASSRLS;
 END IF;
END $$;
CREATE SCHEMA inventory;
SET LOCAL search_path=inventory,pg_catalog;
CREATE TABLE company_settings(
 org_id text PRIMARY KEY DEFAULT current_setting('app.tenant_id'),
 currency text NOT NULL DEFAULT 'PKR' CHECK(currency='PKR'),
 timezone text NOT NULL DEFAULT 'Asia/Karachi' CHECK(timezone='Asia/Karachi'));
CREATE TABLE products(
 org_id text NOT NULL DEFAULT current_setting('app.tenant_id'), sku text NOT NULL,
 name text NOT NULL, reorder_point int NOT NULL CHECK(reorder_point>=0),
 target int NOT NULL CHECK(target>reorder_point),PRIMARY KEY(org_id,sku));
CREATE TABLE suppliers(
 org_id text NOT NULL DEFAULT current_setting('app.tenant_id'), supplier text NOT NULL,
 notes text NOT NULL, PRIMARY KEY(org_id,supplier));
CREATE TABLE supplier_products(
 org_id text NOT NULL DEFAULT current_setting('app.tenant_id'), supplier text NOT NULL,sku text NOT NULL,
 price_paisa int NOT NULL CHECK(price_paisa>0),minimum int NOT NULL CHECK(minimum>0),
 pack int NOT NULL CHECK(pack>0),lead_days int NOT NULL CHECK(lead_days>=0),
 PRIMARY KEY(org_id,supplier,sku),FOREIGN KEY(org_id,supplier) REFERENCES suppliers,
 FOREIGN KEY(org_id,sku) REFERENCES products);
CREATE TABLE purchase_orders(
 org_id text NOT NULL DEFAULT current_setting('app.tenant_id'), po text NOT NULL,
 supplier text NOT NULL, notes text NOT NULL,created_by text NOT NULL DEFAULT current_setting('app.actor'),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','closed','received')),
 approved_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(org_id,po),FOREIGN KEY(org_id,supplier) REFERENCES suppliers);
CREATE TABLE purchase_order_lines(
 org_id text NOT NULL DEFAULT current_setting('app.tenant_id'), po text NOT NULL,sku text NOT NULL,
 units int NOT NULL CHECK(units>0),price_paisa int NOT NULL CHECK(price_paisa>0),closed boolean NOT NULL DEFAULT false,
 PRIMARY KEY(org_id,po,sku),FOREIGN KEY(org_id,po) REFERENCES purchase_orders,
 FOREIGN KEY(org_id,sku) REFERENCES products);
CREATE TABLE goods_receipts(
 org_id text NOT NULL DEFAULT current_setting('app.tenant_id'),po text NOT NULL,delivery text NOT NULL,
 actor text NOT NULL DEFAULT current_setting('app.actor'),received_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(org_id,po,delivery),FOREIGN KEY(org_id,po) REFERENCES purchase_orders);
CREATE TABLE goods_receipt_lines(
 org_id text NOT NULL DEFAULT current_setting('app.tenant_id'),po text NOT NULL,delivery text NOT NULL,
 sku text NOT NULL,units int NOT NULL CHECK(units>0),PRIMARY KEY(org_id,po,delivery,sku),
 FOREIGN KEY(org_id,po,delivery) REFERENCES goods_receipts, FOREIGN KEY(org_id,po,sku) REFERENCES purchase_order_lines);
CREATE TABLE stock_movements(
 org_id text NOT NULL DEFAULT current_setting('app.tenant_id'),id bigint GENERATED ALWAYS AS IDENTITY,
 sku text NOT NULL,delta int NOT NULL,kind text NOT NULL CHECK(kind IN ('issue','receipt','correction','opening')),
 reason text NOT NULL,actor text NOT NULL DEFAULT current_setting('app.actor'),at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(org_id,id),FOREIGN KEY(org_id,sku) REFERENCES products);
CREATE TABLE audit_log(
 org_id text NOT NULL DEFAULT current_setting('app.tenant_id'),id bigint GENERATED ALWAYS AS IDENTITY,
 actor text NOT NULL DEFAULT current_setting('app.actor'),action text NOT NULL,request_id text NOT NULL,
 detail jsonb NOT NULL,at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(org_id,id));
CREATE TABLE idempotency_keys(
 org_id text NOT NULL DEFAULT current_setting('app.tenant_id'),actor text NOT NULL DEFAULT current_setting('app.actor'),
 key text NOT NULL,fingerprint text NOT NULL,result jsonb NOT NULL,PRIMARY KEY(org_id,actor,key));
CREATE INDEX movement_lookup ON stock_movements(org_id,sku,at);
CREATE INDEX approvals ON purchase_orders(org_id,status,approved_at);
CREATE INDEX receipts_by_product ON goods_receipt_lines(org_id,sku,po);
DO $$ DECLARE t text; BEGIN
 FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='inventory' LOOP
 EXECUTE format('ALTER TABLE inventory.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE inventory.%I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format($sql$CREATE POLICY tenant ON inventory.%I USING(org_id=current_setting('app.tenant_id',true)) WITH CHECK(org_id=current_setting('app.tenant_id',true))$sql$,t);
 END LOOP;
END $$;
CREATE VIEW open_lines WITH (security_invoker=true) AS
 SELECT l.*,l.units-coalesce((SELECT sum(r.units) FROM goods_receipt_lines r WHERE (r.org_id,r.po,r.sku)=(l.org_id,l.po,l.sku)),0) AS remaining
 FROM purchase_order_lines l;
CREATE VIEW balances WITH (security_invoker=true) AS
 SELECT p.*,coalesce((SELECT sum(m.delta) FROM stock_movements m WHERE (m.org_id,m.sku)=(p.org_id,p.sku)),0)::int AS on_hand,
 coalesce((SELECT sum(l.remaining) FROM open_lines l JOIN purchase_orders o USING(org_id,po)
 WHERE (l.org_id,l.sku)=(p.org_id,p.sku) AND o.status='approved' AND NOT l.closed),0)::int AS incoming
 FROM products p;
GRANT USAGE ON SCHEMA inventory TO inventory_runtime;
GRANT SELECT ON ALL TABLES IN SCHEMA inventory TO inventory_runtime;
GRANT INSERT ON products,suppliers,supplier_products,purchase_orders,purchase_order_lines,goods_receipts,goods_receipt_lines,stock_movements,audit_log,idempotency_keys TO inventory_runtime;
GRANT UPDATE ON products,suppliers,supplier_products,purchase_orders,purchase_order_lines TO inventory_runtime;
COMMIT;
